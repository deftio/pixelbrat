#include "stats.h"

#include <stdio.h>

namespace pb {

void RateMeter::reset() { *this = RateMeter(); }

void RateMeter::add(int64_t nowUs, size_t bytes) {
  count_++;
  total_ += bytes;
  if (count_ == 1) {
    avgBytes_ = (double)bytes;
    last_ = nowUs;
    return;
  }
  double dt = (double)(nowUs - last_);
  last_ = nowUs;
  if (dt <= 0) return;
  // Weight grows with the interval: a ~1 s time constant whatever the frame rate.
  double a = dt / 1000000.0;
  if (a > 1) a = 1;
  if (a < 0.02) a = 0.02;
  if (dt > (double)staleUs) { interval_ = 0; return; }   // a pause: measure afresh from the next frame
  if (interval_ <= 0) interval_ = dt;                     // first interval
  else interval_ += (dt - interval_) * a;
  avgBytes_ += ((double)bytes - avgBytes_) * a;
}

double RateMeter::fps(int64_t nowUs) const {
  if (count_ < 2 || interval_ <= 0) return 0;
  if (nowUs - last_ > staleUs) return 0;
  return 1000000.0 / interval_;
}

void formatBytes(char* out, size_t n, uint64_t bytes) {
  static const char* units[] = {"B", "KB", "MB", "GB", "TB"};
  double v = (double)bytes;
  int u = 0;
  while (v >= 1024 && u < 4) { v /= 1024; u++; }
  if (u == 0) snprintf(out, n, "%u B", (unsigned)bytes);
  else if (v < 100) snprintf(out, n, "%.1f %s", v, units[u]);
  else snprintf(out, n, "%.0f %s", v, units[u]);
}

void formatUptime(char* out, size_t n, uint32_t s) {
  unsigned d = s / 86400, h = (s / 3600) % 24, m = (s / 60) % 60, sec = s % 60;
  if (d) snprintf(out, n, "%ud %02u:%02u:%02u", d, h, m, sec);
  else snprintf(out, n, "%02u:%02u:%02u", h, m, sec);
}

}  // namespace pb
