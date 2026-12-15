#include "net.h"

#include <AsyncTCP.h>
#include <ESPAsyncWebServer.h>
#include <ESPmDNS.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <mbedtls/base64.h>
#include <mbedtls/md.h>
#include <mbedtls/sha256.h>

#include <vector>

#include "ble.h"
#include "camera.h"
#include "cli.h"
#include "config.h"
#include "core/link.h"
#include "core/paths.h"
#include "core/resolutions.h"
#include "device.h"
#include "jobs.h"
#include "settings.h"
#include "storage.h"
#include "stream.h"
#include "web_assets.h"

#include <bitwrench_embedded.h>

using namespace pb;

static AsyncWebServer server(80);
static AsyncEventSource events("/api/events");
static AsyncWebSocket ws("/ws");

// =====================================================================================
// WiFi
// =====================================================================================

static bool apOn = false, apForced = false, wasConnected = false, mdnsUp = false;
static uint32_t staAttemptMs = 0, connectedSinceMs = 0, apRestartAt = 0;
static volatile int lastReason = 0;   // ESP-IDF disconnect reason of the last failed attempt, 0 when connected
static String apSsid;

struct Net {
  String ssid;
  int rssi;
  bool secure;
  int channel;
};
static std::vector<Net> scanResults;
static bool scanRunning = false;
static SemaphoreHandle_t scanLock;

bool netStaConnected() { return WiFi.status() == WL_CONNECTED; }
bool netApActive() { return apOn; }
bool netApForced() { return apForced; }
String netIp() { return netStaConnected() ? WiFi.localIP().toString() : String(); }
String netApIp() { return apOn ? WiFi.softAPIP().toString() : String(); }
String netApSsid() { return apSsid; }
String netSsid() { return settings.ssid; }
int netRssi() { return netStaConnected() ? WiFi.RSSI() : 0; }
int netLastErrorCode() { return netStaConnected() || settings.apOnly ? 0 : lastReason; }
const char* netLastError() { return pb::wifiReasonText(netLastErrorCode()); }

const char* netStateText() {
  if (netStaConnected()) return "connected";
  if (settings.apOnly) return apOn ? "access point" : "offline";
  if (settings.ssid.length() && millis() - staAttemptMs < PB_WIFI_CONNECT_TIMEOUT_MS) return "connecting";
  if (apOn) return "access point";
  return settings.ssid.length() ? "connecting" : "offline";
}

static void startAp() {
  if (apOn) return;
  // Always with the station side, even with no network saved: Bluetooth needs WiFi modem sleep,
  // which only the station has, and IDF aborts (coex_core_enable) if Bluetooth starts on an AP alone.
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP(apSsid.c_str(), settings.apPass.c_str());
  apOn = true;
  deviceLog("access point \"%s\" on at %s", apSsid.c_str(), WiFi.softAPIP().toString().c_str());
  bleNotifyStatus();
}

static void stopAp() {
  if (!apOn) return;
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  apOn = false;
  deviceLog("access point off");
  bleNotifyStatus();
}

static void staBegin() {
  staAttemptMs = millis();
  if (!settings.ssid.length()) return;
  if (!apOn) WiFi.mode(WIFI_STA);
  WiFi.disconnect(false, false);
  WiFi.begin(settings.ssid.c_str(), settings.pass.c_str());
}

// Back from "its own network only" to joining the saved network (the choice is kept across restarts).
static void leaveApOnly() {
  if (!settings.apOnly) return;
  settings.apOnly = false;
  settingsSave();
}

void netConnect(const String& ssid, const String& pass) {
  leaveApOnly();
  settings.ssid = ssid;
  settings.pass = pass;
  settingsSaveSecrets();
  deviceLog("joining \"%s\"", ssid.c_str());
  wasConnected = false;
  lastReason = 0;
  staBegin();
  bleNotifyStatus();
}

bool netRetry() {
  if (!settings.ssid.length()) return false;
  leaveApOnly();
  deviceLog("trying \"%s\" again (saved password)", settings.ssid.c_str());
  wasConnected = false;
  lastReason = 0;
  staBegin();
  bleNotifyStatus();
  return true;
}

// While the access point is on, the saved network is tried less often: each try makes the radio
// leave the access point's channel for a few seconds, and a phone joining then fails its handshake
// and reports a wrong password.
int netRetrySeconds() { return (apOn ? PB_WIFI_RETRY_AP_MS : PB_WIFI_RETRY_MS) / 1000; }

bool netSetApPassword(const String& pass) {
  settings.apPass = pass;
  settingsSaveSecrets();
  deviceLog(apOn ? "access point password changed; restarting the access point with it" : "access point password changed");
  if (apOn) apRestartAt = millis() + 1500;   // after the reply that asked for it has gone out
  return apOn;
}

String netApPasswordInUse() {
  if (!apOn) return String();
  wifi_config_t cfg;
  if (esp_wifi_get_config(WIFI_IF_AP, &cfg) != ESP_OK) return String();
  char buf[65] = {0};
  memcpy(buf, cfg.ap.password, 64);
  return String(buf);
}

bool netRetryPaused() {
  return settings.ssid.length() && !settings.apOnly && !netStaConnected() && apOn && WiFi.softAPgetStationNum() > 0;
}

void netForget() {
  lastReason = 0;
  settingsClearWifi();
  WiFi.disconnect(false, true);
  deviceLog("WiFi credentials erased");
  bleNotifyStatus();
}

void netPowerSave(bool on) {
  if (on && WiFi.getMode() == WIFI_AP) WiFi.mode(WIFI_AP_STA);   // modem sleep lives on the station side
  WiFi.setSleep(on);
}

void netSetAp(bool on) {
  apForced = on;
  if (on) startAp();
  else if (settings.apOnly) netRetry();   // back to automatic: join the saved network again
}

void netUseApOnly() {
  apForced = false;
  if (!settings.apOnly) {
    settings.apOnly = true;
    settingsSave();
  }
  wasConnected = false;                   // leaving on purpose: no "connection lost; retrying"
  if (WiFi.status() == WL_CONNECTED || settings.ssid.length()) WiFi.disconnect(false, false);
  lastReason = 0;
  startAp();
  if (settings.ssid.length())
    deviceLog("using its own network only; \"%s\" stays saved (wifi connect joins it again)", settings.ssid.c_str());
  else
    deviceLog("using its own network only");
  bleNotifyStatus();
}

bool netApOnly() { return settings.apOnly; }

static void startMdns() {
  if (mdnsUp) return;
  if (!MDNS.begin(settings.name.c_str())) return;
  MDNS.setInstanceName(settings.name.c_str());
  MDNS.addService("http", "tcp", 80);
  MDNS.addService("pixelbrat", "tcp", 80);
  MDNS.addServiceTxt("pixelbrat", "tcp", "fw", PB_VERSION);
  MDNS.addServiceTxt("pixelbrat", "tcp", "board", deviceBoard().name);
  MDNS.addServiceTxt("pixelbrat", "tcp", "sensor", cameraSensorName());
  MDNS.addServiceTxt("pixelbrat", "tcp", "stream", String(PB_STREAM_PORT));
  MDNS.addServiceTxt("pixelbrat", "tcp", "api", "/api");
  mdnsUp = true;
}

// ---- peers ----
// mDNS queries block for a second or two, so they run in a task of their own; readers get the last
// result at once. A scan starts when someone asks and the last one is older than PEERS_STALE_MS.
#define PEERS_STALE_MS 30000
struct Peer {
  String name, ip, fw, board, sensor;
  uint16_t port, stream;
};
static std::vector<Peer> peers;
static SemaphoreHandle_t peersLock;
static uint32_t peersAtMs = 0;
static volatile bool peersScanning = false;
static bool peersEver = false;

static void peersTask(void*) {
  std::vector<Peer> found;
  if (mdnsUp && netStaConnected()) {
    int n = MDNS.queryService("pixelbrat", "tcp");
    String self = netIp();
    for (int i = 0; i < n; i++) {
      Peer p;
      p.ip = MDNS.IP(i).toString();
      if (p.ip == self) continue;
      p.name = MDNS.hostname(i);
      if (p.name.endsWith(".local")) p.name.remove(p.name.length() - 6);
      p.port = MDNS.port(i);
      p.fw = MDNS.txt(i, "fw");
      p.board = MDNS.txt(i, "board");
      p.sensor = MDNS.txt(i, "sensor");
      p.stream = (uint16_t)MDNS.txt(i, "stream").toInt();
      found.push_back(p);
    }
  }
  xSemaphoreTake(peersLock, portMAX_DELAY);
  peers.swap(found);
  peersAtMs = millis();
  peersEver = true;
  xSemaphoreGive(peersLock);
  peersScanning = false;
  vTaskDelete(nullptr);
}

static void peersMaybeScan() {
  if (peersScanning || !mdnsUp || !netStaConnected()) return;
  if (peersEver && millis() - peersAtMs < PEERS_STALE_MS) return;
  peersScanning = true;
  if (xTaskCreatePinnedToCore(peersTask, "peers", 4096, nullptr, 1, nullptr, 0) != pdPASS) peersScanning = false;
}

void netPeersJson(JsonWriter& w) {
  peersMaybeScan();
  xSemaphoreTake(peersLock, portMAX_DELAY);
  w.beginObject().key("peers").beginArray();
  for (const Peer& p : peers) {
    w.beginObject()
        .kv("name", p.name.c_str())
        .kv("host", (p.name + ".local").c_str())
        .kv("ip", p.ip.c_str())
        .kv("port", (unsigned)p.port)
        .kv("fw", p.fw.c_str())
        .kv("board", p.board.c_str())
        .kv("sensor", p.sensor.c_str())
        .kv("stream", (unsigned)(p.stream ? p.stream : PB_STREAM_PORT))
        .endObject();
  }
  w.endArray();
  if (peersEver) w.kv("age_ms", (unsigned long)(millis() - peersAtMs)); else w.key("age_ms").null();
  w.kv("scanning", (bool)peersScanning).endObject();
  xSemaphoreGive(peersLock);
}

void netPeersPrint(Print& out) {
  peersMaybeScan();
  if (!netStaConnected()) { out.println("not on a WiFi network: no peers to find"); return; }
  xSemaphoreTake(peersLock, portMAX_DELAY);
  if (!peersEver) out.println("looking for other cameras; try again in a few seconds");
  else if (peers.empty()) out.println("no other Pixelbrat cameras found on this network");
  for (const Peer& p : peers)
    out.printf("%-20s %-15s fw %-8s %s, %s\n", p.name.c_str(), p.ip.c_str(), p.fw.c_str(), p.board.c_str(), p.sensor.c_str());
  if (peersEver) out.printf("(%lu s ago%s)\n", (unsigned long)((millis() - peersAtMs) / 1000), peersScanning ? ", looking again" : "");
  xSemaphoreGive(peersLock);
}

static void wifiLoop() {
  bool conn = netStaConnected();
  uint32_t now = millis();
  if (conn && !wasConnected) {
    wasConnected = true;
    connectedSinceMs = now;
    deviceLog("WiFi connected to \"%s\": http://%s/ (http://%s.local/)", settings.ssid.c_str(),
              WiFi.localIP().toString().c_str(), settings.name.c_str());
    if (settings.ntp) configTime(0, 0, "pool.ntp.org");
    bleNotifyStatus();
  } else if (!conn && wasConnected) {
    wasConnected = false;
    staAttemptMs = now;
    deviceLog("WiFi connection lost; retrying");
    bleNotifyStatus();
  }
  if (settings.apOnly) {
    if (!apOn) startAp();
  } else if (!conn && settings.ssid.length()) {
    // Retry every 30 s, but not while someone is using the access point: a station
    // attempt makes the radio hop channels and drops them.
    if (now - staAttemptMs > (uint32_t)netRetrySeconds() * 1000 && (!apOn || WiFi.softAPgetStationNum() == 0)) staBegin();
    if (settings.apFallback && !apOn && now - staAttemptMs > PB_WIFI_CONNECT_TIMEOUT_MS) startAp();
  }
  if (!settings.ssid.length() && settings.apFallback && !apOn) startAp();
  if (apOn && !apForced && !settings.apOnly) {
    bool noLongerNeeded = conn && now - connectedSinceMs > 60000 && WiFi.softAPgetStationNum() == 0;
    if (noLongerNeeded || (!settings.apFallback && (conn || settings.ssid.length()))) stopAp();
  }
  if (apRestartAt && (int32_t)(now - apRestartAt) >= 0) {
    apRestartAt = 0;
    if (apOn) {
      WiFi.softAP(apSsid.c_str(), settings.apPass.c_str());
      deviceLog("access point \"%s\" restarted with its new password", apSsid.c_str());
      bleNotifyStatus();
    }
  }
  if (!mdnsUp && (conn || apOn)) startMdns();

  if (scanRunning) {
    int n = WiFi.scanComplete();
    if (n >= 0 || n == WIFI_SCAN_FAILED) {
      xSemaphoreTake(scanLock, portMAX_DELAY);
      scanResults.clear();
      for (int i = 0; i < n; i++) {
        String s = WiFi.SSID(i);
        if (!s.length()) continue;
        bool dup = false;
        for (auto& r : scanResults) dup |= r.ssid == s;
        if (!dup) scanResults.push_back({s, WiFi.RSSI(i), WiFi.encryptionType(i) != WIFI_AUTH_OPEN, WiFi.channel(i)});
      }
      xSemaphoreGive(scanLock);
      WiFi.scanDelete();
      scanRunning = false;
      bleNotifyStatus();
    }
  }
}

bool netScanStart() {
  if (scanRunning) return true;
  int r = WiFi.scanNetworks(true, false, false, 120);
  scanRunning = r == WIFI_SCAN_RUNNING;
  return scanRunning;
}

bool netScanning() { return scanRunning; }

// A blocking scan (about 2 s) for the console; also refreshes the cached list.
void netScanPrint(Print& o) {
  if (scanRunning) { o.println("a scan is already running; try again in a moment"); return; }
  int n = WiFi.scanNetworks(false, false, false, 120);
  xSemaphoreTake(scanLock, portMAX_DELAY);
  scanResults.clear();
  for (int i = 0; i < n; i++) {
    String s = WiFi.SSID(i);
    if (!s.length()) continue;
    bool dup = false;
    for (auto& r : scanResults) dup |= r.ssid == s;
    if (!dup) scanResults.push_back({s, WiFi.RSSI(i), WiFi.encryptionType(i) != WIFI_AUTH_OPEN, WiFi.channel(i)});
  }
  for (auto& r : scanResults)
    o.printf("  %-32s %4d dBm  ch %-2d %s\n", r.ssid.c_str(), r.rssi, r.channel, r.secure ? "" : "open");
  if (scanResults.empty()) o.println("  (no networks found)");
  xSemaphoreGive(scanLock);
  WiFi.scanDelete();
}

String netScanCompact(size_t maxLen) {
  JsonWriter w;
  w.beginArray();
  xSemaphoreTake(scanLock, portMAX_DELAY);
  for (auto& r : scanResults) {
    size_t before = w.text().size();
    w.beginArray().str(r.ssid.c_str()).num(r.rssi).num(r.secure ? 1 : 0).endArray();
    if (w.text().size() + 1 > maxLen) {   // drop the one that did not fit
      w.text().resize(before);
      if (w.text().back() == ',') w.text().pop_back();
      break;
    }
  }
  xSemaphoreGive(scanLock);
  std::string t = w.text();
  t += ']';
  return String(t.c_str());
}

void netWifiJson(JsonWriter& w, bool withScan) {
  bool conn = netStaConnected();
  w.beginObject()
      .kv("state", netStateText())
      .kv("ssid", settings.ssid.c_str())
      .kv("saved", settings.ssid.length() > 0)
      .kv("retry_s", netRetrySeconds())
      .kv("retry_paused", netRetryPaused())
      .kv("connected", conn)
      .kv("ip", netIp().c_str())
      .kv("rssi", netRssi())
      .kv("last_error", netLastError())
      .kv("channel", conn ? (int)WiFi.channel() : 0)
      .kv("mac", WiFi.macAddress().c_str())
      .kv("hostname", (settings.name + ".local").c_str())
      .kv("ap_fallback", settings.apFallback)
      .kv("ap_only", settings.apOnly)
      .key("ap")
      .beginObject()
      .kv("active", apOn)
      .kv("forced", apForced)
      .kv("ssid", apSsid.c_str())
      .kv("ip", netApIp().c_str())
      .kv("clients", apOn ? (int)WiFi.softAPgetStationNum() : 0)
      .endObject()
      .kv("scanning", scanRunning);
  if (withScan) {
    w.key("networks").beginArray();
    xSemaphoreTake(scanLock, portMAX_DELAY);
    for (auto& r : scanResults)
      w.beginObject().kv("ssid", r.ssid.c_str()).kv("rssi", r.rssi).kv("secure", r.secure).kv("channel", r.channel).endObject();
    xSemaphoreGive(scanLock);
    w.endArray();
  }
  w.endObject();
}

void netSettingsChanged() {}

// =====================================================================================
// Access control
// =====================================================================================

String netStreamToken() {
  if (!settings.authPass.length()) return "";
  // HMAC-SHA256 under the camera's own random key (settings.tokenKey), not a plain hash of the
  // password: a leaked token cannot be brute-forced back to the password off the camera.
  String in = String("pixelbrat-stream:") + settings.authPass;
  uint8_t h[32];
  mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), settings.tokenKey, sizeof settings.tokenKey,
                  (const uint8_t*)in.c_str(), in.length(), h);
  char hex[33];
  for (int i = 0; i < 16; i++) sprintf(hex + 2 * i, "%02x", h[i]);
  return String(hex);
}

bool netAuthorized(const String& auth, const String& token) {
  if (!settings.authPass.length()) return true;
  if (token.length() && pb::constEq(token.c_str(), netStreamToken().c_str())) return true;
  if (!auth.startsWith("Basic ") && !auth.startsWith("basic ")) return false;
  String b64 = auth.substring(6);
  b64.trim();
  unsigned char out[160];
  size_t n = 0;
  if (mbedtls_base64_decode(out, sizeof out - 1, &n, (const unsigned char*)b64.c_str(), b64.length()) != 0) return false;
  out[n] = 0;
  const char* colon = strchr((const char*)out, ':');   // user name ignored
  return colon && pb::constEq(colon + 1, settings.authPass.c_str());
}

static bool authorizedReq(AsyncWebServerRequest* r) {
  if (!settings.authPass.length()) return true;
  // The stream token opens the stream and nothing else: on this port only GET /stream (which
  // redirects to the stream on port 81) takes it. Elsewhere it would let a leaked stream URL
  // use the whole API, and change WiFi or the password.
  bool streamReq = r->method() == HTTP_GET && r->url() == "/stream";
  String token = streamReq && r->hasParam("token") ? r->getParam("token")->value() : String();
  return netAuthorized(r->header("Authorization"), token);
}

// A browser on another site may not change anything: its Origin must match the Host it
// talks to (unless CORS is turned on for other web apps), and POST bodies must be JSON,
// which a plain cross-site form cannot send.
static bool originOk(AsyncWebServerRequest* r, bool strict) {
  if (!r->hasHeader("Origin")) return true;
  if (settings.cors && !strict) return true;
  String o = r->header("Origin");
  return o == String("http://") + r->host();
}

// Through the camera's own access point, or with a password set (so the request was
// authenticated), a web client may change WiFi, the name, the password and the board.
static bool trustedReq(AsyncWebServerRequest* r) {
  if (settings.authPass.length()) return true;
  return apOn && r->client() && r->client()->localIP() == WiFi.softAPIP();
}

static void addCommonHeaders(AsyncWebServerResponse* res) {
  res->addHeader("Cache-Control", "no-store");
  res->addHeader("X-Content-Type-Options", "nosniff");
  if (settings.cors) res->addHeader("Access-Control-Allow-Origin", "*");
}

static void sendJson(AsyncWebServerRequest* r, int code, const std::string& j) {
  AsyncWebServerResponse* res = r->beginResponse(code, "application/json", j.c_str());
  addCommonHeaders(res);
  r->send(res);
}

static void sendError(AsyncWebServerRequest* r, int code, const String& msg) {
  JsonWriter w;
  w.beginObject().kv("ok", false).kv("error", msg.c_str()).endObject();
  sendJson(r, code, w.text());
}

// Who made a change from the web, for the consoles' announcements.
static void announce(AsyncWebServerRequest* r, const char* fmt, ...) __attribute__((format(printf, 2, 3)));
static void announce(AsyncWebServerRequest* r, const char* fmt, ...) {
  char what[140];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(what, sizeof what, fmt, ap);
  va_end(ap);
  String ip = r->client() ? r->client()->remoteIP().toString() : String("?");
  cliAnnounce(ORIGIN_WEB, "web (%s): %s", ip.c_str(), what);
}
static void sendOk(AsyncWebServerRequest* r, const char* key = nullptr, const std::string& doc = "") {
  JsonWriter w;
  w.beginObject().kv("ok", true);
  if (key) w.key(key).raw(doc.c_str());
  w.endObject();
  sendJson(r, 200, w.text());
}

// =====================================================================================
// Request bodies (JSON, up to 8 KB)
// =====================================================================================

static void collectBody(AsyncWebServerRequest* r, uint8_t* data, size_t len, size_t index, size_t total) {
  if (total > 8192) return;
  if (index == 0) {
    if (r->_tempObject) free(r->_tempObject);
    r->_tempObject = calloc(total + 1, 1);
  }
  if (r->_tempObject && index + len <= total) memcpy((char*)r->_tempObject + index, data, len);
}

static const char* bodyOf(AsyncWebServerRequest* r) { return r->_tempObject ? (const char*)r->_tempObject : ""; }

typedef std::function<void(AsyncWebServerRequest*, JsonReader&)> JsonHandler;

static void onJson(const char* path, WebRequestMethodComposite method, JsonHandler fn) {
  server.on(
      path, method,
      [fn](AsyncWebServerRequest* r) {
        if (!r->contentType().startsWith("application/json")) {
          sendError(r, 415, "send JSON with Content-Type: application/json");
          return;
        }
        JsonReader j(bodyOf(r));
        if (!j.valid()) {
          sendError(r, 400, "the body must be a JSON object");
          return;
        }
        fn(r, j);
      },
      nullptr, collectBody);
}

static String param(AsyncWebServerRequest* r, const char* name, const char* def = "") {
  return r->hasParam(name) ? r->getParam(name)->value() : String(def);
}

// A JSON value as console-style text: strings unquoted, the rest as written.
static String valueText(JsonReader& j, size_t i) {
  std::string raw = j.rawAt(i), s;
  if (!raw.empty() && raw[0] == '"' && jsonUnquote(raw.c_str(), raw.size(), s)) return String(s.c_str());
  if (!raw.empty() && raw[0] == '[') {   // [w, h]
    String t = raw.c_str();
    t.replace("[", "");
    t.replace("]", "");
    t.replace(",", "x");
    t.replace(" ", "");
    return t;
  }
  return String(raw.c_str());
}

static long numOr(JsonReader& j, const char* k, long def) {
  long v;
  return j.getInt(k, v) ? v : def;
}

// =====================================================================================
// Routes
// =====================================================================================

static void routes() {
  // ---- the web app ----
  for (size_t i = 0; i < WEB_ASSET_COUNT; i++) {
    const WebAsset* a = &WEB_ASSETS[i];
    auto serve = [a](AsyncWebServerRequest* r) {
      AsyncWebServerResponse* res = r->beginResponse(200, a->mime, a->data, a->len);
      res->addHeader("Content-Encoding", "gzip");
      res->addHeader("Cache-Control", "no-cache");
      res->addHeader("X-Content-Type-Options", "nosniff");
      // The page must not be framed by another site (clickjacking a camera's controls).
      res->addHeader("X-Frame-Options", "DENY");
      res->addHeader("Content-Security-Policy", "frame-ancestors 'none'");
      res->addHeader("Referrer-Policy", "no-referrer");
      r->send(res);
    };
    server.on(a->path, HTTP_GET, serve);
    if (strcmp(a->path, "/index.html") == 0) server.on("/", HTTP_GET, serve);
  }

  server.on("/bitwrench.js", HTTP_GET, [](AsyncWebServerRequest* r) {
    AsyncWebServerResponse* res = r->beginResponse(200, "application/javascript", bitwrench_js_gz, bitwrench_js_gz_len);
    res->addHeader("Content-Encoding", "gzip");
    res->addHeader("Cache-Control", "max-age=86400");
    r->send(res);
  });

  // ---- discovery and state ----
  server.on("/api/info", HTTP_GET, [](AsyncWebServerRequest* r) { sendJson(r, 200, deviceInfoJson()); });
  server.on("/api/capabilities", HTTP_GET, [](AsyncWebServerRequest* r) { sendJson(r, 200, deviceCapabilitiesJson()); });
  server.on("/api/status", HTTP_GET, [](AsyncWebServerRequest* r) { sendJson(r, 200, deviceStatusJson()); });
  server.on("/api/stats", HTTP_GET, [](AsyncWebServerRequest* r) { sendJson(r, 200, deviceStatsJson()); });
  server.on("/api/resolutions", HTTP_GET, [](AsyncWebServerRequest* r) { sendJson(r, 200, deviceResolutionsJson()); });
  server.on("/api/framerates", HTTP_GET, [](AsyncWebServerRequest* r) { sendJson(r, 200, deviceFrameratesJson()); });
  server.on("/api/help", HTTP_GET, [](AsyncWebServerRequest* r) {
    sendJson(r, 200, deviceHelpJson(param(r, "topic").c_str()));
  });

  // ---- camera ----
  server.on("/api/camera", HTTP_GET, [](AsyncWebServerRequest* r) { sendJson(r, 200, deviceCameraJson()); });
  onJson("/api/camera", HTTP_POST, [](AsyncWebServerRequest* r, JsonReader& j) {
    JsonWriter errs;
    errs.beginObject();
    bool ok = true;
    {
      DeviceGuard g;
      // Resolution first: some controls depend on it.
      for (int pass = 0; pass < 2; pass++)
        for (size_t i = 0; i < j.count(); i++) {
          std::string k = j.keyAt(i);
          if ((k == "resolution") != (pass == 0)) continue;
          String err;
          String v = valueText(j, i);
          if (!deviceApplyCamera(k.c_str(), v.c_str(), err)) {
            errs.kv(k.c_str(), err.c_str());
            ok = false;
          } else {
            // as the console says it
            if (k == "resolution") announce(r, "cam resolution video %s", v.c_str());
            else if (k == "still_resolution") announce(r, "cam resolution photo %s", v.c_str());
            else announce(r, "cam %s %s", k.c_str(), v.c_str());
          }
        }
      settingsSaveSoon();
    }
    errs.endObject();
    JsonWriter w;
    w.beginObject().kv("ok", ok).key("errors").raw(errs.text().c_str()).key("camera").raw(deviceCameraJson().c_str()).endObject();
    sendJson(r, ok ? 200 : 400, w.text());
  });

  // ---- frames ----
  server.on("/api/stream", HTTP_GET, [](AsyncWebServerRequest* r) {
    String host = r->host();
    int colon = host.indexOf(':');
    if (colon >= 0) host = host.substring(0, colon);
    String token = netStreamToken();
    String url = "http://" + host + ":" + PB_STREAM_PORT + "/stream" + (token.length() ? "?token=" + token : "");
    JsonWriter w;
    w.beginObject().kv("url", url.c_str()).kv("port", PB_STREAM_PORT).kv("enabled", streamEnabled());
    w.kv("clients", streamClients()).kv("max_clients", PB_MAX_STREAM_CLIENTS).endObject();
    sendJson(r, 200, w.text());
  });
  server.on("/stream", HTTP_GET, [](AsyncWebServerRequest* r) {
    String host = r->host();
    int colon = host.indexOf(':');
    if (colon >= 0) host = host.substring(0, colon);
    String q;
    for (const char* k : {"fps", "token"})
      if (r->hasParam(k)) q += String(q.length() ? "&" : "?") + k + "=" + r->getParam(k)->value();
    if (!r->hasParam("token") && netStreamToken().length()) q += String(q.length() ? "&" : "?") + "token=" + netStreamToken();
    r->redirect("http://" + host + ":" + PB_STREAM_PORT + "/stream" + q);
  });
  server.on("/capture", HTTP_GET, [](AsyncWebServerRequest* r) {
    if (!cameraOk()) { sendError(r, 503, String("camera not available: ") + cameraError()); return; }
    // A photo at the photo size by default; still=0 for the latest stream frame (fast, for
    // clients that poll, like the web app's filters when the stream cannot be read).
    FrameRef f;
    String saved, err;
    if (param(r, "still") != "0") {
      f = cameraCaptureStill(err);
    } else {
      cameraPoke();
      f = param(r, "fresh") == "1" ? cameraWaitNewer(cameraLatest().seq(), 1500) : cameraLatest();
      if (!f) f = cameraWaitNewer(0, 1500);
    }
    if (!f) { sendError(r, 503, err.length() ? err : String("no frame from the camera")); return; }
    err = "";
    if (param(r, "save") == "1") {
      DeviceGuard g;
      photoSave(f, PB_DIR_PHOTOS, saved, err);
    }
    FrameRef keep = f;
    AsyncWebServerResponse* res = r->beginResponse("image/jpeg", f.len(), [keep](uint8_t* buf, size_t max, size_t index) -> size_t {
      if (index >= keep.len()) return 0;
      size_t n = keep.len() - index < max ? keep.len() - index : max;
      memcpy(buf, keep.data() + index, n);
      return n;
    });
    addCommonHeaders(res);
    char ts[32];
    snprintf(ts, sizeof ts, "%lld.%06lld", f.tsUs() / 1000000, f.tsUs() % 1000000);
    res->addHeader("X-Frame-Seq", String(f.seq()));
    res->addHeader("X-Timestamp", ts);
    int64_t nowMs = deviceEpochMs();
    if (nowMs >= pb::kClockValidMs)   // the frame's time on the wall clock: now, less its age
      res->addHeader("X-Epoch-Ms", String((double)(nowMs - (esp_timer_get_time() - f.tsUs()) / 1000), 0));
    res->addHeader("X-Frame-Size", String(f.width()) + "x" + f.height());
    res->addHeader("Content-Disposition", "inline; filename=\"capture.jpg\"");
    if (saved.length()) res->addHeader("X-Saved-Path", saved);
    if (err.length()) res->addHeader("X-Save-Error", err);
    res->addHeader("Access-Control-Expose-Headers", "X-Frame-Seq, X-Timestamp, X-Epoch-Ms, X-Frame-Size, X-Saved-Path, X-Save-Error");
    r->send(res);
  });

  // ---- storage and files ----
  server.on("/api/storage", HTTP_GET, [](AsyncWebServerRequest* r) {
    JsonWriter w;
    storageJson(w);
    sendJson(r, 200, w.text());
  });
  server.on("/api/files", HTTP_GET, [](AsyncWebServerRequest* r) {
    JsonWriter w;
    String err;
    if (!storageList(param(r, "path", "/").c_str(), param(r, "offset", "0").toInt(), param(r, "limit", "500").toInt(), w, err)) {
      sendError(r, storageMounted() ? 404 : 503, err);
      return;
    }
    sendJson(r, 200, w.text());
  });
  server.on("/files/*", HTTP_GET, [](AsyncWebServerRequest* r) {
    char p[PATH_MAX_LEN + 1];
    if (!storageMounted()) { sendError(r, 503, "no SD card mounted"); return; }
    if (!pathSanitize(r->url().substring(6).c_str(), p, sizeof p)) { sendError(r, 400, "bad path"); return; }
    bool dir;
    uint64_t size;
    if (!storageStat(p, dir, size)) { sendError(r, 404, "not found"); return; }
    if (dir) { sendError(r, 400, "a directory: list it with /api/files?path=..."); return; }
    AsyncWebServerResponse* res = r->beginResponse(storageFs(), p, mimeFor(p), param(r, "download") == "1");
    if (settings.cors) res->addHeader("Access-Control-Allow-Origin", "*");
    res->addHeader("X-Content-Type-Options", "nosniff");
    r->send(res);
  });
  server.on("/files/*", HTTP_DELETE, [](AsyncWebServerRequest* r) {
    String err;
    DeviceGuard g;
    if (!storageRemove(r->url().substring(6).c_str(), err)) { sendError(r, err == "not found" ? 404 : 400, err); return; }
    announce(r, "fs rm %s", r->url().substring(6).c_str());
    sendOk(r);
  });

  // ---- jobs ----
  server.on("/api/record", HTTP_GET, [](AsyncWebServerRequest* r) {
    JsonWriter w;
    recordJson(w);
    sendJson(r, 200, w.text());
  });
  onJson("/api/record", HTTP_POST, [](AsyncWebServerRequest* r, JsonReader& j) {
    std::string action;
    j.getString("action", action);
    String err;
    {
      DeviceGuard g;
      if (action == "start") {
        int secs = numOr(j, "seconds", 0), fps = numOr(j, "fps", settings.recFps);
        if (!recordStart(secs, fps, PB_DIR_VIDEOS, err)) {
          sendError(r, 409, err);
          return;
        }
        announce(r, "record start %d %d", secs, fps);
      } else if (action == "stop") {
        recordStop("stopped");
        announce(r, "record stop");
      } else {
        sendError(r, 400, "action must be start or stop");
        return;
      }
    }
    JsonWriter w;
    recordJson(w);
    sendOk(r, "record", w.text());
  });
  server.on("/api/timelapse", HTTP_GET, [](AsyncWebServerRequest* r) {
    JsonWriter w;
    timelapseJson(w);
    sendJson(r, 200, w.text());
  });
  onJson("/api/timelapse", HTTP_POST, [](AsyncWebServerRequest* r, JsonReader& j) {
    std::string action;
    j.getString("action", action);
    {
      DeviceGuard g;
      if (action == "start") {
        TimelapsePlan p;
        p.intervalMs = numOr(j, "interval_ms", settings.tlInterval);
        p.count = numOr(j, "count", settings.tlCount);
        p.durationS = numOr(j, "duration_s", settings.tlDuration);
        double at = 0;   // epoch ms does not fit a 32-bit long; a double holds it exactly
        if (j.getNumber("at_ms", at)) p.atMs = (int64_t)at;
        j.getBool("align", p.align);
        String err;
        if (!timelapseStart(p, err)) { sendError(r, 409, err); return; }
        settings.tlInterval = p.intervalMs;
        settings.tlCount = p.count;
        settings.tlDuration = p.durationS;
        settingsSaveSoon();
        if (p.atMs)
          announce(r, "timelapse start %lu %lu %lu at=%.0f", (unsigned long)p.intervalMs, (unsigned long)p.count,
                   (unsigned long)p.durationS, (double)p.atMs);
        else
          announce(r, "timelapse start %lu %lu %lu%s", (unsigned long)p.intervalMs, (unsigned long)p.count,
                   (unsigned long)p.durationS, p.align ? " align" : "");
      } else if (action == "stop") {
        timelapseStop("stopped");
        announce(r, "timelapse stop");
      } else {
        sendError(r, 400, "action must be start or stop");
        return;
      }
    }
    JsonWriter w;
    timelapseJson(w);
    sendOk(r, "timelapse", w.text());
  });
  server.on("/api/motion", HTTP_GET, [](AsyncWebServerRequest* r) {
    JsonWriter w;
    motionJson(w);
    sendJson(r, 200, w.text());
  });
  onJson("/api/motion", HTTP_POST, [](AsyncWebServerRequest* r, JsonReader& j) {
    {
      DeviceGuard g;
      bool b;
      double d;
      std::string s;
      if (j.getBool("enabled", b)) settings.motionOn = b;
      if (j.getNumber("threshold", d)) settings.mThreshold = constrain((int)d, 1, 255);
      if (j.getNumber("area", d)) settings.mArea = constrain((float)d, 0.1f, 100.0f);
      if (j.getNumber("cooldown_s", d)) settings.mCooldownS = constrain((int)d, 0, 3600);
      if (j.getNumber("interval_ms", d)) settings.mIntervalMs = constrain((int)d, 50, 10000);
      if (j.getNumber("clip_s", d)) settings.mClipS = constrain((int)d, 1, 600);
      if (j.getString("action", s)) {
        if (s == "event") settings.mAction = MA_EVENT;
        else if (s == "photo") settings.mAction = MA_PHOTO;
        else if (s == "clip") settings.mAction = MA_CLIP;
        else { sendError(r, 400, "action must be event, photo or clip"); return; }
      }
      if (j.getRaw("roi", s)) {
        float v[4] = {0, 0, 1, 1};
        if (s != "null" && sscanf(s.c_str(), "[%f ,%f ,%f ,%f ]", &v[0], &v[1], &v[2], &v[3]) != 4) {
          sendError(r, 400, "roi must be [x, y, w, h] (fractions 0-1) or null");
          return;
        }
        for (int i = 0; i < 4; i++) settings.roi[i] = constrain(v[i], 0.0f, 1.0f);
      }
      motionApply();
      settingsSaveSoon();
    }
    announce(r, "changed motion detection (motion status)");
    JsonWriter w;
    motionJson(w);
    sendOk(r, "motion", w.text());
  });

  // ---- network and configuration ----
  server.on("/api/wifi", HTTP_GET, [](AsyncWebServerRequest* r) {
    if (param(r, "scan") == "1") netScanStart();
    JsonWriter w;
    netWifiJson(w, true);
    sendJson(r, 200, w.text());
  });
  onJson("/api/wifi", HTTP_POST, [](AsyncWebServerRequest* r, JsonReader& j) {
    if (!trustedReq(r)) {
      sendError(r, 403, "changing WiFi from the web needs a password set (auth set) or the camera's own access point");
      return;
    }
    DeviceGuard g;
    std::string ssid, pass;
    bool b;
    if (j.getBool("forget", b) && b) {
      netForget();
      announce(r, "wifi forget");
    }
    if (j.getBool("retry", b) && b) {
      if (!netRetry()) { sendError(r, 400, "no network is saved: send ssid and password"); return; }
      announce(r, "wifi connect");
    }
    if (j.getString("ssid", ssid)) {
      if (ssid.empty() || ssid.size() > 32) { sendError(r, 400, "ssid must be 1-32 characters"); return; }
      j.getString("password", pass);
      if (pass.size() > 63) { sendError(r, 400, "password must be at most 63 characters"); return; }
      netConnect(ssid.c_str(), pass.c_str());
      announce(r, "wifi connect \"%s\"%s", ssid.c_str(), pass.empty() ? "" : " ********");
    }
    if (j.getString("ap_password", pass)) {
      if (pass.size() < 8 || pass.size() > 63) { sendError(r, 400, "ap_password must be 8-63 characters"); return; }
      netSetApPassword(pass.c_str());
      announce(r, "wifi ap password ********");
    }
    if (j.getBool("ap_only", b)) {
      if (b) { netUseApOnly(); announce(r, "wifi ap only"); }
      else if (settings.apOnly) {
        if (settings.ssid.length()) netRetry(); else { settings.apOnly = false; settingsSave(); }
        announce(r, "wifi connect");
      }
    }
    if (j.getBool("ap", b)) {
      netSetAp(b);
      announce(r, "wifi ap %s", b ? "on" : "off");
    }
    JsonWriter w;
    netWifiJson(w, false);
    sendOk(r, "wifi", w.text());
  });
  server.on("/api/config", HTTP_GET, [](AsyncWebServerRequest* r) { sendJson(r, 200, deviceConfigJson()); });
  onJson("/api/config", HTTP_POST, [](AsyncWebServerRequest* r, JsonReader& j) {
    DeviceGuard g;
    std::string s;
    bool b;
    bool needsTrust = j.has("name") || j.has("ap_fallback");
    if (needsTrust && !trustedReq(r)) {
      sendError(r, 403, "changing the name or the access point needs a password set (auth set) or the camera's own access point");
      return;
    }
    if (j.getString("name", s)) {
      if (!settingsNameValid(s.c_str())) { sendError(r, 400, "name: letters, digits and '-', up to 24 characters"); return; }
      settings.name = s.c_str();
      settingsSaveSecrets();
    }
    if (j.getBool("ap_fallback", b)) settings.apFallback = b;
    if (j.getBool("cors", b)) settings.cors = b;
    if (j.getBool("ntp", b)) {
      settings.ntp = b;
      if (b && netStaConnected()) configTime(0, 0, "pool.ntp.org");
    }
    if (j.getBool("save", b) && b) settingsSave();
    else settingsSaveSoon();
    announce(r, "changed settings (config show)");
    sendOk(r, "config", deviceConfigJson());
  });
  server.on("/api/peers", HTTP_GET, [](AsyncWebServerRequest* r) {
    JsonWriter w;
    netPeersJson(w);
    sendJson(r, 200, w.text());
  });
  server.on("/api/time", HTTP_GET, [](AsyncWebServerRequest* r) {
    int64_t ms = deviceEpochMs();
    JsonWriter w;
    w.beginObject().kv("set", ms >= pb::kClockValidMs);
    if (ms >= pb::kClockValidMs) w.kv("epoch_ms", (long long)ms); else w.key("epoch_ms").null();
    w.kv("uptime_ms", (long long)(esp_timer_get_time() / 1000)).kv("ntp", settings.ntp).endObject();
    sendJson(r, 200, w.text());
  });
  onJson("/api/time", HTTP_POST, [](AsyncWebServerRequest* r, JsonReader& j) {
    double ms;
    if (!j.getNumber("epoch_ms", ms) || !clockValid((int64_t)(ms / 1000))) { sendError(r, 400, "epoch_ms: milliseconds since 1970 (UTC)"); return; }
    deviceSetEpochMs((int64_t)ms);
    JsonWriter w;
    w.beginObject().kv("ok", true).kv("epoch", (long long)deviceEpoch()).endObject();
    sendJson(r, 200, w.text());
  });
  onJson("/api/cli", HTTP_POST, [](AsyncWebServerRequest* r, JsonReader& j) {
    std::string cmd;
    if (!j.getString("cmd", cmd) || cmd.size() > 250) { sendError(r, 400, "send {\"cmd\": \"<command line>\"} (up to 250 characters)"); return; }
    Session s{ORIGIN_WEB, trustedReq(r)};
    announce(r, "%s", cmd.c_str());
    String out = cliRun(cmd.c_str(), s);
    JsonWriter w;
    w.beginObject().kv("ok", true).kv("cmd", cmd).kv("output", out.c_str()).endObject();
    sendJson(r, 200, w.text());
  });

  // The index of the API. ESPAsyncWebServer matches "/api" as a prefix (it also takes
  // "/api/status"), and tries handlers in the order they were added, so this goes after every
  // /api/... route and answers only "/api" itself.
  server.on("/api", HTTP_GET, [](AsyncWebServerRequest* r) {
    if (r->url() != "/api" && r->url() != "/api/") { sendError(r, 404, "no such API route: " + r->url() + " (GET /api lists them)"); return; }
    sendJson(r, 200, deviceApiJson());
  });

  // ---- live ----
  events.onConnect([](AsyncEventSourceClient* c) {
    c->send(deviceStatusJson().c_str(), "status", millis(), 2000);
  });
  server.addHandler(&events);

  ws.handleHandshake([](AsyncWebServerRequest* r) { return originOk(r, true); });
  ws.onEvent([](AsyncWebSocket*, AsyncWebSocketClient* c, AwsEventType t, void* arg, uint8_t* data, size_t len) {
    if (t == WS_EVT_CONNECT) {
      bool trusted = settings.authPass.length() || (apOn && c->client() && c->client()->localIP() == WiFi.softAPIP());
      if (!cliWsOpen(c->id(), trusted)) {
        c->text("too many web consoles are open; close one and reconnect\n");
        c->close();
      }
    } else if (t == WS_EVT_DISCONNECT) {
      cliWsClose(c->id());
    } else if (t == WS_EVT_DATA) {
      AwsFrameInfo* info = (AwsFrameInfo*)arg;
      // ENQ alone is the page's heartbeat: answer ACK, keep it out of the console.
      if (info->opcode == WS_TEXT && len == 1 && data[0] == 0x05) c->text("\x06");
      else if (info->opcode == WS_TEXT || info->opcode == WS_CONTINUATION) cliWsInput(c->id(), (const char*)data, len);
    }
  });
  server.addHandler(&ws);

  server.onNotFound([](AsyncWebServerRequest* r) { sendError(r, 404, "no such endpoint: see GET /api"); });
}

void netWsSend(uint32_t id, const char* text, size_t len) { ws.text(id, text, len); }
void netWsClose(uint32_t id) { ws.close(id); }
int netEventClients() { return events.count(); }
int netWsClients() { return ws.count(); }

void netBegin() {
  scanLock = xSemaphoreCreateMutex();
  peersLock = xSemaphoreCreateMutex();
  apSsid = settings.name == PB_HOSTNAME ? String(deviceId()) : settings.name;
  WiFi.persistent(false);
  WiFi.setAutoReconnect(false);   // wifiLoop() retries, gently around access point users
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(settings.name.c_str());
  // Full speed: no modem sleep. Modem sleep (WIFI_PS_MIN_MODEM) wakes only at the router's beacons, which
  // took replies from ~10 ms to 300-500 ms on a XIAO. Bluetooth needs it, though (IDF aborts in
  // coex_core_enable otherwise), so bleLoop() turns it on before starting Bluetooth (netPowerSave).
  WiFi.setSleep(false);
  WiFi.onEvent([](arduino_event_id_t, arduino_event_info_t info) {
    int r = info.wifi_sta_disconnected.reason;
    if (r != lastReason) {
      lastReason = r;
      deviceLog("WiFi: %s (reason %d)", pb::wifiReasonText(r), r);
      bleNotifyStatus();
    }
  }, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  WiFi.onEvent([](arduino_event_id_t, arduino_event_info_t) { lastReason = 0; }, ARDUINO_EVENT_WIFI_STA_GOT_IP);
  if (settings.ssid.length() && !settings.apOnly) staBegin();
  else staAttemptMs = millis();

  // Every request: the password (when set), then the origin check for anything that changes state.
  server.addMiddleware([](AsyncWebServerRequest* r, ArMiddlewareNext next) {
    if (r->method() == HTTP_OPTIONS) {
      AsyncWebServerResponse* res = r->beginResponse(204);
      if (settings.cors) {
        res->addHeader("Access-Control-Allow-Origin", "*");
        res->addHeader("Access-Control-Allow-Methods", "GET, POST, DELETE");
        res->addHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
        res->addHeader("Access-Control-Max-Age", "600");
      }
      r->send(res);
      return;
    }
    if (!authorizedReq(r)) {
      AsyncWebServerResponse* res = r->beginResponse(401, "application/json", "{\"ok\":false,\"error\":\"password required\"}");
      res->addHeader("WWW-Authenticate", "Basic realm=\"pixelbrat\"");
      r->send(res);
      return;
    }
    bool changes = r->method() == HTTP_POST || r->method() == HTTP_DELETE;
    if (changes && !originOk(r, false)) {
      sendError(r, 403, "cross-site request refused (turn on cors for other web apps)");
      return;
    }
    next();
  });
  routes();
  server.begin();
}

void netLoop() {
  wifiLoop();
  // Events from every task, sent from here.
  std::string ev, json;
  for (int i = 0; i < 16 && deviceNextEvent(ev, json); i++)
    if (events.count()) events.send(json.c_str(), ev.c_str(), millis());
  static uint32_t lastStatus = 0;
  if (millis() - lastStatus > 2000) {
    lastStatus = millis();
    if (events.count()) events.send(deviceStatusJson().c_str(), "status", millis());
    ws.cleanupClients(PB_MAX_WS_SESSIONS);
  }
}
