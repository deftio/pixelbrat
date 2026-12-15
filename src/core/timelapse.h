// Pixelbrat core: timelapse scheduling.
//
// Shots are anchored to the start time (start + k * interval), so a slow SD write
// does not make the sequence drift. If the device falls behind by more than one
// interval, the missed slots are skipped and counted rather than taken in a burst.
// The sequence ends after `count` shots or `durationS` seconds, whichever comes
// first (0 = no limit on that side).
//
// Several cameras with synchronised clocks can shoot together: `atMs` puts the first
// shot at an epoch time, and `align` at the next whole multiple of the interval in
// epoch time (so cameras started with the same interval share their instants).
#pragma once
#include <stdint.h>

namespace pb {

struct TimelapsePlan {
  uint32_t intervalMs = 5000;
  uint32_t count = 0;        // 0: unlimited
  uint32_t durationS = 0;    // 0: unlimited
  int64_t atMs = 0;          // epoch ms of the first shot; 0: start now
  bool align = false;        // first shot at the next multiple of intervalMs in epoch time
};

// Epoch ms before 2024-01-01 means the clock was never set.
const int64_t kClockValidMs = 1704067200000LL;
const uint32_t kTimelapseMaxLeadMs = 86400000u;   // at most 24 h ahead

// How long to wait before the first shot of `p`, given the clock now (epoch ms). False, with
// `err` set, when the plan needs the clock and it is not set, or `atMs` is past or too far ahead.
bool timelapseFirstDelay(const TimelapsePlan& p, int64_t nowEpochMs, uint32_t& delayMs, const char*& err);

// Clamps the plan to sane limits (interval 200 ms .. 24 h); returns false if unusable.
bool timelapseValid(TimelapsePlan& p);

class TimelapseClock {
 public:
  // The first shot is due `delayMs` after nowMs (from timelapseFirstDelay).
  void start(uint32_t nowMs, const TimelapsePlan& p, uint32_t delayMs = 0);
  bool waiting(uint32_t nowMs) const { return running_ && (int32_t)(nowMs - startMs_) < 0; }
  void stop() { running_ = false; }
  bool running() const { return running_; }
  // True when a shot is due now. Call taken() after saving it.
  bool due(uint32_t nowMs);
  void taken(uint32_t nowMs);
  // True once the count or duration limit is reached (then running() turns false).
  bool finished(uint32_t nowMs);
  uint32_t shots() const { return shots_; }
  uint32_t skipped() const { return skipped_; }
  uint32_t elapsedMs(uint32_t nowMs) const { return running_ ? (waiting(nowMs) ? 0 : nowMs - startMs_) : stoppedElapsed_; }
  uint32_t nextInMs(uint32_t nowMs) const;
  const TimelapsePlan& plan() const { return plan_; }

 private:
  TimelapsePlan plan_;
  uint32_t startMs_ = 0;
  uint32_t slot_ = 0;          // index of the next slot
  uint32_t shots_ = 0;
  uint32_t skipped_ = 0;
  uint32_t stoppedElapsed_ = 0;
  bool running_ = false;
};

}  // namespace pb
