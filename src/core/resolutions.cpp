#include "resolutions.h"

#include <ctype.h>
#include <stdlib.h>
#include <string.h>

namespace pb {

// Same order as framesize_t in esp32-camera (driver/include/sensor.h).
const Resolution RESOLUTIONS[] = {
    {0, 96, 96, "96X96"},     {1, 160, 120, "QQVGA"},    {2, 176, 144, "QCIF"},    {3, 240, 176, "HQVGA"},
    {4, 240, 240, "240X240"}, {5, 320, 240, "QVGA"},     {6, 400, 296, "CIF"},     {7, 480, 320, "HVGA"},
    {8, 640, 480, "VGA"},     {9, 800, 600, "SVGA"},     {10, 1024, 768, "XGA"},   {11, 1280, 720, "HD"},
    {12, 1280, 1024, "SXGA"}, {13, 1600, 1200, "UXGA"},  {14, 1920, 1080, "FHD"},  {15, 720, 1280, "P_HD"},
    {16, 864, 1536, "P_3MP"}, {17, 2048, 1536, "QXGA"},  {18, 2560, 1440, "QHD"},  {19, 2560, 1600, "WQXGA"},
    {20, 1080, 1920, "P_FHD"}, {21, 2560, 1920, "QSXGA"},
};
const size_t RESOLUTION_COUNT = sizeof(RESOLUTIONS) / sizeof(RESOLUTIONS[0]);

const Resolution* resByIndex(int index) {
  return (index >= 0 && (size_t)index < RESOLUTION_COUNT) ? &RESOLUTIONS[index] : nullptr;
}

const Resolution* resBySize(int w, int h) {
  for (size_t i = 0; i < RESOLUTION_COUNT; i++)
    if (RESOLUTIONS[i].w == w && RESOLUTIONS[i].h == h) return &RESOLUTIONS[i];
  return nullptr;
}

const Resolution* resParse(const char* text) {
  if (!text) return nullptr;
  while (*text == ' ') text++;
  if (!*text) return nullptr;
  // WxH or "W H"
  const char* sep = text;
  while (*sep && isdigit((unsigned char)*sep)) sep++;
  if (sep != text && (*sep == 'x' || *sep == 'X' || *sep == ' ' || *sep == '*')) {
    int w = atoi(text), h = atoi(sep + 1);
    return resBySize(w, h);
  }
  if (sep != text && *sep == '\0') return resByIndex(atoi(text));
  for (size_t i = 0; i < RESOLUTION_COUNT; i++)
    if (strcasecmp(RESOLUTIONS[i].name, text) == 0) return &RESOLUTIONS[i];
  return nullptr;
}

int qualityToJpegQ(int percent) {
  if (percent < 1) percent = 1;
  if (percent > 100) percent = 100;
  // Linear: 100% -> 4, 1% -> 63.
  int span = JPEG_Q_WORST - JPEG_Q_BEST;   // 59
  return JPEG_Q_WORST - ((percent - 1) * span + 49) / 99;
}

int jpegQToQuality(int q) {
  if (q < JPEG_Q_BEST) q = JPEG_Q_BEST;
  if (q > JPEG_Q_WORST) q = JPEG_Q_WORST;
  int span = JPEG_Q_WORST - JPEG_Q_BEST;
  // Inverse of the mapping above, rounded to the percentage that maps back to q.
  int p = 1 + ((JPEG_Q_WORST - q) * 99 + span / 2) / span;
  // Nudge so qualityToJpegQ(p) == q exactly.
  while (p < 100 && qualityToJpegQ(p) > q) p++;
  while (p > 1 && qualityToJpegQ(p) < q) p--;
  return p;
}

}  // namespace pb
