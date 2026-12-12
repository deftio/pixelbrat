#include "camera.h"

#include <esp_camera.h>
#include <esp_heap_caps.h>
#include <esp_timer.h>

#include "config.h"
#include "core/resolutions.h"
#include "core/stats.h"
#include "jobs.h"
#include "settings.h"

using namespace pb;

// The resolution table in src/core mirrors framesize_t: check the indexes the code relies on.
static_assert(FRAMESIZE_QQVGA == 1 && FRAMESIZE_QVGA == 5 && FRAMESIZE_VGA == 8 && FRAMESIZE_UXGA == 13 &&
                  FRAMESIZE_QSXGA == 21 && FRAMESIZE_INVALID == 22,
              "src/core/resolutions.cpp must follow esp32-camera's framesize_t");

struct FrameSlot {
  uint8_t* data = nullptr;
  size_t len = 0, cap = 0;
  uint32_t seq = 0;
  int64_t tsUs = 0;
  uint16_t w = 0, h = 0;
  int refs = 0;
};

static FrameSlot slots[PB_FRAME_SLOTS];
static FrameSlot* latest = nullptr;     // holds one reference while it is the latest
static portMUX_TYPE frameMux = portMUX_INITIALIZER_UNLOCKED;
static volatile int demand = 0;
static volatile int floorFps = 0;   // motion detection's minimum rate
static volatile uint32_t pokeUntil = 0;   // recent /capture requests count as demand
static volatile uint32_t seqCounter = 0;

static bool ok = false;
static String initError;
static sensor_t* sensor = nullptr;
static const char* sensorName = "none";
static int maxFramesize = -1;
static bool jpegOk = false;
static bool supported[C_COUNT];

static CameraStats stats;
static RateMeter meter;
static SemaphoreHandle_t statsLock;

// ---------------- FrameRef ----------------

FrameRef::FrameRef(const FrameRef& o) : s_(o.s_) {
  if (s_) { portENTER_CRITICAL(&frameMux); s_->refs++; portEXIT_CRITICAL(&frameMux); }
}
FrameRef& FrameRef::operator=(const FrameRef& o) {
  if (this != &o) {
    FrameSlot* n = o.s_;
    if (n) { portENTER_CRITICAL(&frameMux); n->refs++; portEXIT_CRITICAL(&frameMux); }
    reset();
    s_ = n;
  }
  return *this;
}
FrameRef& FrameRef::operator=(FrameRef&& o) noexcept {
  if (this != &o) { reset(); s_ = o.s_; o.s_ = nullptr; }
  return *this;
}
void FrameRef::reset() {
  if (!s_) return;
  portENTER_CRITICAL(&frameMux);
  s_->refs--;
  portEXIT_CRITICAL(&frameMux);
  s_ = nullptr;
}
const uint8_t* FrameRef::data() const { return s_ ? s_->data : nullptr; }
size_t FrameRef::len() const { return s_ ? s_->len : 0; }
uint32_t FrameRef::seq() const { return s_ ? s_->seq : 0; }
int64_t FrameRef::tsUs() const { return s_ ? s_->tsUs : 0; }
uint16_t FrameRef::width() const { return s_ ? s_->w : 0; }
uint16_t FrameRef::height() const { return s_ ? s_->h : 0; }

FrameRef cameraLatest() {
  portENTER_CRITICAL(&frameMux);
  FrameSlot* s = latest;
  if (s) s->refs++;
  portEXIT_CRITICAL(&frameMux);
  return FrameRef(s);
}

FrameRef cameraWaitNewer(uint32_t afterSeq, uint32_t timeoutMs) {
  uint32_t t0 = millis();
  for (;;) {
    FrameRef f = cameraLatest();
    if (f && f.seq() > afterSeq) return f;
    if (millis() - t0 >= timeoutMs) return FrameRef();
    vTaskDelay(pdMS_TO_TICKS(5));
  }
}

void cameraDemand(int delta) {
  portENTER_CRITICAL(&frameMux);
  demand += delta;
  if (demand < 0) demand = 0;
  portEXIT_CRITICAL(&frameMux);
}
int cameraDemandCount() { return demand; }
void cameraPoke(uint32_t ms) {
  uint32_t until = millis() + ms;
  if ((int32_t)(until - pokeUntil) > 0) pokeUntil = until;
}
void cameraSetFloorFps(int fps) { floorFps = fps < 0 ? 0 : fps; }

// A slot nobody holds (refs == 0); never the latest, which holds its own reference.
static FrameSlot* freeSlot() {
  FrameSlot* pick = nullptr;
  portENTER_CRITICAL(&frameMux);
  for (auto& s : slots)
    if (s.refs == 0 && (!pick || s.seq < pick->seq)) pick = &s;
  if (pick) pick->refs = 1;   // reserved for the writer
  portEXIT_CRITICAL(&frameMux);
  return pick;
}

static void publish(FrameSlot* s) {
  portENTER_CRITICAL(&frameMux);
  FrameSlot* old = latest;
  latest = s;                 // the writer's reservation becomes the "latest" reference
  if (old) old->refs--;
  portEXIT_CRITICAL(&frameMux);
}

static bool ensureCap(FrameSlot* s, size_t need) {
  if (s->cap >= need) return true;
  size_t cap = need + need / 4;   // room to grow a little before the next realloc
  uint32_t caps = psramFound() ? (MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT) : MALLOC_CAP_8BIT;
  void* p = heap_caps_realloc(s->data, cap, caps);
  if (!p) return false;
  s->data = (uint8_t*)p;
  s->cap = cap;
  return true;
}

// ---------------- acquisition ----------------

static void acquireTask(void*) {
  uint32_t last = 0;
  for (;;) {
    bool idle = demand <= 0 && (int32_t)(pokeUntil - millis()) <= 0;
    int fps = idle ? max(PB_IDLE_FPS, (int)floorFps) : settings.fps;
    if (!idle && fps > 0 && fps < floorFps) fps = floorFps;
    uint32_t minGap = fps > 0 ? 1000u / (uint32_t)fps : 0;
    // Sleep until the next frame is due, waking early when someone starts watching.
    while (minGap && millis() - last < minGap) {
      if (idle && (demand > 0 || (int32_t)(pokeUntil - millis()) > 0)) break;
      vTaskDelay(pdMS_TO_TICKS(2));
    }
    camera_fb_t* fb = esp_camera_fb_get();
    if (!fb) {
      xSemaphoreTake(statsLock, portMAX_DELAY);
      stats.errors++;
      xSemaphoreGive(statsLock);
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }
    last = millis();
    int64_t ts = (int64_t)fb->timestamp.tv_sec * 1000000LL + fb->timestamp.tv_usec;
    if (ts == 0) ts = esp_timer_get_time();
    FrameSlot* s = freeSlot();
    bool stored = false;
    if (s && fb->format == PIXFORMAT_JPEG && ensureCap(s, fb->len)) {
      memcpy(s->data, fb->buf, fb->len);
      s->len = fb->len;
      s->w = fb->width;
      s->h = fb->height;
      s->tsUs = ts;
      s->seq = ++seqCounter;
      stored = true;
    }
    size_t len = fb->len;
    esp_camera_fb_return(fb);
    xSemaphoreTake(statsLock, portMAX_DELAY);
    stats.frames++;
    if (stored) {
      meter.add(ts, len);
      stats.lastSeq = s->seq;
    } else {
      stats.dropped++;
    }
    xSemaphoreGive(statsLock);
    if (stored) publish(s);
    else if (s) { portENTER_CRITICAL(&frameMux); s->refs = 0; portEXIT_CRITICAL(&frameMux); }
  }
}

CameraStats cameraStats() {
  xSemaphoreTake(statsLock, portMAX_DELAY);
  CameraStats c = stats;
  int64_t now = esp_timer_get_time();
  c.fps = meter.fps(now);
  c.avgBytes = meter.avgBytes();
  c.bytesPerSec = meter.bytesPerSec(now);
  xSemaphoreGive(statsLock);
  c.slotBytes = 0;
  for (auto& s : slots) c.slotBytes += s.cap;
  return c;
}

// ---------------- controls ----------------

static int setCtl(ControlId id, int v) {
  if (!sensor) return -1;
  sensor_t* s = sensor;
#define CALL(fn, ...) (s->fn ? s->fn(s, __VA_ARGS__) : -1)
  switch (id) {
    case C_QUALITY: return CALL(set_quality, qualityToJpegQ(v));
    case C_BRIGHTNESS: return CALL(set_brightness, v);
    case C_CONTRAST: return CALL(set_contrast, v);
    case C_SATURATION: return CALL(set_saturation, v);
    case C_SHARPNESS: return CALL(set_sharpness, v);
    case C_EXPOSURE_AUTO: return CALL(set_exposure_ctrl, v);
    case C_EXPOSURE: return CALL(set_aec_value, v);
    case C_AE_LEVEL: return CALL(set_ae_level, v);
    case C_AEC_DSP: return CALL(set_aec2, v);
    case C_GAIN_AUTO: return CALL(set_gain_ctrl, v);
    case C_GAIN: return CALL(set_agc_gain, v);
    case C_GAIN_CEILING: return CALL(set_gainceiling, (gainceiling_t)v);
    case C_AWB: return CALL(set_whitebal, v);
    case C_AWB_GAIN: return CALL(set_awb_gain, v);
    case C_WB_MODE: return CALL(set_wb_mode, v);
    case C_EFFECT: return CALL(set_special_effect, v);
    case C_HMIRROR: return CALL(set_hmirror, v);
    case C_VFLIP: return CALL(set_vflip, v);
    case C_LENC: return CALL(set_lenc, v);
    case C_BPC: return CALL(set_bpc, v);
    case C_WPC: return CALL(set_wpc, v);
    case C_RAW_GMA: return CALL(set_raw_gma, v);
    case C_DCW: return CALL(set_dcw, v);
    case C_COLORBAR: return CALL(set_colorbar, v);
    default: return -1;
  }
#undef CALL
}

int cameraGetControl(ControlId id) {
  if (!sensor) return CONTROLS[id].def;
  const camera_status_t& st = sensor->status;
  switch (id) {
    case C_QUALITY: return jpegQToQuality(st.quality);
    case C_BRIGHTNESS: return st.brightness;
    case C_CONTRAST: return st.contrast;
    case C_SATURATION: return st.saturation;
    case C_SHARPNESS: return st.sharpness;
    case C_EXPOSURE_AUTO: return st.aec;
    case C_EXPOSURE: return st.aec_value;
    case C_AE_LEVEL: return st.ae_level;
    case C_AEC_DSP: return st.aec2;
    case C_GAIN_AUTO: return st.agc;
    case C_GAIN: return st.agc_gain;
    case C_GAIN_CEILING: return st.gainceiling;
    case C_AWB: return st.awb;
    case C_AWB_GAIN: return st.awb_gain;
    case C_WB_MODE: return st.wb_mode;
    case C_EFFECT: return st.special_effect;
    case C_HMIRROR: return st.hmirror;
    case C_VFLIP: return st.vflip;
    case C_LENC: return st.lenc;
    case C_BPC: return st.bpc;
    case C_WPC: return st.wpc;
    case C_RAW_GMA: return st.raw_gma;
    case C_DCW: return st.dcw;
    case C_COLORBAR: return st.colorbar;
    default: return 0;
  }
}

bool cameraControlSupported(ControlId id) { return ok && supported[id]; }

static int defaultFor(ControlId id, const BoardProfile* b) {
  if (b && id == C_VFLIP) return b->vflip ? 1 : 0;
  if (b && id == C_HMIRROR) return b->hmirror ? 1 : 0;
  return CONTROLS[id].def;
}
static const BoardProfile* activeBoard = nullptr;

bool cameraSetControl(ControlId id, int value, String& err) {
  if (!ok) { err = "camera not available"; return false; }
  if (!supported[id]) { err = String(CONTROLS[id].name) + " is not supported by the " + sensorName; return false; }
  int lo, hi;
  controlRange(CONTROLS[id], cameraPid(), lo, hi);
  if (value < lo || value > hi) {
    err = String(CONTROLS[id].name) + " must be " + lo + ".." + hi;
    return false;
  }
  if (setCtl(id, value) != 0) { err = String("the ") + sensorName + " refused " + CONTROLS[id].name; return false; }
  settings.ctl[id] = (int16_t)value;
  return true;
}

// Supported: fits inside the sensor's largest frame in both directions (portrait sizes
// sort after larger landscape ones in framesize_t, so indexes alone do not tell).
bool cameraResolutionSupported(int index) {
  const Resolution* r = resByIndex(index);
  const Resolution* m = resByIndex(maxFramesize);
  if (!r) return false;
  if (!m) return index <= FRAMESIZE_UXGA;   // unknown sensor: the common OV2640 limit
  return r->w <= m->w && r->h <= m->h;
}

// The video size; the sensor itself is at the photo size for a moment while a photo is taken.
int cameraFramesize() { return settings.framesize; }

int cameraStillFramesize() {
  if (cameraResolutionSupported(settings.stillsize)) return settings.stillsize;
  return maxFramesize >= 0 ? maxFramesize : settings.framesize;
}

bool cameraSetStillFramesize(int index, String& err) {
  const Resolution* r = resByIndex(index);
  if (!r) { err = "unknown resolution"; return false; }
  if (ok && !cameraResolutionSupported(index)) {
    err = String(r->w) + "x" + r->h + " is larger than the " + sensorName + " supports";
    return false;
  }
  settings.stillsize = (uint8_t)index;
  return true;
}

static SemaphoreHandle_t stillLock;   // one photo switch at a time

FrameRef cameraCaptureStill(String& err) {
  if (!ok) { err = "camera not available"; return FrameRef(); }
  cameraPoke(5000);
  int video = settings.framesize, want = cameraStillFramesize();
  const Resolution* r = resByIndex(want);
  bool sw = want != video && r && !recordActive();
  if (!sw) {
    FrameRef f = cameraWaitNewer(cameraLatest().seq(), 1500);
    if (!f) err = "no frame from the camera";
    return f;
  }
  if (xSemaphoreTake(stillLock, pdMS_TO_TICKS(3000)) != pdTRUE) { err = "the camera is busy taking another photo"; return FrameRef(); }
  FrameRef pick;
  if (sensor->set_framesize(sensor, (framesize_t)want) == 0) {
    // Frames begun before or during the switch come out with the new size in the header but
    // part of the picture missing (on an OV3660, a blank band at the top), and the first good
    // ones may be badly exposed. So ignore frames started in the first PB_STILL_SETTLE_MS, then
    // take the second one at the right size.
    int64_t settled = esp_timer_get_time() + (int64_t)PB_STILL_SETTLE_MS * 1000;
    uint32_t seq = cameraLatest().seq(), t0 = millis();
    int matched = 0;
    while (millis() - t0 < 3500) {
      FrameRef f = cameraWaitNewer(seq, 3500 - (millis() - t0));
      if (!f) break;
      seq = f.seq();
      if (f.tsUs() < settled || f.width() != r->w || f.height() != r->h) continue;
      pick = f;
      if (++matched == 2) break;
    }
    sensor->set_framesize(sensor, (framesize_t)video);
  }
  xSemaphoreGive(stillLock);
  if (!pick) err = String("no frame at ") + r->name + " from the camera";
  return pick;
}

bool cameraSetFramesize(int index, String& err) {
  if (!ok) { err = "camera not available"; return false; }
  const Resolution* r = resByIndex(index);
  if (!r) { err = "unknown resolution"; return false; }
  if (!cameraResolutionSupported(index)) {
    err = String(r->w) + "x" + r->h + " is larger than the " + sensorName + " supports";
    return false;
  }
  if (!sensor->set_framesize || sensor->set_framesize(sensor, (framesize_t)index) != 0) {
    err = String("the ") + sensorName + " refused " + r->name;
    return false;
  }
  settings.framesize = (uint8_t)index;
  return true;
}

int cameraFpsTarget() { return settings.fps; }
void cameraSetFpsTarget(int fps) { settings.fps = (uint8_t)constrain(fps, 0, 60); }

void cameraResetDefaults() {
  for (int i = 0; i < C_COUNT; i++) {
    settings.ctl[i] = CTL_UNSET;
    if (supported[i]) setCtl((ControlId)i, defaultFor((ControlId)i, activeBoard));
  }
  String e;
  cameraSetFramesize(PB_DEFAULT_FRAMESIZE, e);
  if (!cameraSetStillFramesize(PB_DEFAULT_STILLSIZE, e)) settings.stillsize = (uint8_t)maxFramesize;
  settings.fps = PB_DEFAULT_FPS;
}

// ---------------- init ----------------

static esp_err_t initWith(const BoardProfile& b, framesize_t size, bool psram) {
  camera_config_t c = {};
  c.pin_pwdn = b.pwdn;
  c.pin_reset = b.reset;
  c.pin_xclk = b.xclk;
  c.pin_sccb_sda = b.siod;
  c.pin_sccb_scl = b.sioc;
  c.pin_d0 = b.d0; c.pin_d1 = b.d1; c.pin_d2 = b.d2; c.pin_d3 = b.d3;
  c.pin_d4 = b.d4; c.pin_d5 = b.d5; c.pin_d6 = b.d6; c.pin_d7 = b.d7;
  c.pin_vsync = b.vsync;
  c.pin_href = b.href;
  c.pin_pclk = b.pclk;
  c.xclk_freq_hz = (int)b.xclkHz;
  c.ledc_timer = LEDC_TIMER_0;
  c.ledc_channel = LEDC_CHANNEL_0;
  c.pixel_format = PIXFORMAT_JPEG;
  // Frame buffers are sized for the frame size given here, so start at the largest the
  // sensor might take (the driver clamps to the sensor's maximum) and switch down after.
  c.frame_size = size;
  c.jpeg_quality = 12;
  c.fb_count = psram ? 2 : 1;
  c.fb_location = psram ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
  c.grab_mode = psram ? CAMERA_GRAB_LATEST : CAMERA_GRAB_WHEN_EMPTY;
  c.sccb_i2c_port = 1;
  return esp_camera_init(&c);
}

bool cameraBegin(const BoardProfile& b) {
  activeBoard = &b;
  statsLock = xSemaphoreCreateMutex();
  stillLock = xSemaphoreCreateMutex();
  bool psram = psramFound();
  esp_err_t e = initWith(b, psram ? FRAMESIZE_QSXGA : FRAMESIZE_SVGA, psram);
  if (e != ESP_OK && psram) {
    esp_camera_deinit();
    e = initWith(b, FRAMESIZE_UXGA, psram);   // in case this driver does not clamp
  }
  if (e != ESP_OK) {
    char m[96];
    snprintf(m, sizeof m, "camera init failed (0x%x)%s", (unsigned)e,
             e == ESP_ERR_CAMERA_NOT_DETECTED ? ": no sensor answered; check the board profile (board list)" : "");
    initError = m;
    return false;
  }
  sensor = esp_camera_sensor_get();
  if (!sensor) { initError = "camera init gave no sensor"; return false; }
  camera_sensor_info_t* info = esp_camera_sensor_get_info(&sensor->id);
  if (info) {
    sensorName = info->name;
    maxFramesize = info->max_size;
    jpegOk = info->support_jpeg;
  }

  // A control is supported if the driver has a setter and accepts the current value.
  for (int i = 0; i < C_COUNT; i++) supported[i] = setCtl((ControlId)i, cameraGetControl((ControlId)i)) == 0;
  ok = true;

  // Saved settings, else the board's defaults for orientation.
  for (int i = 0; i < C_COUNT; i++) {
    if (!supported[i]) continue;
    int v = settings.ctl[i] != CTL_UNSET ? settings.ctl[i]
            : (i == C_VFLIP || i == C_HMIRROR || i == C_QUALITY) ? defaultFor((ControlId)i, &b)
                                                                   : INT16_MIN;
    if (v != INT16_MIN) setCtl((ControlId)i, v);
  }
  String err;
  if (!cameraSetFramesize(settings.framesize, err) && !cameraSetFramesize(PB_DEFAULT_FRAMESIZE, err)) cameraSetFramesize(maxFramesize, err);

  for (auto& s : slots) s = FrameSlot();
  xTaskCreatePinnedToCore(acquireTask, "cam", 4096, nullptr, 5, nullptr, 1);
  return true;
}

bool cameraOk() { return ok; }
const char* cameraError() { return initError.c_str(); }
const char* cameraSensorName() { return sensorName; }
uint16_t cameraPid() { return sensor ? sensor->id.PID : 0; }
int cameraMaxFramesize() { return maxFramesize; }
bool cameraSupportsJpeg() { return jpegOk; }
