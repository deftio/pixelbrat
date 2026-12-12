// Pixelbrat core: camera frame sizes and JPEG quality.
//
// The table mirrors esp32-camera's framesize_t, in the same order (src/camera.cpp
// static_asserts the indexes against the driver's enum). Which sizes a camera
// supports is not listed here: it comes from the sensor at run time (its max size
// as reported by the driver), so nothing about a particular sensor is hardcoded.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace pb {

struct Resolution {
  uint8_t index;      // framesize_t value
  uint16_t w, h;
  const char* name;   // QVGA, VGA, HD ...
};

extern const Resolution RESOLUTIONS[];
extern const size_t RESOLUTION_COUNT;

const Resolution* resByIndex(int index);
const Resolution* resBySize(int w, int h);
// Accepts "640x480", "640 480" (two args joined by the caller), "vga", "VGA", "8" (an index).
const Resolution* resParse(const char* text);

// JPEG quality. Users see a percentage (1-100, higher is better); the driver takes
// 4-63 (lower is better). Both directions round-trip for every driver value.
int qualityToJpegQ(int percent);
int jpegQToQuality(int q);
const int JPEG_Q_BEST = 4;     // the driver accepts 0-63, but below ~4 frames overflow their buffers
const int JPEG_Q_WORST = 63;

}  // namespace pb
