// Camera: sensor setup, controls, and the shared frame pool.
//
// One task takes JPEG frames from the driver and copies each into a slot of a small
// pool in PSRAM, stamped with a sequence number and the driver's capture timestamp.
// Consumers (stream viewers, the recorder, timelapse, motion, /capture) hold a
// FrameRef to a slot; the slot is reused only when nobody holds it. A slow consumer
// therefore skips frames instead of queueing them, and memory stays bounded.
#pragma once
#include <Arduino.h>

#include "core/boards.h"
#include "core/controls.h"

struct FrameSlot;

// A counted reference to one captured JPEG frame. Copy freely; the frame stays
// valid while any copy exists.
class FrameRef {
 public:
  FrameRef() : s_(nullptr) {}
  explicit FrameRef(FrameSlot* s) : s_(s) {}   // adopts a reference already counted
  FrameRef(const FrameRef& o);
  FrameRef(FrameRef&& o) noexcept : s_(o.s_) { o.s_ = nullptr; }
  FrameRef& operator=(const FrameRef& o);
  FrameRef& operator=(FrameRef&& o) noexcept;
  ~FrameRef() { reset(); }
  void reset();
  explicit operator bool() const { return s_ != nullptr; }
  const uint8_t* data() const;
  size_t len() const;
  uint32_t seq() const;          // 1, 2, 3 ... since boot; gaps mean frames this consumer skipped
  int64_t tsUs() const;          // capture time, microseconds since boot (the driver's timestamp)
  uint16_t width() const;
  uint16_t height() const;

 private:
  FrameSlot* s_;
};

bool cameraBegin(const pb::BoardProfile& board);
bool cameraOk();
const char* cameraError();           // why init failed, "" if it did not
const char* cameraSensorName();      // "OV2640", or "none"
uint16_t cameraPid();                // the driver's PID (0x26 OV2640, 0x3660 OV3660, 0x5640 OV5640), 0 if unknown
int cameraMaxFramesize();            // framesize index, -1 if unknown
bool cameraResolutionSupported(int index);
bool cameraSupportsJpeg();

FrameRef cameraLatest();
// Waits up to timeoutMs for a frame newer than afterSeq. Empty ref on timeout.
FrameRef cameraWaitNewer(uint32_t afterSeq, uint32_t timeoutMs);
// Consumers that want frames at the full target rate say so (stream viewers,
// recording, a pending capture). Without demand the camera idles at PB_IDLE_FPS.
void cameraDemand(int delta);
int cameraDemandCount();
// The lowest rate to keep even without demand (motion detection checks a few frames a second).
void cameraSetFloorFps(int fps);
// Single-frame clients (/capture in a loop) keep the full rate for a few seconds.
void cameraPoke(uint32_t ms = 3000);

// Settings (apply at once; caller saves). Return false with a reason on error.
// Two resolutions: video (the stream, recording, motion) and photos (stills: /capture,
// `cam capture`, Bluetooth photos, timelapse). The sensor makes one size at a time, so a photo
// at another size switches the sensor for a frame or two and back; while recording, photos come
// at the video size (an AVI's frames all have one size).
int cameraFramesize();               // video
bool cameraSetFramesize(int index, String& err);
int cameraStillFramesize();          // photos (the saved choice, within what the sensor offers)
bool cameraSetStillFramesize(int index, String& err);
// A fresh photo at the photo size (up to ~3 s), or at the video size while recording.
FrameRef cameraCaptureStill(String& err);
int cameraFpsTarget();
void cameraSetFpsTarget(int fps);
bool cameraControlSupported(pb::ControlId id);
int cameraGetControl(pb::ControlId id);
bool cameraSetControl(pb::ControlId id, int value, String& err);
void cameraResetDefaults();          // every control to its default; video HD, photos UXGA (or the largest), 15 fps

struct CameraStats {
  uint32_t frames = 0;               // taken from the driver
  uint32_t dropped = 0;              // no free slot: every slot held by a consumer
  uint32_t errors = 0;               // the driver returned no frame
  double fps = 0;                    // measured
  double avgBytes = 0;
  double bytesPerSec = 0;
  uint32_t lastSeq = 0;
  size_t slotBytes = 0;              // PSRAM held by the pool
};
CameraStats cameraStats();
