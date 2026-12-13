# Third-party notices

Pixelbrat's own code is under the [BSD-2-Clause licence](LICENSE). The firmware image and the website also
contain the components below, each under its own licence. Their licence files are kept with them in this
repository (vendored code) or come with the library when PlatformIO fetches it (pinned in `platformio.ini`).

Each [release](https://github.com/deftio/pixelbrat/releases) attaches `pixelbrat-v<version>-LICENSES.txt`: Pixelbrat's
licence and the full text of every licence below, for anyone who passes the firmware on (`tools/notices.py`).

| Component | Licence | Ships in | Licence text |
|-----------|---------|----------|--------------|
| [bitwrench](https://github.com/deftio/bitwrench) | BSD-2-Clause | firmware, website | `lib/bitwrench/LICENSE.txt`, `docs/vendor/bitwrench-LICENSE.txt` |
| [quikdown](https://github.com/deftio/quikdown) | BSD-2-Clause | website | `docs/vendor/quikdown-LICENSE.txt` |
| [esptool-js](https://github.com/espressif/esptool-js) 0.7.1 (`lib/` as published on npm, not the minified bundle) | Apache-2.0 | website (the Flash page) | `docs/vendor/esptool-js-0.7.1/LICENSE` |
| [pako](https://github.com/nodeca/pako) 2.1.0 (`dist/pako.esm.mjs`, used by esptool-js) | MIT | website (the Flash page) | `docs/vendor/pako-2.1.0/LICENSE` |
| [xelp](https://github.com/deftio/xelp) | BSD-2-Clause | firmware | with the library |
| [AsyncTCP](https://github.com/ESP32Async/AsyncTCP) | LGPL-3.0 | firmware | with the library |
| [ESPAsyncWebServer](https://github.com/ESP32Async/ESPAsyncWebServer) | LGPL-3.0 | firmware | with the library |
| [esp32-camera](https://github.com/espressif/esp32-camera) | Apache-2.0 | firmware (part of the Arduino-ESP32 core) | in that repository |
| [Arduino-ESP32 core](https://github.com/espressif/arduino-esp32) | LGPL-2.1; ESP-IDF under Apache-2.0 | firmware | in those repositories |

**LGPL components.** AsyncTCP, ESPAsyncWebServer and the Arduino-ESP32 core are LGPL. Pixelbrat's full source and
build files are public, so anyone can rebuild the firmware with modified versions of them (`pio run`). If you
distribute a compiled image, pass on this notice and the licence bundle with it.

The tests also use `tests/js/vendor/bitwrench-verify.mjs` (bitwrench, BSD-2-Clause, licence alongside). It is not
shipped in the firmware or on the website.
