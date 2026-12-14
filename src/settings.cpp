#include "settings.h"

#include <Preferences.h>
#include <esp_random.h>

#include "config.h"

Settings settings;
static Preferences prefs;
static uint32_t saveAt = 0;
static const char* NS = "pixelbrat";

static void defaultsFeatures() {
  Settings d;   // member defaults
  settings.framesize = PB_DEFAULT_FRAMESIZE;
  settings.stillsize = PB_DEFAULT_STILLSIZE;
  settings.fps = PB_DEFAULT_FPS;
  for (int i = 0; i < pb::C_COUNT; i++) settings.ctl[i] = CTL_UNSET;
  settings.streamOn = true;
  settings.motionOn = d.motionOn;
  settings.mThreshold = d.mThreshold;
  settings.mArea = d.mArea;
  settings.mCooldownS = d.mCooldownS;
  settings.mIntervalMs = d.mIntervalMs;
  settings.mAction = d.mAction;
  settings.mClipS = d.mClipS;
  for (int i = 0; i < 4; i++) settings.roi[i] = d.roi[i];
  settings.tlInterval = d.tlInterval;
  settings.tlCount = d.tlCount;
  settings.tlDuration = d.tlDuration;
  settings.recFps = d.recFps;
  settings.cors = false;
  settings.ntp = false;
}

static String randomPassword() {
  static const char* kChars = "abcdefghjkmnpqrstuvwxyz23456789";   // no 0/o, 1/l/i
  String s;
  for (int i = 0; i < 10; i++) s += kChars[esp_random() % 31];
  return s;
}

bool settingsNameValid(const char* n) {
  size_t len = strlen(n);
  if (len < 1 || len > 24 || n[0] == '-' || n[len - 1] == '-') return false;
  for (size_t i = 0; i < len; i++)
    if (!isalnum((unsigned char)n[i]) && n[i] != '-') return false;
  return true;
}

// Preferences logs an error for each string or blob key it cannot find, and a new board has none.
static String str(const char* key, const char* def) { return prefs.isKey(key) ? prefs.getString(key, def) : String(def); }

void settingsLoad() {
  defaultsFeatures();
  prefs.begin(NS, false);
  settings.name = str("name", PB_HOSTNAME);
  settings.ssid = str("ssid", "");
  settings.pass = str("pass", "");
  settings.apPass = str("appass", "");
  settings.apFallback = prefs.getBool("apfb", true);
  settings.apOnly = prefs.getBool("aponly", false);
  settings.authPass = str("auth", "");
  settings.board = str("board", "");
  settings.cors = prefs.getBool("cors", false);
  settings.ntp = prefs.getBool("ntp", false);
  settings.bleAlways = prefs.getBool("bleon", false);
  // "vsize"/"ssize" replace 0.1.0's single "fsize" (VGA by default), so cameras move to the new
  // defaults: video HD, photos UXGA.
  settings.framesize = prefs.getUChar("vsize", PB_DEFAULT_FRAMESIZE);
  settings.stillsize = prefs.getUChar("ssize", PB_DEFAULT_STILLSIZE);
  settings.fps = prefs.getUChar("fps", PB_DEFAULT_FPS);
  settings.streamOn = prefs.getBool("stream", true);
  if (prefs.isKey("ctl") && prefs.getBytesLength("ctl") == sizeof(settings.ctl)) prefs.getBytes("ctl", settings.ctl, sizeof(settings.ctl));
  settings.motionOn = prefs.getBool("mon", false);
  settings.mThreshold = prefs.getUChar("mthr", 25);
  settings.mArea = prefs.isKey("marea") ? prefs.getFloat("marea", 2.0f) : 2.0f;   // getFloat is a blob read
  settings.mCooldownS = prefs.getUShort("mcool", 10);
  settings.mIntervalMs = prefs.getUShort("mint", 250);
  settings.mAction = prefs.getUChar("mact", MA_EVENT);
  settings.mClipS = prefs.getUShort("mclip", 10);
  if (prefs.isKey("roi") && prefs.getBytesLength("roi") == sizeof(settings.roi)) prefs.getBytes("roi", settings.roi, sizeof(settings.roi));
  settings.tlInterval = prefs.getULong("tlint", 5000);
  settings.tlCount = prefs.getULong("tlcnt", 0);
  settings.tlDuration = prefs.getULong("tldur", 0);
  settings.recFps = prefs.getUChar("recfps", 0);
  settings.bootCount = prefs.getULong("boots", 0) + 1;
  prefs.putULong("boots", settings.bootCount);
  // The stream token's key: random, made once, never shown. With it the token in a stream URL (which
  // can leak through history, logs or a shared link) says nothing about the password.
  if (!prefs.isKey("tokkey") || prefs.getBytesLength("tokkey") != sizeof settings.tokenKey ||
      prefs.getBytes("tokkey", settings.tokenKey, sizeof settings.tokenKey) != sizeof settings.tokenKey) {
    esp_fill_random(settings.tokenKey, sizeof settings.tokenKey);
    prefs.putBytes("tokkey", settings.tokenKey, sizeof settings.tokenKey);
  }
  if (settings.apPass.length() < 8) {   // first boot: a password of its own for the access point
    settings.apPass = randomPassword();
    prefs.putString("appass", settings.apPass);
  }
  prefs.end();

  if (!settingsNameValid(settings.name.c_str())) settings.name = PB_HOSTNAME;
  if (settings.framesize > 21) settings.framesize = PB_DEFAULT_FRAMESIZE;
  if (settings.stillsize > 21) settings.stillsize = PB_DEFAULT_STILLSIZE;
  if (settings.fps > 60) settings.fps = PB_DEFAULT_FPS;
  if (settings.mAction > MA_CLIP) settings.mAction = MA_EVENT;
  if (settings.mIntervalMs < 50) settings.mIntervalMs = 50;
}

void settingsSave() {
  saveAt = 0;
  prefs.begin(NS, false);
  prefs.putBool("apfb", settings.apFallback);
  prefs.putBool("aponly", settings.apOnly);
  prefs.putBool("cors", settings.cors);
  prefs.putBool("ntp", settings.ntp);
  prefs.putBool("bleon", settings.bleAlways);
  prefs.putUChar("vsize", settings.framesize);
  prefs.putUChar("ssize", settings.stillsize);
  if (prefs.isKey("fsize")) prefs.remove("fsize");
  prefs.putUChar("fps", settings.fps);
  prefs.putBool("stream", settings.streamOn);
  prefs.putBytes("ctl", settings.ctl, sizeof(settings.ctl));
  prefs.putBool("mon", settings.motionOn);
  prefs.putUChar("mthr", settings.mThreshold);
  prefs.putFloat("marea", settings.mArea);
  prefs.putUShort("mcool", settings.mCooldownS);
  prefs.putUShort("mint", settings.mIntervalMs);
  prefs.putUChar("mact", settings.mAction);
  prefs.putUShort("mclip", settings.mClipS);
  prefs.putBytes("roi", settings.roi, sizeof(settings.roi));
  prefs.putULong("tlint", settings.tlInterval);
  prefs.putULong("tlcnt", settings.tlCount);
  prefs.putULong("tldur", settings.tlDuration);
  prefs.putUChar("recfps", settings.recFps);
  prefs.end();
}

void settingsSaveSoon() {
  saveAt = millis() + 1500;
  if (!saveAt) saveAt = 1;
}

bool settingsDirty() { return saveAt != 0; }

void settingsLoop() {
  if (saveAt && (int32_t)(millis() - saveAt) >= 0) settingsSave();
}

void settingsSaveSecrets() {
  prefs.begin(NS, false);
  prefs.putString("name", settings.name);
  prefs.putString("ssid", settings.ssid);
  prefs.putString("pass", settings.pass);
  prefs.putString("appass", settings.apPass);
  prefs.putString("auth", settings.authPass);
  prefs.putString("board", settings.board);
  prefs.end();
}

void settingsClearWifi() {
  settings.apOnly = false;
  settings.ssid = "";
  settings.pass = "";
  prefs.begin(NS, false);
  prefs.remove("ssid");
  prefs.remove("pass");
  prefs.putBool("aponly", false);
  prefs.end();
}

void settingsResetDefaults(bool all) {
  defaultsFeatures();
  if (all) {
    settings.name = PB_HOSTNAME;
    settings.ssid = "";
    settings.pass = "";
    settings.authPass = "";
    settings.board = "";
    settings.apFallback = true;
    settings.apOnly = false;
    settings.apPass = randomPassword();
    esp_fill_random(settings.tokenKey, sizeof settings.tokenKey);
    prefs.begin(NS, false);
    prefs.putBytes("tokkey", settings.tokenKey, sizeof settings.tokenKey);
    prefs.end();
    settingsSaveSecrets();
  }
  settingsSave();
}
