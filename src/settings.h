// Persistent settings (NVS via Preferences). Changes are saved a moment after they
// happen (settingsSaveSoon), so a slider drag writes flash once.
#pragma once
#include <Arduino.h>

#include "core/controls.h"

const int16_t CTL_UNSET = INT16_MIN;   // a control left at the sensor/board default

enum MotionAction : uint8_t { MA_EVENT = 0, MA_PHOTO = 1, MA_CLIP = 2 };

struct Settings {
  // Identity and network
  String name;            // mDNS (<name>.local), Bluetooth and access point name
  String ssid, pass;      // station WiFi
  String apPass;          // access point WPA2 password (generated on first boot)
  bool apFallback = true; // start the access point when station WiFi is not available
  bool apOnly = false;    // use only its own network: the saved one stays saved but is not tried
  String authPass;        // web password; empty = no password
  uint8_t tokenKey[32];   // random, made at first boot, never leaves the camera: keys the stream token (HMAC)
  String board;           // board profile name; empty = the build's default
  bool cors = false;      // send Access-Control-Allow-Origin: * (for other web apps, e.g. Metrobrat)
  bool ntp = false;       // set the clock from pool.ntp.org when online
  bool bleAlways = false; // keep Bluetooth on (it slows WiFi); otherwise it starts only when needed

  // Camera
  uint8_t framesize = 11;  // video, framesize_t (HD)
  uint8_t stillsize = 13;  // photos, framesize_t (UXGA)
  uint8_t fps = 15;       // target, 0 = as fast as possible
  int16_t ctl[pb::C_COUNT];
  bool streamOn = true;

  // Motion
  bool motionOn = false;
  uint8_t mThreshold = 25;
  float mArea = 2.0f;         // percent of the region that must change
  uint16_t mCooldownS = 10;
  uint16_t mIntervalMs = 250;
  uint8_t mAction = MA_EVENT;
  uint16_t mClipS = 10;
  float roi[4] = {0, 0, 1, 1};

  // Timelapse and recording defaults (last used)
  uint32_t tlInterval = 5000, tlCount = 0, tlDuration = 0;
  uint8_t recFps = 0;          // 0 = the camera's target

  uint32_t bootCount = 0;
};

extern Settings settings;

void settingsLoad();
void settingsSave();            // everything except WiFi credentials and the passwords
void settingsSaveSoon();        // debounced save (1.5 s after the last change)
void settingsLoop();            // performs a pending debounced save
void settingsSaveSecrets();     // ssid, pass, apPass, authPass, name, board
void settingsClearWifi();
void settingsResetDefaults(bool all);   // all: also WiFi, passwords, name and board
bool settingsDirty();
bool settingsNameValid(const char* name);
