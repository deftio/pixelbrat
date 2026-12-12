// Pixelbrat core: camera controls, defined once.
//
// The console (`cam <control> [value]`), the HTTP API (GET/POST /api/camera), the web
// app's settings panel and the saved settings all come from this table. Ranges are the
// driver's conventions; a few sensors take wider ones (controlRange). Whether a sensor
// supports a control at all is decided at run time by the camera layer (the driver
// returns an error for controls a sensor does not have), not listed here.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace pb {

enum ControlKind : uint8_t { CK_RANGE, CK_BOOL, CK_ENUM };

enum ControlId : uint8_t {
  C_QUALITY, C_BRIGHTNESS, C_CONTRAST, C_SATURATION, C_SHARPNESS,
  C_EXPOSURE_AUTO, C_EXPOSURE, C_AE_LEVEL, C_AEC_DSP,
  C_GAIN_AUTO, C_GAIN, C_GAIN_CEILING,
  C_AWB, C_AWB_GAIN, C_WB_MODE, C_EFFECT,
  C_HMIRROR, C_VFLIP, C_LENC, C_BPC, C_WPC, C_RAW_GMA, C_DCW, C_COLORBAR,
  C_COUNT
};

struct ControlDef {
  ControlId id;
  const char* name;      // console and API key
  const char* label;     // for people
  const char* group;     // "image", "exposure", "color", "advanced"
  ControlKind kind;
  int16_t min, max, def;
  const char* unit;      // "%", "", ...
  const char* help;
  const char* const* options;   // CK_ENUM: names, index = value
  uint8_t optionCount;
};

extern const ControlDef CONTROLS[C_COUNT];

const ControlDef* controlFind(const char* name);
const ControlDef* controlById(int id);
// Range for this sensor (pid from the driver; 0 = unknown).
void controlRange(const ControlDef& c, uint16_t pid, int& lo, int& hi);
// Parses a console/API value: numbers, on/off/true/false/yes/no, auto/manual for
// the *_auto controls, or an option name. Returns false if it is not valid for c.
bool controlParse(const ControlDef& c, const char* text, uint16_t pid, int& value);
// Text form of a value: "on", "sunny", "80".
const char* controlFormat(const ControlDef& c, int value, char* buf, size_t n);

}  // namespace pb
