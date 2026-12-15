// Network: WiFi (station with access point fallback), mDNS, the HTTP API on port 80,
// Server-Sent Events (/api/events) and the WebSocket console (/ws).
#pragma once
#include <Arduino.h>

#include "core/json.h"

void netBegin();
void netLoop();

// ---- WiFi ----
const char* netStateText();     // "connected", "connecting", "access point", "offline"
bool netStaConnected();
bool netApActive();
String netIp();                 // station address, "" if not connected
String netApIp();               // access point address, "" if off
String netApSsid();
String netSsid();               // the saved network
int netRssi();
const char* netLastError();     // why the last attempt to join failed, in words; "" when connected or none yet
int netLastErrorCode();
void netConnect(const String& ssid, const String& pass);   // saves and connects
void netForget();
bool netRetry();         // try the saved network again now; false when none is saved
bool netRetryPaused();   // not on the saved network, and not retrying while someone uses the access point
int netRetrySeconds();   // how often the saved network is tried: less often while the access point is on
bool netSetApPassword(const String& pass);   // saves it; restarts the access point with it if on (true then)
String netApPasswordInUse();     // what the running access point uses, "" when off (USB console only)
void netPowerSave(bool on);     // WiFi modem sleep: needed while Bluetooth runs, slower replies
void netSetAp(bool on);         // force the access point on, or back to automatic
bool netApForced();
void netUseApOnly();            // its own network only; the saved network stays saved (wifi connect leaves this)
bool netApOnly();
void netSettingsChanged();      // CORS etc.
void netWifiJson(pb::JsonWriter& w, bool withScan);
bool netScanStart();            // async; results in netWifiJson
void netScanPrint(Print& out);  // blocking scan (console)
bool netScanning();

// ---- peers: other Pixelbrat cameras on the same WiFi, by mDNS ----
void netPeersJson(pb::JsonWriter& w);   // the last result; starts a scan in the background when stale
void netPeersPrint(Print& out);
String netScanCompact(size_t maxLen);   // [["ssid",rssi,secure],...] for Bluetooth

// ---- web clients ----
int netEventClients();
int netWsClients();
void netWsSend(uint32_t id, const char* text, size_t len);   // loop task only
void netWsClose(uint32_t id);

// ---- access control ----
// A request may proceed: no password set, or the Authorization header (Basic, user
// name ignored) or the stream token carries it.
bool netAuthorized(const String& authHeader, const String& token);
String netStreamToken();        // "" when no password is set
