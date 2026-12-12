#include "boards.h"

#include <strings.h>

namespace pb {

// Camera pins: Espressif's CameraWebServer example (camera_pins.h, arduino-esp32 2.0.17),
// which the vendors' own examples follow. SD and LED pins: the vendors' documentation.
const BoardProfile BOARDS[] = {
    {"xiao-esp32s3-sense", "Seeed Studio XIAO ESP32S3 Sense",
     "camera_pins.h CAMERA_MODEL_XIAO_ESP32S3; Seeed wiki (SD on SPI, CS GPIO21)",
     -1, -1, 10, 40, 39,
     15, 17, 18, 16, 14, 12, 11, 48,
     38, 47, 13,
     20000000,
     SD_SPI, -1, -1, -1, 21, 7, 8, 9,
     21, true, true, 0,
     false, false,
     "The user LED (GPIO21) is the SD card's chip select: it is left alone while a card is mounted."},
    {"esp32s3-eye", "Espressif ESP32-S3-EYE",
     "camera_pins.h CAMERA_MODEL_ESP32S3_EYE; ESP32-S3-EYE schematic (SD on SDMMC: CMD 38, CLK 39, D0 40)",
     -1, -1, 15, 4, 5,
     11, 9, 8, 10, 12, 18, 17, 16,
     6, 7, 13,
     20000000,
     SD_MMC_1BIT, 39, 38, 40, -1, -1, -1, -1,
     -1, false, false, 0,
     true, false,
     "The LCD and the ADC buttons are not used. The sensor is mounted upside down (vflip on by default)."},
    {"freenove-esp32s3-cam", "Freenove ESP32-S3 WROOM CAM (and pin-compatible clones)",
     "Freenove ESP32-S3 WROOM tutorial (camera as CAMERA_MODEL_ESP32S3_EYE; SD_MMC CMD 38, CLK 39, D0 40; LED GPIO2)",
     -1, -1, 15, 4, 5,
     11, 9, 8, 10, 12, 18, 17, 16,
     6, 7, 13,
     20000000,
     SD_MMC_1BIT, 39, 38, 40, -1, -1, -1, -1,
     2, false, false, 0,
     true, false,
     "Many \"ESP32-S3 WROOM CAM\" boards (GOOUUU and others) copy this pinout. The RGB LED on GPIO48 is not used."},
};
const size_t BOARD_COUNT = sizeof(BOARDS) / sizeof(BOARDS[0]);

const BoardProfile* boardFind(const char* name) {
  if (!name) return nullptr;
  for (size_t i = 0; i < BOARD_COUNT; i++)
    if (strcasecmp(BOARDS[i].name, name) == 0) return &BOARDS[i];
  return nullptr;
}

size_t boardPins(const BoardProfile& b, int8_t* out, size_t max) {
  const int8_t all[] = {b.pwdn, b.reset, b.xclk, b.siod, b.sioc, b.d0, b.d1, b.d2, b.d3, b.d4, b.d5, b.d6, b.d7,
                        b.vsync, b.href, b.pclk, b.sdClk, b.sdCmd, b.sdD0, b.sdCs, b.sdSck, b.sdMiso, b.sdMosi,
                        b.ledSharedWithSd ? (int8_t)-1 : b.led, b.button};
  size_t n = 0;
  for (int8_t p : all)
    if (p >= 0 && n < max) out[n++] = p;
  return n;
}

}  // namespace pb
