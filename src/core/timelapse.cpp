#include "timelapse.h"

namespace pb {

bool timelapseValid(TimelapsePlan& p) {
  if (p.intervalMs < 200) p.intervalMs = 200;
  if (p.intervalMs > 86400000u) p.intervalMs = 86400000u;
  if (p.count > 1000000u) p.count = 1000000u;
  if (p.durationS > 30u * 86400u) p.durationS = 30u * 86400u;
  return true;
}

bool timelapseFirstDelay(const TimelapsePlan& p, int64_t nowEpochMs, uint32_t& delayMs, const char*& err) {
  delayMs = 0;
  err = nullptr;
  if (!p.atMs && !p.align) return true;
  if (nowEpochMs < kClockValidMs) {
    err = "clock not set: POST /api/time or time ntp on";
    return false;
  }
  if (p.atMs) {
    int64_t d = p.atMs - nowEpochMs;
    if (d < 0) { err = "at_ms is in the past"; return false; }
    if (d > (int64_t)kTimelapseMaxLeadMs) { err = "at_ms is more than 24 h ahead"; return false; }
    delayMs = (uint32_t)d;
    return true;
  }
  uint32_t iv = p.intervalMs ? p.intervalMs : 1;
  delayMs = (uint32_t)((iv - nowEpochMs % iv) % iv);
  return true;
}

void TimelapseClock::start(uint32_t nowMs, const TimelapsePlan& p, uint32_t delayMs) {
  plan_ = p;
  timelapseValid(plan_);
  startMs_ = nowMs + delayMs;
  slot_ = 0;
  shots_ = 0;
  skipped_ = 0;
  stoppedElapsed_ = 0;
  running_ = true;
}

bool TimelapseClock::due(uint32_t nowMs) {
  if (!running_) return false;
  uint32_t at = startMs_ + slot_ * plan_.intervalMs;
  if ((int32_t)(nowMs - at) < 0) return false;
  // More than one whole interval late: skip to the latest slot that has passed.
  uint32_t behind = (nowMs - at) / plan_.intervalMs;
  if (behind > 0) {
    skipped_ += behind;
    slot_ += behind;
  }
  return true;
}

void TimelapseClock::taken(uint32_t nowMs) {
  (void)nowMs;
  shots_++;
  slot_++;
}

bool TimelapseClock::finished(uint32_t nowMs) {
  if (!running_) return true;
  if (waiting(nowMs)) return false;
  bool done = (plan_.count && shots_ >= plan_.count) ||
              (plan_.durationS && (uint64_t)(nowMs - startMs_) >= (uint64_t)plan_.durationS * 1000u);
  if (done) {
    stoppedElapsed_ = nowMs - startMs_;
    running_ = false;
  }
  return done;
}

uint32_t TimelapseClock::nextInMs(uint32_t nowMs) const {
  if (!running_) return 0;
  uint32_t at = startMs_ + slot_ * plan_.intervalMs;
  int32_t d = (int32_t)(at - nowMs);
  return d > 0 ? (uint32_t)d : 0;
}

}  // namespace pb
