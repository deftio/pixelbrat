#include "storage.h"

#include <SD.h>
#include <SD_MMC.h>
#include <SPI.h>

#include "core/paths.h"
#include "device.h"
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
    err = "no card, or it could not be mounted (FAT32 or exFAT formatted microSD)";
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
      .kv("present", mounted)   // a card can only be detected by mounting it
      .kv("mounted", mounted)
      .kv("interface", storageInterface())
      .kv("card", storageCardType())
      .kv("total_bytes", (unsigned long long)storageTotal())
      .kv("used_bytes", (unsigned long long)storageUsed())
      .kv("free_bytes", (unsigned long long)(storageTotal() - storageUsed()))
      .endObject();
}
