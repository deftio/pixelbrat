// Jobs that run on the camera without a browser: recording (MJPEG AVI), timelapse,
// motion detection, and saving photos. Each writes to the SD card from its own task.
#pragma once
#include <Arduino.h>

#include "camera.h"
#include "core/json.h"
#include "core/timelapse.h"

void jobsBegin();

// ---- photos ----
// Saves the frame as <dir>/<time>.jpg. pathOut gets the file name.
bool photoSave(const FrameRef& f, const char* dir, String& pathOut, String& err);

// ---- recording ----
// seconds 0 = until stopped; fps 0 = the camera's rate. dir: /videos (or /motion for clips).
bool recordStart(uint32_t seconds, uint8_t fps, const char* dir, String& err);
void recordStop(const char* reason);
bool recordActive();
struct RecordStatus {
  bool active = false;
  String path;          // current or last file
  uint32_t frames = 0;
  uint64_t bytes = 0;
  double seconds = 0;
  uint32_t limitS = 0;
  uint8_t fps = 0;      // cap, 0 = camera rate
  uint32_t skipped = 0; // frames the camera made that the recorder did not take (pacing or busy card)
  uint32_t files = 0;   // files written this session (rolls over at 1 GB)
  String error;         // why the last recording stopped, if not asked to
};
RecordStatus recordStatus();
void recordJson(pb::JsonWriter& w);

// ---- timelapse ----
bool timelapseStart(const pb::TimelapsePlan& p, String& err);
void timelapseStop(const char* reason);
bool timelapseActive();
void timelapseJson(pb::JsonWriter& w);
struct TimelapseStatus {
  bool active = false;
  String dir;
  uint32_t shots = 0, skipped = 0, nextInMs = 0, elapsedS = 0;
  pb::TimelapsePlan plan;
  int64_t firstAtMs = 0;   // epoch ms of a scheduled or aligned first shot (0: started at once)
  String error;
};
TimelapseStatus timelapseStatus();

// ---- motion ----
void motionApply();        // after settings.m* change
void motionJson(pb::JsonWriter& w);
struct MotionStatus {
  bool enabled = false;
  float score = 0;         // last checked frame, share of the region that changed
  bool active = false;
  uint32_t events = 0;
  uint32_t lastEventAgoS = 0;   // 0 if none
  uint32_t checked = 0;
  uint32_t decodeMs = 0;
  String lastFile;
};
MotionStatus motionStatus();

// ---- shared ----
void jobsStopStorage(const char* reason);   // the card is going away: stop recording and timelapse
bool jobsUsesPath(const char* path);        // a file or directory being written now
