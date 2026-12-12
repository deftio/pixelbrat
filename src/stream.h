// Live MJPEG stream on its own port (81), one task per viewer.
//
// Each viewer always gets the newest frame: a slow viewer skips frames rather than
// falling behind or holding up the others. Every part carries X-Frame-Seq and
// X-Timestamp headers, so a client can see gaps and measure latency.
#pragma once
#include <Arduino.h>

#include "core/json.h"

void streamBegin();
void streamSetEnabled(bool on);   // off: disconnect viewers, refuse new ones (503)
bool streamEnabled();
int streamClients();

struct StreamStats {
  int clients = 0;
  uint32_t served = 0;        // viewers since boot
  uint32_t framesSent = 0;
  uint64_t bytesSent = 0;
  uint32_t skipped = 0;       // frames viewers skipped because they were slower than the camera
  double fps = 0;             // frames sent per second (all viewers)
  double bytesPerSec = 0;
};
StreamStats streamStats();
void streamJson(pb::JsonWriter& w);
