// Pixelbrat core: board profiles. Pins, SD wiring, LED and button for each
// supported ESP32-S3 camera board, as data.
//
// Every firmware build contains every profile. The build picks a default
// (PB_DEFAULT_BOARD in platformio.ini); `board <name>` at the console saves another
// one and reboots. To add a board, add one entry here (and a row in the README's
// board table); test/test_core checks the pins of every profile for clashes.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace pb {

enum SdKind : uint8_t { SD_NONE, SD_MMC_1BIT, SD_SPI };

struct BoardProfile {
  const char* name;       // console and settings key
  const char* label;      // for people
  const char* source;     // where the pins come from
  // Camera (DVP). -1 = not connected.
  int8_t pwdn, reset, xclk, siod, sioc;
  int8_t d0, d1, d2, d3, d4, d5, d6, d7;   // Y2..Y9 in Espressif's naming
  int8_t vsync, href, pclk;
  uint32_t xclkHz;
  // microSD
  SdKind sd;
  int8_t sdClk, sdCmd, sdD0;               // SD_MMC_1BIT
  int8_t sdCs, sdSck, sdMiso, sdMosi;      // SD_SPI
  // Status LED and button. -1 = none.
  int8_t led;
  bool ledActiveLow;
  bool ledSharedWithSd;                    // the LED pin is also an SD line: unused while a card is mounted
  int8_t button;                           // active low, internal pull-up
  // Sensor orientation as mounted on this board.
  bool vflip, hmirror;
  const char* notes;
};

extern const BoardProfile BOARDS[];
extern const size_t BOARD_COUNT;

const BoardProfile* boardFind(const char* name);
// Every GPIO a profile uses (camera, SD, LED, button), for clash checks. Returns count.
size_t boardPins(const BoardProfile& b, int8_t* out, size_t max);

}  // namespace pb
