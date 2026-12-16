// Pixelbrat console, built on xelp (github.com/deftio/xelp): one command table, many
// independent sessions.
//
//   USB        the board's USB serial port, 115200. Trusted.
//   Bluetooth  the Nordic UART Service, for any BLE terminal app. Echo off. Trusted
//              only while the setup window is open.
//   Web        one session per /ws connection, and one-shot POST /api/cli. Trusted
//              with a password set, or through the camera's own access point.
//
// Every command runs under the device lock (DeviceGuard), so commands from different
// consoles and the HTTP API never interleave. Help text comes from src/core/help.cpp,
// which /api/help serves too.
#include "cli.h"

#include <WiFi.h>
#include <XelpArduino.h>
#include <esp_idf_version.h>
#include <esp_system.h>

#include "ble.h"
#include "camera.h"
#include "config.h"
#include "core/help.h"
#include "core/link.h"
#include "core/paths.h"
#include "core/resolutions.h"
#include "core/stats.h"
#include "jobs.h"
#include "net.h"
#include "post.h"
#include "settings.h"
#include "storage.h"
#include "stream.h"

using namespace pb;

// ---------------- streams ----------------

// The Bluetooth console's Stream: ble.cpp queues what the phone writes and sends what we
// write from its own task. Output carries the session it was written for.
class BleStream : public Stream {
 public:
  int available() override {
    if (session != bleCliSession()) return 0;
    if (pos == len) {
      len = bleCliRead(buf, sizeof buf);
      pos = 0;
    }
    return len - pos;
  }
  int read() override { return available() ? (uint8_t)buf[pos++] : -1; }
  int peek() override { return available() ? (uint8_t)buf[pos] : -1; }
  size_t write(uint8_t b) override {
    bleCliPut((char)b, session);
    return 1;
  }
  using Print::write;
  void flush() override {}
  void startSession(uint32_t s) {
    session = s;
    pos = len = 0;
  }
  uint32_t session = 0;

 private:
  char buf[64];
  int pos = 0, len = 0;
};

// Input from a string, output into a string: web consoles and /api/cli.
class BufStream : public Stream {
 public:
  int available() override { return in.size() - pos; }
  int read() override { return pos < in.size() ? (uint8_t)in[pos++] : -1; }
  int peek() override { return pos < in.size() ? (uint8_t)in[pos] : -1; }
  size_t write(uint8_t b) override {
    if (out.size() >= PB_HTTP_CLI_MAX_OUTPUT) return 0;
    out += (char)b;
    return 1;
  }
  using Print::write;
  void flush() override {}
  void feed(const std::string& s) {
    if (pos) {
      in.erase(0, pos);
      pos = 0;
    }
    in += s;
  }
  std::string in, out;
  size_t pos = 0;
};

static BleStream bleStream;
static XelpArduino cliUsb, cliBle, cliHttp;
static BufStream httpIo;
static Session usbSess{ORIGIN_USB, true}, bleSess{ORIGIN_BLE, false}, httpSess{ORIGIN_WEB, false};

struct WsSession {
  bool used = false, started = false, closing = false;
  uint32_t id = 0;
  Session sess{ORIGIN_WEB, false};
  XelpArduino cli;
  BufStream io;
  std::string pending;   // input from the web task
};
static WsSession wsSessions[PB_MAX_WS_SESSIONS];
static portMUX_TYPE wsMux = portMUX_INITIALIZER_UNLOCKED;

// ---------------- helpers ----------------

static const Session& sessionOf(XelpArduino& c) { return *(const Session*)c.appPtr(); }

// Commands that could lock the owner out (WiFi, name, password, board, reboot) need trust.
static bool locked(XelpArduino& c) {
  const Session& s = sessionOf(c);
  if (s.origin == ORIGIN_USB) return false;
  if (s.origin == ORIGIN_BLE) {
    if (bleSetupOpen()) return false;
    c.println("locked over Bluetooth: open the setup window first (long-press BOOT, or `ble open` over USB)");
    return true;
  }
  if (s.trusted) return false;
  c.println("locked on the web console: set a password first (auth set, over USB), or connect through the camera's access point");
  return true;
}

static bool is(const char* a, const char* b) { return strcasecmp(a, b) == 0; }

static bool parseOnOff(const char* s, bool& v) {
  if (is(s, "on") || is(s, "true") || is(s, "1") || is(s, "yes") || is(s, "enable")) { v = true; return true; }
  if (is(s, "off") || is(s, "false") || is(s, "0") || is(s, "no") || is(s, "disable")) { v = false; return true; }
  return false;
}

static bool parseUint(const char* s, uint32_t& v) {
  char* end;
  unsigned long x = strtoul(s, &end, 10);
  if (!*s || *end || *s == '-') return false;
  v = x;
  return true;
}

static String bytesText(uint64_t b) {
  char buf[24];
  formatBytes(buf, sizeof buf, b);
  return buf;
}

static void printLines(Print& o, const char* text, const char* indent) {
  const char* p = text;
  while (*p) {
    const char* nl = strchr(p, '\n');
    size_t n = nl ? (size_t)(nl - p) : strlen(p);
    o.print(indent);
    o.write((const uint8_t*)p, n);
    o.println();
    if (!nl) break;
    p = nl + 1;
  }
}

static void usage(XelpArduino& c, const char* topic) {
  const HelpEntry* e = helpFind(topic);
  if (!e) return;
  c.println("usage:");
  printLines(c, e->usage, "  ");
}

// ---------------- help ----------------

static void cmdHelp(XelpArduino& c, int argc, const char** argv) {
  if (argc <= 1) {
    c.println(PB_NAME " " PB_VERSION " commands (help <command> for details):");
    for (size_t i = 0; i < HELP_COUNT; i++)
      if (helpIsCommand(HELP[i])) c.printf("  %-13s %s\n", HELP[i].topic, HELP[i].summary);
    return;
  }
  String topic;
  for (int i = 1; i < argc; i++) topic += String(i > 1 ? " " : "") + argv[i];
  const HelpEntry* e = helpFind(topic.c_str());
  if (!e && argc > 2) e = helpFind(argv[1]);   // `help cam exposure`: the command's help
  if (!e) {
    c.printf("no help for \"%s\"; type help for the list\n", topic.c_str());
    return;
  }
  c.printf("%s: %s\n", e->topic, e->summary);
  c.println("usage:");
  printLines(c, e->usage, "  ");
  if (*e->details) printLines(c, e->details, "");
  if (*e->example) {
    c.println("example:");
    printLines(c, e->example, "  ");
  }
  size_t n = strlen(e->topic);
  bool any = false;
  for (size_t i = 0; i < HELP_COUNT; i++)
    if (!strncmp(HELP[i].topic, e->topic, n) && HELP[i].topic[n] == ' ') {
      if (!any) c.println("more:");
      any = true;
      c.printf("  help %-18s %s\n", HELP[i].topic, HELP[i].summary);
    }
  if (!strcmp(e->topic, "cam")) c.println("controls: cam controls (each also has help: help cam <control>)");
}

// ---------------- info ----------------

static void cmdInfo(XelpArduino& c, int, const char**) {
  const BoardProfile& b = deviceBoard();
  c.printf(PB_NAME " %s  (%s)\n", PB_VERSION, deviceId());
  c.printf("  name     %s  (http://%s.local/)\n", settings.name.c_str(), settings.name.c_str());
  c.printf("  board    %s  %s\n", b.name, b.label);
  if (cameraOk()) {
    const Resolution* m = resByIndex(cameraMaxFramesize());
    c.printf("  sensor   %s (pid 0x%04x), up to %s\n", cameraSensorName(), cameraPid(),
             m ? (String(m->w) + "x" + m->h + " " + m->name).c_str() : "unknown");
  } else {
    c.printf("  sensor   none: %s\n", cameraError());
  }
  c.printf("  chip     ESP32-S3 rev %d, %d cores, %lu MHz, flash %s, PSRAM %s\n", ESP.getChipRevision(),
           ESP.getChipCores(), (unsigned long)ESP.getCpuFreqMHz(), bytesText(ESP.getFlashChipSize()).c_str(),
           ESP.getPsramSize() ? bytesText(ESP.getPsramSize()).c_str() : "none");
  c.printf("  mac      %s\n", WiFi.macAddress().c_str());
}

static void cmdVersion(XelpArduino& c, int, const char**) {
  c.printf(PB_NAME " %s (built " __DATE__ " " __TIME__ ")\n", PB_VERSION);
  c.printf("  ESP-IDF %s, Arduino core %d.%d.%d\n", esp_get_idf_version(), ESP_ARDUINO_VERSION_MAJOR,
           ESP_ARDUINO_VERSION_MINOR, ESP_ARDUINO_VERSION_PATCH);
  c.printf("  xelp %lu.%lu.%lu, bitwrench %s (web app)\n", (unsigned long)(XELP_VERSION >> 16) & 0xff,
           (unsigned long)(XELP_VERSION >> 8) & 0xff, (unsigned long)XELP_VERSION & 0xff, "2.1.17");
}

static void cmdUptime(XelpArduino& c, int, const char**) {
  char b[24];
  formatUptime(b, sizeof b, deviceUptimeS());
  c.printf("up %s (boot %lu; last restart: %s)\n", b, (unsigned long)settings.bootCount, pb::resetReasonText((int)esp_reset_reason()));
}

static void printWifiLine(Print& o) {
  if (netStaConnected())
    o.printf("  wifi     connected to \"%s\", %s (%d dBm)  http://%s.local/\n", settings.ssid.c_str(), netIp().c_str(),
             netRssi(), settings.name.c_str());
  else if (settings.ssid.length() && netApOnly())
    o.printf("  wifi     \"%s\" saved, not used: on its own network only, by request (wifi connect joins it again)\n", settings.ssid.c_str());
  else if (settings.ssid.length()) {
    o.printf("  wifi     %s \"%s\"%s%s\n", strcmp(netStateText(), "connecting") == 0 ? "connecting to" : "not connected to",
             settings.ssid.c_str(), *netLastError() ? ": " : "", netLastError());
    if (netRetryPaused()) o.println("           retries paused while someone is on the access point; wifi connect tries now");
    else o.printf("           saved: tries again every %d s%s; wifi connect tries now\n", netRetrySeconds(),
                  netApActive() ? " (less often while the access point is on)" : "");
  }
  else
    o.println("  wifi     no network saved (wifi connect, or Bluetooth setup)");
  if (netApActive())
    o.printf("  ap       \"%s\" at http://%s/ (%d connected)%s\n", netApSsid().c_str(), netApIp().c_str(),
             (int)WiFi.softAPgetStationNum(), netApOnly() ? ", its only network" : netApForced() ? ", on by request" : "");
}

static void printBleLine(Print& o) {
  if (bleStopped())
    o.println("  ble      off since WiFi came back, so WiFi runs at full speed (ble open or a long press on BOOT restarts the camera with it on)");
  else if (!bleOn())
    o.println("  ble      off, so WiFi runs at full speed (starts when WiFi is down, on a long press on BOOT, or ble open)");
  else
    o.printf("  ble      on (%s)%s, %s; WiFi setup %s (WiFi is slower while Bluetooth is on)\n", bleWhy(), settings.bleAlways ? "" : ", off again 2 minutes after WiFi is up and nothing is connected",
             bleConnected() ? "connected" : "advertising", bleSetupOpen() ? "open" : "closed");
}

static void cmdStatus(XelpArduino& c, int, const char**) {
  CameraStats cs = cameraStats();
  const Resolution* r = resByIndex(cameraFramesize());
  char up[24];
  formatUptime(up, sizeof up, deviceUptimeS());
  c.printf("%s  up %s\n", settings.name.c_str(), up);
  if (cameraOk())
    c.printf("  camera   %s video %s %dx%d (target %d fps, measured %.1f), photos %s, quality %d\n", cameraSensorName(),
             r ? r->name : "?", r ? r->w : 0, r ? r->h : 0, cameraFpsTarget(), cs.fps,
             resByIndex(cameraStillFramesize()) ? resByIndex(cameraStillFramesize())->name : "?", cameraGetControl(C_QUALITY));
  else
    c.printf("  camera   not available: %s\n", cameraError());
  StreamStats ss = streamStats();
  c.printf("  stream   %s, %d viewer%s, %.1f fps sent\n", streamEnabled() ? "on" : "stopped", ss.clients,
           ss.clients == 1 ? "" : "s", ss.fps);
  RecordStatus rs = recordStatus();
  if (rs.active) c.printf("  record   %s, %.0f s, %lu frames\n", rs.path.c_str(), rs.seconds, (unsigned long)rs.frames);
  TimelapseStatus ts = timelapseStatus();
  if (ts.active) c.printf("  lapse    %s, %lu photos, next in %lu ms\n", ts.dir.c_str(), (unsigned long)ts.shots, (unsigned long)ts.nextInMs);
  MotionStatus ms = motionStatus();
  if (ms.enabled) c.printf("  motion   on, score %.1f%%, %lu events\n", ms.score * 100, (unsigned long)ms.events);
  if (storageMounted())
    c.printf("  sd       %s, %s free of %s\n", storageCardType(), bytesText(storageTotal() - storageUsed()).c_str(),
             bytesText(storageTotal()).c_str());
  else
    c.printf("  sd       %s\n", storageConfigured() ? "no card mounted" : "none on this board");
  printWifiLine(c);
  printBleLine(c);
  c.printf("  clock    %s\n", clockValid(deviceEpoch()) ? "set" : "not set (file names use boot count)");
}

static void yesNo(XelpArduino& c, const char* k, bool v) { c.printf("  %-22s %s\n", k, v ? "yes" : "no"); }

static void cmdCapabilities(XelpArduino& c, int, const char**) {
  bool ok = cameraOk();
  c.printf("camera: %s\n", ok ? cameraSensorName() : "not detected (unknown capabilities)");
  if (ok) {
    c.print("  resolutions:");
    for (size_t i = 0; i < RESOLUTION_COUNT; i++)
      if (cameraResolutionSupported(i)) c.printf(" %s", RESOLUTIONS[i].name);
    c.println();
    c.println("  formats: jpeg");
    c.println("  fps: target settable 0-60; achievable rate unknown until measured (stats)");
    c.print("  controls:");
    for (int i = 0; i < C_COUNT; i++)
      if (cameraControlSupported((ControlId)i)) c.printf(" %s", CONTROLS[i].name);
    c.println();
  }
  c.printf("storage: %s\n", storageConfigured() ? storageInterface() : "none");
  yesNo(c, "card mounted", storageMounted());
  c.println("transports: serial, ble, wifi, websocket, sse");
  c.println("features:");
  bool sd = storageConfigured();
  yesNo(c, "streaming", ok);
  yesNo(c, "capture", ok);
  yesNo(c, "recording (SD)", ok && sd);
  yesNo(c, "timelapse (SD)", ok && sd);
  yesNo(c, "motion trigger", ok);
  yesNo(c, "psram", devicePsram());
}

static void cmdStats(XelpArduino& c, int, const char**) {
  CameraStats cs = cameraStats();
  StreamStats ss = streamStats();
  RecordStatus rs = recordStatus();
  MotionStatus ms = motionStatus();
  c.printf("camera   %.2f fps measured (target %d), %lu frames, %lu dropped, %lu errors\n", cs.fps, cameraFpsTarget(),
           (unsigned long)cs.frames, (unsigned long)cs.dropped, (unsigned long)cs.errors);
  c.printf("         avg frame %s, %s/s, pool %s\n", bytesText((uint64_t)cs.avgBytes).c_str(),
           bytesText((uint64_t)cs.bytesPerSec).c_str(), bytesText(cs.slotBytes).c_str());
  c.printf("stream   %d viewers (max %d), %.1f fps, %s/s, %lu frames sent, %lu skipped by slow viewers\n", ss.clients,
           PB_MAX_STREAM_CLIENTS, ss.fps, bytesText((uint64_t)ss.bytesPerSec).c_str(), (unsigned long)ss.framesSent,
           (unsigned long)ss.skipped);
  c.printf("record   %s, %lu frames, %lu skipped, %s\n", rs.active ? "recording" : "idle", (unsigned long)rs.frames,
           (unsigned long)rs.skipped, bytesText(rs.bytes).c_str());
  c.printf("motion   %lu frames checked, decode %lu ms\n", (unsigned long)ms.checked, (unsigned long)ms.decodeMs);
  c.printf("memory   heap %s free (min %s), PSRAM %s free of %s\n", bytesText(ESP.getFreeHeap()).c_str(),
           bytesText(ESP.getMinFreeHeap()).c_str(), bytesText(ESP.getFreePsram()).c_str(),
           bytesText(ESP.getPsramSize()).c_str());
  c.printf("network  rssi %d dBm, %d event clients, %d web consoles\n", netRssi(), netEventClients(), netWsClients());
}

static void cmdReboot(XelpArduino& c, int, const char**) {
  if (locked(c)) return;
  c.println("rebooting...");
  deviceRebootSoon(300);
}

// ---------------- cam ----------------

static void printResolutions(XelpArduino& c) {
  int video = cameraFramesize(), photo = cameraStillFramesize();
  c.printf("%s supports (v = video, p = photos):\n", cameraSensorName());
  for (size_t i = 0; i < RESOLUTION_COUNT; i++)
    if (cameraResolutionSupported(i))
      c.printf("  %c%c %4u x %-4u %s\n", (int)i == video ? 'v' : ' ', (int)i == photo ? 'p' : ' ', RESOLUTIONS[i].w, RESOLUTIONS[i].h,
               RESOLUTIONS[i].name);
}

static void printBothResolutions(Print& c) {
  const Resolution* v = resByIndex(cameraFramesize());
  const Resolution* p = resByIndex(cameraStillFramesize());
  c.printf("video  %ux%u %s  (stream, recording, motion)      cam resolution video <size>\n", v ? v->w : 0, v ? v->h : 0, v ? v->name : "?");
  c.printf("photo  %ux%u %s  (capture, Bluetooth, timelapse)  cam resolution photo <size>\n", p ? p->w : 0, p ? p->h : 0, p ? p->name : "?");
}

static void printControl(XelpArduino& c, const ControlDef& d) {
  char v[16];
  int lo, hi;
  controlRange(d, cameraPid(), lo, hi);
  String range;
  if (d.kind == CK_BOOL) range = "on|off";
  else if (d.kind == CK_ENUM) {
    for (int i = 0; i < d.optionCount; i++) range += String(i ? "|" : "") + d.options[i];
  } else range = String(lo) + ".." + hi;
  char def[16];
  c.printf("  %-14s %-8s %-34s default %-6s %s\n", d.name, controlFormat(d, cameraGetControl(d.id), v, sizeof v),
           range.c_str(), controlFormat(d, d.def, def, sizeof def), d.help);
}

static void camStatus(XelpArduino& c) {
  CameraStats cs = cameraStats();
  const Resolution* r = resByIndex(cameraFramesize());
  c.printf("%s, quality %d, fps target %d%s, measured %.1f\n", cameraSensorName(), cameraGetControl(C_QUALITY), cameraFpsTarget(),
           cameraFpsTarget() ? "" : " (as fast as possible)", cs.fps);
  (void)r;
  printBothResolutions(c);
  c.printf("frames %lu, dropped %lu, errors %lu, last seq %lu\n", (unsigned long)cs.frames, (unsigned long)cs.dropped,
           (unsigned long)cs.errors, (unsigned long)cs.lastSeq);
}

static void cmdCam(XelpArduino& c, int argc, const char** argv) {
  if (!cameraOk() && !(argc >= 2 && is(argv[1], "info"))) {
    c.printf("camera not available: %s\n", cameraError());
    return;
  }
  if (argc < 2 || is(argv[1], "status")) { camStatus(c); return; }
  const char* sub = argv[1];
  String err;
  if (is(sub, "info")) {
    const Resolution* m = resByIndex(cameraMaxFramesize());
    c.printf("sensor %s, pid 0x%04x\n", cameraSensorName(), cameraPid());
    c.printf("max resolution %s\n", m ? (String(m->w) + "x" + m->h + " " + m->name).c_str() : "unknown");
    c.printf("formats: jpeg%s\n", cameraSupportsJpeg() ? "" : " (via the driver's software encoder)");
    c.printf("board %s: xclk %lu MHz\n", deviceBoard().name, (unsigned long)(deviceBoard().xclkHz / 1000000));
    return;
  }
  if (is(sub, "resolutions") || (is(sub, "resolution") && argc == 3 && is(argv[2], "list"))) { printResolutions(c); return; }
  if (is(sub, "resolution")) {
    if (argc == 2) { printBothResolutions(c); return; }
    // cam resolution [video | photo] <name | w h>; without video or photo, the video size.
    int a = 2;
    const char* key = "resolution";
    if (is(argv[2], "video")) a = 3;
    else if (is(argv[2], "photo") || is(argv[2], "still")) { a = 3; key = "still_resolution"; }
    if (argc <= a) { printBothResolutions(c); return; }
    String v = argv[a];
    if (argc > a + 1) v += String(" ") + argv[a + 1];
    if (!deviceApplyCamera(key, v.c_str(), err)) { c.println(err); return; }
    settingsSaveSoon();
    printBothResolutions(c);
    return;
  }
  if (is(sub, "formats")) { c.println("jpeg (straight from the sensor; no re-encoding on the device)"); return; }
  if (is(sub, "fps")) {
    if (argc == 3 && is(argv[2], "list")) {
      c.println("targets: 0 (as fast as possible), 1-60. Common: 1 2 5 10 15 20 25 30");
      c.println("what you get is measured (cam status); it depends on resolution, quality, light and the network");
      return;
    }
    if (argc == 3) {
      if (!deviceApplyCamera("fps", argv[2], err)) { c.println(err); return; }
      settingsSaveSoon();
    }
    c.printf("fps target %d%s, measured %.1f\n", cameraFpsTarget(), cameraFpsTarget() ? "" : " (as fast as possible)",
             cameraStats().fps);
    return;
  }
  if (is(sub, "controls")) {
    c.printf("%-16s %-8s %-34s %-14s\n", "  control", "value", "range", "");
    for (int i = 0; i < C_COUNT; i++)
      if (cameraControlSupported((ControlId)i)) printControl(c, CONTROLS[i]);
    return;
  }
  if (is(sub, "capture")) {
    FrameRef f = cameraCaptureStill(err);
    if (!f) { c.println(err); return; }
    c.printf("frame %lu: %ux%u, %s, captured %.3f s after boot\n", (unsigned long)f.seq(), f.width(), f.height(),
             bytesText(f.len()).c_str(), f.tsUs() / 1e6);
    if (argc >= 3 && is(argv[2], "save")) {
      String path;
      if (photoSave(f, PB_DIR_PHOTOS, path, err)) c.printf("saved %s\n", path.c_str());
      else c.printf("not saved: %s\n", err.c_str());
    } else {
      c.println("(cam capture save stores it; GET /capture downloads it)");
    }
    return;
  }
  if (is(sub, "reset")) {
    cameraResetDefaults();
    settingsSaveSoon();
    c.println("camera settings restored to defaults");
    camStatus(c);
    return;
  }
  const ControlDef* d = controlFind(sub);
  if (!d) {
    c.printf("unknown: cam %s\n", sub);
    usage(c, "cam");
    return;
  }
  if (!cameraControlSupported(d->id)) {
    c.printf("%s is not supported by the %s\n", d->name, cameraSensorName());
    return;
  }
  if (argc >= 3) {
    if (!deviceApplyCamera(d->name, argv[2], err)) { c.println(err); return; }
    settingsSaveSoon();
  }
  printControl(c, *d);
}

// ---------------- stream, record, timelapse, motion ----------------

static void cmdStream(XelpArduino& c, int argc, const char** argv) {
  if (argc >= 2 && is(argv[1], "start")) { streamSetEnabled(true); settingsSaveSoon(); }
  else if (argc >= 2 && is(argv[1], "stop")) { streamSetEnabled(false); settingsSaveSoon(); }
  else if (argc >= 2 && !is(argv[1], "status") && !is(argv[1], "stats")) { usage(c, "stream"); return; }
  StreamStats s = streamStats();
  const Resolution* r = resByIndex(cameraFramesize());
  String host = netStaConnected() ? netIp() : netApActive() ? netApIp() : String(settings.name + ".local");
  c.printf("stream %s at http://%s:%d/stream, %d/%d viewers\n", streamEnabled() ? "on" : "stopped", host.c_str(),
           PB_STREAM_PORT, s.clients, PB_MAX_STREAM_CLIENTS);
  if (argc >= 2 && is(argv[1], "stats")) {
    CameraStats cs = cameraStats();
    c.printf("  resolution %s %dx%d, target %d fps, camera %.1f fps, sent %.1f fps\n", r ? r->name : "?", r ? r->w : 0,
             r ? r->h : 0, cameraFpsTarget(), cs.fps, s.fps);
    c.printf("  avg frame %s, %s/s sent, %lu frames sent, %lu skipped by slow viewers, %lu viewers served\n",
             bytesText((uint64_t)cs.avgBytes).c_str(), bytesText((uint64_t)s.bytesPerSec).c_str(),
             (unsigned long)s.framesSent, (unsigned long)s.skipped, (unsigned long)s.served);
  }
}

static void printRecord(XelpArduino& c) {
  RecordStatus s = recordStatus();
  if (s.active)
    c.printf("recording %s: %.0f s%s, %lu frames, %s%s\n", s.path.c_str(), s.seconds,
             s.limitS ? (String(" of ") + s.limitS).c_str() : "", (unsigned long)s.frames, bytesText(s.bytes).c_str(),
             s.files > 1 ? (String(", file ") + s.files).c_str() : "");
  else if (s.path.length())
    c.printf("not recording; last: %s (%lu frames)%s%s\n", s.path.c_str(), (unsigned long)s.frames,
             s.error.length() ? ", stopped: " : "", s.error.c_str());
  else
    c.println("not recording");
}

static void cmdRecord(XelpArduino& c, int argc, const char** argv) {
  if (argc < 2 || is(argv[1], "status")) { printRecord(c); return; }
  if (is(argv[1], "formats")) { c.println("avi-mjpeg: MJPEG in AVI (plays in VLC, mpv, ffplay; files roll over at 1 GB)"); return; }
  if (is(argv[1], "stop")) { recordStop("stopped"); printRecord(c); return; }
  if (is(argv[1], "start")) {
    uint32_t secs = 0, fps = settings.recFps;
    if ((argc >= 3 && !parseUint(argv[2], secs)) || (argc >= 4 && (!parseUint(argv[3], fps) || fps > 60))) {
      usage(c, "record");
      return;
    }
    String err;
    if (!recordStart(secs, fps, PB_DIR_VIDEOS, err)) { c.println(err); return; }
    printRecord(c);
    return;
  }
  usage(c, "record");
}

static void printTimelapse(XelpArduino& c) {
  TimelapseStatus s = timelapseStatus();
  if (s.active && s.shots == 0 && s.firstAtMs)
    c.printf("timelapse to %s every %lu ms: first photo in %lu ms\n", s.dir.c_str(), (unsigned long)s.plan.intervalMs,
             (unsigned long)s.nextInMs);
  else if (s.active)
    c.printf("timelapse to %s every %lu ms: %lu photos, next in %lu ms (limit: %lu photos, %lu s; 0 = none)\n",
             s.dir.c_str(), (unsigned long)s.plan.intervalMs, (unsigned long)s.shots, (unsigned long)s.nextInMs,
             (unsigned long)s.plan.count, (unsigned long)s.plan.durationS);
  else if (s.dir.length())
    c.printf("no timelapse running; last: %s (%lu photos)%s%s\n", s.dir.c_str(), (unsigned long)s.shots,
             s.error.length() ? ", stopped: " : "", s.error.c_str());
  else
    c.println("no timelapse running");
}

static void cmdTimelapse(XelpArduino& c, int argc, const char** argv) {
  if (argc < 2 || is(argv[1], "status")) { printTimelapse(c); return; }
  if (is(argv[1], "stop")) { timelapseStop("stopped"); printTimelapse(c); return; }
  if (is(argv[1], "start") && argc >= 3) {
    TimelapsePlan p;
    // The numbers come first; "align" or "at=<epoch ms>" may end the line.
    int n = argc;
    if (n >= 4 && is(argv[n - 1], "align")) {
      p.align = true;
      n--;
    } else if (n >= 4 && !strncmp(argv[n - 1], "at=", 3)) {
      char* end = nullptr;
      p.atMs = strtoll(argv[n - 1] + 3, &end, 10);
      if (!end || *end || p.atMs <= 0) { usage(c, "timelapse"); return; }
      n--;
    }
    if (!parseUint(argv[2], p.intervalMs) || (n >= 4 && !parseUint(argv[3], p.count)) ||
        (n >= 5 && !parseUint(argv[4], p.durationS)) || n > 5) {
      usage(c, "timelapse");
      return;
    }
    String err;
    if (!timelapseStart(p, err)) { c.println(err); return; }
    settings.tlInterval = timelapseStatus().plan.intervalMs;
    settings.tlCount = p.count;
    settings.tlDuration = p.durationS;
    settingsSaveSoon();
    printTimelapse(c);
    return;
  }
  usage(c, "timelapse");
}

static void printMotion(XelpArduino& c) {
  MotionStatus s = motionStatus();
  static const char* actions[] = {"event", "photo", "clip"};
  c.printf("motion %s: threshold %u, area %.1f%%, cooldown %u s, every %u ms, action %s", s.enabled ? "on" : "off",
           settings.mThreshold, settings.mArea, settings.mCooldownS, settings.mIntervalMs, actions[settings.mAction % 3]);
  if (settings.mAction == MA_CLIP) c.printf(" (%u s)", settings.mClipS);
  c.println();
  if (settings.roi[0] != 0 || settings.roi[1] != 0 || settings.roi[2] != 1 || settings.roi[3] != 1)
    c.printf("  region x %.2f y %.2f w %.2f h %.2f\n", settings.roi[0], settings.roi[1], settings.roi[2], settings.roi[3]);
  if (s.enabled)
    c.printf("  score %.1f%%%s, %lu events, %lu frames checked (%lu ms each)%s%s\n", s.score * 100,
             s.active ? " (moving)" : "", (unsigned long)s.events, (unsigned long)s.checked, (unsigned long)s.decodeMs,
             s.lastFile.length() ? ", last " : "", s.lastFile.c_str());
  if (settings.mAction != MA_EVENT && !storageMounted()) c.println("  no SD card: photo and clip actions only notify");
}

static void cmdMotion(XelpArduino& c, int argc, const char** argv) {
  if (argc < 2 || is(argv[1], "status")) { printMotion(c); return; }
  const char* s = argv[1];
  uint32_t n;
  if (is(s, "enable") || is(s, "on")) settings.motionOn = true;
  else if (is(s, "disable") || is(s, "off")) settings.motionOn = false;
  else if (is(s, "threshold") && argc == 3 && parseUint(argv[2], n) && n >= 1 && n <= 255) settings.mThreshold = n;
  else if (is(s, "area") && argc == 3 && atof(argv[2]) >= 0.1 && atof(argv[2]) <= 100) settings.mArea = atof(argv[2]);
  else if (is(s, "cooldown") && argc == 3 && parseUint(argv[2], n) && n <= 3600) settings.mCooldownS = n;
  else if (is(s, "interval") && argc == 3 && parseUint(argv[2], n) && n >= 50 && n <= 10000) settings.mIntervalMs = n;
  else if (is(s, "action") && argc >= 3) {
    if (is(argv[2], "event")) settings.mAction = MA_EVENT;
    else if (is(argv[2], "photo")) settings.mAction = MA_PHOTO;
    else if (is(argv[2], "clip")) {
      settings.mAction = MA_CLIP;
      if (argc >= 4 && parseUint(argv[3], n) && n >= 1 && n <= 600) settings.mClipS = n;
    } else { usage(c, "motion"); return; }
  } else if (is(s, "roi") && argc == 3 && is(argv[2], "off")) {
    settings.roi[0] = settings.roi[1] = 0;
    settings.roi[2] = settings.roi[3] = 1;
  } else if (is(s, "roi") && argc == 6) {
    for (int i = 0; i < 4; i++) settings.roi[i] = constrain((float)atof(argv[2 + i]), 0.0f, 1.0f);
  } else {
    usage(c, "motion");
    return;
  }
  motionApply();
  settingsSaveSoon();
  printMotion(c);
}

// ---------------- fs ----------------

static void cmdFs(XelpArduino& c, int argc, const char** argv) {
  const char* sub = argc >= 2 ? argv[1] : "info";
  String err;
  if (is(sub, "info")) {
    if (!storageConfigured()) { c.println("this board has no SD card slot"); return; }
    if (storageFormatting()) { c.printf("SD (%s): formatting...\n", storageInterface()); return; }
    if (*storageFormatError()) c.printf("last format failed: %s\n", storageFormatError());
    if (!storageMounted()) { c.printf("SD (%s): no card mounted (fs mount; a card that will not mount may need fs format)\n", storageInterface()); return; }
    c.printf("SD (%s): %s, %s used, %s free of %s\n", storageInterface(), storageCardType(),
             bytesText(storageUsed()).c_str(), bytesText(storageTotal() - storageUsed()).c_str(),
             bytesText(storageTotal()).c_str());
    return;
  }
  if (is(sub, "mount")) {
    if (storageMount(err)) c.println("mounted");
    else c.println(err);
    return;
  }
  if (is(sub, "format")) {
    if (!storageConfigured()) { c.println("this board has no SD card slot"); return; }
    if (argc < 3 || !is(argv[2], "yes")) {
      c.println("fs format erases everything on the card and makes it FAT32 (exFAT cards included; the camera");
      c.println("cannot read exFAT). Recording and timelapse stop. To go ahead: fs format yes");
      return;
    }
    if (locked(c)) return;
    if (!storageFormatStart(err)) { c.println(err); return; }
    c.println("formatting the SD card (a large card takes up to a minute); fs info shows when it is done");
    return;
  }
  if (is(sub, "unmount")) {
    storageUnmount();
    c.println("unmounted: the card can be removed");
    return;
  }
  if (!storageMounted()) { c.println("no SD card mounted"); return; }
  if (is(sub, "ls")) {
    JsonWriter w;
    const char* dir = argc >= 3 ? argv[2] : "/";
    if (!storageList(dir, 0, 1000, w, err)) { c.println(err); return; }
    JsonReader j(w.text().c_str());
    std::string entries;
    j.getRaw("entries", entries);
    long total = 0;
    j.getInt("total", total);
    // Each entry is a small object; print them one per line.
    size_t p = 0;
    int shown = 0;
    while ((p = entries.find('{', p)) != std::string::npos) {
      size_t e = entries.find('}', p);
      JsonReader ent(entries.c_str() + p, e - p + 1);
      std::string name;
      bool isDir = false;
      double size = 0;
      ent.getString("name", name);
      ent.getBool("dir", isDir);
      ent.getNumber("size", size);
      if (isDir) c.printf("  %-40s  <dir>\n", (name + "/").c_str());
      else c.printf("  %-40s  %s\n", name.c_str(), bytesText((uint64_t)size).c_str());
      shown++;
      p = e;
    }
    if (!shown) c.println("  (empty)");
    if (total > shown) c.printf("  ... %ld entries in all (GET /api/files?path=...&offset=1000)\n", total);
    return;
  }
  if (argc < 3) { usage(c, "fs"); return; }
  if (is(sub, "stat")) {
    bool dir;
    uint64_t size;
    if (!storageStat(argv[2], dir, size)) { c.println("not found"); return; }
    c.printf("%s: %s\n", argv[2], dir ? "directory" : bytesText(size).c_str());
  } else if (is(sub, "rm")) {
    if (storageRemove(argv[2], err)) c.printf("removed %s\n", argv[2]);
    else c.println(err);
  } else if (is(sub, "mkdir")) {
    c.println(storageMkdirs(argv[2]) ? "created" : "could not create it");
  } else {
    usage(c, "fs");
  }
}

// snap [<name | path> [inc]]: a photo to the SD card, by time or under a name.
static void cmdSnap(XelpArduino& c, int argc, const char** argv) {
  bool numbered = argc >= 3 && is(argv[2], "inc");
  if (argc > 3 || (argc == 3 && !numbered)) { usage(c, "snap"); return; }
  String err, path;
  FrameRef f = cameraCaptureStill(err);
  if (!f) { c.printf("no photo: %s\n", err.c_str()); return; }
  bool ok = argc >= 2 ? photoSaveAs(f, argv[1], numbered, path, err) : photoSave(f, PB_DIR_PHOTOS, path, err);
  if (ok) c.printf("saved %s (%ux%u, %s)\n", path.c_str(), f.width(), f.height(), bytesText(f.len()).c_str());
  else c.printf("not saved: %s\n", err.c_str());
}

// ---------------- wifi, ble, name, config, time, auth, board ----------------

static void cmdWifi(XelpArduino& c, int argc, const char** argv) {
  const char* sub = argc >= 2 ? argv[1] : "status";
  if (is(sub, "status")) {
    printWifiLine(c);
    c.printf("  fallback access point %s\n", settings.apFallback ? "on (when no network is reachable)" : "off");
    // The access point password only ever appears on the USB console.
    if (sessionOf(c).origin == ORIGIN_USB) {
      String inUse = netApPasswordInUse();
      c.printf("  ap password: %s\n", (inUse.length() ? inUse : settings.apPass).c_str());
      if (inUse.length() && inUse != settings.apPass) c.printf("  (new password %s applies in a moment)\n", settings.apPass.c_str());
    } else {
      c.println("  ap password: shown on the USB console only; wifi ap password <8-63 chars> sets a new one");
    }
    return;
  }
  if (is(sub, "scan")) {
    c.println("scanning...");
    netScanPrint(c);
    return;
  }
  if (locked(c)) return;
  if (is(sub, "connect") && argc == 2) {
    if (netRetry()) c.printf("trying \"%s\" again with its saved password (wifi status to watch)\n", settings.ssid.c_str());
    else c.println("no network saved: wifi connect <ssid> [password]");
  } else if (is(sub, "connect") && argc >= 3) {
    if (strlen(argv[2]) > 32 || (argc >= 4 && strlen(argv[3]) > 63)) { c.println("ssid up to 32, password up to 63 characters"); return; }
    netConnect(argv[2], argc >= 4 ? argv[3] : "");
    c.println("saved; connecting (wifi status to watch)");
  } else if (is(sub, "forget")) {
    netForget();
    c.println("WiFi credentials erased");
  } else if (is(sub, "ap") && argc >= 4 && is(argv[2], "password")) {
    if (strlen(argv[3]) < 8 || strlen(argv[3]) > 63) { c.println("8-63 characters"); return; }
    if (netSetApPassword(argv[3])) c.println("saved; the access point restarts with it now: anyone on it joins again with the new password");
    else c.println("saved; the access point uses it when it starts (wifi ap on starts it now)");
  } else if (is(sub, "ap") && argc >= 3 && is(argv[2], "only")) {
    netUseApOnly();
    if (settings.ssid.length()) c.printf("on its own network only; \"%s\" stays saved: wifi connect joins it again\n", settings.ssid.c_str());
    else c.println("on its own network only");
  } else if (is(sub, "ap")) {
    bool on = true;
    if (argc >= 3 && !parseOnOff(argv[2], on)) { usage(c, "wifi"); return; }
    netSetAp(on);
    c.println(on ? "access point on" : "access point back to automatic (fallback)");
  } else if (is(sub, "fallback") && argc >= 3) {
    bool on;
    if (!parseOnOff(argv[2], on)) { usage(c, "wifi"); return; }
    settings.apFallback = on;
    settingsSave();
    c.printf("fallback access point %s\n", on ? "on" : "off");
  } else {
    usage(c, "wifi");
  }
}

static void cmdBle(XelpArduino& c, int argc, const char** argv) {
  if (argc >= 2 && is(argv[1], "open")) {
    if (locked(c)) return;
    if (bleStopped()) c.println("restarting the camera with Bluetooth on (it cannot start twice in one boot)");
    bleOpenWindow(BLE_MANUAL_WINDOW_MS);
  } else if (argc >= 2 && is(argv[1], "close")) {
    bleClose();
  } else if (argc >= 3 && is(argv[1], "always")) {
    bool on;
    if (!parseOnOff(argv[2], on)) { usage(c, "ble"); return; }
    if (locked(c)) return;
    settings.bleAlways = on;
    settingsSaveSoon();
    if (on && bleStopped()) c.println("restarting the camera with Bluetooth on (it cannot start twice in one boot)");
    if (on) bleRequest();
    c.println(on ? "Bluetooth stays on (WiFi is slower while it is on)"
                 : (bleOn() ? "saved: Bluetooth turns off 2 minutes after WiFi is up with nothing connected over it"
                            : "saved: Bluetooth starts only when needed"));
  } else if (argc >= 2 && !is(argv[1], "status")) {
    usage(c, "ble");
    return;
  }
  printBleLine(c);
  c.printf("  name     \"%s\"; WiFi setup window %s\n", bleName().c_str(),
           bleSetupOpen() ? "open" : "closed (open while WiFi is down, or after a long press on BOOT)");
}

static void cmdName(XelpArduino& c, int argc, const char** argv) {
  if (argc < 2) {
    c.printf("name %s (http://%s.local/, Bluetooth \"%s\")\n", settings.name.c_str(), settings.name.c_str(), bleName().c_str());
    return;
  }
  if (locked(c)) return;
  if (!settingsNameValid(argv[1])) { c.println("letters, digits and '-', up to 24 characters"); return; }
  settings.name = argv[1];
  settingsSaveSecrets();
  c.println("saved; applies after a reboot");
}

static void cmdConfig(XelpArduino& c, int argc, const char** argv) {
  const char* sub = argc >= 2 ? argv[1] : "show";
  if (is(sub, "show")) {
    c.printf("name %s, board %s, wifi \"%s\", ap fallback %s, password %s, cors %s, ntp %s\n", settings.name.c_str(),
             deviceBoard().name, settings.ssid.c_str(), settings.apFallback ? "on" : "off",
             settings.authPass.length() ? "set" : "none", settings.cors ? "on" : "off", settings.ntp ? "on" : "off");
    const Resolution* r = resByIndex(settings.framesize);
    c.printf("camera %s, fps %u, stream %s\n", r ? r->name : "?", settings.fps, settings.streamOn ? "on" : "off");
    for (int i = 0; i < C_COUNT; i++)
      if (settings.ctl[i] != CTL_UNSET) c.printf("  %s %d\n", CONTROLS[i].name, settings.ctl[i]);
    printMotion(c);
    c.printf("timelapse defaults: every %lu ms, %lu photos, %lu s\n", (unsigned long)settings.tlInterval,
             (unsigned long)settings.tlCount, (unsigned long)settings.tlDuration);
    if (settingsDirty()) c.println("(changes not yet saved; saving shortly)");
  } else if (is(sub, "save")) {
    settingsSave();
    c.println("saved");
  } else if (is(sub, "reset")) {
    bool all = argc >= 3 && is(argv[2], "all");
    if (all && locked(c)) return;
    settingsResetDefaults(all);
    cameraResetDefaults();
    motionApply();
    c.println(all ? "everything reset (WiFi, password, name and board too); rebooting" : "camera and feature settings reset");
    if (all) deviceRebootSoon(500);
  } else {
    usage(c, "config");
  }
}

static void cmdPeers(XelpArduino& c, int argc, const char** argv) {
  (void)argc;
  (void)argv;
  netPeersPrint(c);
}

// post [<url> [path]]: a new photo or a file to a web address, in the background (src/post.cpp).
static void cmdPost(XelpArduino& c, int argc, const char** argv) {
  if (argc < 2) {
    String l = postLast();
    if (postBusy()) c.println("a post is running");
    else c.println(l.length() ? l.c_str() : "nothing posted since boot");
    return;
  }
  if (argc > 3) { usage(c, "post"); return; }
  if (locked(c)) return;
  String err;
  if (!postStart(argv[1], argc >= 3 ? argv[2] : "", err)) { c.printf("not posted: %s\n", err.c_str()); return; }
  c.printf("posting %s; the result goes to the log (post shows it)\n", argc >= 3 ? argv[2] : "a new photo");
}

static void cmdTime(XelpArduino& c, int argc, const char** argv) {
  if (argc >= 3 && is(argv[1], "set")) {
    uint32_t s;
    if (!parseUint(argv[2], s) || !clockValid(s)) { c.println("seconds since 1970 (UTC), e.g. time set 1765540800"); return; }
    deviceSetEpochMs((int64_t)s * 1000);
  } else if (argc >= 3 && is(argv[1], "ntp")) {
    bool on;
    if (!parseOnOff(argv[2], on)) { usage(c, "time"); return; }
    settings.ntp = on;
    settingsSave();
    if (on && netStaConnected()) configTime(0, 0, "pool.ntp.org");
  } else if (argc >= 2) {
    usage(c, "time");
    return;
  }
  int64_t t = deviceEpoch();
  if (clockValid(t)) {
    char s[32];
    time_t tt = (time_t)t;
    strftime(s, sizeof s, "%Y-%m-%d %H:%M:%S UTC", gmtime(&tt));
    c.printf("%s (%lld)%s\n", s, (long long)t, settings.ntp ? ", NTP on" : "");
  } else {
    c.printf("clock not set (the web app sets it when it connects; or time set <epoch>, or time ntp on)\n");
  }
}

static void cmdAuth(XelpArduino& c, int argc, const char** argv) {
  if (argc < 2 || is(argv[1], "status")) {
    c.printf("web password %s\n", settings.authPass.length() ? "set: the web app, API and stream ask for it" : "not set");
    return;
  }
  if (locked(c)) return;
  if (is(argv[1], "set") && argc >= 3) {
    if (strlen(argv[2]) < 4 || strlen(argv[2]) > 63) { c.println("4-63 characters"); return; }
    settings.authPass = argv[2];
    settingsSaveSecrets();
    c.println("password set (any user name works in the browser's prompt)");
  } else if (is(argv[1], "off")) {
    settings.authPass = "";
    settingsSaveSecrets();
    c.println("password removed");
  } else {
    usage(c, "auth");
  }
}

static void cmdBoard(XelpArduino& c, int argc, const char** argv) {
  if (argc < 2) {
    const BoardProfile& b = deviceBoard();
    c.printf("%s: %s\n", b.name, b.label);
    c.printf("  camera xclk %d sda %d scl %d d0-d7 %d %d %d %d %d %d %d %d vsync %d href %d pclk %d\n", b.xclk, b.siod,
             b.sioc, b.d0, b.d1, b.d2, b.d3, b.d4, b.d5, b.d6, b.d7, b.vsync, b.href, b.pclk);
    if (b.sd == SD_SPI) c.printf("  sd spi cs %d sck %d miso %d mosi %d\n", b.sdCs, b.sdSck, b.sdMiso, b.sdMosi);
    else if (b.sd == SD_MMC_1BIT) c.printf("  sd sdmmc 1-bit clk %d cmd %d d0 %d\n", b.sdClk, b.sdCmd, b.sdD0);
    c.printf("  led %d, button %d\n  %s\n  pins from: %s\n", b.led, b.button, b.notes, b.source);
    return;
  }
  if (is(argv[1], "list")) {
    for (size_t i = 0; i < BOARD_COUNT; i++)
      c.printf("  %c %-22s %s\n", &BOARDS[i] == &deviceBoard() ? '*' : ' ', BOARDS[i].name, BOARDS[i].label);
    return;
  }
  if (locked(c)) return;
  const BoardProfile* b = boardFind(argv[1]);
  if (!b) { c.println("unknown board; board list"); return; }
  settings.board = b->name;
  settingsSaveSecrets();
  c.printf("board %s saved; rebooting\n", b->name);
  deviceRebootSoon(500);
}

// One table for every console. Help strings are filled from src/core/help.cpp at start.
#define CMD(fn, name) {&XelpArduino::cmd<&fn>, name, nullptr}
static XelpArduino::Cmd kCommands[] = {
    CMD(cmdHelp, "help"),
    CMD(cmdInfo, "info"),
    CMD(cmdVersion, "version"),
    CMD(cmdStatus, "status"),
    CMD(cmdCapabilities, "capabilities"),
    CMD(cmdUptime, "uptime"),
    CMD(cmdStats, "stats"),
    CMD(cmdReboot, "reboot"),
    CMD(cmdCam, "cam"),
    CMD(cmdSnap, "snap"),
    CMD(cmdStream, "stream"),
    CMD(cmdRecord, "record"),
    CMD(cmdTimelapse, "timelapse"),
    CMD(cmdMotion, "motion"),
    CMD(cmdFs, "fs"),
    CMD(cmdWifi, "wifi"),
    CMD(cmdBle, "ble"),
    CMD(cmdName, "name"),
    CMD(cmdConfig, "config"),
    CMD(cmdTime, "time"),
    CMD(cmdPeers, "peers"),
    CMD(cmdPost, "post"),
    CMD(cmdAuth, "auth"),
    CMD(cmdBoard, "board"),
    XELP_FUNC_ENTRY_LAST,
};
#undef CMD

static XELPRESULT unknownLine(XelpArduino& c, const char* line, int len) {
  while (len > 0 && (*line == ' ' || *line == '\t')) { line++; len--; }
  if (len > 0) c.println("unknown command; type help");
  return XELP_S_OK;
}

static const char* kPrompt = "pixelbrat> ";

static void setup(XelpArduino& c, const char* about, Stream& s, Session* sess) {
  // xelp 0.4.5 refuses (XELP_E_LAYOUT, and the console stays silent) if xelp.c was built with other
  // settings than this file: include/xelp_ovr.h must reach both, through -DXELP_CONFIG_OVERRIDE.
  if (c.begin(about, s) == XELP_E_LAYOUT) deviceLog("console: xelp was built with other settings than src/cli.cpp (XELP_E_LAYOUT)");
  c.crlf(true);
  c.setPrompt(kPrompt);
  c.commands(kCommands);
  c.onUnknown(&unknownLine);
  c.setAppPtr(sess);
}

static void startBleSession() {
  bleStream.startSession(bleCliSession());
  setup(cliBle, PB_NAME " " PB_VERSION " Bluetooth console (xelp). Type help.\n", bleStream, &bleSess);
  cliBle.echo(XELP_ECHO_OFF);
}

void cliBegin() {
  for (auto& e : kCommands)
    if (e.mpCmd) e.mpHelpString = helpSummary(e.mpCmd);
  setup(cliUsb, PB_NAME " " PB_VERSION " console (xelp). Type help.\n", Serial, &usbSess);
  startBleSession();
  setup(cliHttp, PB_NAME, httpIo, &httpSess);
  cliHttp.echo(XELP_ECHO_OFF);
  cliHttp.crlf(false);
  cliHttp.setPrompt("");
}

String cliRun(const char* line, const Session& s) {
  DeviceGuard g;
  httpSess = s;
  httpIo.out.clear();
  httpIo.in.clear();
  httpIo.pos = 0;
  cliHttp.discardInput();
  cliHttp.run(line);
  String out = httpIo.out.c_str();
  httpIo.out.clear();
  return out;
}

// ---------------- web console sessions ----------------

bool cliWsOpen(uint32_t id, bool trusted) {
  bool ok = false;
  portENTER_CRITICAL(&wsMux);
  for (auto& w : wsSessions)
    if (!w.used) {
      w.used = true;
      w.started = false;
      w.closing = false;
      w.id = id;
      w.sess.trusted = trusted;
      w.pending.clear();
      ok = true;
      break;
    }
  portEXIT_CRITICAL(&wsMux);
  return ok;
}

void cliWsClose(uint32_t id) {
  portENTER_CRITICAL(&wsMux);
  for (auto& w : wsSessions)
    if (w.used && w.id == id) w.closing = true;
  portEXIT_CRITICAL(&wsMux);
}

void cliWsInput(uint32_t id, const char* data, size_t len) {
  portENTER_CRITICAL(&wsMux);
  for (auto& w : wsSessions)
    if (w.used && !w.closing && w.id == id && w.pending.size() + len < 4096) w.pending.append(data, len);
  portEXIT_CRITICAL(&wsMux);
}

static void wsLoop() {
  for (auto& w : wsSessions) {
    if (!w.used) continue;
    if (w.closing) {
      portENTER_CRITICAL(&wsMux);
      w.used = false;
      w.pending.clear();
      portEXIT_CRITICAL(&wsMux);
      w.io = BufStream();
      continue;
    }
    if (!w.started) {
      w.started = true;
      w.io = BufStream();
      setup(w.cli, PB_NAME " " PB_VERSION " web console (xelp). Type help.\n", w.io, &w.sess);
      w.cli.echo(XELP_ECHO_OFF);   // the page shows what you type
      w.cli.crlf(false);
      w.cli.println(PB_NAME " " PB_VERSION " web console. Type help.");
      w.cli.print(kPrompt);
    }
    std::string in;
    portENTER_CRITICAL(&wsMux);
    in.swap(w.pending);
    portEXIT_CRITICAL(&wsMux);
    if (!in.empty()) {
      w.io.feed(in);
      DeviceGuard g;
      w.cli.poll();
    }
    if (!w.io.out.empty()) {
      netWsSend(w.id, w.io.out.data(), w.io.out.size());
      w.io.out.clear();
    }
  }
}

// ---------------- announcements ----------------

struct Announcement {
  Origin from;
  char text[160];
};
static Announcement annQ[PB_ANNOUNCE_QUEUE];
static uint8_t annHead = 0, annCount = 0;
static portMUX_TYPE annMux = portMUX_INITIALIZER_UNLOCKED;

void cliAnnounce(Origin from, const char* fmt, ...) {
  Announcement a;
  a.from = from;
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(a.text, sizeof a.text, fmt, ap);
  va_end(ap);
  portENTER_CRITICAL(&annMux);
  if (annCount == PB_ANNOUNCE_QUEUE) {   // full: drop the oldest
    annHead = (annHead + 1) % PB_ANNOUNCE_QUEUE;
    annCount--;
  }
  annQ[(annHead + annCount) % PB_ANNOUNCE_QUEUE] = a;
  annCount++;
  portEXIT_CRITICAL(&annMux);
}

// Each line replaces the prompt line (ESC[2K erases it; terminals and the pages' terminal view
// understand it), then the prompt comes back below.
static void announceLoop() {
  for (;;) {
    Announcement a;
    portENTER_CRITICAL(&annMux);
    bool any = annCount > 0;
    if (any) {
      a = annQ[annHead];
      annHead = (annHead + 1) % PB_ANNOUNCE_QUEUE;
      annCount--;
    }
    portEXIT_CRITICAL(&annMux);
    if (!any) return;
    char line[200];
    snprintf(line, sizeof line, "\x1b[2K\r# %s\r\n%s", a.text, kPrompt);
    {
      DeviceGuard g;
      if (a.from != ORIGIN_USB) Serial.print(line);   // the USB log already said it
      if (a.from != ORIGIN_BLE) bleStream.print(line);
    }
    for (auto& w : wsSessions)
      if (w.used && w.started && !w.closing) w.io.out += line;
  }
}

void cliLoop() {
  announceLoop();
  {
    DeviceGuard g;
    cliUsb.poll();
    if (bleStream.session != bleCliSession()) startBleSession();
    cliBle.poll();
  }
  wsLoop();
}
