// Pixelbrat device layer: state shared by every transport.
//
// The console (USB, Bluetooth, web), the HTTP API and the buttons all change the
// device through the functions in camera.h, storage.h, jobs.h and net.h, under
// one lock (DeviceGuard), so two clients can never interleave half of a change.
// The JSON documents the API serves (info, capabilities, status, stats, camera)
// are built here, once, and the console prints from the same accessors.
#pragma once
#include <Arduino.h>

#include <string>

#include "core/boards.h"

// ---- the lock ----
void deviceBegin();
void deviceLock();
void deviceUnlock();
struct DeviceGuard {
  DeviceGuard() { deviceLock(); }
  ~DeviceGuard() { deviceUnlock(); }
  DeviceGuard(const DeviceGuard&) = delete;
  DeviceGuard& operator=(const DeviceGuard&) = delete;
};

// ---- identity ----
const pb::BoardProfile& deviceBoard();
const char* deviceId();             // "pixelbrat-3c84a1" style: name prefix + MAC tail, stable per chip
uint32_t deviceUptimeS();
bool devicePsram();
int64_t deviceEpoch();              // seconds; < 2024 means the clock is not set
int64_t deviceEpochMs();            // the same in milliseconds
void deviceSetEpochMs(int64_t ms);
void deviceRebootSoon(uint32_t ms = 500);
void deviceLoop();                  // LED, button, pending reboot

// ---- events to every web client (SSE /api/events) ----
// Thread-safe; queued and sent by the web task. json must be a complete JSON value.
void devicePublish(const char* event, const std::string& json);
void deviceLog(const char* fmt, ...) __attribute__((format(printf, 1, 2)));   // a "log" event + Serial
bool deviceNextEvent(std::string& event, std::string& json);                   // for the web task

// ---- JSON documents (GET /api/...) ----
std::string deviceInfoJson();
std::string deviceCapabilitiesJson();
std::string deviceStatusJson();
std::string deviceStatsJson();
std::string deviceCameraJson();
std::string deviceConfigJson();
std::string deviceApiJson();        // the route table
std::string deviceHelpJson(const char* topic);
std::string deviceResolutionsJson();
std::string deviceFrameratesJson();

// ---- camera settings by name, shared by the console and POST /api/camera ----
// key: "resolution", "fps", or a control name; value as text ("640x480", "VGA", "on", "-1").
bool deviceApplyCamera(const char* key, const char* value, String& err);

// ---- trust: who may change WiFi, the name, the password, the board, or reboot ----
enum Origin : uint8_t { ORIGIN_USB, ORIGIN_BLE, ORIGIN_WEB };
struct Session {
  Origin origin;
  bool trusted;        // web: password set and given, or connected through the camera's own access point
};
