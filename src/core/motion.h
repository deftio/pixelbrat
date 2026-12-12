// Pixelbrat core: deliberately simple motion detection.
//
// The camera decodes a frame at a reduced scale to 8-bit luminance; feed() boxes
// that down to a fixed 64x48 grid (so thresholds mean the same at any resolution),
// compares it with a slowly adapting background, and counts the cells that changed
// by more than `threshold` levels. The share of changed cells (inside the region of
// interest) is the score; motion triggers when it passes `area`, then waits
// `cooldownMs` before it can trigger again. No classification and no tracking:
// those belong in Metrobrat.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace pb {

struct MotionConfig {
  uint8_t threshold = 25;      // luminance change per cell that counts as changed (1-255)
  float area = 0.02f;          // share of cells that must change to trigger (0.001-1)
  uint32_t cooldownMs = 10000; // after a trigger
  float adapt = 0.05f;         // background learning rate per frame (0.001-1)
  float roiX = 0, roiY = 0, roiW = 1, roiH = 1;   // region of interest, fractions of the frame
  uint8_t warmup = 5;          // frames to learn the background before triggering
};

struct MotionResult {
  float score = 0;             // share of ROI cells that changed, 0-1
  uint16_t changed = 0;        // cells that changed
  uint16_t cells = 0;          // cells in the ROI
  uint8_t peak = 0;            // largest change seen, 0-255
  bool triggered = false;      // this frame starts a motion event
  bool active = false;         // score is over the area threshold (even during cooldown)
};

class MotionDetector {
 public:
  static const int W = 64, H = 48;
  MotionDetector() { reset(); }
  void reset();
  void configure(const MotionConfig& c);
  const MotionConfig& config() const { return cfg_; }
  // luma: w*h bytes, row-major. nowMs: a monotonic clock.
  MotionResult feed(const uint8_t* luma, int w, int h, uint32_t nowMs);
  const MotionResult& last() const { return last_; }
  uint32_t events() const { return events_; }
  uint32_t lastEventMs() const { return lastEventMs_; }
  // The current grid and background (W*H), for diagnostics and tests.
  const uint8_t* grid() const { return grid_; }
  const float* background() const { return bg_; }

  // Box-filters any w*h luminance image down to W*H. Public for tests.
  static void downsample(const uint8_t* luma, int w, int h, uint8_t* out);

 private:
  MotionConfig cfg_;
  uint8_t grid_[W * H];
  float bg_[W * H];
  uint32_t frames_ = 0;
  uint32_t events_ = 0;
  uint32_t lastEventMs_ = 0;
  bool haveEvent_ = false;
  MotionResult last_;
};

// Clamps every field of c to its valid range; returns true if anything changed.
bool motionClamp(MotionConfig& c);

}  // namespace pb
