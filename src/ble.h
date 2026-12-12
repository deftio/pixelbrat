// Bluetooth LE: WiFi provisioning and photos (docs/setup.html), and the Bluetooth console
// (Nordic UART Service, for any BLE terminal app).
//
// Bluetooth slows WiFi (it needs WiFi modem sleep), so it starts only when needed: no WiFi
// saved, WiFi unreachable for PB_WIFI_CONNECT_TIMEOUT_MS, `ble open` or a long press on BOOT,
// or always with `ble always on`. It switches itself off again (unless always on) once WiFi has
// been up for BLE_IDLE_OFF_MS with nothing connected over Bluetooth; Bluedroid cannot start
// twice in one boot, so asking for it after that restarts the camera with Bluetooth on.
#pragma once
#include <Arduino.h>

void bleBegin(const String& name);   // remembers the name; bleLoop() starts Bluetooth when needed
void bleRequest();                  // start Bluetooth now, if it is not on
bool bleOn();
bool bleStopped();                 // switched off this boot to give WiFi its speed back
const char* bleWhy();               // why it started: "always on", "no WiFi saved", "asked for", "WiFi out of reach"
void bleLoop();
void bleOpenWindow(uint32_t ms);
void bleClose();
bool bleSetupOpen();               // WiFi credentials (and locked commands) accepted over Bluetooth now
bool bleConnected();
bool bleAdvertising();
const String& bleName();
void bleNotifyStatus();            // push WiFi state to a connected setup page

// The Bluetooth console: bytes in from the phone, out to it. A new session number
// on every connect and disconnect, so nothing reaches the wrong client.
uint32_t bleCliSession();
int bleCliRead(char* buf, int max);
void bleCliPut(char c, uint32_t session);
