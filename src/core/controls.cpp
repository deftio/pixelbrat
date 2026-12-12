#include "controls.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

namespace pb {

static const char* const kGainCeiling[] = {"2x", "4x", "8x", "16x", "32x", "64x", "128x"};
static const char* const kWbMode[] = {"auto", "sunny", "cloudy", "office", "home"};
static const char* const kEffect[] = {"none", "negative", "grayscale", "red", "green", "blue", "sepia"};

// Keep the order of ControlId.
const ControlDef CONTROLS[C_COUNT] = {
    {C_QUALITY, "quality", "JPEG quality", "image", CK_RANGE, 1, 100, 80, "%",
     "higher is better and larger (driver scale 4-63, inverted)", nullptr, 0},
    {C_BRIGHTNESS, "brightness", "Brightness", "image", CK_RANGE, -2, 2, 0, "", "", nullptr, 0},
    {C_CONTRAST, "contrast", "Contrast", "image", CK_RANGE, -2, 2, 0, "", "", nullptr, 0},
    {C_SATURATION, "saturation", "Saturation", "image", CK_RANGE, -2, 2, 0, "", "", nullptr, 0},
    {C_SHARPNESS, "sharpness", "Sharpness", "image", CK_RANGE, -2, 2, 0, "", "not on every sensor", nullptr, 0},
    {C_EXPOSURE_AUTO, "exposure_auto", "Auto exposure", "exposure", CK_BOOL, 0, 1, 1, "", "auto exposure control (AEC)",
     nullptr, 0},
    {C_EXPOSURE, "exposure", "Exposure", "exposure", CK_RANGE, 0, 1200, 300, "",
     "manual exposure; used when exposure_auto is off", nullptr, 0},
    {C_AE_LEVEL, "ae_level", "Exposure bias", "exposure", CK_RANGE, -2, 2, 0, "", "auto exposure target", nullptr, 0},
    {C_AEC_DSP, "aec_dsp", "Night exposure (DSP)", "exposure", CK_BOOL, 0, 1, 0, "",
     "DSP-assisted exposure, brighter in low light", nullptr, 0},
    {C_GAIN_AUTO, "gain_auto", "Auto gain", "exposure", CK_BOOL, 0, 1, 1, "", "auto gain control (AGC)", nullptr, 0},
    {C_GAIN, "gain", "Gain", "exposure", CK_RANGE, 0, 30, 0, "", "manual gain; used when gain_auto is off", nullptr, 0},
    {C_GAIN_CEILING, "gain_ceiling", "Gain ceiling", "exposure", CK_ENUM, 0, 6, 0, "", "auto gain limit", kGainCeiling, 7},
    {C_AWB, "awb", "Auto white balance", "color", CK_BOOL, 0, 1, 1, "", "", nullptr, 0},
    {C_AWB_GAIN, "awb_gain", "White balance gain", "color", CK_BOOL, 0, 1, 1, "", "", nullptr, 0},
    {C_WB_MODE, "wb_mode", "White balance mode", "color", CK_ENUM, 0, 4, 0, "", "used with awb_gain on", kWbMode, 5},
    {C_EFFECT, "effect", "Effect", "color", CK_ENUM, 0, 6, 0, "", "applied by the sensor", kEffect, 7},
    {C_HMIRROR, "hmirror", "Mirror", "image", CK_BOOL, 0, 1, 0, "", "flip left-right", nullptr, 0},
    {C_VFLIP, "vflip", "Flip", "image", CK_BOOL, 0, 1, 0, "", "flip upside down", nullptr, 0},
    {C_LENC, "lenc", "Lens correction", "advanced", CK_BOOL, 0, 1, 1, "", "brightens the corners", nullptr, 0},
    {C_BPC, "bpc", "Black pixel correction", "advanced", CK_BOOL, 0, 1, 0, "", "", nullptr, 0},
    {C_WPC, "wpc", "White pixel correction", "advanced", CK_BOOL, 0, 1, 1, "", "", nullptr, 0},
    {C_RAW_GMA, "raw_gma", "Gamma", "advanced", CK_BOOL, 0, 1, 1, "", "sensor gamma curve", nullptr, 0},
    {C_DCW, "dcw", "Downsize (DCW)", "advanced", CK_BOOL, 0, 1, 1, "", "sensor-side downscaling", nullptr, 0},
    {C_COLORBAR, "colorbar", "Test pattern", "advanced", CK_BOOL, 0, 1, 0, "", "colour bars instead of the image",
     nullptr, 0},
};

const ControlDef* controlFind(const char* name) {
  if (!name) return nullptr;
  for (const ControlDef& c : CONTROLS)
    if (strcasecmp(c.name, name) == 0) return &c;
  return nullptr;
}

const ControlDef* controlById(int id) { return (id >= 0 && id < C_COUNT) ? &CONTROLS[id] : nullptr; }

void controlRange(const ControlDef& c, uint16_t pid, int& lo, int& hi) {
  lo = c.min;
  hi = c.max;
  // OV3660: the driver takes -3..3 for these (esp32-camera ov3660.c).
  if (pid == 0x3660 && (c.id == C_BRIGHTNESS || c.id == C_CONTRAST || c.id == C_SATURATION ||
                        c.id == C_SHARPNESS || c.id == C_AE_LEVEL)) {
    lo = -3;
    hi = 3;
  }
}

static bool isWord(const char* t, const char* a, const char* b = nullptr, const char* c = nullptr) {
  return strcasecmp(t, a) == 0 || (b && strcasecmp(t, b) == 0) || (c && strcasecmp(t, c) == 0);
}

bool controlParse(const ControlDef& c, const char* text, uint16_t pid, int& value) {
  if (!text || !*text) return false;
  if (c.kind == CK_BOOL) {
    bool autoCtl = c.id == C_EXPOSURE_AUTO || c.id == C_GAIN_AUTO;
    if (isWord(text, "on", "true", "yes") || strcmp(text, "1") == 0 || (autoCtl && isWord(text, "auto"))) {
      value = 1;
      return true;
    }
    if (isWord(text, "off", "false", "no") || strcmp(text, "0") == 0 || (autoCtl && isWord(text, "manual"))) {
      value = 0;
      return true;
    }
    return false;
  }
  if (c.kind == CK_ENUM) {
    for (int i = 0; i < c.optionCount; i++)
      if (strcasecmp(c.options[i], text) == 0) { value = i; return true; }
  }
  char* end = nullptr;
  long v = strtol(text, &end, 10);
  if (!end || *end != '\0') return false;
  int lo, hi;
  controlRange(c, pid, lo, hi);
  if (v < lo || v > hi) return false;
  value = (int)v;
  return true;
}

const char* controlFormat(const ControlDef& c, int value, char* buf, size_t n) {
  if (c.kind == CK_BOOL) return value ? "on" : "off";
  if (c.kind == CK_ENUM && value >= 0 && value < c.optionCount) return c.options[value];
  snprintf(buf, n, "%d", value);
  return buf;
}

}  // namespace pb
