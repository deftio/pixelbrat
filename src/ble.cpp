// Bluetooth: WiFi provisioning (docs/setup.html) and the Bluetooth console.
//
// The camera is always discoverable, so the console works at any time. WiFi
// credentials are accepted only during a setup window: while no WiFi is saved, while
// WiFi is not connected, for the first minutes after boot, and for a few minutes after
// a long press on BOOT or `ble open`.
#include "ble.h"

#include <BLE2902.h>
#include <BLEDevice.h>
#include <BLEServer.h>

#include "config.h"
#include "core/json.h"
#include "net.h"
#include "settings.h"

// Keep in step with docs/setup.js (tests/js/consistency.test.mjs checks it).
#define SVC_UUID  "b7e10001-3c4d-4e8a-9f21-7069786c6272"
#define CH_SSID   "b7e10002-3c4d-4e8a-9f21-7069786c6272"   // write
#define CH_PASS   "b7e10003-3c4d-4e8a-9f21-7069786c6272"   // write only, never readable
#define CH_CMD    "b7e10004-3c4d-4e8a-9f21-7069786c6272"   // write: connect | forget | scan
#define CH_STATUS "b7e10005-3c4d-4e8a-9f21-7069786c6272"   // read + notify (JSON)
#define CH_NETS   "b7e10006-3c4d-4e8a-9f21-7069786c6272"   // read (JSON array of [ssid, rssi, secure])

// Console over Bluetooth: the Nordic UART Service, so any BLE terminal app works.
#define NUS_SVC "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define NUS_RX  "6e400002-b5a3-f393-e0a9-e50e24dcca9e"   // write: keystrokes / lines in
#define NUS_TX  "6e400003-b5a3-f393-e0a9-e50e24dcca9e"   // notify: console output

static BLEServer* srv;
static BLECharacteristic *chStatus, *chNets, *nusTx;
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
static volatile bool doConnect = false, doForget = false, doScan = false, scanAsked = false;
static volatile bool statusDirty = false, refused = false;
static bool lastWindow = false;

const String& bleName() { return name; }
bool bleAdvertising() { return advertising && !central; }
bool bleConnected() { return central; }
void bleNotifyStatus() { statusDirty = true; }
void bleOpenWindow(uint32_t ms) { windowUntil = millis() + ms; statusDirty = true; }
void bleClose() { windowUntil = 0; statusDirty = true; }

bool bleSetupOpen() {
  return settings.ssid.isEmpty() || !netStaConnected() || millis() < BLE_BOOT_WINDOW_MS ||
         (int32_t)(windowUntil - millis()) > 0;
}

static std::string statusJson(bool refusedNow) {
  pb::JsonWriter w;
  w.beginObject()
      .kv("name", PB_NAME)
      .kv("fw", PB_VERSION)
      .kv("state", netStateText())
      .kv("ssid", settings.ssid.c_str())
      .kv("ip", netIp().c_str())
      .kv("host", settings.name.c_str())
      .kv("ap", netApActive());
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
      else if (v == "scan") doScan = true;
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
    pumpConsole();
    vTaskDelay(pdMS_TO_TICKS(10));
  }
}

void bleBegin(const String& n) {
  name = n;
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
  xTaskCreatePinnedToCore(bleTask, "bletx", 4096, nullptr, 1, nullptr, 0);
  statusDirty = true;
}

void bleLoop() {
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
      Serial.printf("[pixelbrat] Bluetooth: WiFi credentials for \"%s\"\n", ssid.c_str());
      netConnect(ssid, pass);
    }
  }
  if (doForget) {
    doForget = false;
    netForget();
  }
  if (doScan) {
    doScan = false;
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
  if (statusDirty) {
    statusDirty = false;
    bool r = refused;
    refused = false;
    std::string j = statusJson(r);
    chStatus->setValue(j);
    if (central) chStatus->notify();
  }
}
