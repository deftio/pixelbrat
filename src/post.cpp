#include "post.h"

#include <HTTPClient.h>
#include <WiFi.h>
#include <esp_heap_caps.h>
#include <esp_timer.h>

#include "camera.h"
#include "config.h"
#include "core/paths.h"
#include "core/timelapse.h"
#include "core/url.h"
#include "device.h"
#include "jobs.h"
#include "settings.h"
#include "storage.h"

using namespace pb;

static portMUX_TYPE postMux = portMUX_INITIALIZER_UNLOCKED;
static bool busy = false;
static char jobUrl[URL_MAX_LEN + 1];
static char jobPath[PATH_MAX_LEN + 1];
static String last;

// `last` is a String (it allocates), so a mutex guards it, not the spinlock.
static SemaphoreHandle_t lastLock() {
  static SemaphoreHandle_t m = xSemaphoreCreateMutex();
  return m;
}

static void finish(const String& result) {
  deviceLog("%s", result.c_str());
  xSemaphoreTake(lastLock(), portMAX_DELAY);
  last = result;
  xSemaphoreGive(lastLock());
  portENTER_CRITICAL(&postMux);
  busy = false;
  portEXIT_CRITICAL(&postMux);
}

static void addSource(HTTPClient& http, const char* name) {
  http.addHeader("X-Pixelbrat-Camera", settings.name);
  http.addHeader("X-Pixelbrat-Id", deviceId());
  http.addHeader("X-Pixelbrat-Version", PB_VERSION);
  http.addHeader("X-File-Name", name);
}

static void postTask(void*) {
  char where[URL_MAX_LEN + 8];
  urlForLog(jobUrl, where, sizeof where);
  String what, err;
  size_t bytes = 0;
  int code = 0;
  WiFiClient client;
  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(15000);
  http.setReuse(false);
  if (!http.begin(client, jobUrl)) {
    err = "cannot use that address";
  } else if (jobPath[0]) {
    what = jobPath;
    File f = storageFs().open(jobPath, FILE_READ);
    if (!f || f.isDirectory()) {
      err = "cannot open the file";
    } else {
      bytes = f.size();
      addSource(http, pathBase(jobPath));
      http.addHeader("X-File-Path", jobPath);
      http.addHeader("Content-Type", mimeFor(jobPath));
      code = http.sendRequest("POST", &f, bytes);
    }
    if (f) f.close();
  } else {
    String cerr;
    FrameRef fr = cameraCaptureStill(cerr);
    if (!fr) {
      err = cerr.length() ? cerr : String("no frame from the camera");
    } else {
      // A copy, so the camera has its frame slot back while the upload runs.
      bytes = fr.len();
      uint8_t* buf = (uint8_t*)heap_caps_malloc(bytes, psramFound() ? MALLOC_CAP_SPIRAM : MALLOC_CAP_8BIT);
      int64_t nowMs = deviceEpochMs();
      String epoch = nowMs >= kClockValidMs ? String((double)(nowMs - (esp_timer_get_time() - fr.tsUs()) / 1000), 0) : "";
      String size = String(fr.width()) + "x" + fr.height();
      if (buf) memcpy(buf, fr.data(), bytes);
      fr = FrameRef();
      if (!buf) {
        err = "out of memory";
      } else {
        char stamp[32];
        stampName(stamp, sizeof stamp, deviceEpoch(), settings.bootCount, deviceUptimeS());
        String name = String(stamp) + ".jpg";
        what = "a photo (" + size + ")";
        addSource(http, name.c_str());
        if (epoch.length()) http.addHeader("X-Epoch-Ms", epoch);
        http.addHeader("X-Frame-Size", size);
        http.addHeader("Content-Type", "image/jpeg");
        code = http.POST(buf, bytes);
        heap_caps_free(buf);
      }
    }
  }
  if (!err.length() && code <= 0) err = HTTPClient::errorToString(code);
  else if (!err.length() && (code < 200 || code > 299)) err = String("the server answered ") + code;
  http.end();
  if (err.length()) finish(String("post to ") + where + " failed: " + err);
  else finish(String("posted ") + what + ", " + bytes + " bytes, to " + where + ": " + code);
  vTaskDelete(nullptr);
}

bool postStart(const char* url, const char* path, String& err) {
  const char* why;
  if (!postUrlCheck(url, why)) { err = why; return false; }
  char p[PATH_MAX_LEN + 1] = "";
  if (path && *path) {
    if (!pathSanitize(path, p, sizeof p)) { err = "bad path"; return false; }
    if (!storageMounted()) { err = "no SD card mounted"; return false; }
    bool isDir;
    uint64_t size;
    if (!storageStat(p, isDir, size)) { err = String(p) + ": not found"; return false; }
    if (isDir) { err = String(p) + " is a folder"; return false; }
    if (jobsUsesPath(p)) { err = "being written now (recording or timelapse)"; return false; }
  }
  if (!WiFi.isConnected() && !(WiFi.getMode() & WIFI_MODE_AP)) { err = "no network"; return false; }
  portENTER_CRITICAL(&postMux);
  bool was = busy;
  busy = true;
  portEXIT_CRITICAL(&postMux);
  if (was) { err = "a post is still running"; return false; }
  strlcpy(jobUrl, url, sizeof jobUrl);
  strlcpy(jobPath, p, sizeof jobPath);
  if (xTaskCreatePinnedToCore(postTask, "post", 8192, nullptr, 1, nullptr, 0) != pdPASS) {
    portENTER_CRITICAL(&postMux);
    busy = false;
    portEXIT_CRITICAL(&postMux);
    err = "out of memory";
    return false;
  }
  return true;
}

bool postBusy() { return busy; }

String postLast() {
  xSemaphoreTake(lastLock(), portMAX_DELAY);
  String s = last;
  xSemaphoreGive(lastLock());
  return s;
}
