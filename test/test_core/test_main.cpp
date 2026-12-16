// Host unit tests for the pure core (src/core/): pio test -e native
#include <math.h>
#include <string.h>
#include <unity.h>

#include <set>
#include <string>
#include <vector>

#include "core/avi.h"
#include "core/boards.h"
#include "core/controls.h"
#include "core/help.h"
#include "core/json.h"
#include "core/link.h"
#include "core/motion.h"
#include "core/paths.h"
#include "core/url.h"
#include "core/resolutions.h"
#include "core/routes.h"
#include "core/stats.h"
#include "core/timelapse.h"

using namespace pb;

void setUp() {}
void tearDown() {}

// ---------------- JSON ----------------

static void test_json_writer_nesting_and_commas() {
  JsonWriter j;
  j.beginObject().kv("a", 1).key("b").beginArray().num(1).num(2).beginObject().kv("x", true).endObject().endArray()
      .kv("c", "hi").key("d").null().endObject();
  TEST_ASSERT_EQUAL_STRING("{\"a\":1,\"b\":[1,2,{\"x\":true}],\"c\":\"hi\",\"d\":null}", j.text().c_str());
}

static void test_json_writer_escapes_and_reals() {
  JsonWriter j;
  j.beginObject().kv("s", "a\"b\\c\nd\x01").kvReal("r", 12.50).kvReal("z", 3.0).kvReal("n", NAN).kvReal("neg", -0.001, 2)
      .endObject();
  TEST_ASSERT_EQUAL_STRING("{\"s\":\"a\\\"b\\\\c\\nd\\u0001\",\"r\":12.5,\"z\":3,\"n\":null,\"neg\":0}", j.text().c_str());
}

static void test_json_reader_types() {
  JsonReader r("{ \"s\": \"x\\\"y\\u00e9\", \"n\": -12.5, \"b\": true, \"f\":false, \"o\": {\"k\": [1,{\"z\":2}]}, \"a\": [1,2] }");
  TEST_ASSERT_TRUE(r.valid());
  std::string s;
  TEST_ASSERT_TRUE(r.getString("s", s));
  TEST_ASSERT_EQUAL_STRING("x\"y\xC3\xA9", s.c_str());
  double d;
  TEST_ASSERT_TRUE(r.getNumber("n", d));
  TEST_ASSERT_EQUAL_FLOAT(-12.5, d);
  bool b = false;
  TEST_ASSERT_TRUE(r.getBool("b", b));
  TEST_ASSERT_TRUE(b);
  TEST_ASSERT_TRUE(r.getBool("f", b));
  TEST_ASSERT_FALSE(b);
  TEST_ASSERT_TRUE(r.getRaw("o", s));
  TEST_ASSERT_EQUAL_STRING("{\"k\": [1,{\"z\":2}]}", s.c_str());
  TEST_ASSERT_TRUE(r.getRaw("a", s));
  TEST_ASSERT_EQUAL_STRING("[1,2]", s.c_str());
  TEST_ASSERT_FALSE(r.getString("n", s));   // wrong type
  TEST_ASSERT_FALSE(r.has("missing"));
  TEST_ASSERT_EQUAL(6, (int)r.count());
  TEST_ASSERT_EQUAL_STRING("o", r.keyAt(4).c_str());
}

static void test_json_reader_rejects_malformed() {
  TEST_ASSERT_FALSE(JsonReader("").valid());
  TEST_ASSERT_FALSE(JsonReader("[1,2]").valid());
  TEST_ASSERT_FALSE(JsonReader("{\"a\":1").valid());
  TEST_ASSERT_FALSE(JsonReader("{\"a\" 1}").valid());
  TEST_ASSERT_FALSE(JsonReader("{\"a\":\"unterminated}").valid());
  TEST_ASSERT_TRUE(JsonReader("{}").valid());
  TEST_ASSERT_TRUE(JsonReader("  {\"a\":1}  ").valid());
  std::string out;
  TEST_ASSERT_EQUAL(0, (int)jsonUnquote("\"bad\\q\"", 7, out));
}

// ---------------- resolutions and quality ----------------

static void test_resolution_table_matches_framesize_order() {
  for (size_t i = 0; i < RESOLUTION_COUNT; i++) TEST_ASSERT_EQUAL(i, RESOLUTIONS[i].index);
  TEST_ASSERT_EQUAL(22, (int)RESOLUTION_COUNT);   // FRAMESIZE_96X96 .. FRAMESIZE_QSXGA
  TEST_ASSERT_EQUAL(8, resBySize(640, 480)->index);   // FRAMESIZE_VGA
  TEST_ASSERT_EQUAL(13, resBySize(1600, 1200)->index); // FRAMESIZE_UXGA
}

static void test_resolution_parse() {
  TEST_ASSERT_EQUAL(8, resParse("640x480")->index);
  TEST_ASSERT_EQUAL(8, resParse("640 480")->index);
  TEST_ASSERT_EQUAL(8, resParse("vga")->index);
  TEST_ASSERT_EQUAL(11, resParse("HD")->index);
  TEST_ASSERT_EQUAL(5, resParse("5")->index);
  TEST_ASSERT_NULL(resParse("641x480"));
  TEST_ASSERT_NULL(resParse("huge"));
  TEST_ASSERT_NULL(resParse(""));
  TEST_ASSERT_NULL(resParse("99"));
}

static void test_quality_mapping_round_trips_and_is_monotonic() {
  TEST_ASSERT_EQUAL(JPEG_Q_BEST, qualityToJpegQ(100));
  TEST_ASSERT_EQUAL(JPEG_Q_WORST, qualityToJpegQ(1));
  TEST_ASSERT_EQUAL(JPEG_Q_BEST, qualityToJpegQ(500));
  TEST_ASSERT_EQUAL(JPEG_Q_WORST, qualityToJpegQ(-3));
  int prev = 99;
  for (int p = 1; p <= 100; p++) {
    int q = qualityToJpegQ(p);
    TEST_ASSERT_TRUE(q <= prev);
    prev = q;
  }
  for (int q = JPEG_Q_BEST; q <= JPEG_Q_WORST; q++) TEST_ASSERT_EQUAL(q, qualityToJpegQ(jpegQToQuality(q)));
}

// ---------------- paths ----------------

static void check_path(const char* in, const char* want) {
  char out[PATH_MAX_LEN + 1];
  bool ok = pathSanitize(in, out, sizeof out);
  if (!want) {
    TEST_ASSERT_FALSE_MESSAGE(ok, in);
  } else {
    TEST_ASSERT_TRUE_MESSAGE(ok, in);
    TEST_ASSERT_EQUAL_STRING_MESSAGE(want, out, in);
  }
}

static void test_path_sanitize() {
  check_path("", "/");
  check_path("/", "/");
  check_path("videos", "/videos");
  check_path("//videos///a.avi", "/videos/a.avi");
  check_path("/videos/./a.avi", "/videos/a.avi");
  check_path("/videos/", "/videos");
  check_path("/a b/c-d_e.jpg", "/a b/c-d_e.jpg");
  check_path("/../etc", nullptr);
  check_path("/videos/../../x", nullptr);
  check_path("/a\\b", nullptr);
  check_path("/a:b", nullptr);
  check_path("/a\nb", nullptr);
  check_path("/a*?", nullptr);
  check_path("/trailingdot.", nullptr);
  check_path("/ lead", nullptr);
  std::string longSeg(65, 'x');
  check_path(("/" + longSeg).c_str(), nullptr);
  std::string longPath;
  for (int i = 0; i < 20; i++) longPath += "/abcdefgh";
  check_path(longPath.c_str(), nullptr);
}

static void test_path_helpers() {
  char out[PATH_MAX_LEN + 1];
  TEST_ASSERT_TRUE(pathJoin("/timelapse/x", "frame_00001.jpg", out, sizeof out));
  TEST_ASSERT_EQUAL_STRING("/timelapse/x/frame_00001.jpg", out);
  TEST_ASSERT_FALSE(pathJoin("/a", "b/c", out, sizeof out));
  TEST_ASSERT_FALSE(pathJoin("/a", "..", out, sizeof out));
  TEST_ASSERT_EQUAL_STRING("a.avi", pathBase("/videos/a.avi"));
  TEST_ASSERT_EQUAL_STRING("avi", pathExt("/videos/a.avi"));
  TEST_ASSERT_EQUAL_STRING("", pathExt("/videos/.hidden"));
  TEST_ASSERT_EQUAL_STRING("image/jpeg", mimeFor("/x/Y.JPG"));
  TEST_ASSERT_EQUAL_STRING("video/x-msvideo", mimeFor("a.avi"));
  TEST_ASSERT_EQUAL_STRING("application/octet-stream", mimeFor("a.bin"));
  stampName(out, sizeof out, 1765553445LL, 3, 77);   // 2025-12-12T15:30:45Z
  TEST_ASSERT_EQUAL_STRING("20251212-153045", out);
  stampName(out, sizeof out, 0, 3, 77);
  TEST_ASSERT_EQUAL_STRING("boot0003-000077", out);
  TEST_ASSERT_FALSE(clockValid(1000));
}

static void check_snap(const char* arg, const char* want) {
  char out[PATH_MAX_LEN + 1];
  bool ok = snapPath(arg, "/photos", out, sizeof out);
  if (!want) {
    TEST_ASSERT_FALSE_MESSAGE(ok, arg);
  } else {
    TEST_ASSERT_TRUE_MESSAGE(ok, arg);
    TEST_ASSERT_EQUAL_STRING_MESSAGE(want, out, arg);
  }
}

static void test_snap_names() {
  check_snap("door", "/photos/door.jpg");
  check_snap("door.jpg", "/photos/door.jpg");
  check_snap("Door.JPEG", "/photos/Door.JPEG");
  check_snap("/garden/east", "/garden/east.jpg");
  check_snap("garden/east.jpg", "/garden/east.jpg");
  check_snap("/latest.jpg", "/latest.jpg");
  check_snap("door.png", nullptr);       // a JPEG is a .jpg
  check_snap("notes.txt", nullptr);
  check_snap("/garden/", nullptr);       // a folder
  check_snap("../x", nullptr);
  check_snap("a:b", nullptr);
  check_snap("", nullptr);
  char out[PATH_MAX_LEN + 1];
  TEST_ASSERT_TRUE(pathNumbered("/photos/door.jpg", 1, out, sizeof out));
  TEST_ASSERT_EQUAL_STRING("/photos/door-1.jpg", out);
  TEST_ASSERT_TRUE(pathNumbered("/photos/door.jpg", 12, out, sizeof out));
  TEST_ASSERT_EQUAL_STRING("/photos/door-12.jpg", out);
  TEST_ASSERT_TRUE(pathNumbered("/a.b/door", 3, out, sizeof out));   // a dot in a folder is not an extension
  TEST_ASSERT_EQUAL_STRING("/a.b/door-3", out);
}

static void check_url(const char* url, bool want) {
  const char* err = "";
  TEST_ASSERT_EQUAL_MESSAGE(want, postUrlCheck(url, err), url);
  if (!want) TEST_ASSERT_TRUE_MESSAGE(*err, url);
}

static void test_post_urls() {
  check_url("http://192.168.1.20:8090/hub/upload", true);
  check_url("http://hub.local/hub/upload?key=abc", true);
  check_url("http://pixelbrat:secret@192.168.1.20:8090/hub/upload", true);
  check_url("HTTP://example.com", true);
  check_url("https://example.com/upload", false);
  check_url("ftp://example.com", false);
  check_url("192.168.1.20/upload", false);
  check_url("http://", false);
  check_url("http:///x", false);
  check_url("http://host:/x", false);
  check_url("http://host:0/x", false);
  check_url("http://host:70000/x", false);
  check_url("http://host:8a/x", false);
  check_url("http://ho st/x", false);
  check_url("http://user:pw@/x", false);
  std::string longUrl = "http://h/" + std::string(260, 'x');
  check_url(longUrl.c_str(), false);
  char out[96];
  urlForLog("http://pixelbrat:secret@192.168.1.20:8090/hub/upload?key=abc", out, sizeof out);
  TEST_ASSERT_EQUAL_STRING("http://192.168.1.20:8090/hub/upload?...", out);
  urlForLog("http://hub.local/up", out, sizeof out);
  TEST_ASSERT_EQUAL_STRING("http://hub.local/up", out);
  urlForLog("http://a@b@host/x#frag", out, sizeof out);
  TEST_ASSERT_EQUAL_STRING("http://host/x?...", out);
}

// ---------------- stats ----------------

static void test_rate_meter() {
  RateMeter m;
  int64_t t = 1000000;
  for (int i = 0; i < 60; i++) { m.add(t, 30000); t += 100000; }   // 10 fps, 30 KB
  TEST_ASSERT_FLOAT_WITHIN(0.2, 10.0, m.fps(t - 100000));
  TEST_ASSERT_FLOAT_WITHIN(500, 30000, m.avgBytes());
  TEST_ASSERT_FLOAT_WITHIN(10000, 300000, m.bytesPerSec(t - 100000));
  TEST_ASSERT_EQUAL(0, (int)m.fps(t + 5000000));   // stale
  t += 3000000;                                                     // a pause, then 20 fps
  for (int i = 0; i < 40; i++) { m.add(t, 30000); t += 50000; }
  TEST_ASSERT_FLOAT_WITHIN(1.0, 20.0, m.fps(t - 50000));
  TEST_ASSERT_EQUAL(100, (int)m.count());
}

static void test_format_bytes_and_uptime() {
  char b[32];
  formatBytes(b, sizeof b, 512);
  TEST_ASSERT_EQUAL_STRING("512 B", b);
  formatBytes(b, sizeof b, 29082);
  TEST_ASSERT_EQUAL_STRING("28.4 KB", b);
  formatBytes(b, sizeof b, 32000000000ull);
  TEST_ASSERT_EQUAL_STRING("29.8 GB", b);
  formatUptime(b, sizeof b, 3 * 86400 + 4 * 3600 + 5 * 60 + 6);
  TEST_ASSERT_EQUAL_STRING("3d 04:05:06", b);
  formatUptime(b, sizeof b, 59);
  TEST_ASSERT_EQUAL_STRING("00:00:59", b);
}

// ---------------- AVI ----------------

static uint32_t rd32(const uint8_t* p) { return p[0] | p[1] << 8 | p[2] << 16 | (uint32_t)p[3] << 24; }

static void test_avi_layout_parses_back() {
  // Write a whole file in memory the way the recorder does: placeholder header,
  // frames, index, final header.
  std::vector<uint8_t> f(AVI_HEADER_SIZE, 0);
  AviTracker t;
  t.start(640, 480);
  const uint32_t sizes[] = {1001, 2000, 777};
  std::vector<std::pair<uint32_t, uint32_t>> index;
  int64_t us = 5000000;
  for (uint32_t len : sizes) {
    uint8_t h[8];
    aviChunkHeader(h, len);
    index.push_back({t.add(len, us), len});
    us += 100000;   // 10 fps
    f.insert(f.end(), h, h + 8);
    for (uint32_t i = 0; i < len; i++) f.push_back(i == 0 ? 0xFF : (uint8_t)i);
    if (len & 1) f.push_back(0);
  }
  uint8_t ih[8];
  aviIndexHeader(ih, t.frames());
  f.insert(f.end(), ih, ih + 8);
  for (auto& e : index) {
    uint8_t ent[16];
    aviIndexEntry(ent, e.first, e.second);
    f.insert(f.end(), ent, ent + 16);
  }
  AviInfo info = t.info(true);
  aviHeader(f.data(), info);

  TEST_ASSERT_EQUAL((uint64_t)f.size(), aviFileSize(info));
  TEST_ASSERT_EQUAL_MEMORY("RIFF", &f[0], 4);
  TEST_ASSERT_EQUAL(f.size() - 8, rd32(&f[4]));
  TEST_ASSERT_EQUAL_MEMORY("AVI ", &f[8], 4);
  TEST_ASSERT_EQUAL_MEMORY("avih", &f[24], 4);
  TEST_ASSERT_EQUAL(100000, rd32(&f[32]));     // microseconds per frame, measured
  TEST_ASSERT_EQUAL(0x10, rd32(&f[44]));       // has index
  TEST_ASSERT_EQUAL(3, rd32(&f[48]));          // total frames
  TEST_ASSERT_EQUAL(640, rd32(&f[64]));
  TEST_ASSERT_EQUAL(480, rd32(&f[68]));
  TEST_ASSERT_EQUAL_MEMORY("vids", &f[108], 4);
  TEST_ASSERT_EQUAL_MEMORY("MJPG", &f[112], 4);
  TEST_ASSERT_EQUAL(10000, rd32(&f[132]));     // rate 10000 / scale 1000 = 10 fps
  TEST_ASSERT_EQUAL(3, rd32(&f[140]));         // length
  TEST_ASSERT_EQUAL_MEMORY("MJPG", &f[188], 4);
  TEST_ASSERT_EQUAL_MEMORY("movi", &f[AVI_MOVI_OFFSET], 4);
  uint32_t moviSize = rd32(&f[AVI_MOVI_OFFSET - 4]);
  size_t idx1 = AVI_MOVI_OFFSET + moviSize;    // the movi list ends where idx1 starts
  TEST_ASSERT_EQUAL_MEMORY("idx1", &f[idx1], 4);
  TEST_ASSERT_EQUAL(48, rd32(&f[idx1 + 4]));
  for (int i = 0; i < 3; i++) {
    const uint8_t* e = &f[idx1 + 8 + 16 * i];
    uint32_t off = rd32(e + 8), len = rd32(e + 12);
    const uint8_t* chunk = &f[AVI_MOVI_OFFSET + off];
    TEST_ASSERT_EQUAL_MEMORY("00dc", chunk, 4);
    TEST_ASSERT_EQUAL(sizes[i], rd32(chunk + 4));
    TEST_ASSERT_EQUAL(sizes[i], len);
    TEST_ASSERT_EQUAL_HEX8(0xFF, chunk[8]);    // first byte of the frame
  }
}

static void test_avi_rollover() {
  AviTracker t;
  t.start(320, 240);
  TEST_ASSERT_FALSE(t.full(1000, 100000));
  for (int i = 0; i < 90; i++) t.add(1000, i * 1000);
  TEST_ASSERT_TRUE(t.full(10000, 100000));
}

// ---------------- motion ----------------

static void fill(std::vector<uint8_t>& img, uint8_t v) { std::fill(img.begin(), img.end(), v); }

static void test_motion_downsample_averages() {
  std::vector<uint8_t> img(128 * 96);
  for (int y = 0; y < 96; y++)
    for (int x = 0; x < 128; x++) img[y * 128 + x] = (x % 2) ? 200 : 100;   // 2x2 boxes average to 150
  uint8_t g[MotionDetector::W * MotionDetector::H];
  MotionDetector::downsample(img.data(), 128, 96, g);
  for (int i = 0; i < MotionDetector::W * MotionDetector::H; i++) TEST_ASSERT_EQUAL(150, g[i]);
}

static void test_motion_triggers_on_change_and_respects_cooldown() {
  MotionDetector m;
  MotionConfig c;
  c.threshold = 20;
  c.area = 0.05f;
  c.cooldownMs = 1000;
  c.warmup = 3;
  m.configure(c);
  std::vector<uint8_t> img(160 * 120);
  fill(img, 80);
  uint32_t t = 0;
  for (int i = 0; i < 10; i++) TEST_ASSERT_FALSE(m.feed(img.data(), 160, 120, t += 100).triggered);
  // A bright block covering a quarter of the frame.
  for (int y = 0; y < 60; y++)
    for (int x = 0; x < 80; x++) img[y * 160 + x] = 220;
  MotionResult r = m.feed(img.data(), 160, 120, t += 100);
  TEST_ASSERT_TRUE(r.triggered);
  TEST_ASSERT_FLOAT_WITHIN(0.03, 0.25, r.score);
  TEST_ASSERT_EQUAL(1, (int)m.events());
  // Back to the empty scene and in again, within the cooldown: active but no new event.
  fill(img, 80);
  m.feed(img.data(), 160, 120, t += 100);
  for (int y = 0; y < 60; y++)
    for (int x = 0; x < 80; x++) img[y * 160 + x] = 220;
  r = m.feed(img.data(), 160, 120, t += 100);
  TEST_ASSERT_FALSE(r.triggered);
  // After the cooldown it triggers again.
  fill(img, 80);
  for (int i = 0; i < 12; i++) m.feed(img.data(), 160, 120, t += 100);
  for (int y = 0; y < 60; y++)
    for (int x = 0; x < 80; x++) img[y * 160 + x] = 220;
  r = m.feed(img.data(), 160, 120, t += 100);
  TEST_ASSERT_TRUE(r.triggered);
  TEST_ASSERT_EQUAL(2, (int)m.events());
}

static void test_motion_ignores_noise_and_outside_roi() {
  MotionDetector m;
  MotionConfig c;
  c.threshold = 25;
  c.area = 0.02f;
  c.warmup = 2;
  c.roiX = 0.5f; c.roiY = 0; c.roiW = 0.5f; c.roiH = 1;   // right half only
  m.configure(c);
  std::vector<uint8_t> img(160 * 120);
  uint32_t t = 0;
  for (int i = 0; i < 20; i++) {
    for (size_t k = 0; k < img.size(); k++) img[k] = (uint8_t)(100 + ((k * 7 + i * 13) % 11) - 5);   // +-5 noise
    TEST_ASSERT_FALSE(m.feed(img.data(), 160, 120, t += 100).triggered);
  }
  for (int y = 0; y < 120; y++)
    for (int x = 0; x < 80; x++) img[y * 160 + x] = 250;   // all change in the LEFT half
  MotionResult r = m.feed(img.data(), 160, 120, t += 100);
  TEST_ASSERT_FALSE(r.triggered);
  TEST_ASSERT_EQUAL(0, r.changed);
  TEST_ASSERT_EQUAL(32 * 48, r.cells);
}

static void test_motion_clamp() {
  MotionConfig c;
  c.threshold = 0;
  c.area = 5;
  c.roiX = 0.9f;
  c.roiW = 0.5f;
  TEST_ASSERT_TRUE(motionClamp(c));
  TEST_ASSERT_EQUAL(1, c.threshold);
  TEST_ASSERT_EQUAL_FLOAT(1.0f, c.area);
  TEST_ASSERT_FLOAT_WITHIN(0.001, 0.1f, c.roiW);
}

// ---------------- timelapse ----------------

static void test_timelapse_count_limit() {
  TimelapseClock c;
  TimelapsePlan p;
  p.intervalMs = 1000;
  p.count = 3;
  c.start(10000, p);
  TEST_ASSERT_TRUE(c.due(10000));   // the first shot is immediate
  c.taken(10000);
  TEST_ASSERT_FALSE(c.due(10500));
  TEST_ASSERT_EQUAL(500, (int)c.nextInMs(10500));
  TEST_ASSERT_TRUE(c.due(11000));
  c.taken(11000);
  TEST_ASSERT_FALSE(c.finished(11001));
  TEST_ASSERT_TRUE(c.due(12010));
  c.taken(12010);
  TEST_ASSERT_TRUE(c.finished(12011));
  TEST_ASSERT_FALSE(c.running());
  TEST_ASSERT_EQUAL(3, (int)c.shots());
}

static void test_timelapse_skips_missed_slots_and_duration() {
  TimelapseClock c;
  TimelapsePlan p;
  p.intervalMs = 1000;
  p.durationS = 10;
  c.start(0, p);
  c.due(0);
  c.taken(0);
  TEST_ASSERT_TRUE(c.due(4500));    // slots 1..4 passed; take slot 4, skip 1..3
  TEST_ASSERT_EQUAL(3, (int)c.skipped());
  c.taken(4500);
  TEST_ASSERT_EQUAL(500, (int)c.nextInMs(4500));
  TEST_ASSERT_FALSE(c.finished(9999));
  TEST_ASSERT_TRUE(c.finished(10000));
}

static void test_timelapse_aligned_and_scheduled_start() {
  const int64_t now = 1765800000000LL + 1234;   // a set clock, 1234 ms past a whole 5 s
  TimelapsePlan p;
  p.intervalMs = 5000;
  uint32_t d = 99;
  const char* err = nullptr;
  TEST_ASSERT_TRUE(timelapseFirstDelay(p, now, d, err));   // neither: start now, clock not needed
  TEST_ASSERT_EQUAL(0, (int)d);
  TEST_ASSERT_TRUE(timelapseFirstDelay(p, 5000, d, err));
  p.align = true;
  TEST_ASSERT_TRUE(timelapseFirstDelay(p, now, d, err));
  TEST_ASSERT_EQUAL(3766, (int)d);                          // to the next multiple of 5000
  TEST_ASSERT_TRUE(timelapseFirstDelay(p, now - 1234, d, err));
  TEST_ASSERT_EQUAL(0, (int)d);                             // already on one
  TEST_ASSERT_FALSE(timelapseFirstDelay(p, 5000, d, err));  // clock not set
  TEST_ASSERT_NOT_NULL(err);
  p.align = false;
  p.atMs = now + 2000;
  TEST_ASSERT_TRUE(timelapseFirstDelay(p, now, d, err));
  TEST_ASSERT_EQUAL(2000, (int)d);
  p.atMs = now - 1;
  TEST_ASSERT_FALSE(timelapseFirstDelay(p, now, d, err));
  p.atMs = now + 86400001LL;
  TEST_ASSERT_FALSE(timelapseFirstDelay(p, now, d, err));

  // Waiting for the first shot: not due, not finished, nothing elapsed, the countdown runs.
  TimelapseClock c;
  p.atMs = 0;
  p.durationS = 1;
  c.start(1000, p, 3000);
  TEST_ASSERT_TRUE(c.waiting(2000));
  TEST_ASSERT_FALSE(c.due(3999));
  TEST_ASSERT_FALSE(c.finished(3999));
  TEST_ASSERT_EQUAL(0, (int)c.elapsedMs(2000));
  TEST_ASSERT_EQUAL(2000, (int)c.nextInMs(2000));
  TEST_ASSERT_TRUE(c.due(4000));
  c.taken(4000);
  TEST_ASSERT_FALSE(c.finished(4999));
  TEST_ASSERT_TRUE(c.finished(5000));                        // duration counts from the first shot
}

static void test_timelapse_clamps_interval() {
  TimelapsePlan p;
  p.intervalMs = 5;
  timelapseValid(p);
  TEST_ASSERT_EQUAL(200, (int)p.intervalMs);
}

// ---------------- help, controls, routes ----------------

static void test_help_entries_complete_and_findable() {
  std::set<std::string> commands;
  for (size_t i = 0; i < HELP_COUNT; i++) {
    const HelpEntry& e = HELP[i];
    TEST_ASSERT_TRUE_MESSAGE(strlen(e.summary) > 5, e.topic);
    TEST_ASSERT_TRUE_MESSAGE(strlen(e.usage) > 1, e.topic);
    if (helpIsCommand(e)) commands.insert(e.topic);
    else {
      std::string parent(e.topic, strchr(e.topic, ' '));
      TEST_ASSERT_TRUE_MESSAGE(commands.count(parent), e.topic);   // sub-topics follow their command
    }
  }
  TEST_ASSERT_NOT_NULL(helpFind("CAM   Resolution"));
  TEST_ASSERT_NOT_NULL(helpFind(" fs info "));
  TEST_ASSERT_NULL(helpFind("cam nonsense"));
  TEST_ASSERT_EQUAL_STRING("", helpSummary("nope"));
  const char* spec[] = {"help", "info", "version", "status", "capabilities", "uptime", "reboot", "stats", "cam",
                        "stream", "record", "timelapse", "motion", "fs", "wifi", "ble", "config"};
  for (const char* s : spec) TEST_ASSERT_TRUE_MESSAGE(commands.count(s), s);
}

static void test_controls_parse_and_ranges() {
  TEST_ASSERT_EQUAL(C_COUNT, (int)(sizeof(CONTROLS) / sizeof(CONTROLS[0])));
  for (int i = 0; i < C_COUNT; i++) {
    TEST_ASSERT_EQUAL(i, CONTROLS[i].id);
    TEST_ASSERT_TRUE(CONTROLS[i].def >= CONTROLS[i].min && CONTROLS[i].def <= CONTROLS[i].max);
    if (CONTROLS[i].kind == CK_ENUM) TEST_ASSERT_EQUAL(CONTROLS[i].max + 1, CONTROLS[i].optionCount);
  }
  int v = -9;
  const ControlDef* b = controlFind("Brightness");
  TEST_ASSERT_TRUE(controlParse(*b, "-2", 0x26, v));
  TEST_ASSERT_EQUAL(-2, v);
  TEST_ASSERT_FALSE(controlParse(*b, "-3", 0x26, v));       // OV2640: -2..2
  TEST_ASSERT_TRUE(controlParse(*b, "-3", 0x3660, v));      // OV3660: -3..3
  TEST_ASSERT_FALSE(controlParse(*b, "1x", 0x26, v));
  TEST_ASSERT_TRUE(controlParse(*controlFind("exposure_auto"), "manual", 0, v));
  TEST_ASSERT_EQUAL(0, v);
  TEST_ASSERT_TRUE(controlParse(*controlFind("exposure_auto"), "auto", 0, v));
  TEST_ASSERT_EQUAL(1, v);
  TEST_ASSERT_FALSE(controlParse(*controlFind("vflip"), "auto", 0, v));
  TEST_ASSERT_TRUE(controlParse(*controlFind("wb_mode"), "cloudy", 0, v));
  TEST_ASSERT_EQUAL(2, v);
  TEST_ASSERT_TRUE(controlParse(*controlFind("wb_mode"), "4", 0, v));
  TEST_ASSERT_FALSE(controlParse(*controlFind("wb_mode"), "5", 0, v));
  char buf[8];
  TEST_ASSERT_EQUAL_STRING("sepia", controlFormat(*controlFind("effect"), 6, buf, sizeof buf));
  TEST_ASSERT_EQUAL_STRING("on", controlFormat(*controlFind("lenc"), 1, buf, sizeof buf));
  TEST_ASSERT_EQUAL_STRING("80", controlFormat(*controlFind("quality"), 80, buf, sizeof buf));
}

static void test_routes_unique_and_cover_the_spec() {
  std::set<std::string> seen;
  for (size_t i = 0; i < ROUTE_COUNT; i++) {
    std::string k = std::string(ROUTES[i].method) + " " + ROUTES[i].path;
    TEST_ASSERT_TRUE_MESSAGE(seen.insert(k).second, k.c_str());
    TEST_ASSERT_EQUAL('/', ROUTES[i].path[0]);
  }
  const char* spec[] = {"GET /", "GET /api", "GET /api/info", "GET /api/capabilities", "GET /api/status",
                        "GET /api/stats", "GET /api/camera", "POST /api/camera", "GET /api/resolutions",
                        "GET /api/framerates", "GET /stream", "GET /capture", "GET /api/storage", "GET /api/files",
                        "GET /files/{path}", "DELETE /files/{path}", "GET /api/record", "POST /api/record",
                        "GET /api/timelapse", "POST /api/timelapse", "GET /api/config", "POST /api/config",
                        "GET /api/help", "POST /api/cli"};
  for (const char* s : spec) TEST_ASSERT_TRUE_MESSAGE(seen.count(s), s);
}

// ---------------- boards ----------------

static void test_board_profiles_have_no_pin_clashes() {
  TEST_ASSERT_TRUE(BOARD_COUNT >= 3);
  std::set<std::string> names;
  for (size_t i = 0; i < BOARD_COUNT; i++) {
    const BoardProfile& b = BOARDS[i];
    TEST_ASSERT_TRUE_MESSAGE(names.insert(b.name).second, b.name);
    TEST_ASSERT_EQUAL_PTR(&b, boardFind(b.name));
    int8_t pins[32];
    size_t n = boardPins(b, pins, 32);
    std::set<int> seen;
    for (size_t k = 0; k < n; k++) {
      TEST_ASSERT_TRUE_MESSAGE(pins[k] <= 48, b.name);                       // ESP32-S3 GPIO range
      TEST_ASSERT_FALSE_MESSAGE(pins[k] >= 26 && pins[k] <= 37, b.name);     // flash / octal PSRAM
      TEST_ASSERT_TRUE_MESSAGE(seen.insert(pins[k]).second, b.name);         // each pin used once
    }
    TEST_ASSERT_TRUE(b.xclk >= 0 && b.siod >= 0 && b.sioc >= 0 && b.vsync >= 0 && b.href >= 0 && b.pclk >= 0);
    if (b.sd == SD_SPI) TEST_ASSERT_TRUE(b.sdCs >= 0 && b.sdSck >= 0 && b.sdMiso >= 0 && b.sdMosi >= 0);
    if (b.sd == SD_MMC_1BIT) TEST_ASSERT_TRUE(b.sdClk >= 0 && b.sdCmd >= 0 && b.sdD0 >= 0);
    if (b.ledSharedWithSd) TEST_ASSERT_EQUAL(b.sdCs, b.led);
  }
  TEST_ASSERT_NULL(boardFind("no-such-board"));
}

// ---------------- link: WiFi reasons, CRC, photos over Bluetooth ----------------

void test_wifi_reason_text() {
  TEST_ASSERT_EQUAL_STRING("", pb::wifiReasonText(0));
  TEST_ASSERT_NOT_NULL(strstr(pb::wifiReasonText(201), "2.4 GHz"));
  TEST_ASSERT_NOT_NULL(strstr(pb::wifiReasonText(202), "password"));
  TEST_ASSERT_NOT_NULL(strstr(pb::wifiReasonText(15), "weak"));     // a handshake timeout: either cause
  TEST_ASSERT_NOT_NULL(strstr(pb::wifiReasonText(200), "antenna"));
  TEST_ASSERT_NOT_NULL(strstr(pb::wifiReasonText(2), "antenna"));     // AUTH_EXPIRE: seen at -90 dBm, not a bad password
  TEST_ASSERT_EQUAL_STRING("could not connect", pb::wifiReasonText(9999));
}

void test_reset_reason_text() {
  TEST_ASSERT_EQUAL_STRING("power on", pb::resetReasonText(1));
  TEST_ASSERT_EQUAL_STRING("crash (panic)", pb::resetReasonText(4));
  TEST_ASSERT_EQUAL_STRING("crash (task watchdog)", pb::resetReasonText(6));
  TEST_ASSERT_NOT_NULL(strstr(pb::resetReasonText(9), "brownout"));
  TEST_ASSERT_NOT_NULL(strstr(pb::resetReasonText(0), "USB"));
  TEST_ASSERT_EQUAL_STRING("unknown", pb::resetReasonText(99));
}

void test_const_eq() {
  TEST_ASSERT_TRUE(pb::constEq("hunter22", "hunter22"));
  TEST_ASSERT_FALSE(pb::constEq("hunter22", "hunter23"));
  TEST_ASSERT_FALSE(pb::constEq("hunter2", "hunter22"));
  TEST_ASSERT_FALSE(pb::constEq("hunter22", ""));
  TEST_ASSERT_TRUE(pb::constEq("", ""));
}

void test_crc32_known_values() {
  TEST_ASSERT_EQUAL_HEX32(0xCBF43926u, pb::crc32((const uint8_t*)"123456789", 9));
  TEST_ASSERT_EQUAL_HEX32(0u, pb::crc32(nullptr, 0));
  uint32_t part = pb::crc32((const uint8_t*)"1234", 4);   // continues across pieces
  TEST_ASSERT_EQUAL_HEX32(0xCBF43926u, pb::crc32((const uint8_t*)"56789", 5, part));
}

void test_photo_cmd_parse() {
  TEST_ASSERT_EQUAL(pb::PHOTO_SNAP, pb::parsePhotoCmd("snap").kind);
  TEST_ASSERT_EQUAL(pb::PHOTO_SNAP, pb::parsePhotoCmd("  snap").kind);
  TEST_ASSERT_EQUAL(pb::PHOTO_CANCEL, pb::parsePhotoCmd("cancel").kind);
  pb::PhotoCmd r = pb::parsePhotoCmd("resend 1020 509");
  TEST_ASSERT_EQUAL(pb::PHOTO_RESEND, r.kind);
  TEST_ASSERT_EQUAL_UINT32(1020, r.offset);
  TEST_ASSERT_EQUAL_UINT32(509, r.length);
  pb::PhotoCmd a = pb::parsePhotoCmd("auth secret word");
  TEST_ASSERT_EQUAL(pb::PHOTO_AUTH, a.kind);
  TEST_ASSERT_EQUAL_STRING("secret word", a.arg);
  for (const char* bad : {"", "snapx", "snap now", "resend", "resend 5", "resend 5 0", "resend -1 4", "resend 1 2 3",
                          "resend 99999999999 1", "SNAP", "delete"})
    TEST_ASSERT_EQUAL_MESSAGE(pb::PHOTO_BAD, pb::parsePhotoCmd(bad).kind, bad);
  TEST_ASSERT_EQUAL(pb::PHOTO_BAD, pb::parsePhotoCmd(nullptr).kind);
}

void test_ble_idle_only_when_nothing_needs_it() {
  TEST_ASSERT_TRUE(pb::bleIdle(false, true, false, false, false));
  TEST_ASSERT_FALSE(pb::bleIdle(true, true, false, false, false));    // ble always on
  TEST_ASSERT_FALSE(pb::bleIdle(false, false, false, false, false));  // WiFi down: Bluetooth may be the only way in
  TEST_ASSERT_FALSE(pb::bleIdle(false, true, true, false, false));    // someone is connected
  TEST_ASSERT_FALSE(pb::bleIdle(false, true, false, true, false));    // setup window open
  TEST_ASSERT_FALSE(pb::bleIdle(false, true, false, false, true));    // a photo is going out
}

void test_since_counts_from_the_first_true() {
  pb::Since s;
  TEST_ASSERT_EQUAL_UINT32(0, s.update(true, 4));        // starts now: 0, not "a long time" (a bug once started
  TEST_ASSERT_EQUAL_UINT32(0, s.update(true, 4));        //  Bluetooth 4 s after boot as "WiFi out of reach")
  TEST_ASSERT_EQUAL_UINT32(19996, s.update(true, 20000));
  TEST_ASSERT_EQUAL_UINT32(0, s.update(false, 20001));
  TEST_ASSERT_EQUAL_UINT32(0, s.update(true, 30000));
  TEST_ASSERT_EQUAL_UINT32(500, s.update(true, 30500));
  pb::Since w;                                            // across millis() wrap-around
  w.update(true, 0xFFFFFF00u);
  TEST_ASSERT_EQUAL_UINT32(0x200, w.update(true, 0x100));
}

static uint32_t le32(const uint8_t* p) { return p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t)p[3] << 24); }

void test_photo_packets_cover_the_photo() {
  uint8_t photo[1000], out[64], back[1000] = {0};
  for (int i = 0; i < 1000; i++) photo[i] = (uint8_t)(i * 7);
  uint32_t off = 0;
  int packets = 0;
  while (size_t n = pb::photoPacket(out, sizeof out, photo, sizeof photo, off)) {
    TEST_ASSERT_EQUAL_UINT32(off, le32(out));
    TEST_ASSERT_TRUE(n <= sizeof out);
    memcpy(back + off, out + pb::kPhotoHeader, n - pb::kPhotoHeader);
    off += n - pb::kPhotoHeader;
    packets++;
  }
  TEST_ASSERT_EQUAL_UINT32(1000, off);
  TEST_ASSERT_EQUAL(17, packets);   // 60 bytes each, the last 40
  TEST_ASSERT_EQUAL_MEMORY(photo, back, 1000);
  TEST_ASSERT_EQUAL(0, pb::photoPacket(out, 4, photo, 1000, 0));       // no room for data
  TEST_ASSERT_EQUAL(0, pb::photoPacket(out, 64, photo, 1000, 1000));   // past the end
  static uint8_t big[70000];                                            // offsets past 64 KB
  big[69999] = 0xAB;
  TEST_ASSERT_EQUAL(14, pb::photoPacket(out, 64, big, sizeof big, 69990));
  TEST_ASSERT_EQUAL_UINT32(69990, le32(out));
  TEST_ASSERT_EQUAL_HEX8(0xAB, out[13]);
}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_json_writer_nesting_and_commas);
  RUN_TEST(test_json_writer_escapes_and_reals);
  RUN_TEST(test_json_reader_types);
  RUN_TEST(test_json_reader_rejects_malformed);
  RUN_TEST(test_resolution_table_matches_framesize_order);
  RUN_TEST(test_resolution_parse);
  RUN_TEST(test_quality_mapping_round_trips_and_is_monotonic);
  RUN_TEST(test_path_sanitize);
  RUN_TEST(test_path_helpers);
  RUN_TEST(test_rate_meter);
  RUN_TEST(test_format_bytes_and_uptime);
  RUN_TEST(test_avi_layout_parses_back);
  RUN_TEST(test_avi_rollover);
  RUN_TEST(test_motion_downsample_averages);
  RUN_TEST(test_motion_triggers_on_change_and_respects_cooldown);
  RUN_TEST(test_motion_ignores_noise_and_outside_roi);
  RUN_TEST(test_motion_clamp);
  RUN_TEST(test_timelapse_count_limit);
  RUN_TEST(test_timelapse_skips_missed_slots_and_duration);
  RUN_TEST(test_wifi_reason_text);
  RUN_TEST(test_reset_reason_text);
  RUN_TEST(test_const_eq);
  RUN_TEST(test_crc32_known_values);
  RUN_TEST(test_photo_cmd_parse);
  RUN_TEST(test_photo_packets_cover_the_photo);
  RUN_TEST(test_ble_idle_only_when_nothing_needs_it);
  RUN_TEST(test_since_counts_from_the_first_true);
  RUN_TEST(test_timelapse_aligned_and_scheduled_start);
  RUN_TEST(test_timelapse_clamps_interval);
  RUN_TEST(test_help_entries_complete_and_findable);
  RUN_TEST(test_snap_names);
  RUN_TEST(test_post_urls);
  RUN_TEST(test_controls_parse_and_ranges);
  RUN_TEST(test_routes_unique_and_cover_the_spec);
  RUN_TEST(test_board_profiles_have_no_pin_clashes);
  return UNITY_END();
}
