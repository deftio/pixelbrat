// Bluetooth LE: WiFi provisioning (docs/setup.html) and the Bluetooth console
// (Nordic UART Service, for any BLE terminal app). No images over Bluetooth.
#pragma once
#include <Arduino.h>

void bleBegin(const String& name);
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
