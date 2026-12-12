// Pixelbrat core: timelapse scheduling.
//
// Shots are anchored to the start time (start + k * interval), so a slow SD write
// does not make the sequence drift. If the device falls behind by more than one
// interval, the missed slots are skipped and counted rather than taken in a burst.
// The sequence ends after `count` shots or `durationS` seconds, whichever comes
// first (0 = no limit on that side).
#pragma once
#include <stdint.h>

namespace pb {

struct TimelapsePlan {
  uint32_t intervalMs = 5000;
  uint32_t count = 0;        // 0: unlimited
  uint32_t durationS = 0;    // 0: unlimited
};

// Clamps the plan to sane limits (interval 200 ms .. 24 h); returns false if unusable.
bool timelapseValid(TimelapsePlan& p);

class TimelapseClock {
 public:
  void start(uint32_t nowMs, const TimelapsePlan& p);
  void stop() { running_ = false; }
  bool running() const { return running_; }
  // True when a shot is due now. Call taken() after saving it.
  bool due(uint32_t nowMs);
  void taken(uint32_t nowMs);
  // True once the count or duration limit is reached (then running() turns false).
  bool finished(uint32_t nowMs);
  uint32_t shots() const { return shots_; }
  uint32_t skipped() const { return skipped_; }
  uint32_t elapsedMs(uint32_t nowMs) const { return running_ ? nowMs - startMs_ : stoppedElapsed_; }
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
