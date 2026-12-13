// Bluetooth: WiFi provisioning (docs/setup.html), photos, and the Bluetooth console.
//
// The camera is always discoverable, so the console works at any time. WiFi
// credentials are accepted only during a setup window: while no WiFi is saved, while
// WiFi is not connected, for the first minutes after boot, and for a few minutes after
// a long press on BOOT or `ble open`.
#include "ble.h"

#include <BLE2902.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <esp_gatt_common_api.h>

#include "camera.h"
#include "cli.h"
#include "stream.h"
#include "core/resolutions.h"
#include "config.h"
#include "core/json.h"
#include "core/link.h"
#include "device.h"
#include "net.h"
#include "settings.h"

// Keep in step with docs/setup.js (tests/js/consistency.test.mjs checks it).
#define SVC_UUID  "b7e10001-3c4d-4e8a-9f21-7069786c6272"
#define CH_SSID   "b7e10002-3c4d-4e8a-9f21-7069786c6272"   // write
#define CH_PASS   "b7e10003-3c4d-4e8a-9f21-7069786c6272"   // write only, never readable
#define CH_CMD    "b7e10004-3c4d-4e8a-9f21-7069786c6272"   // write: connect | forget | scan
#define CH_STATUS "b7e10005-3c4d-4e8a-9f21-7069786c6272"   // read + notify (JSON)
#define CH_NETS   "b7e10006-3c4d-4e8a-9f21-7069786c6272"   // read (JSON array of [ssid, rssi, secure])

// Photos: write a command (src/core/link.h: snap, resend, cancel, auth), read the info (JSON),
// and take the JPEG from data notifications (4-byte offset + bytes).
#define PH_SVC  "b7e10007-3c4d-4e8a-9f21-7069786c6272"
#define PH_CTRL "b7e10008-3c4d-4e8a-9f21-7069786c6272"   // write
#define PH_INFO "b7e10009-3c4d-4e8a-9f21-7069786c6272"   // read + notify (JSON)
#define PH_DATA "b7e1000a-3c4d-4e8a-9f21-7069786c6272"   // notify

// Console over Bluetooth: the Nordic UART Service, so any BLE terminal app works.
#define NUS_SVC "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define NUS_RX  "6e400002-b5a3-f393-e0a9-e50e24dcca9e"   // write: keystrokes / lines in
#define NUS_TX  "6e400003-b5a3-f393-e0a9-e50e24dcca9e"   // notify: console output

static BLEServer* srv;
static BLECharacteristic *chStatus, *chNets, *nusTx, *phInfo, *phData;
static uint16_t connId = 0;
static std::string nusIn, nusOut;
static portMUX_TYPE nusMux = portMUX_INITIALIZER_UNLOCKED;
static portMUX_TYPE nusOutMux = portMUX_INITIALIZER_UNLOCKED;
static portMUX_TYPE pendMux = portMUX_INITIALIZER_UNLOCKED;
static volatile uint32_t nusSession = 0;
static String name;
static bool advertising = false;
static volatile bool central = false;
static uint32_t windowUntil = 0;
static String pendingSsid, pendingPass;
static volatile bool doConnect = false, doForget = false, doRetry = false, doApPass = false, doApOnly = false, doScan = false, scanAsked = false;
static volatile bool statusDirty = false, refused = false;
static bool lastWindow = false;
static bool started = false;
static volatile bool wanted = false, doRestart = false;
static int8_t doAlways = -1;
static pb::Since wifiDown, idle;
static bool stopped = false;          // switched off to give WiFi its speed back; on again only after a restart
static volatile bool taskQuit = false, taskDone = false;
// Survives a software restart: "start Bluetooth at boot" (asked for after it was switched off).
RTC_NOINIT_ATTR static uint32_t bleAtBoot;
#define BLE_AT_BOOT_MAGIC 0xB1E0B007u
static const char* why = "";          // why Bluetooth started, for `ble` and status

// Photo transfer state. The command arrives on the Bluetooth stack's task; bleTask acts on it.
static portMUX_TYPE phMux = portMUX_INITIALIZER_UNLOCKED;
static char phCmd[96];
static volatile bool phPending = false;
static FrameRef photo;                 // the photo being sent; holds one frame slot until released
static uint32_t phCrc = 0, phOff = 0, phEnd = 0, phIdleMs = 0;
static bool phAuthed = false;          // this connection gave the web password (needed only when one is set)

const String& bleName() { return name; }
bool bleOn() { return started; }
bool bleStopped() { return stopped; }
void bleRequest() { wanted = true; }
const char* bleWhy() { return why; }
bool bleAdvertising() { return started && advertising && !central; }
bool bleConnected() { return central; }
void bleNotifyStatus() { statusDirty = true; }
void bleOpenWindow(uint32_t ms) { windowUntil = millis() + ms; wanted = true; statusDirty = true; }
void bleClose() { windowUntil = 0; statusDirty = true; }

bool bleSetupOpen() {
  return settings.ssid.isEmpty() || !netStaConnected() || millis() < BLE_BOOT_WINDOW_MS ||
         (int32_t)(windowUntil - millis()) > 0;
}

static std::string statusJson(bool refusedNow, bool details = true) {
  pb::JsonWriter w;
  w.beginObject()
      .kv("name", PB_NAME)
      .kv("fw", PB_VERSION)
      .kv("state", netStateText())
      .kv("ssid", settings.ssid.c_str())
      .kv("ip", netIp().c_str())
      .kv("host", settings.name.c_str())
      .kv("ap", netApActive())
      .kv("rssi", netRssi());
  if (*netLastError()) w.kv("why", netLastError());
  if (netApActive()) w.kv("ap_name", netApSsid().c_str());
  if (netApOnly()) w.kv("ap_only", true);
  else if (settings.ssid.length() && !netStaConnected()) w.kv("retry_s", netRetryPaused() ? 0 : netRetrySeconds());
  w.kv("camera", cameraOk() ? cameraSensorName() : "none");
  // What the camera is and what it is doing, for the Connect page: the board, the photo size
  // (photos over Bluetooth and /capture use it), the largest size the sensor offers, and the
  // measured rates. The camera slows down when nobody watches, so "fps" is low when idle.
  if (details) w.kv("board", deviceBoard().label);
  if (details && cameraOk()) {
    char buf[40];
    const pb::Resolution* r = pb::resByIndex(cameraStillFramesize());
    if (r) { snprintf(buf, sizeof buf, "%s %ux%u", r->name, r->w, r->h); w.kv("res", buf); }
    const pb::Resolution* v = pb::resByIndex(cameraFramesize());
    if (v) { snprintf(buf, sizeof buf, "%s %ux%u", v->name, v->w, v->h); w.kv("video", buf); }
    const pb::Resolution* m = pb::resByIndex(cameraMaxFramesize());
    if (m) { snprintf(buf, sizeof buf, "%s %ux%u", m->name, m->w, m->h); w.kv("max", buf); }
    w.kvReal("fps", cameraStats().fps, 1).kv("target", cameraFpsTarget()).kv("idle", cameraDemandCount() <= 0);
    StreamStats st = streamStats();
    w.kv("viewers", st.clients).kvReal("sent", st.fps, 1);
  }
  w.kv("always", settings.bleAlways);
  if (netScanning()) w.kv("scanning", true);
  w.kv("setup", bleSetupOpen());
  if (refusedNow) w.kv("refused", true);
  w.endObject();
  return w.text();
}

static void newConsoleSession() {
  portENTER_CRITICAL(&nusMux);
  portENTER_CRITICAL(&nusOutMux);
  nusIn.clear();
  nusOut.clear();
  nusSession++;
  portEXIT_CRITICAL(&nusOutMux);
  portEXIT_CRITICAL(&nusMux);
}

class ServerCb : public BLEServerCallbacks {
  void onConnect(BLEServer*, esp_ble_gatts_cb_param_t* param) override {
    newConsoleSession();
    central = true;
    connId = param->connect.conn_id;
    statusDirty = true;
  }
  void onDisconnect(BLEServer*) override {
    central = false;
    portENTER_CRITICAL(&phMux);
    strcpy(phCmd, "disconnect");
    phPending = true;
    portEXIT_CRITICAL(&phMux);
    advertising = false;
    newConsoleSession();
  }
};

class WriteCb : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* c) override {
    if (!bleSetupOpen()) { refused = true; statusDirty = true; return; }
    std::string v = c->getValue();
    std::string uuid = c->getUUID().toString();
    portENTER_CRITICAL(&pendMux);
    if (uuid == CH_SSID) pendingSsid = v.c_str();
    else if (uuid == CH_PASS) pendingPass = v.c_str();
    portEXIT_CRITICAL(&pendMux);
    if (uuid == CH_CMD) {
      while (!v.empty() && (v.back() == '\n' || v.back() == '\r' || v.back() == ' ')) v.pop_back();
      if (v == "connect") doConnect = true;
      else if (v == "forget") doForget = true;
      else if (v == "retry") doRetry = true;
      else if (v == "ap password") doApPass = true;
      else if (v == "ap only") doApOnly = true;   // its own network only; retry (or connect) leaves it   // the password characteristic holds it
      else if (v == "scan") doScan = true;
      else if (v == "restart") doRestart = true;
      else if (v == "always on") doAlways = 1;
      else if (v == "always off") doAlways = 0;
    }
  }
};

class NusRxCb : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* c) override {
    std::string v = c->getValue();
    portENTER_CRITICAL(&nusMux);
    if (nusIn.size() + v.size() < 2048) nusIn += v;
    portEXIT_CRITICAL(&nusMux);
  }
};

class PhotoCb : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* c) override {
    std::string v = c->getValue();
    while (!v.empty() && (v.back() == '\n' || v.back() == '\r')) v.pop_back();
    portENTER_CRITICAL(&phMux);
    if (!phPending) {   // one command at a time: a client waits for the info before the next
      strncpy(phCmd, v.c_str(), sizeof phCmd - 1);
      phCmd[sizeof phCmd - 1] = 0;
      phPending = true;
    }
    portEXIT_CRITICAL(&phMux);
  }
};

static void photoInfo(const char* state, const char* error = nullptr) {
  pb::JsonWriter w;
  w.beginObject().kv("state", state);
  if (error) w.kv("error", error);
  if (photo) {
    w.kv("size", (uint32_t)photo.len()).kv("crc", phCrc).kv("seq", photo.seq())
        .kv("width", (int)photo.width()).kv("height", (int)photo.height());
  }
  w.kv("password", settings.authPass.length() > 0).endObject();
  phInfo->setValue(w.text());
  if (central) phInfo->notify();
}

static bool phAnnounce = false;   // tell the other consoles once this photo is sent

static void photoCommand() {
  char cmd[96];
  portENTER_CRITICAL(&phMux);
  bool have = phPending;
  if (have) memcpy(cmd, phCmd, sizeof cmd);
  portEXIT_CRITICAL(&phMux);
  if (!have) return;
  if (strcmp(cmd, "disconnect") == 0) {
    photo.reset();
    phOff = phEnd = 0;
    phAuthed = false;
  } else {
    pb::PhotoCmd c = pb::parsePhotoCmd(cmd);
    bool locked = settings.authPass.length() && !phAuthed;
    if (c.kind == pb::PHOTO_AUTH) {
      phAuthed = settings.authPass.length() && pb::constEq(c.arg, settings.authPass.c_str());
      if (!phAuthed) vTaskDelay(pdMS_TO_TICKS(1000));   // slow down guessing
      photoInfo(phAuthed || !settings.authPass.length() ? "ready" : "error", phAuthed || !settings.authPass.length() ? nullptr : "wrong password");
    } else if (c.kind == pb::PHOTO_BAD) {
      photoInfo("error", "unknown command: snap, resend <offset> <length>, cancel, auth <password>");
    } else if (locked) {
      photoInfo("error", "password needed: this camera has a web password; send auth <password> first");
    } else if (c.kind == pb::PHOTO_SNAP) {
      photo.reset();
      phOff = phEnd = 0;
      if (!cameraOk()) {
        photoInfo("error", cameraError());
      } else {
        String err;
        photo = cameraCaptureStill(err);   // at the photo size, as /capture
        if (!photo) {
          photoInfo("error", err.c_str());
        } else {
          phCrc = pb::crc32(photo.data(), photo.len());
          phAnnounce = true;
          phOff = 0;
          phEnd = photo.len();
          photoInfo("sending");
        }
      }
    } else if (c.kind == pb::PHOTO_RESEND) {
      if (!photo || c.offset >= photo.len()) {
        photoInfo("error", "nothing to resend: snap first");
      } else {
        phOff = c.offset;
        phEnd = std::min<uint32_t>(photo.len(), c.offset + c.length);
        photoInfo("sending");
      }
    } else if (c.kind == pb::PHOTO_CANCEL) {
      phOff = phEnd = 0;
      photoInfo("ready");
    }
  }
  phIdleMs = millis();
  portENTER_CRITICAL(&phMux);
  phPending = false;
  portEXIT_CRITICAL(&phMux);
}

static void pumpPhoto() {
  if (!photo || phOff >= phEnd || !central) {
    // Give the frame slot back once the client has had time to ask for missing pieces.
    if (photo && phOff >= phEnd && millis() - phIdleMs > 20000) photo.reset();
    return;
  }
  uint16_t mtu = srv->getPeerMTU(connId);
  size_t cap = mtu > 23 ? std::min<size_t>(mtu - 3, 512) : 20;
  uint8_t buf[512];
  for (int k = 0; k < BLE_PHOTO_PER_TICK && phOff < phEnd; k++) {
    // Notifications are not acknowledged: send only while the stack has buffers, or it drops them.
    if (esp_ble_get_cur_sendable_packets_num(connId) < 2) break;
    size_t room = std::min<size_t>(cap, pb::kPhotoHeader + (phEnd - phOff));
    size_t n = pb::photoPacket(buf, room, photo.data(), photo.len(), phOff);
    if (!n) break;
    phData->setValue(buf, n);
    phData->notify();
    phOff += n - pb::kPhotoHeader;
  }
  if (phOff >= phEnd) {
    phIdleMs = millis();
    photoInfo("sent");
    if (photo && phAnnounce) cliAnnounce(ORIGIN_BLE, "bluetooth: photo %ux%u, %u KB sent (like cam capture)", photo.width(), photo.height(), (unsigned)(photo.len() / 1024));
    phAnnounce = false;   // once per photo, not again for each resend
  }
}

uint32_t bleCliSession() { return nusSession; }

int bleCliRead(char* buf, int max) {
  portENTER_CRITICAL(&nusMux);
  int n = std::min((int)nusIn.size(), max);
  if (n) {
    memcpy(buf, nusIn.data(), n);
    nusIn.erase(0, n);
  }
  portEXIT_CRITICAL(&nusMux);
  return n;
}

void bleCliPut(char c, uint32_t session) {
  if (!central) return;
  portENTER_CRITICAL(&nusOutMux);
  if (session == nusSession && nusOut.size() < 16384) nusOut += c;
  portEXIT_CRITICAL(&nusOutMux);
}

// Notifications are not flow-controlled: a few per tick, or the stack drops some.
static void pumpConsole() {
  if (!central) {
    portENTER_CRITICAL(&nusOutMux);
    nusOut.clear();
    portEXIT_CRITICAL(&nusOutMux);
    return;
  }
  uint16_t mtu = srv->getPeerMTU(connId);
  size_t chunk = mtu > 23 ? std::min<size_t>(mtu - 3, 509) : 20;
  uint8_t buf[512];
  for (int k = 0; k < BLE_NOTIFY_PER_TICK; k++) {
    size_t n;
    portENTER_CRITICAL(&nusOutMux);
    n = std::min(chunk, nusOut.size());
    memcpy(buf, nusOut.data(), n);
    nusOut.erase(0, n);
    portEXIT_CRITICAL(&nusOutMux);
    if (!n) break;
    nusTx->setValue(buf, n);
    nusTx->notify();
  }
}

static void bleTask(void*) {
  for (;;) {
    if (taskQuit) {
      taskDone = true;
      vTaskDelete(nullptr);
    }
    photoCommand();
    pumpConsole();
    pumpPhoto();
    vTaskDelay(pdMS_TO_TICKS(10));
  }
}

void bleBegin(const String& n) {
  name = n;
  wanted = settings.bleAlways || !settings.ssid.length();
  if (bleAtBoot == BLE_AT_BOOT_MAGIC) {   // restarted to bring Bluetooth back
    wanted = true;
    bleAtBoot = 0;
  }
}

// Bluedroid frees its memory on the way out and cannot start again in the same boot, so this is
// for the rest of the boot: asking for Bluetooth later restarts the camera with it on.
static void bleStop() {
  taskQuit = true;
  for (int i = 0; i < 50 && !taskDone; i++) vTaskDelay(pdMS_TO_TICKS(10));
  photo.reset();
  BLEDevice::stopAdvertising();
  BLEDevice::deinit(true);
  started = false;
  stopped = true;
  advertising = false;
  central = false;
  wanted = false;
  why = "";
  netPowerSave(false);
  deviceLog("Bluetooth off: WiFi is back, and runs at full speed again (ble open or a long press on BOOT turns it on)");
}

static void bleStart(const char* reason) {
  started = true;
  why = reason;
  netPowerSave(true);   // before the controller starts: IDF aborts with both radios and no modem sleep
  deviceLog("Bluetooth on as \"%s\": %s (WiFi is slower while it is on)", name.c_str(), reason);
  BLEDevice::init(name.c_str());
  BLEDevice::setMTU(517);
  srv = BLEDevice::createServer();
  srv->setCallbacks(new ServerCb());
  BLEService* svc = srv->createService(BLEUUID(SVC_UUID), 16);
  static WriteCb wcb;
  for (const char* uuid : {CH_SSID, CH_PASS, CH_CMD}) {
    BLECharacteristic* c = svc->createCharacteristic(uuid, BLECharacteristic::PROPERTY_WRITE);
    c->setCallbacks(&wcb);
  }
  chStatus = svc->createCharacteristic(CH_STATUS, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  chStatus->addDescriptor(new BLE2902());
  chNets = svc->createCharacteristic(CH_NETS, BLECharacteristic::PROPERTY_READ);
  chNets->setValue("[]");
  svc->start();

  BLEService* ph = srv->createService(BLEUUID(PH_SVC), 10);
  static PhotoCb pcb;
  ph->createCharacteristic(PH_CTRL, BLECharacteristic::PROPERTY_WRITE)->setCallbacks(&pcb);
  phInfo = ph->createCharacteristic(PH_INFO, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  phInfo->addDescriptor(new BLE2902());
  phInfo->setValue("{\"state\":\"ready\"}");
  phData = ph->createCharacteristic(PH_DATA, BLECharacteristic::PROPERTY_NOTIFY);
  phData->addDescriptor(new BLE2902());
  ph->start();

  BLEService* nus = srv->createService(BLEUUID(NUS_SVC), 10);
  static NusRxCb nrx;
  BLECharacteristic* rx =
      nus->createCharacteristic(NUS_RX, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  rx->setCallbacks(&nrx);
  nusTx = nus->createCharacteristic(NUS_TX, BLECharacteristic::PROPERTY_NOTIFY);
  nusTx->addDescriptor(new BLE2902());
  nus->start();

  BLEAdvertising* adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(SVC_UUID);
  adv->setScanResponse(true);
  xTaskCreatePinnedToCore(bleTask, "bletx", 6144, nullptr, 1, nullptr, 0);
  statusDirty = true;
}

void bleLoop() {
  if (stopped) {
    if (wanted) {   // `ble open` or a long press on BOOT: Bluetooth needs a fresh start
      wanted = false;
      bleAtBoot = BLE_AT_BOOT_MAGIC;
      deviceLog("restarting with Bluetooth on");
      deviceRebootSoon(800);
    }
    return;
  }
  if (!started) {
    // Start when asked, or when WiFi has been out of reach for a while (setup needs Bluetooth).
    bool down = wifiDown.update(!netStaConnected(), millis()) > PB_WIFI_CONNECT_TIMEOUT_MS;
    if (!wanted && !down) return;
    bleStart(settings.bleAlways ? "always on" : !settings.ssid.length() ? "no WiFi saved" : wanted ? "asked for" : "WiFi out of reach");
  }
  bool sending = photo && phOff < phEnd;
  if (idle.update(pb::bleIdle(settings.bleAlways, netStaConnected(), central, bleSetupOpen(), sending), millis()) > BLE_IDLE_OFF_MS) {
    bleStop();
    return;
  }
  if (!advertising && !central) {
    BLEDevice::startAdvertising();
    advertising = true;
  }
  if (doConnect) {
    doConnect = false;
    portENTER_CRITICAL(&pendMux);
    String ssid = pendingSsid, pass = pendingPass;
    pendingPass = "";
    portEXIT_CRITICAL(&pendMux);
    if (ssid.length()) {
      cliAnnounce(ORIGIN_BLE, "bluetooth: wifi connect \"%s\"%s", ssid.c_str(), pass.length() ? " ********" : "");
      netConnect(ssid, pass);
    }
  }
  if (doRetry) {
    doRetry = false;
    if (netRetry()) cliAnnounce(ORIGIN_BLE, "bluetooth: wifi connect");
  }
  if (doApOnly) {
    doApOnly = false;
    cliAnnounce(ORIGIN_BLE, "bluetooth: wifi ap only");
    netUseApOnly();
  }
  if (doApPass) {
    doApPass = false;
    portENTER_CRITICAL(&pendMux);
    String pass = pendingPass;
    pendingPass = "";
    portEXIT_CRITICAL(&pendMux);
    if (pass.length() >= 8 && pass.length() <= 63) {
      cliAnnounce(ORIGIN_BLE, "bluetooth: wifi ap password ********");
      netSetApPassword(pass);
    }
  }
  if (doRestart) {
    doRestart = false;
    cliAnnounce(ORIGIN_BLE, "bluetooth: reboot");
    deviceRebootSoon(800);
  }
  if (doAlways >= 0) {
    settings.bleAlways = doAlways == 1;
    doAlways = -1;
    cliAnnounce(ORIGIN_BLE, "bluetooth: ble always %s", settings.bleAlways ? "on" : "off");
    settingsSaveSoon();
    statusDirty = true;
  }
  if (doForget) {
    doForget = false;
    cliAnnounce(ORIGIN_BLE, "bluetooth: wifi forget");
    netForget();
  }
  if (doScan) {
    doScan = false;
    cliAnnounce(ORIGIN_BLE, "bluetooth: wifi scan");
    scanAsked = netScanStart();
    statusDirty = true;
  }
  if (scanAsked && !netScanning()) {
    scanAsked = false;
    chNets->setValue(netScanCompact(500).c_str());
    statusDirty = true;
  }
  bool w = bleSetupOpen();
  if (w != lastWindow) {
    lastWindow = w;
    statusDirty = true;
  }
  // Rebuilt on a change (and notified), and every few seconds for the measured rates (read only).
  static uint32_t builtAt = 0;
  if (statusDirty || millis() - builtAt > BLE_STATUS_REFRESH_MS) {
    bool notify = statusDirty;
    statusDirty = false;
    builtAt = millis();
    bool r = refused;
    refused = false;
    std::string j = statusJson(r);
    // A characteristic holds at most 512 bytes: with a long network name and reason, drop the
    // camera details rather than send JSON cut in half.
    if (j.size() > BLE_ATTR_MAX) j = statusJson(r, false);
    chStatus->setValue(j);
    if (central && notify) chStatus->notify();
  }
}
