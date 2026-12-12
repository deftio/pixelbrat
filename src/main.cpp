// Pixelbrat: a headless remote camera for ESP32-S3 camera boards.
//
//   camera.cpp   sensor, controls, the shared frame pool
//   stream.cpp   MJPEG on port 81, one task per viewer
//   jobs.cpp     recording (AVI), timelapse, motion, photos
//   storage.cpp  microSD (SDMMC or SPI)
//   net.cpp      WiFi, mDNS, HTTP API, events, web console
//   ble.cpp      Bluetooth WiFi setup and console
//   cli.cpp      the xelp console (USB, Bluetooth, web)
//   device.cpp   the lock, JSON documents, LED and button
//   core/        pure logic, tested on the host (pio test -e native)
#include <Arduino.h>

#include "ble.h"
#include "camera.h"
#include "cli.h"
#include "config.h"
#include "device.h"
#include "jobs.h"
#include "net.h"
#include "settings.h"
#include "storage.h"
#include "stream.h"

void setup() {
  Serial.begin(115200);
  uint32_t t0 = millis();
  while (!Serial && millis() - t0 < 1500) delay(10);   // USB CDC: give a terminal a moment to attach
  settingsLoad();
  deviceBegin();
  Serial.printf("\n[pixelbrat] " PB_NAME " %s on %s (boot %lu)\n", PB_VERSION, deviceBoard().name,
                (unsigned long)settings.bootCount);
  if (!devicePsram()) Serial.println("[pixelbrat] no PSRAM found: small frames only (check the board's PSRAM setting)");

  // The SD card first: on the XIAO its chip select is also the LED pin.
  storageBegin(deviceBoard());
  if (cameraBegin(deviceBoard())) Serial.printf("[pixelbrat] camera %s ready\n", cameraSensorName());
  else Serial.printf("[pixelbrat] %s\n", cameraError());
  jobsBegin();
  motionApply();

  netBegin();
  streamBegin();
  bleBegin(settings.name == PB_HOSTNAME ? String(deviceId()) : settings.name);
  cliBegin();
  if (!settings.ssid.length())
    Serial.printf("[pixelbrat] no WiFi saved: use `wifi connect \"<ssid>\" \"<password>\"`, Bluetooth setup, or the access point \"%s\" (password: %s)\n",
                  netApSsid().c_str(), settings.apPass.c_str());
}

void loop() {
  cliLoop();
  netLoop();
  bleLoop();
  deviceLoop();
  settingsLoop();
  storageLoop();
  delay(5);
}
