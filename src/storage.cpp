#include "storage.h"

#include <SD.h>
#include <SD_MMC.h>
#include <SPI.h>
#include <driver/sdmmc_host.h>
#include <esp_heap_caps.h>
#include <sdmmc_cmd.h>

#include "diskio_impl.h"
#include "diskio_sdmmc.h"
#include "ff.h"
#include "sd_diskio.h"

#include "core/paths.h"
#include "device.h"
#include "cli.h"
#include "jobs.h"

using namespace pb;

static const BoardProfile* board = nullptr;
static bool mounted = false;
static uint64_t used = 0, total = 0;
static volatile bool refreshDue = false;
static uint32_t lastAttempt = 0;
static bool attempted = false;
static SemaphoreHandle_t lock;   // mount, unmount and multi-step operations
static SPIClass* spi = nullptr;
static volatile bool formatting = false;
static String formatError;   // why the last format failed, "" if it did not

struct Lock {
  Lock() { xSemaphoreTakeRecursive(lock, portMAX_DELAY); }
  ~Lock() { xSemaphoreGiveRecursive(lock); }
};

bool storageConfigured() { return board && board->sd != SD_NONE; }
bool storageMounted() { return mounted; }

fs::FS& storageFs() {
  if (board && board->sd == SD_SPI) return SD;
  return SD_MMC;
}

const char* storageInterface() {
  if (!board || board->sd == SD_NONE) return "none";
  return board->sd == SD_SPI ? "spi" : "sdmmc-1bit";
}

static sdcard_type_t cardType() {
  if (!mounted) return CARD_NONE;
  return board->sd == SD_SPI ? SD.cardType() : SD_MMC.cardType();
}

const char* storageCardType() {
  switch (cardType()) {
    case CARD_NONE: return "none";
    case CARD_MMC: return "MMC";
    case CARD_SD: return "SDSC";
    case CARD_SDHC: return "SDHC";
    default: return "unknown";
  }
}

uint64_t storageTotal() { return mounted ? total : 0; }
uint64_t storageUsed() { return mounted ? used : 0; }
void storageRefreshSoon() { refreshDue = true; }

static void refresh() {
  if (!mounted) return;
  if (board->sd == SD_SPI) {
    total = SD.totalBytes();
    used = SD.usedBytes();
  } else {
    total = SD_MMC.totalBytes();
    used = SD_MMC.usedBytes();
  }
}

void storageLoop() {
  if (refreshDue && mounted) {
    refreshDue = false;
    Lock l;
    refresh();
  }
}

static void publishStorage() {
  JsonWriter w;
  storageJson(w);
  devicePublish("storage", w.text());
}

bool storageMount(String& err) {
  if (!storageConfigured()) { err = "this board has no SD card slot"; return false; }
  if (formatting) { err = "the card is being formatted"; return false; }
  Lock l;
  if (mounted) return true;
  attempted = true;
  lastAttempt = millis();
  bool ok;
  if (board->sd == SD_SPI) {
    if (!spi) {
      spi = &SPI;
      spi->begin(board->sdSck, board->sdMiso, board->sdMosi, board->sdCs);
    }
    ok = SD.begin(board->sdCs, *spi, 20000000, "/sd", 5);
    if (ok && SD.cardType() == CARD_NONE) { SD.end(); ok = false; }
  } else {
    SD_MMC.setPins(board->sdClk, board->sdCmd, board->sdD0);
    ok = SD_MMC.begin("/sdcard", true, false, SDMMC_FREQ_DEFAULT, 5);
    if (ok && SD_MMC.cardType() == CARD_NONE) { SD_MMC.end(); ok = false; }
  }
  if (!ok) {
    err = "no card, or the card is not FAT32 (cards over 32 GB come as exFAT): fs format makes it FAT32, erasing it";
    return false;
  }
  mounted = true;
  refresh();
  for (const char* d : {"/photos", "/videos", "/timelapse", "/motion"}) storageMkdirs(d);
  deviceLog("SD card mounted: %s, %.1f GB", storageCardType(), total / 1e9);
  publishStorage();
  return true;
}

void storageUnmount() {
  jobsStopStorage("card unmounted");
  Lock l;
  if (!mounted) return;
  if (board->sd == SD_SPI) SD.end();
  else SD_MMC.end();
  mounted = false;
  used = total = 0;
  deviceLog("SD card unmounted");
  publishStorage();
}

// A write failed: most often the card was pulled. Unmount, so the next write tries to
// mount again instead of failing in the same way forever.
void storageWriteFailed(const char* what) {
  if (!mounted) return;
  deviceLog("SD write failed (%s): unmounting; check the card", what);
  storageUnmount();
}

bool storageEnsureMounted() {
  if (mounted) return true;
  if (formatting) return false;
  if (!storageConfigured()) return false;
  if (attempted && millis() - lastAttempt < 5000) return false;
  String err;
  return storageMount(err);
}

bool storageBegin(const BoardProfile& b) {
  board = &b;
  lock = xSemaphoreCreateRecursiveMutex();
  if (!storageConfigured()) return false;
  String err;
  return storageMount(err);
}

bool storageMkdirs(const char* dir) {
  if (!mounted) return false;
  char path[PATH_MAX_LEN + 1];
  if (!pathSanitize(dir, path, sizeof path)) return false;
  fs::FS& fs = storageFs();
  for (char* p = path + 1;; p++) {
    if (*p == '/' || *p == '\0') {
      char c = *p;
      *p = '\0';
      if (!fs.exists(path) && !fs.mkdir(path)) return false;
      *p = c;
      if (!c) break;
    }
  }
  return true;
}

bool storageSave(const char* path, const uint8_t* data, size_t len, String& err) {
  if (!storageEnsureMounted()) { err = "no SD card mounted"; return false; }
  char p[PATH_MAX_LEN + 1];
  if (!pathSanitize(path, p, sizeof p)) { err = "bad path"; return false; }
  char dir[PATH_MAX_LEN + 1];
  strcpy(dir, p);
  char* slash = strrchr(dir, '/');
  if (slash && slash != dir) {
    *slash = '\0';
    storageMkdirs(dir);
  }
  File f = storageFs().open(p, FILE_WRITE);
  if (!f) { err = "cannot create file"; storageWriteFailed(p); return false; }
  size_t n = f.write(data, len);
  f.close();
  if (n != len) { err = "write failed (card full or removed?)"; storageWriteFailed(p); return false; }
  storageRefreshSoon();
  return true;
}

bool storageRemove(const char* path, String& err) {
  if (!mounted) { err = "no SD card mounted"; return false; }
  char p[PATH_MAX_LEN + 1];
  if (!pathSanitize(path, p, sizeof p) || strcmp(p, "/") == 0) { err = "bad path"; return false; }
  if (jobsUsesPath(p)) { err = "in use by a recording or timelapse"; return false; }
  Lock l;
  fs::FS& fs = storageFs();
  File f = fs.open(p);
  if (!f) { err = "not found"; return false; }
  bool dir = f.isDirectory();
  bool empty = true;
  if (dir) {
    File c = f.openNextFile();
    if (c) { empty = false; c.close(); }
  }
  f.close();
  if (dir && !empty) { err = "directory not empty"; return false; }
  bool ok = dir ? fs.rmdir(p) : fs.remove(p);
  if (!ok) { err = "delete failed"; return false; }
  storageRefreshSoon();
  return true;
}

bool storageStat(const char* path, bool& isDir, uint64_t& size) {
  if (!mounted) return false;
  char p[PATH_MAX_LEN + 1];
  if (!pathSanitize(path, p, sizeof p)) return false;
  File f = storageFs().open(p);
  if (!f) return false;
  isDir = f.isDirectory();
  size = isDir ? 0 : f.size();
  f.close();
  return true;
}

bool storageList(const char* path, int offset, int limit, JsonWriter& w, String& err) {
  if (!mounted) { err = "no SD card mounted"; return false; }
  char p[PATH_MAX_LEN + 1];
  if (!pathSanitize(path, p, sizeof p)) { err = "bad path"; return false; }
  if (offset < 0) offset = 0;
  if (limit <= 0 || limit > 1000) limit = 500;
  Lock l;
  File d = storageFs().open(p);
  if (!d) { err = "not found"; return false; }
  if (!d.isDirectory()) { d.close(); err = "not a directory"; return false; }
  w.beginObject().kv("path", p).key("entries").beginArray();
  int i = 0;
  for (File f = d.openNextFile(); f; f = d.openNextFile()) {
    if (i >= offset && i < offset + limit) {
      const char* name = pathBase(f.name());
      w.beginObject().kv("name", name).kv("dir", f.isDirectory());
      if (!f.isDirectory()) w.kv("size", (unsigned long long)f.size());
      w.kv("time", (long long)f.getLastWrite());
      w.endObject();
    }
    i++;
    f.close();
  }
  d.close();
  w.endArray().kv("total", i).kv("offset", offset).kv("limit", limit).endObject();
  return true;
}

void storageJson(JsonWriter& w) {
  w.beginObject()
      .kv("supported", storageConfigured())
      .kv("formatting", (bool)formatting)
      .kv("format_error", formatError.c_str())
      .kv("present", mounted)   // a card can only be detected by mounting it
      .kv("mounted", mounted)
      .kv("interface", storageInterface())
      .kv("card", storageCardType())
      .kv("total_bytes", (unsigned long long)storageTotal())
      .kv("used_bytes", (unsigned long long)storageUsed())
      .kv("free_bytes", (unsigned long long)(storageTotal() - storageUsed()))
      .endObject();
}

// ---------------- formatting ----------------
//
// FatFs's f_mkfs straight on the card, the same way for SPI and SDMMC: the libraries format
// only a card that has no filesystem, and SD_MMC would pick 512-byte clusters (slow to format and
// to use on a large card). With the cluster size left to FatFs, a 64 GB card gets FAT32 with 32 KB
// clusters. This framework's FatFs has no exFAT (FF_FS_EXFAT 0), so FAT32 is what cards get.

static FRESULT mkfsOn(BYTE pdrv) {
  char drv[3] = {(char)('0' + pdrv), ':', 0};
  // The work buffer size the SD libraries' own format paths use (larger multi-block writes are
  // where the SPI driver is least tested). DMA-capable for the SDMMC driver.
  size_t len = FF_MAX_SS;
  void* work = heap_caps_malloc(len, MALLOC_CAP_DMA);
  if (!work) return FR_NOT_ENOUGH_CORE;
  FRESULT r = f_mkfs(drv, FM_ANY, 0, work, len);
  heap_caps_free(work);
  return r;
}

static const char* mkfsText(FRESULT r) {
  switch (r) {
    case FR_OK: return "";
    case FR_NOT_READY: return "no card, or the card did not answer";
    case FR_WRITE_PROTECTED: return "the card is write-protected";
    case FR_DISK_ERR: return "the card reported an error while writing";
    case FR_MKFS_ABORTED: return "the card is too small or too odd to format";
    case FR_NOT_ENOUGH_CORE: return "not enough memory to format";
    default: return "formatting failed";
  }
}

static bool formatOnce(String& err, uint32_t spiHz) {
  FRESULT r;
  if (board->sd == SD_SPI) {
    if (!spi) {
      spi = &SPI;
      spi->begin(board->sdSck, board->sdMiso, board->sdMosi, board->sdCs);
    }
    uint8_t pdrv = sdcard_init(board->sdCs, spi, spiHz);
    if (pdrv == 0xFF) { err = "no card found"; return false; }
    r = mkfsOn(pdrv);
    sdcard_uninit(pdrv);
  } else {
    sdmmc_host_t host = SDMMC_HOST_DEFAULT();
    host.flags = SDMMC_HOST_FLAG_1BIT;
    host.slot = SDMMC_HOST_SLOT_1;
    host.max_freq_khz = SDMMC_FREQ_DEFAULT;
    sdmmc_slot_config_t slot = SDMMC_SLOT_CONFIG_DEFAULT();
    slot.width = 1;
#ifdef SOC_SDMMC_USE_GPIO_MATRIX
    slot.clk = (gpio_num_t)board->sdClk;
    slot.cmd = (gpio_num_t)board->sdCmd;
    slot.d0 = (gpio_num_t)board->sdD0;
#endif
    slot.flags |= SDMMC_SLOT_FLAG_INTERNAL_PULLUP;
    if (sdmmc_host_init() != ESP_OK) { err = "the SD host did not start"; return false; }
    if (sdmmc_host_init_slot(host.slot, &slot) != ESP_OK) { sdmmc_host_deinit(); err = "the SD slot did not start"; return false; }
    sdmmc_card_t card;
    if (sdmmc_card_init(&host, &card) != ESP_OK) { sdmmc_host_deinit(); err = "no card found"; return false; }
    BYTE pdrv = 0xFF;
    if (ff_diskio_get_drive(&pdrv) != ESP_OK || pdrv == 0xFF) { sdmmc_host_deinit(); err = "no free drive"; return false; }
    ff_diskio_register_sdmmc(pdrv, &card);
    r = mkfsOn(pdrv);
    ff_diskio_unregister(pdrv);
    sdmmc_host_deinit();
  }
  if (r != FR_OK) {
    err = String(mkfsText(r)) + " (FatFs " + (int)r + ")";
    return false;
  }
  return true;
}

// On a XIAO, formatting at the mount clock (20 MHz) failed twice in three tries, with a write
// error and then no answer. Formatting writes little (a 64 GB card took 5 s), so go slower and
// try again.
static bool formatCard(String& err) {
  const uint32_t hz[] = {10000000, 4000000, 4000000};
  for (int i = 0; i < 3; i++) {
    if (formatOnce(err, hz[i])) return true;
    deviceLog("SD format attempt %d failed: %s", i + 1, err.c_str());
    vTaskDelay(pdMS_TO_TICKS(500));
  }
  return false;
}

static void formatTask(void*) {
  uint32_t t0 = millis();
  storageUnmount();   // stops recording and timelapse first
  String err;
  bool ok;
  {
    Lock l;
    ok = formatCard(err);
  }
  formatError = ok ? "" : err;
  formatting = false;
  if (ok && storageMount(err)) {
    char line[120];
    snprintf(line, sizeof line, "SD card formatted (FAT32) in %lu s: %.1f GB free", (unsigned long)((millis() - t0) / 1000),
             (total - used) / 1e9);
    deviceLog("%s", line);
    cliAnnounce(ORIGIN_USB, "%s", line);
  } else {
    if (ok) formatError = "formatted, but it did not mount: " + err;
    deviceLog("SD card format failed: %s", formatError.c_str());
    cliAnnounce(ORIGIN_USB, "SD card format failed: %s", formatError.c_str());
  }
  publishStorage();
  vTaskDelete(nullptr);
}

bool storageFormatStart(String& err) {
  if (!storageConfigured()) { err = "this board has no SD card slot"; return false; }
  if (formatting) { err = "already formatting"; return false; }
  formatting = true;
  formatError = "";
  if (xTaskCreatePinnedToCore(formatTask, "sdformat", 6144, nullptr, 1, nullptr, 1) != pdPASS) {
    formatting = false;
    err = "could not start the format task";
    return false;
  }
  publishStorage();
  return true;
}

bool storageFormatting() { return formatting; }
const char* storageFormatError() { return formatError.c_str(); }
