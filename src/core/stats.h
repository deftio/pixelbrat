// Pixelbrat core: measured rates and human-readable numbers.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace pb {

// Frame-rate and throughput meter. Feed it one event per frame (time in
// microseconds, frame size in bytes); it keeps exponentially weighted averages
// with a ~1 s time constant, so the figures follow changes without jitter.
// A gap longer than `staleUs` (no frames) reads as 0 fps.
class RateMeter {
 public:
  void add(int64_t nowUs, size_t bytes);
  void reset();
  double fps(int64_t nowUs) const;            // frames per second, 0 when stale
  double avgBytes() const { return avgBytes_; }
  double bytesPerSec(int64_t nowUs) const { return fps(nowUs) * avgBytes_; }
  uint32_t count() const { return count_; }
  uint64_t totalBytes() const { return total_; }
  int64_t staleUs = 2000000;

 private:
  int64_t last_ = 0;
  double interval_ = 0;   // smoothed microseconds between frames
  double avgBytes_ = 0;
  uint32_t count_ = 0;
  uint64_t total_ = 0;
};

// "1.2 KB", "28.4 KB", "2.4 GB" (powers of 1024, one decimal below 100).
void formatBytes(char* out, size_t n, uint64_t bytes);
// "3d 04:05:06" or "04:05:06".
void formatUptime(char* out, size_t n, uint32_t seconds);

}  // namespace pb
