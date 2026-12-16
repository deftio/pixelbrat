#include "jobs.h"

#include <esp_heap_caps.h>
#include <esp_jpg_decode.h>
#include <esp_timer.h>

#include "config.h"
#include "core/avi.h"
#include "core/motion.h"
#include "core/resolutions.h"
#include "core/paths.h"
#include "device.h"
#include "settings.h"
#include "storage.h"

using namespace pb;

// A file name from the clock (UTC) or, before the clock is set, the boot count and uptime;
// with a suffix if that name is taken (several photos in one second).
static String uniqueName(const char* dir, const char* ext) {
  char stamp[32];
  stampName(stamp, sizeof stamp, deviceEpoch(), settings.bootCount, deviceUptimeS());
  String base = String(dir) + "/" + stamp;
  String p = base + ext;
  for (int i = 2; i < 100 && storageFs().exists(p); i++) p = base + "-" + i + ext;
  return p;
}

static bool under(const String& path, const char* p) {
  size_t n = strlen(p);
  if (!path.length() || path.length() < n || strncmp(path.c_str(), p, n) != 0) return false;
  return path.length() == n || path[n] == '/' || (n == 1 && p[0] == '/');
}

bool photoSave(const FrameRef& f, const char* dir, String& pathOut, String& err) {
  if (!f) { err = "no frame"; return false; }
  if (!storageEnsureMounted()) { err = "no SD card mounted"; return false; }
  storageMkdirs(dir);
  pathOut = uniqueName(dir, ".jpg");
  return storageSave(pathOut.c_str(), f.data(), f.len(), err);
}

bool photoSaveAs(const FrameRef& f, const char* name, bool numbered, String& pathOut, String& err) {
  if (!f) { err = "no frame"; return false; }
  char p[PATH_MAX_LEN + 1];
  if (!snapPath(name, PB_DIR_PHOTOS, p, sizeof p)) {
    err = "not a file name for a photo (letters, digits, - _ . and /; .jpg or no extension)";
    return false;
  }
  if (!storageEnsureMounted()) { err = "no SD card mounted"; return false; }
  bool isDir;
  uint64_t size;
  if (storageStat(p, isDir, size)) {
    if (isDir) { err = String(p) + " is a folder"; return false; }
    if (numbered) {
      char q[PATH_MAX_LEN + 1];
      unsigned i = 1;
      for (; i < 10000; i++)
        if (!pathNumbered(p, i, q, sizeof q) || !storageStat(q, isDir, size)) break;
      if (i == 10000 || !pathNumbered(p, i, q, sizeof q)) { err = "no free numbered name"; return false; }
      strcpy(p, q);
    }
  }
  if (jobsUsesPath(p)) { err = "in use by a recording or timelapse"; return false; }
  pathOut = p;
  return storageSave(p, f.data(), f.len(), err);
}

// =====================================================================================
// Recording: MJPEG in AVI. A 224-byte header (rewritten at the end), one '00dc' chunk
// per JPEG, and an idx1 index kept in PSRAM until the file is closed.
// =====================================================================================

static SemaphoreHandle_t recLock;
struct RecLock {
  RecLock() { xSemaphoreTakeRecursive(recLock, portMAX_DELAY); }
  ~RecLock() { xSemaphoreGiveRecursive(recLock); }
};

static struct {
  bool active = false;
  File file;
  AviTracker avi;
  uint32_t* index = nullptr;    // offset, length pairs
  uint32_t indexCap = 0;        // entries
  uint32_t startMs = 0;
  uint32_t limitS = 0;
  uint8_t fps = 0;
  uint32_t lastSeq = 0;
  int64_t lastTakenUs = 0;
  uint64_t bytes = 0;           // this session, all files
  uint32_t frames = 0;          // this session
  uint32_t skipped = 0;
  uint32_t files = 0;
  double secondsDone = 0;       // closed files of this session
  String dir, path, error;
} rec;

static bool openAvi(String& err) {
  storageMkdirs(rec.dir.c_str());
  rec.path = uniqueName(rec.dir.c_str(), ".avi");
  rec.file = storageFs().open(rec.path, FILE_WRITE);
  if (!rec.file) { err = "cannot create " + rec.path; return false; }
  uint8_t hdr[AVI_HEADER_SIZE] = {0};
  AviInfo info;
  aviHeader(hdr, info);
  if (rec.file.write(hdr, sizeof hdr) != sizeof hdr) {
    rec.file.close();
    err = "write failed";
    return false;
  }
  rec.avi = AviTracker();
  rec.files++;
  return true;
}

// Writes the index and the final header and closes the file.
static bool closeAvi() {
  if (!rec.file) return false;
  bool ok = true;
  uint32_t n = rec.avi.frames();
  uint8_t buf[512];
  aviIndexHeader(buf, n);
  ok &= rec.file.write(buf, 8) == 8;
  for (uint32_t i = 0; i < n && ok;) {
    size_t k = 0;
    for (; k < sizeof buf / 16 && i < n; k++, i++) aviIndexEntry(buf + 16 * k, rec.index[2 * i], rec.index[2 * i + 1]);
    ok &= rec.file.write(buf, 16 * k) == 16 * k;
  }
  AviInfo info = rec.avi.info(ok);
  uint8_t hdr[AVI_HEADER_SIZE];
  aviHeader(hdr, info);
  ok &= rec.file.seek(0);
  ok &= rec.file.write(hdr, sizeof hdr) == sizeof hdr;
  rec.file.close();
  rec.secondsDone += rec.avi.seconds();
  storageRefreshSoon();
  return ok;
}

static void publishRecord() {
  JsonWriter w;
  recordJson(w);
  devicePublish("record", w.text());
}

bool recordStart(uint32_t seconds, uint8_t fps, const char* dir, String& err) {
  RecLock l;
  if (rec.active) { err = "already recording " + rec.path; return false; }
  if (!cameraOk()) { err = "camera not available"; return false; }
  if (!storageEnsureMounted()) { err = "no SD card mounted (record in the browser instead)"; return false; }
  if (!rec.index) {
    rec.indexCap = psramFound() ? 100000 : 8000;
    uint32_t caps = psramFound() ? MALLOC_CAP_SPIRAM : MALLOC_CAP_8BIT;
    rec.index = (uint32_t*)heap_caps_malloc(rec.indexCap * 8, caps);
    if (!rec.index) { err = "out of memory for the index"; return false; }
  }
  rec.dir = dir;
  rec.limitS = seconds;
  rec.fps = fps;
  rec.bytes = 0;
  rec.frames = 0;
  rec.skipped = 0;
  rec.files = 0;
  rec.secondsDone = 0;
  rec.error = "";
  if (!openAvi(err)) { storageWriteFailed("record"); return false; }
  rec.lastSeq = cameraLatest().seq();
  rec.lastTakenUs = 0;
  rec.startMs = millis();
  rec.active = true;
  cameraDemand(+1);
  deviceLog("recording to %s", rec.path.c_str());
  publishRecord();
  return true;
}

static void stopLocked(const char* reason, bool failed) {
  if (!rec.active) return;
  rec.active = false;
  cameraDemand(-1);
  bool ok = closeAvi();
  if (failed) rec.error = reason;
  else if (!ok) rec.error = "the file could not be finished (card removed?)";
  deviceLog("recording stopped (%s): %s, %lu frames", reason, rec.path.c_str(), (unsigned long)rec.frames);
  publishRecord();
}

void recordStop(const char* reason) {
  RecLock l;
  stopLocked(reason ? reason : "stopped", false);
}

bool recordActive() { return rec.active; }

// One frame into the file; rolls over to a new file before 1 GB or a full index.
static void recordFrame(const FrameRef& f) {
  RecLock l;
  if (!rec.active) return;
  uint32_t len = f.len();
  if (rec.avi.full(len) || rec.avi.frames() >= rec.indexCap) {
    closeAvi();
    String err;
    if (!openAvi(err)) { stopLocked("could not start the next file", true); storageWriteFailed("record"); return; }
    deviceLog("recording continues in %s", rec.path.c_str());
  }
  uint8_t h[8];
  aviChunkHeader(h, len);
  static const uint8_t pad = 0;
  bool ok = rec.file.write(h, 8) == 8 && rec.file.write(f.data(), len) == len && (!(len & 1) || rec.file.write(&pad, 1) == 1);
  if (!ok) {
    stopLocked("write failed (card full or removed?)", true);
    storageWriteFailed("record");
    return;
  }
  uint32_t i = rec.avi.frames();
  rec.index[2 * i] = rec.avi.add(len, f.tsUs());
  rec.index[2 * i + 1] = len;
  rec.frames++;
  rec.bytes += aviChunkSize(len);
}

RecordStatus recordStatus() {
  RecLock l;
  RecordStatus s;
  s.active = rec.active;
  s.path = rec.path;
  s.frames = rec.frames;
  s.bytes = rec.bytes;
  s.seconds = rec.active ? (millis() - rec.startMs) / 1000.0 : rec.secondsDone;
  s.limitS = rec.limitS;
  s.fps = rec.fps;
  s.skipped = rec.skipped;
  s.files = rec.files;
  s.error = rec.error;
  return s;
}

void recordJson(JsonWriter& w) {
  RecordStatus s = recordStatus();
  w.beginObject()
      .kv("active", s.active)
      .kv("path", s.path.c_str())
      .kv("frames", s.frames)
      .kv("bytes", (unsigned long long)s.bytes)
      .kvReal("seconds", s.seconds, 1)
      .kv("limit_s", s.limitS)
      .kv("fps", (unsigned)s.fps)
      .kv("skipped", s.skipped)
      .kv("files", s.files)
      .kv("format", "avi-mjpeg")
      .kv("storage", storageMounted());
  if (s.error.length()) w.kv("error", s.error.c_str());
  w.endObject();
}

static void recordTask(void*) {
  uint32_t lastPublish = 0;
  for (;;) {
    if (!rec.active) { vTaskDelay(pdMS_TO_TICKS(50)); continue; }
    FrameRef f = cameraWaitNewer(rec.lastSeq, 250);
    if (f) {
      if (rec.lastSeq && f.seq() > rec.lastSeq + 1) rec.skipped += f.seq() - rec.lastSeq - 1;
      rec.lastSeq = f.seq();
      int64_t gap = rec.fps ? 1000000LL / rec.fps : 0;
      if (gap && rec.lastTakenUs && f.tsUs() - rec.lastTakenUs < gap - gap / 8) {
        rec.skipped++;
      } else {
        rec.lastTakenUs = f.tsUs();
        recordFrame(f);
      }
    }
    if (rec.active && rec.limitS && millis() - rec.startMs >= rec.limitS * 1000UL) recordStop("time limit reached");
    if (rec.active && millis() - lastPublish > 1000) {
      lastPublish = millis();
      publishRecord();
    }
  }
}

// =====================================================================================
// Timelapse
// =====================================================================================

static SemaphoreHandle_t tlLock;
struct TlLock {
  TlLock() { xSemaphoreTakeRecursive(tlLock, portMAX_DELAY); }
  ~TlLock() { xSemaphoreGiveRecursive(tlLock); }
};
static TimelapseClock tl;
static String tlDir, tlError;
static uint32_t tlLastSeq = 0;
static int64_t tlFirstAtMs = 0;   // epoch ms of a scheduled or aligned first shot; 0 when it started at once

static void publishTimelapse() {
  JsonWriter w;
  timelapseJson(w);
  devicePublish("timelapse", w.text());
}

bool timelapseStart(const TimelapsePlan& plan, String& err) {
  TlLock l;
  if (tl.running()) { err = "a timelapse is already running in " + tlDir; return false; }
  if (!cameraOk()) { err = "camera not available"; return false; }
  if (!storageEnsureMounted()) { err = "no SD card mounted (run a timelapse in the browser instead)"; return false; }
  TimelapsePlan p = plan;
  timelapseValid(p);
  uint32_t delay = 0;
  const char* why = nullptr;
  int64_t nowEpochMs = deviceEpochMs();
  if (!timelapseFirstDelay(p, nowEpochMs, delay, why)) { err = why; return false; }
  char stamp[32];
  stampName(stamp, sizeof stamp, deviceEpoch(), settings.bootCount, deviceUptimeS());
  tlDir = String(PB_DIR_TIMELAPSE "/") + stamp;
  if (!storageMkdirs(tlDir.c_str())) { err = "cannot create " + tlDir; return false; }
  tlError = "";
  tlLastSeq = 0;
  tl.start(millis(), p, delay);
  tlFirstAtMs = (p.atMs || p.align) ? nowEpochMs + delay : 0;
  if (tlFirstAtMs)
    deviceLog("timelapse to %s every %lu ms, first photo in %lu ms", tlDir.c_str(), (unsigned long)p.intervalMs, (unsigned long)delay);
  else
    deviceLog("timelapse to %s every %lu ms", tlDir.c_str(), (unsigned long)p.intervalMs);
  publishTimelapse();
  return true;
}

void timelapseStop(const char* reason) {
  TlLock l;
  if (!tl.running()) return;
  tl.stop();
  deviceLog("timelapse stopped (%s): %lu photos in %s", reason, (unsigned long)tl.shots(), tlDir.c_str());
  publishTimelapse();
}

bool timelapseActive() { return tl.running(); }

TimelapseStatus timelapseStatus() {
  TlLock l;
  TimelapseStatus s;
  uint32_t now = millis();
  s.active = tl.running();
  s.dir = tlDir;
  s.shots = tl.shots();
  s.skipped = tl.skipped();
  s.nextInMs = tl.running() ? tl.nextInMs(now) : 0;
  s.elapsedS = tl.elapsedMs(now) / 1000;
  s.plan = tl.plan();
  s.error = tlError;
  s.firstAtMs = tlFirstAtMs;
  return s;
}

void timelapseJson(JsonWriter& w) {
  TimelapseStatus s = timelapseStatus();
  w.beginObject()
      .kv("active", s.active)
      .kv("dir", s.dir.c_str())
      .kv("shots", s.shots)
      .kv("skipped", s.skipped)
      .kv("next_in_ms", s.nextInMs)
      .kv("elapsed_s", s.elapsedS)
      .kv("interval_ms", s.plan.intervalMs)
      .kv("count", s.plan.count)
      .kv("duration_s", s.plan.durationS)
      .kv("align", s.plan.align)
      .kv("first_at_ms", (long long)s.firstAtMs)
      .kv("storage", storageMounted());
  if (s.error.length()) w.kv("error", s.error.c_str());
  w.endObject();
}

static void timelapseTask(void*) {
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(20));
    if (!tl.running()) continue;
    TlLock l;
    uint32_t now = millis();
    if (tl.finished(now)) {
      deviceLog("timelapse done: %lu photos in %s", (unsigned long)tl.shots(), tlDir.c_str());
      publishTimelapse();
      continue;
    }
    if (!tl.due(now)) continue;
    String cerr;
    FrameRef f = cameraCaptureStill(cerr);   // at the photo size (the video size while recording)
    if (!f) continue;   // try again on the next pass
    char name[24];
    snprintf(name, sizeof name, "/frame_%05lu.jpg", (unsigned long)tl.shots() + 1);
    String err;
    if (!storageSave((tlDir + name).c_str(), f.data(), f.len(), err)) {
      tlError = err;
      timelapseStop(err.c_str());
      continue;
    }
    tlLastSeq = f.seq();
    tl.taken(millis());
    publishTimelapse();
    if (tl.finished(millis())) {
      deviceLog("timelapse done: %lu photos in %s", (unsigned long)tl.shots(), tlDir.c_str());
      publishTimelapse();
    }
  }
}

// =====================================================================================
// Motion: decode a checked frame at 1/2..1/8 scale to luminance, compare with the
// background (src/core/motion.cpp), and act on a trigger.
// =====================================================================================

static MotionDetector detector;
static portMUX_TYPE motionMux = portMUX_INITIALIZER_UNLOCKED;
static MotionStatus mstat;
static uint8_t* luma = nullptr;
static const int LUMA_W = 320, LUMA_H = 240;
static volatile bool motionDirty = true;

void motionApply() { motionDirty = true; }

struct Decode {
  const uint8_t* jpg;
  size_t len;
  int w, h;
};

static size_t jpgRead(void* arg, size_t index, uint8_t* buf, size_t len) {
  Decode* d = (Decode*)arg;
  if (index >= d->len) return 0;
  if (index + len > d->len) len = d->len - index;
  if (buf) memcpy(buf, d->jpg + index, len);
  return len;
}

static bool jpgWrite(void* arg, uint16_t x, uint16_t y, uint16_t w, uint16_t h, uint8_t* data) {
  Decode* d = (Decode*)arg;
  if (!data) {
    if (x == 0 && y == 0) {   // start: w, h are the output size
      d->w = w > LUMA_W ? LUMA_W : w;
      d->h = h > LUMA_H ? LUMA_H : h;
    }
    return true;
  }
  for (int j = 0; j < h; j++) {
    int yy = y + j;
    if (yy >= d->h) break;
    const uint8_t* p = data + (size_t)j * w * 3;
    uint8_t* o = luma + (size_t)yy * d->w;
    for (int i = 0; i < w; i++, p += 3) {
      int xx = x + i;
      if (xx < d->w) o[xx] = (uint8_t)((p[0] * 77 + p[1] * 150 + p[2] * 29) >> 8);
    }
  }
  return true;
}

static jpg_scale_t scaleFor(int w, int h) {
  if (w / 8 >= 64 && h / 8 >= 48) return JPG_SCALE_8X;
  if (w / 4 >= 64 && h / 4 >= 48) return JPG_SCALE_4X;
  if (w / 2 >= 64 && h / 2 >= 48) return JPG_SCALE_2X;
  return JPG_SCALE_NONE;
}

static void configureDetector() {
  MotionConfig c;
  c.threshold = settings.mThreshold;
  c.area = settings.mArea / 100.0f;
  c.cooldownMs = settings.mCooldownS * 1000UL;
  c.roiX = settings.roi[0];
  c.roiY = settings.roi[1];
  c.roiW = settings.roi[2];
  c.roiH = settings.roi[3];
  motionClamp(c);
  detector.configure(c);
  int floor = settings.motionOn ? (int)((1000 + settings.mIntervalMs - 1) / settings.mIntervalMs) : 0;
  cameraSetFloorFps(floor > 10 ? 10 : floor);
}

static void motionAct(const FrameRef& f, const MotionResult& r) {
  String file, err;
  const char* action = settings.mAction == MA_PHOTO ? "photo" : settings.mAction == MA_CLIP ? "clip" : "event";
  if (settings.mAction == MA_PHOTO) {
    if (!photoSave(f, PB_DIR_MOTION, file, err)) file = "";
  } else if (settings.mAction == MA_CLIP) {
    if (!recordActive()) {
      if (recordStart(settings.mClipS, 0, PB_DIR_MOTION, err)) file = recordStatus().path;
    } else {
      err = "already recording";
    }
  }
  portENTER_CRITICAL(&motionMux);
  mstat.lastFile = file;
  portEXIT_CRITICAL(&motionMux);
  JsonWriter w;
  w.beginObject()
      .kv("triggered", true)
      .kvReal("score", r.score, 3)
      .kv("action", action)
      .kv("file", file.c_str())
      .kv("seq", f.seq())
      .kv("events", detector.events());
  if (err.length()) w.kv("error", err.c_str());
  w.endObject();
  devicePublish("motion", w.text());
  deviceLog("motion (%.1f%% changed)%s%s", r.score * 100, file.length() ? ": " : "", file.c_str());
}

static void motionTask(void*) {
  uint32_t lastSeq = 0, lastCheck = 0;
  bool wasOn = false;
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(10));
    if (motionDirty) {
      motionDirty = false;
      configureDetector();
      if (settings.motionOn != wasOn) detector.reset();
      wasOn = settings.motionOn;
    }
    if (!settings.motionOn || !cameraOk()) continue;
    if (millis() - lastCheck < settings.mIntervalMs) continue;
    FrameRef f = cameraWaitNewer(lastSeq, 1000);
    if (!f) continue;
    lastSeq = f.seq();
    // A photo at another size passes through the frames now and then: compare video frames only.
    const Resolution* vr = resByIndex(cameraFramesize());
    if (vr && (f.width() != vr->w || f.height() != vr->h)) continue;
    lastCheck = millis();
    Decode d{f.data(), f.len(), 0, 0};
    int64_t t0 = esp_timer_get_time();
    if (esp_jpg_decode(f.len(), scaleFor(f.width(), f.height()), jpgRead, jpgWrite, &d) != ESP_OK || !d.w) continue;
    MotionResult r = detector.feed(luma, d.w, d.h, millis());
    uint32_t dt = (uint32_t)((esp_timer_get_time() - t0) / 1000);
    portENTER_CRITICAL(&motionMux);
    mstat.score = r.score;
    mstat.active = r.active;
    mstat.events = detector.events();
    mstat.checked++;
    mstat.decodeMs = dt;
    portEXIT_CRITICAL(&motionMux);
    if (r.triggered) motionAct(f, r);
    else {
      JsonWriter w;
      w.beginObject().kv("triggered", false).kvReal("score", r.score, 3).kv("active", r.active).endObject();
      devicePublish("motion", w.text());
    }
  }
}

MotionStatus motionStatus() {
  portENTER_CRITICAL(&motionMux);
  MotionStatus s = mstat;
  portEXIT_CRITICAL(&motionMux);
  s.enabled = settings.motionOn;
  s.lastEventAgoS = detector.events() ? (millis() - detector.lastEventMs()) / 1000 : 0;
  return s;
}

void motionJson(JsonWriter& w) {
  MotionStatus s = motionStatus();
  static const char* actions[] = {"event", "photo", "clip"};
  w.beginObject()
      .kv("enabled", s.enabled)
      .kv("threshold", (unsigned)settings.mThreshold)
      .kvReal("area", settings.mArea, 2)
      .kv("cooldown_s", (unsigned)settings.mCooldownS)
      .kv("interval_ms", (unsigned)settings.mIntervalMs)
      .kv("action", actions[settings.mAction % 3])
      .kv("clip_s", (unsigned)settings.mClipS)
      .key("roi").beginArray();
  for (float v : settings.roi) w.real(v, 3);
  w.endArray()
      .kvReal("score", s.score, 3)
      .kv("active", s.active)
      .kv("events", s.events)
      .kv("last_event_ago_s", s.lastEventAgoS)
      .kv("checked", s.checked)
      .kv("decode_ms", s.decodeMs)
      .kv("last_file", s.lastFile.c_str())
      .kv("storage", storageMounted())
      .endObject();
}

// =====================================================================================

void jobsStopStorage(const char* reason) {
  recordStop(reason);
  timelapseStop(reason);
}

bool jobsUsesPath(const char* p) {
  if (rec.active && under(rec.path, p)) return true;
  if (tl.running() && under(tlDir, p)) return true;
  return false;
}

void jobsBegin() {
  recLock = xSemaphoreCreateRecursiveMutex();
  tlLock = xSemaphoreCreateRecursiveMutex();
  luma = (uint8_t*)heap_caps_malloc(LUMA_W * LUMA_H, psramFound() ? MALLOC_CAP_SPIRAM : MALLOC_CAP_8BIT);
  // Recording beside the camera on core 1; timelapse and motion on core 0 with the network.
  xTaskCreatePinnedToCore(recordTask, "rec", 6144, nullptr, 4, nullptr, 1);
  xTaskCreatePinnedToCore(timelapseTask, "tl", 4096, nullptr, 2, nullptr, 0);
  if (luma) xTaskCreatePinnedToCore(motionTask, "motion", 6144, nullptr, 1, nullptr, 0);
}
