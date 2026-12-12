#include "motion.h"

#include <string.h>

namespace pb {

template <class T>
static bool clampv(T& v, T lo, T hi) {
  if (v < lo) { v = lo; return true; }
  if (v > hi) { v = hi; return true; }
  return false;
}

bool motionClamp(MotionConfig& c) {
  bool ch = false;
  ch |= clampv<uint8_t>(c.threshold, 1, 255);
  ch |= clampv<float>(c.area, 0.001f, 1.0f);
  ch |= clampv<uint32_t>(c.cooldownMs, 0, 3600000);
  ch |= clampv<float>(c.adapt, 0.001f, 1.0f);
  ch |= clampv<float>(c.roiX, 0, 0.95f);
  ch |= clampv<float>(c.roiY, 0, 0.95f);
  ch |= clampv<float>(c.roiW, 0.05f, 1.0f - c.roiX);
  ch |= clampv<float>(c.roiH, 0.05f, 1.0f - c.roiY);
  ch |= clampv<uint8_t>(c.warmup, 1, 100);
  return ch;
}

void MotionDetector::reset() {
  memset(grid_, 0, sizeof grid_);
  for (int i = 0; i < W * H; i++) bg_[i] = 0;
  frames_ = 0;
  last_ = MotionResult();
  haveEvent_ = false;
}

void MotionDetector::configure(const MotionConfig& c) {
  cfg_ = c;
  motionClamp(cfg_);
}

void MotionDetector::downsample(const uint8_t* luma, int w, int h, uint8_t* out) {
  for (int gy = 0; gy < H; gy++) {
    int y0 = gy * h / H, y1 = (gy + 1) * h / H;
    if (y1 <= y0) y1 = y0 + 1;
    if (y1 > h) y1 = h;
    for (int gx = 0; gx < W; gx++) {
      int x0 = gx * w / W, x1 = (gx + 1) * w / W;
      if (x1 <= x0) x1 = x0 + 1;
      if (x1 > w) x1 = w;
      uint32_t sum = 0, n = 0;
      for (int y = y0; y < y1; y++) {
        const uint8_t* row = luma + (size_t)y * w;
        for (int x = x0; x < x1; x++) { sum += row[x]; n++; }
      }
      out[gy * W + gx] = n ? (uint8_t)((sum + n / 2) / n) : 0;
    }
  }
}

MotionResult MotionDetector::feed(const uint8_t* luma, int w, int h, uint32_t nowMs) {
  MotionResult r;
  if (!luma || w <= 0 || h <= 0) return r;
  downsample(luma, w, h, grid_);

  int x0 = (int)(cfg_.roiX * W + 0.5f), y0 = (int)(cfg_.roiY * H + 0.5f);
  int x1 = (int)((cfg_.roiX + cfg_.roiW) * W + 0.5f), y1 = (int)((cfg_.roiY + cfg_.roiH) * H + 0.5f);
  if (x1 > W) x1 = W;
  if (y1 > H) y1 = H;
  if (x1 <= x0) x1 = x0 + 1;
  if (y1 <= y0) y1 = y0 + 1;

  if (frames_ == 0) {
    for (int i = 0; i < W * H; i++) bg_[i] = grid_[i];
  } else {
    for (int y = y0; y < y1; y++)
      for (int x = x0; x < x1; x++) {
        int i = y * W + x;
        float d = (float)grid_[i] - bg_[i];
        float ad = d < 0 ? -d : d;
        if (ad > r.peak) r.peak = ad > 255 ? 255 : (uint8_t)ad;
        if (ad >= cfg_.threshold) r.changed++;
      }
  }
  r.cells = (uint16_t)((x1 - x0) * (y1 - y0));
  r.score = r.cells ? (float)r.changed / r.cells : 0;
  frames_++;

  bool warm = frames_ > cfg_.warmup;
  r.active = warm && r.score >= cfg_.area;
  bool cooled = !haveEvent_ || (uint32_t)(nowMs - lastEventMs_) >= cfg_.cooldownMs;
  if (r.active && cooled) {
    r.triggered = true;
    events_++;
    lastEventMs_ = nowMs;
    haveEvent_ = true;
  }

  // Learn the background. Changed cells learn slowly, so a person standing still
  // fades into the background over a few seconds instead of re-triggering forever.
  float a = cfg_.adapt;
  for (int i = 0; i < W * H; i++) {
    float d = (float)grid_[i] - bg_[i];
    float ad = d < 0 ? -d : d;
    bg_[i] += d * (ad >= cfg_.threshold ? a * 0.25f : a);
  }
  if (!warm) {   // during warm-up, follow the scene closely
    for (int i = 0; i < W * H; i++) bg_[i] += ((float)grid_[i] - bg_[i]) * 0.5f;
  }
  last_ = r;
  return r;
}

}  // namespace pb
