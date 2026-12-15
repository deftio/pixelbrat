#include "device.h"

#include <WiFi.h>
#include <esp_chip_info.h>
#include <esp_system.h>
#include <esp_heap_caps.h>
#include <esp_idf_version.h>
#include <sys/time.h>

#include <deque>

#include "ble.h"
#include "camera.h"
#include "config.h"
#include "core/help.h"
#include "core/json.h"
#include "core/link.h"
#include "core/paths.h"
#include "core/resolutions.h"
#include "core/routes.h"
#include "jobs.h"
#include "net.h"
#include "settings.h"
#include "storage.h"
#include "stream.h"

using namespace pb;

static SemaphoreHandle_t devLock;
static SemaphoreHandle_t evLock;
static const BoardProfile* board = &BOARDS[0];
static char id[24];
static uint32_t rebootAt = 0;
static std::deque<std::pair<std::string, std::string>> evQueue;

void deviceLock() { xSemaphoreTakeRecursive(devLock, portMAX_DELAY); }
void deviceUnlock() { xSemaphoreGiveRecursive(devLock); }

void deviceBegin() {
  devLock = xSemaphoreCreateRecursiveMutex();
  evLock = xSemaphoreCreateMutex();
  const BoardProfile* b = boardFind(settings.board.c_str());
  if (!b) b = boardFind(PB_DEFAULT_BOARD);
  if (b) board = b;
  uint8_t mac[6];
  WiFi.macAddress(mac);
  snprintf(id, sizeof id, PB_HOSTNAME "-%02x%02x%02x", mac[3], mac[4], mac[5]);
  if (board->led >= 0 && !board->ledSharedWithSd) {
    pinMode(board->led, OUTPUT);
    digitalWrite(board->led, board->ledActiveLow ? HIGH : LOW);
  }
  if (board->button >= 0) pinMode(board->button, INPUT_PULLUP);
}

const BoardProfile& deviceBoard() { return *board; }
const char* deviceId() { return id; }
uint32_t deviceUptimeS() { return (uint32_t)(esp_timer_get_time() / 1000000); }
bool devicePsram() { return psramFound(); }

int64_t deviceEpoch() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return tv.tv_sec;
}

int64_t deviceEpochMs() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}

void deviceSetEpochMs(int64_t ms) {
  struct timeval tv = {(time_t)(ms / 1000), (suseconds_t)((ms % 1000) * 1000)};
  settimeofday(&tv, nullptr);
}

void deviceRebootSoon(uint32_t ms) { rebootAt = millis() + ms + 1; }

// ---------------- events ----------------

void devicePublish(const char* event, const std::string& json) {
  xSemaphoreTake(evLock, portMAX_DELAY);
  if (evQueue.size() >= 64) evQueue.pop_front();   // nobody is draining fast enough: keep the newest
  evQueue.emplace_back(event, json);
  xSemaphoreGive(evLock);
}

bool deviceNextEvent(std::string& event, std::string& json) {
  xSemaphoreTake(evLock, portMAX_DELAY);
  bool any = !evQueue.empty();
  if (any) {
    event = std::move(evQueue.front().first);
    json = std::move(evQueue.front().second);
    evQueue.pop_front();
  }
  xSemaphoreGive(evLock);
  return any;
}

void deviceLog(const char* fmt, ...) {
  char msg[192];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(msg, sizeof msg, fmt, ap);
  va_end(ap);
  Serial.printf("[pixelbrat] %s\n", msg);
  JsonWriter w;
  w.beginObject().kv("msg", msg).kv("uptime_s", deviceUptimeS()).endObject();
  devicePublish("log", w.text());
}

// ---------------- LED and BOOT button ----------------

static bool ledUsable() {
  if (board->led < 0) return false;
  // On the XIAO the LED pin is the card's chip select: hands off while a card is mounted or formatting.
  return !(board->ledSharedWithSd && (storageMounted() || storageFormatting()));
}

static void ledSet(bool on) {
  static bool claimed = false;
  if (!ledUsable()) { claimed = false; return; }
  if (!claimed) { pinMode(board->led, OUTPUT); claimed = true; }
  digitalWrite(board->led, on != board->ledActiveLow ? HIGH : LOW);
}

static void ledLoop() {
  uint32_t t = millis();
  bool on;
  if (recordActive()) on = (t % 2000) < 1800;                         // on, with a short blink
  else if (netStaConnected()) on = timelapseActive() ? (t % 3000) < 60 : false;
  else if (netApActive()) on = (t % 1000) < 500;                     // access point: slow blink
  else on = (t % 250) < 125;                                         // connecting: fast blink
  ledSet(on);
}

static void buttonLoop() {
  if (board->button < 0) return;
  static uint32_t downAt = 0;
  static bool down = false, longDone = false;
  bool pressed = digitalRead(board->button) == LOW;
  uint32_t now = millis();
  if (pressed && !down) {
    down = true;
    downAt = now;
    longDone = false;
  } else if (pressed && down && !longDone && now - downAt >= 3000) {
    longDone = true;
    bleOpenWindow(BLE_MANUAL_WINDOW_MS);
    deviceLog("Bluetooth WiFi setup open for %lu minutes (long press)", BLE_MANUAL_WINDOW_MS / 60000UL);
  } else if (!pressed && down) {
    down = false;
    if (!longDone && now - downAt >= 30 && now - downAt < 1000) {
      // A photo at the photo resolution, as cam capture save takes it.
      String path, err;
      FrameRef f = cameraCaptureStill(err);
      DeviceGuard g;
      if (f && photoSave(f, PB_DIR_PHOTOS, path, err)) deviceLog("photo saved: %s (%ux%u)", path.c_str(), f.width(), f.height());
      else deviceLog("photo not saved: %s", err.c_str());
    }
  }
}

void deviceLoop() {
  ledLoop();
  buttonLoop();
  if (rebootAt && (int32_t)(millis() - rebootAt) >= 0) {
    jobsStopStorage("rebooting");   // finish the AVI file so it plays
    if (settingsDirty()) settingsSave();
    Serial.println("[pixelbrat] rebooting");
    Serial.flush();
    ESP.restart();
  }
}

// ---------------- camera settings by name ----------------

bool deviceApplyCamera(const char* key, const char* value, String& err) {
  if (!strcasecmp(key, "resolution") || !strcasecmp(key, "framesize")) {
    const Resolution* r = resParse(value);
    if (!r) { err = String("unknown resolution \"") + value + "\": try cam resolution list"; return false; }
    return cameraSetFramesize(r->index, err);
  }
  if (!strcasecmp(key, "still_resolution")) {
    const Resolution* r = resParse(value);
    if (!r) { err = String("unknown resolution \"") + value + "\": try cam resolution list"; return false; }
    return cameraSetStillFramesize(r->index, err);
  }
  if (!strcasecmp(key, "fps")) {
    char* end;
    long v = strtol(value, &end, 10);
    if (!*value || *end || v < 0 || v > 60) { err = "fps must be 0 (as fast as possible) to 60"; return false; }
    cameraSetFpsTarget((int)v);
    return true;
  }
  const ControlDef* c = controlFind(key);
  if (!c) { err = String("unknown setting \"") + key + "\""; return false; }
  int v;
  if (!controlParse(*c, value, cameraPid(), v)) {
    int lo, hi;
    controlRange(*c, cameraPid(), lo, hi);
    if (c->kind == CK_BOOL) err = String(c->name) + " is on or off";
    else if (c->kind == CK_ENUM) {
      err = String(c->name) + " is one of:";
      for (int i = 0; i < c->optionCount; i++) err += String(" ") + c->options[i];
    } else err = String(c->name) + " must be " + lo + ".." + hi;
    return false;
  }
  return cameraSetControl(c->id, v, err);
}

// ---------------- JSON documents ----------------

static void resolutionJson(JsonWriter& w, int index) {
  const Resolution* r = resByIndex(index);
  if (!r) { w.null(); return; }
  w.beginObject().kv("index", (int)r->index).kv("name", r->name).kv("width", (int)r->w).kv("height", (int)r->h).endObject();
}

static const char* chipModel() {
  esp_chip_info_t c;
  esp_chip_info(&c);
  return c.model == CHIP_ESP32S3 ? "ESP32-S3" : "ESP32";
}

std::string deviceInfoJson() {
  JsonWriter w;
  char pid[8];
  snprintf(pid, sizeof pid, "0x%04x", cameraPid());
  w.beginObject()
      .kv("device", "pixelbrat")
      .kv("name", settings.name.c_str())
      .kv("id", id)
      .kv("firmware", PB_VERSION)
      .kv("built", __DATE__ " " __TIME__)
      .key("board").beginObject().kv("name", board->name).kv("label", board->label).endObject()
      .key("sensor").beginObject().kv("model", cameraSensorName()).kv("pid", cameraOk() ? pid : "unknown");
  w.key("max_resolution");
  resolutionJson(w, cameraMaxFramesize());
  w.endObject()
      .key("chip").beginObject()
      .kv("model", chipModel())
      .kv("cores", (int)ESP.getChipCores())
      .kv("revision", (int)ESP.getChipRevision())
      .kv("cpu_mhz", (int)ESP.getCpuFreqMHz())
      .kv("flash_bytes", (unsigned long)ESP.getFlashChipSize())
      .kv("psram_bytes", (unsigned long)ESP.getPsramSize())
      .kv("mac", WiFi.macAddress().c_str())
      .endObject()
      .kv("idf", esp_get_idf_version())
      .kv("hostname", (settings.name + ".local").c_str())
      .kv("uptime_s", deviceUptimeS())
      .endObject();
  return w.text();
}

std::string deviceCapabilitiesJson() {
  JsonWriter w;
  bool ok = cameraOk();
  w.beginObject().kv("device", "pixelbrat").kv("firmware", PB_VERSION).key("camera").beginObject();
  w.kv("detected", ok).kv("sensor", ok ? cameraSensorName() : "unknown");
  if (!ok) w.kv("error", cameraError());
  w.key("resolutions").beginArray();
  if (ok)
    for (size_t i = 0; i < RESOLUTION_COUNT; i++)
      if (cameraResolutionSupported(i)) w.beginArray().num(RESOLUTIONS[i].w).num(RESOLUTIONS[i].h).endArray();
  w.endArray();
  w.key("resolution_names").beginArray();
  if (ok)
    for (size_t i = 0; i < RESOLUTION_COUNT; i++)
      if (cameraResolutionSupported(i)) w.str(RESOLUTIONS[i].name);
  w.endArray();
  w.key("formats").beginArray();
  if (ok) w.str("jpeg");
  w.endArray()
      .kv("fps_target_supported", ok)
      .kv("fps_max", "unknown")   // depends on resolution, light and the network: measured, see /api/stats
      .key("controls").beginArray();
  for (int i = 0; i < C_COUNT; i++)
    if (cameraControlSupported((ControlId)i)) w.str(CONTROLS[i].name);
  w.endArray().endObject();

  w.key("storage").beginObject()
      .kv("supported", storageConfigured())
      .kv("present", storageMounted())
      .kv("mounted", storageMounted())
      .kv("interface", storageInterface())
      .kv("total_bytes", (unsigned long long)storageTotal())
      .kv("free_bytes", (unsigned long long)(storageTotal() - storageUsed()))
      .endObject();
  w.key("memory").beginObject()
      .kv("psram", devicePsram())
      .kv("psram_bytes", (unsigned long)ESP.getPsramSize())
      .endObject();
  w.key("transports").beginObject()
      .kv("serial", true).kv("ble", true).kv("wifi", true).kv("websocket", true).kv("sse", true)
      .endObject();
  bool sd = storageConfigured();
  w.key("features").beginObject()
      .kv("streaming", ok)
      .kv("capture", ok)
      .kv("recording", ok && sd)
      .kv("timelapse", ok && sd)
      .kv("motion_trigger", ok)
      .kv("motion_actions_on_device", ok && sd)
      .kv("browser_filters", true)
      .kv("password", true)
      .kv("mdns", true)
      .kv("ap_fallback", true)
      .endObject();
  w.key("board").beginObject().kv("name", board->name).kv("label", board->label);
  w.kv("led", board->led >= 0).kv("button", board->button >= 0).endObject();
  w.endObject();
  return w.text();
}

std::string deviceStatusJson() {
  JsonWriter w;
  CameraStats cs = cameraStats();
  const Resolution* r = resByIndex(cameraFramesize());
  const Resolution* sr = resByIndex(cameraStillFramesize());
  int64_t epoch = deviceEpoch();
  w.beginObject().kv("name", settings.name.c_str()).kv("uptime_s", deviceUptimeS());
  if (clockValid(epoch)) w.kv("time", (long long)epoch);
  else w.key("time").null();
  w.key("camera").beginObject()
      .kv("ok", cameraOk())
      .kv("sensor", cameraSensorName())
      .kv("resolution", r ? r->name : "unknown")
      .kv("width", r ? (int)r->w : 0)
      .kv("height", r ? (int)r->h : 0)
      .kv("still_resolution", sr ? sr->name : "unknown")
      .kv("still_width", sr ? (int)sr->w : 0)
      .kv("still_height", sr ? (int)sr->h : 0)
      .kv("fps_target", cameraFpsTarget())
      .kvReal("fps", cs.fps, 1)
      .kv("quality", cameraGetControl(C_QUALITY))
      .kv("seq", cs.lastSeq)
      .endObject();
  StreamStats ss = streamStats();
  w.key("stream").beginObject().kv("enabled", streamEnabled()).kv("clients", ss.clients).kvReal("fps", ss.fps, 1).endObject();
  RecordStatus rs = recordStatus();
  w.key("record").beginObject().kv("active", rs.active).kv("path", rs.path.c_str()).kvReal("seconds", rs.seconds, 0).endObject();
  TimelapseStatus ts = timelapseStatus();
  w.key("timelapse").beginObject().kv("active", ts.active).kv("shots", ts.shots).kv("next_in_ms", ts.nextInMs).endObject();
  MotionStatus ms = motionStatus();
  w.key("motion").beginObject().kv("enabled", ms.enabled).kvReal("score", ms.score, 3).kv("events", ms.events).endObject();
  w.key("storage").beginObject()
      .kv("mounted", storageMounted())
      .kv("total_bytes", (unsigned long long)storageTotal())
      .kv("free_bytes", (unsigned long long)(storageTotal() - storageUsed()))
      .endObject();
  w.key("wifi").beginObject()
      .kv("state", netStateText())
      .kv("ssid", settings.ssid.c_str())
      .kv("ip", netIp().c_str())
      .kv("rssi", netRssi())
      .kv("ap", netApActive())
      .kv("ap_ip", netApIp().c_str())
      .endObject();
  w.key("ble").beginObject().kv("on", bleOn()).kv("always", settings.bleAlways).kv("connected", bleConnected()).kv("setup_open", bleSetupOpen()).endObject();
  w.kv("auth", settings.authPass.length() > 0);
  w.endObject();
  return w.text();
}

std::string deviceStatsJson() {
  JsonWriter w;
  CameraStats cs = cameraStats();
  RecordStatus rs = recordStatus();
  MotionStatus ms = motionStatus();
  w.beginObject().kv("uptime_s", deviceUptimeS());
  w.key("camera").beginObject()
      .kv("frames", cs.frames)
      .kv("dropped", cs.dropped)
      .kv("errors", cs.errors)
      .kvReal("fps", cs.fps, 2)
      .kv("fps_target", cameraFpsTarget())
      .kvReal("avg_frame_bytes", cs.avgBytes, 0)
      .kvReal("bytes_per_s", cs.bytesPerSec, 0)
      .kv("last_seq", cs.lastSeq)
      .kv("pool_bytes", (unsigned long)cs.slotBytes)
      .kv("demand", cameraDemandCount())
      .endObject();
  w.key("stream");
  streamJson(w);
  w.key("record").beginObject()
      .kv("active", rs.active)
      .kv("frames", rs.frames)
      .kv("skipped", rs.skipped)
      .kv("bytes", (unsigned long long)rs.bytes)
      .endObject();
  w.key("motion").beginObject().kv("checked", ms.checked).kv("decode_ms", ms.decodeMs).endObject();
  w.key("memory").beginObject()
      .kv("heap_free", (unsigned long)ESP.getFreeHeap())
      .kv("heap_min", (unsigned long)ESP.getMinFreeHeap())
      .kv("heap_largest", (unsigned long)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL))
      .kv("psram_total", (unsigned long)ESP.getPsramSize())
      .kv("psram_free", (unsigned long)ESP.getFreePsram())
      .endObject();
  w.key("network").beginObject()
      .kv("rssi", netRssi())
      .kv("sse_clients", netEventClients())
      .kv("ws_clients", netWsClients())
      .kv("ap_clients", netApActive() ? (int)WiFi.softAPgetStationNum() : 0)
      .endObject();
  w.endObject();
  return w.text();
}

std::string deviceCameraJson() {
  JsonWriter w;
  uint16_t pid = cameraPid();
  w.beginObject().kv("ok", cameraOk()).kv("sensor", cameraSensorName());
  if (!cameraOk()) w.kv("error", cameraError());
  w.key("resolution");   // video: the stream and recording
  resolutionJson(w, cameraFramesize());
  w.key("still_resolution");   // photos: /capture, cam capture, Bluetooth, timelapse
  resolutionJson(w, cameraStillFramesize());
  w.kv("fps_target", cameraFpsTarget()).key("controls").beginArray();
  for (int i = 0; i < C_COUNT; i++) {
    if (!cameraControlSupported((ControlId)i)) continue;
    const ControlDef& c = CONTROLS[i];
    int lo, hi;
    controlRange(c, pid, lo, hi);
    w.beginObject()
        .kv("name", c.name)
        .kv("label", c.label)
        .kv("group", c.group)
        .kv("kind", c.kind == CK_RANGE ? "range" : c.kind == CK_BOOL ? "bool" : "enum")
        .kv("min", lo)
        .kv("max", hi)
        .kv("default", (int)c.def)
        .kv("value", cameraGetControl((ControlId)i))
        .kv("unit", c.unit)
        .kv("help", c.help);
    if (c.kind == CK_ENUM) {
      w.key("options").beginArray();
      for (int k = 0; k < c.optionCount; k++) w.str(c.options[k]);
      w.endArray();
    }
    w.endObject();
  }
  w.endArray().key("unsupported").beginArray();
  for (int i = 0; i < C_COUNT; i++)
    if (cameraOk() && !cameraControlSupported((ControlId)i)) w.str(CONTROLS[i].name);
  w.endArray().endObject();
  return w.text();
}

std::string deviceResolutionsJson() {
  JsonWriter w;
  w.beginObject().key("current");
  resolutionJson(w, cameraFramesize());
  w.key("still");
  resolutionJson(w, cameraStillFramesize());
  w.key("max");
  resolutionJson(w, cameraMaxFramesize());
  w.key("resolutions").beginArray();
  if (cameraOk())
    for (size_t i = 0; i < RESOLUTION_COUNT; i++)
      if (cameraResolutionSupported(i)) resolutionJson(w, i);
  w.endArray().endObject();
  return w.text();
}

std::string deviceFrameratesJson() {
  JsonWriter w;
  CameraStats cs = cameraStats();
  w.beginObject()
      .kv("target", cameraFpsTarget())
      .kvReal("measured", cs.fps, 2)
      .kv("min", 0)
      .kv("max", 60)
      .kv("max_achievable", "unknown")
      .kv("note", "the target is a cap; what you get depends on resolution, quality, light and the network")
      .key("presets").beginArray();
  for (int f : {0, 1, 2, 5, 10, 15, 20, 25, 30}) w.num(f);
  w.endArray().endObject();
  return w.text();
}

std::string deviceConfigJson() {
  JsonWriter w;
  w.beginObject()
      .kv("name", settings.name.c_str())
      .kv("hostname", (settings.name + ".local").c_str())
      .kv("board", board->name)
      .kv("board_default", PB_DEFAULT_BOARD)
      .kv("wifi_ssid", settings.ssid.c_str())
      .kv("ap_fallback", settings.apFallback)
      .kv("ap_ssid", netApSsid().c_str())
      .kv("auth", settings.authPass.length() > 0)
      .kv("cors", settings.cors)
      .kv("ntp", settings.ntp)
      .kv("stream_enabled", settings.streamOn)
      .kv("record_fps", (unsigned)settings.recFps)
      .key("timelapse").beginObject()
      .kv("interval_ms", settings.tlInterval)
      .kv("count", settings.tlCount)
      .kv("duration_s", settings.tlDuration)
      .endObject()
      .kv("boot_count", settings.bootCount)
      .kv("last_restart", pb::resetReasonText((int)esp_reset_reason()))
      .endObject();
  return w.text();
}

std::string deviceApiJson() {
  JsonWriter w;
  w.beginObject().kv("device", "pixelbrat").kv("firmware", PB_VERSION).kv("stream_port", PB_STREAM_PORT);
  w.key("routes").beginArray();
  for (size_t i = 0; i < ROUTE_COUNT; i++)
    w.beginObject()
        .kv("method", ROUTES[i].method)
        .kv("path", ROUTES[i].path)
        .kv("summary", ROUTES[i].summary)
        .kv("params", ROUTES[i].params)
        .endObject();
  w.endArray().endObject();
  return w.text();
}

static void linesJson(JsonWriter& w, const char* key, const char* text) {
  w.key(key).beginArray();
  const char* p = text;
  while (*p) {
    const char* nl = strchr(p, '\n');
    size_t n = nl ? (size_t)(nl - p) : strlen(p);
    w.str(std::string(p, n));
    if (!nl) break;
    p = nl + 1;
  }
  w.endArray();
}

std::string deviceHelpJson(const char* topic) {
  JsonWriter w;
  if (!topic || !*topic) {
    w.beginObject().key("commands").beginArray();
    for (size_t i = 0; i < HELP_COUNT; i++)
      if (helpIsCommand(HELP[i])) w.beginObject().kv("name", HELP[i].topic).kv("summary", HELP[i].summary).endObject();
    w.endArray().endObject();
    return w.text();
  }
  const HelpEntry* e = helpFind(topic);
  if (!e) {
    w.beginObject().kv("ok", false).kv("error", std::string("no help for \"") + topic + "\": GET /api/help lists commands").endObject();
    return w.text();
  }
  w.beginObject().kv("topic", e->topic).kv("summary", e->summary);
  linesJson(w, "usage", e->usage);
  linesJson(w, "details", e->details);
  linesJson(w, "example", e->example);
  w.key("subtopics").beginArray();
  size_t n = strlen(e->topic);
  for (size_t i = 0; i < HELP_COUNT; i++)
    if (!strncmp(HELP[i].topic, e->topic, n) && HELP[i].topic[n] == ' ') w.str(HELP[i].topic);
  w.endArray().endObject();
  return w.text();
}
