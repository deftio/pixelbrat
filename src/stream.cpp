#include "stream.h"

#include <WiFi.h>
#include <esp_timer.h>

#include "camera.h"
#include "config.h"
#include "core/stats.h"
#include "device.h"
#include "net.h"
#include "settings.h"

using namespace pb;

#define BOUNDARY "pixelbratframe"

static WiFiServer server(PB_STREAM_PORT);
static portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;
static volatile int clients = 0;
static volatile uint32_t generation = 0;   // bumped by `stream stop`: viewers of an older one leave
static StreamStats st;
static RateMeter meter;

bool streamEnabled() { return settings.streamOn; }
int streamClients() { return clients; }

void streamSetEnabled(bool on) {
  settings.streamOn = on;
  if (!on) generation++;
}

StreamStats streamStats() {
  portENTER_CRITICAL(&mux);
  StreamStats s = st;
  int64_t now = esp_timer_get_time();
  s.fps = meter.fps(now);
  s.bytesPerSec = meter.bytesPerSec(now);
  portEXIT_CRITICAL(&mux);
  s.clients = clients;
  return s;
}

void streamJson(JsonWriter& w) {
  StreamStats s = streamStats();
  w.beginObject()
      .kv("enabled", streamEnabled())
      .kv("port", PB_STREAM_PORT)
      .kv("clients", s.clients)
      .kv("max_clients", PB_MAX_STREAM_CLIENTS)
      .kv("served", s.served)
      .kv("frames_sent", s.framesSent)
      .kv("bytes_sent", (unsigned long long)s.bytesSent)
      .kv("skipped", s.skipped)
      .kvReal("fps", s.fps, 1)
      .kvReal("bytes_per_s", s.bytesPerSec, 0)
      .endObject();
}

static void sendSimple(WiFiClient& c, int code, const char* reason, const char* body) {
  c.printf("HTTP/1.1 %d %s\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: %u\r\n", code, reason,
           (unsigned)strlen(body));
  if (code == 401) c.print("WWW-Authenticate: Basic realm=\"pixelbrat\"\r\n");
  if (settings.cors) c.print("Access-Control-Allow-Origin: *\r\n");
  c.print("\r\n");
  c.print(body);
}

// The request line and the headers we need, within 3 s.
static bool readRequest(WiFiClient& c, String& target, String& auth, String* origin = nullptr, String* host = nullptr) {
  uint32_t t0 = millis();
  String line;
  bool first = true;
  while (c.connected() && millis() - t0 < 3000) {
    int ch = c.read();
    if (ch < 0) { vTaskDelay(pdMS_TO_TICKS(5)); continue; }
    if (ch == '\r') continue;
    if (ch != '\n') {
      if (line.length() < 512) line += (char)ch;
      continue;
    }
    if (first) {
      first = false;
      int a = line.indexOf(' '), b = line.lastIndexOf(' ');
      if (a < 0 || b <= a || !line.startsWith("GET ")) return false;
      target = line.substring(a + 1, b);
    } else if (line.length() == 0) {
      return true;
    } else if (line.length() > 14 && strncasecmp(line.c_str(), "authorization:", 14) == 0) {
      auth = line.substring(14);
      auth.trim();
    } else if (origin && line.length() > 7 && strncasecmp(line.c_str(), "origin:", 7) == 0) {
      *origin = line.substring(7);
      origin->trim();
    } else if (host && line.length() > 5 && strncasecmp(line.c_str(), "host:", 5) == 0) {
      *host = line.substring(5);
      host->trim();
    }
    line = "";
  }
  return false;
}

static String queryParam(const String& target, const char* name) {
  int q = target.indexOf('?');
  if (q < 0) return "";
  String key = String(name) + "=";
  int i = q + 1;
  while (i < (int)target.length()) {
    int amp = target.indexOf('&', i);
    if (amp < 0) amp = target.length();
    if (target.substring(i, i + key.length()) == key) return target.substring(i + key.length(), amp);
    i = amp + 1;
  }
  return "";
}

static String hostPart(String s) {
  int scheme = s.indexOf("://");
  if (scheme >= 0) s = s.substring(scheme + 3);
  int colon = s.indexOf(':');
  return colon >= 0 ? s.substring(0, colon) : s;
}

static void viewer(WiFiClient& c) {
  String target, auth, origin, host;
  if (!readRequest(c, target, auth, &origin, &host)) return;
  String path = target.substring(0, target.indexOf('?') < 0 ? target.length() : target.indexOf('?'));
  if (path != "/stream" && path != "/") { sendSimple(c, 404, "Not Found", "the stream is at /stream\n"); return; }
  if (!netAuthorized(auth, queryParam(target, "token"))) { sendSimple(c, 401, "Unauthorized", "password required\n"); return; }
  if (!streamEnabled()) { sendSimple(c, 503, "Service Unavailable", "the stream is stopped (stream start)\n"); return; }
  if (!cameraOk()) { sendSimple(c, 503, "Service Unavailable", "camera not available\n"); return; }

  int maxFps = queryParam(target, "fps").toInt();
  int64_t gapUs = maxFps > 0 ? 1000000LL / maxFps : 0;
  c.setNoDelay(true);
  c.setTimeout(PB_STREAM_SEND_TIMEOUT_MS / 1000);
  c.print("HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=" BOUNDARY
          "\r\nCache-Control: no-store\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\n");
  // The camera's own web app (port 80, same host) may draw the stream into a canvas
  // (<img crossorigin>) for its browser-side filters.
  if (settings.cors) c.print("Access-Control-Allow-Origin: *\r\n");
  else if (origin.length() && hostPart(origin) == hostPart(host)) c.printf("Access-Control-Allow-Origin: %s\r\nVary: Origin\r\n", origin.c_str());
  c.print("\r\n");

  uint32_t gen = generation, lastSeq = 0;
  int64_t lastSent = 0;
  portENTER_CRITICAL(&mux);
  st.served++;
  portEXIT_CRITICAL(&mux);
  cameraDemand(+1);
  while (c.connected() && gen == generation && streamEnabled()) {
    FrameRef f = cameraWaitNewer(lastSeq, 1000);
    if (!f) continue;
    if (gapUs && lastSent && f.tsUs() - lastSent < gapUs - gapUs / 8) { lastSeq = f.seq(); continue; }
    uint32_t skipped = lastSeq && f.seq() > lastSeq + 1 ? f.seq() - lastSeq - 1 : 0;
    lastSeq = f.seq();
    lastSent = f.tsUs();
    char hdr[192];
    int n = snprintf(hdr, sizeof hdr,
                     "\r\n--" BOUNDARY "\r\nContent-Type: image/jpeg\r\nContent-Length: %u\r\nX-Frame-Seq: %lu\r\n"
                     "X-Timestamp: %lld.%06lld\r\n\r\n",
                     (unsigned)f.len(), (unsigned long)f.seq(), f.tsUs() / 1000000, f.tsUs() % 1000000);
    if (c.write((const uint8_t*)hdr, n) != (size_t)n) break;
    if (c.write(f.data(), f.len()) != f.len()) break;
    portENTER_CRITICAL(&mux);
    st.framesSent++;
    st.bytesSent += f.len();
    st.skipped += skipped;
    meter.add(esp_timer_get_time(), f.len());
    portEXIT_CRITICAL(&mux);
  }
  cameraDemand(-1);
}

static void viewerTask(void* arg) {
  WiFiClient* c = (WiFiClient*)arg;
  viewer(*c);
  c->stop();
  delete c;
  portENTER_CRITICAL(&mux);
  clients--;
  portEXIT_CRITICAL(&mux);
  vTaskDelete(nullptr);
}

static void acceptTask(void*) {
  server.begin();
  for (;;) {
    WiFiClient c = server.available();
    if (!c) { vTaskDelay(pdMS_TO_TICKS(20)); continue; }
    if (clients >= PB_MAX_STREAM_CLIENTS) {
      String t, a;
      readRequest(c, t, a);
      sendSimple(c, 503, "Service Unavailable", "too many viewers\n");
      c.stop();
      continue;
    }
    WiFiClient* h = new WiFiClient(c);
    portENTER_CRITICAL(&mux);
    clients++;
    portEXIT_CRITICAL(&mux);
    if (xTaskCreatePinnedToCore(viewerTask, "view", 4096, h, 3, nullptr, 0) != pdPASS) {
      h->stop();
      delete h;
      portENTER_CRITICAL(&mux);
      clients--;
      portEXIT_CRITICAL(&mux);
    }
  }
}

void streamBegin() { xTaskCreatePinnedToCore(acceptTask, "stream", 4096, nullptr, 2, nullptr, 0); }
