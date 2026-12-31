# <a href="https://deftio.github.io/pixelbrat/"><img src="docs/img/logo.svg" width="44" height="44" alt="Pixelbrat logo" align="absmiddle"></a> Pixelbrat

**Open-source firmware for ESP32-S3 camera boards.**
Flash it on a Seeed Studio XIAO ESP32S3 Sense, an ESP32-S3-EYE, a Freenove ESP32-S3 CAM or a similar board.
Then watch, capture, record, timelapse and filter in any browser, or drive it from a script over HTTP, USB or Bluetooth.

[![Version](https://img.shields.io/badge/version-0.1.6-0891b2.svg)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-BSD--2--Clause-blue.svg)](LICENSE)
[![CI](https://github.com/deftio/pixelbrat/actions/workflows/ci.yml/badge.svg)](https://github.com/deftio/pixelbrat/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/ESP32--S3-PlatformIO-teal.svg)](platformio.ini)

[Website](https://deftio.github.io/pixelbrat/) ·
[Demo](https://deftio.github.io/pixelbrat/demo.html) ·
[Connect](https://deftio.github.io/pixelbrat/setup.html) ·
[Flash](https://deftio.github.io/pixelbrat/flash.html) ·
[API](https://deftio.github.io/pixelbrat/api.html) ·
[Reference](https://deftio.github.io/pixelbrat/reference.html) ·
[Quick start](#quick-start)

![The Pixelbrat web app: a live picture with its resolution, frame rate and frame number overlaid, and the camera controls beside it](docs/img/screenshot.png)

## What you get

| | |
|---|---|
| **Live view** | An MJPEG stream on port 81 (HD 1280×720 by default) for up to four viewers at once, with a frame-rate cap, the measured rate, frame numbers and timestamps. The camera's own web page shows it; so do VLC, ffplay and a plain browser tab. |
| **Photos** | A fresh JPEG at the photo resolution (1600×1200 by default, set apart from the video's), downloaded or saved to the SD card. Burst mode in the app. |
| **Recording** | MJPEG AVI straight to the SD card, with or without a browser attached; files roll over at 1 GB. Or record WebM in the browser, no card needed. |
| **Timelapse** | Photos at an interval, for a count or a duration, as numbered JPEGs ready for ffmpeg. Or collect frames in the browser and make the video there. |
| **Motion trigger** | On-camera detection with sensitivity, area, region and cooldown. Notify, save a photo, or record a clip. |
| **Filters** | 34 filters in the browser that you can chain, tune and record: edges, blur, sharpen, emboss, a custom kernel editor, posterize, pixelate, threshold, false colour, rotate and crop, temporal average, frame difference, motion trails, histograms, an ASCII view. |
| **Console** | One command set over USB serial, Bluetooth and the web, with help for every command: arguments, ranges, units, defaults and an example. Every console shows what the others changed. |
| **Bluetooth** | From the website's [Connect page](https://deftio.github.io/pixelbrat/setup.html), with no network at all: put it on WiFi, see which camera it is and how fast it runs, take full-size photos (1600×1200 in about 2 seconds), use the console. |
| **WiFi** | Joins your network and finds it again after a dropout, or serves its own network (an access point) when yours is out of reach or when you choose it. Switch between them without erasing anything. Found as `pixelbrat.local`. |
| **Flash from the browser** | The website's [Flash page](https://deftio.github.io/pixelbrat/flash.html) installs or updates the firmware over USB from Chrome or Edge, keeping the camera's settings. |
| **API** | Everything the web app does goes through a documented HTTP API with a live event stream, so a script can do it too. |

No cloud, no accounts, no telemetry. The web app is built with [bitwrench.js](https://github.com/deftio/bitwrench) and served by the camera itself.
Pixelbrat is a sibling of [Firebrat](https://github.com/deftio/firebrat), the thermal camera, and shares its approach.

## Quick start

1. **Get a board** from [the table below](#boards), and a microSD card if you want to record on the camera (`fs format yes` makes any card FAT32).
2. **Flash** with [PlatformIO](https://platformio.org/):
   ```sh
   git clone https://github.com/deftio/pixelbrat
   cd pixelbrat
   pio run -e xiao-esp32s3-sense -t upload    # or esp32s3-eye, freenove-esp32s3-cam
   ```
   Or from the browser, with no tools: the [Flash page](https://deftio.github.io/pixelbrat/flash.html) (Chrome or Edge on
   a computer, over USB) writes a release image (`pixelbrat-v<version>-<board>-full.bin`) and keeps the camera's
   settings unless you ask for a clean install.
3. **Put it on WiFi**, any one of:
   - open the [Connect page](https://deftio.github.io/pixelbrat/setup.html) in Chrome or Edge and connect over Bluetooth;
   - at the USB console (`pio device monitor`): `wifi connect "MyNetwork" "my password"`;
   - join its access point, `pixelbrat-xxxxxx` (the USB console's `wifi status` shows the password; set your own with `wifi ap password` or on the Connect page), and open `http://192.168.4.1/`.
4. **Open** `http://pixelbrat.local/`, or the address `wifi status` shows, on any phone or computer on that network.

No hardware yet? The [demo](https://deftio.github.io/pixelbrat/demo.html) runs the same web app on a simulated camera.

## Boards

Every ESP32-S3 camera board needs 8 MB of PSRAM for full-resolution frames.
Each build carries every board profile; the build only sets the default, and `board <name>` at the USB console switches.

| Board | Build | Camera | SD card | Notes |
|-------|-------|--------|---------|-------|
| [Seeed Studio XIAO ESP32S3 Sense](https://wiki.seeedstudio.com/xiao_esp32s3_getting_started/) | `xiao-esp32s3-sense` | OV2640 or OV3660 | SPI, on the camera board | The SD card's chip select is also the user LED, so the LED is used only when no card is mounted |
| [Espressif ESP32-S3-EYE](https://github.com/espressif/esp-who/blob/master/docs/en/get-started/ESP32-S3-EYE_Getting_Started_Guide.md) | `esp32s3-eye` | OV2640 | SD_MMC, 1-bit | The LCD and the microphone are not used |
| [Freenove ESP32-S3 WROOM CAM](https://github.com/Freenove/Freenove_ESP32_S3_WROOM_Board) and the many "ESP32-S3 CAM" boards with its pinout | `freenove-esp32s3-cam` | OV2640 or OV3660 | SD_MMC, 1-bit | LED on GPIO 2. Two USB-C ports: Pixelbrat's console is on the one marked COM or UART (a CH340, "USB Serial"); flash there at 460800 baud or less. N8R8 and N16R8 modules both work (Pixelbrat uses 8 MB of the flash) |

The pin maps come from the vendors' published schematics and Espressif's `camera_pins.h`; the [reference](https://deftio.github.io/pixelbrat/reference.html#boards) lists them.
**So far this release has been run on the XIAO ESP32S3 Sense (with an OV3660) and on an ESP32-S3 WROOM CAM clone of the Freenove board (N16R8, OV3660); the ESP32-S3-EYE builds, but has not been run yet.** The [Flash page](https://deftio.github.io/pixelbrat/flash.html) installs the boards that have been run straight from the site. If you try one, please [send a board report](https://github.com/deftio/pixelbrat/issues/new?template=board_report.yml), whether it works or not.
Another board is one entry in [`src/core/boards.cpp`](src/core/boards.cpp) and a build environment in [`platformio.ini`](platformio.ini); the tests check that its pins do not clash.

The camera reports what it actually has: the sensor it found, the resolutions and controls that sensor supports, whether a card is present. Nothing is assumed from the board name. See `GET /api/capabilities` or `capabilities` at the console.

## The web app

Open the camera's address in a browser. The views:

| View | What it does |
|------|--------------|
| **Live** | The stream with resolution, frame rate and frame number on it; snapshot, save to SD, record, fullscreen; the video and photo resolutions, and every camera control the sensor supports, grouped, with its range |
| **Capture** | Fresh photos at the photo resolution, single or burst, kept in the tab or saved to the card |
| **Record** | Recording on the camera (time limit, frame-rate cap), recording in the browser, and the motion trigger |
| **Timelapse** | On the camera, or in the browser with the video made there; on the camera, optionally in step with other cameras |
| **Cameras** | The other Pixelbrat cameras on the same WiFi (found by mDNS) or added by address, with their live pictures side by side |
| **Files** | The SD card: browse, preview photos, play AVI recordings in the page, download, delete; mount or format the card |
| **Filters** | The filter chain, presets, a kernel editor, side-by-side view, histogram, ASCII view; save a PNG or record the filtered video |
| **Settings** | Name; WiFi (which network it is on, your WiFi or its own network only, join another, the access point's password); access point fallback, CORS, the clock, the stream |
| **Terminal** | The console, over a WebSocket that reconnects by itself on a weak link |
| **Diagnostics** | Measured frame rate, throughput, dropped frames, memory, WiFi signal, capture latency, events, raw JSON |

The frame rate depends on resolution, JPEG quality, light (dark scenes expose longer) and the WiFi, so Pixelbrat measures it and shows the real number instead of promising one.
As a rough guide, an OV2640 manages around 20 fps or more at VGA and a few fps at UXGA; a XIAO with an OV3660 measured 13.6 fps at HD with a 15 fps cap.

**Two resolutions.** Video (the stream, recording and motion detection) and photos (Capture, `/capture`, Bluetooth, timelapse and the BOOT button) each have their own size: HD 1280×720 and UXGA 1600×1200 by default, or the sensor's largest if it has less. A sensor makes one size at a time, so for a photo at another size the camera switches it for a moment and back; viewers see a frame or two at the photo size. While recording, photos come at the video size. Change them in Live (Video resolution, Photo resolution), with `cam resolution video HD` / `cam resolution photo UXGA`, or `{"resolution": "HD", "still_resolution": "UXGA"}` on `POST /api/camera`.

The camera runs only as fast as someone needs: full speed while anything watches, records or detects motion, and a couple of frames a second when idle.

## WiFi and access

- **Your WiFi.** The network and password you give it are saved. The camera joins at every start and, while the
  network is out of reach, tries again every 30 seconds. `wifi connect` with nothing after it (or **Try again**
  in Settings → WiFi and on the Connect page) tries at once.
- **Its own network.** With no WiFi saved, or when the saved one has been out of reach for 20 seconds, the camera
  also serves an access point named after it, `pixelbrat-xxxxxx`, at `http://192.168.4.1/`. Its password is made
  up at first start: `wifi status` on the USB console shows it, and `wifi ap password`, Settings → WiFi or the
  Connect page set your own, at once. While it is on, the camera looks for your WiFi only every 2 minutes, and not
  at all while someone is on it. It closes once the camera is back on your WiFi with nobody connected.
- **Switching, without erasing anything.** `wifi ap only` (**Its own network only** in Settings → WiFi and on the
  Connect page) uses the access point alone and keeps your WiFi saved but untried, across restarts.
  `wifi connect` (**Join "…"**) goes back. `wifi ap on` keeps both on; `wifi fallback off` never starts the
  access point. `wifi status`, Settings → WiFi and the Connect page always say which network it is on.
- **mDNS.** The camera answers as `<name>.local` (default `pixelbrat.local`) and advertises `_http._tcp` and `_pixelbrat._tcp`. Android often lacks mDNS: use the address.
- **Bluetooth starts when it is needed.** Bluetooth and WiFi share one radio, and WiFi needs power-save mode while Bluetooth is on, which made replies several times slower on a XIAO (a 10 KB photo took 2 to 20 seconds instead of half a second). So Bluetooth starts only when there is no WiFi saved, when the camera cannot reach its WiFi for 20 seconds, or when you hold BOOT for 3 seconds (`ble open`). It turns itself off again once WiFi has been up for 2 minutes with nothing connected over Bluetooth, so WiFi gets its full speed back; asking for it after that restarts the camera with it on. `ble always on` keeps it on, for Bluetooth photos and the console at any time.
- **Bluetooth, with no network.** The [Connect page](https://deftio.github.io/pixelbrat/setup.html) (Chrome or Edge; Bluefy on iOS) shows the camera, its board, its photo and video sizes and its measured frame rates; takes photos at the photo resolution (sent in checked pieces at 30 to 45 KB/s, so 1600×1200 in about 2 seconds); runs the console; and sets WiFi. It works where WiFi does not, which on a crowded or distant 2.4 GHz network is often.
- **Bluetooth setup window.** WiFi changes over Bluetooth are accepted only when the camera has no WiFi or cannot reach it, for 5 minutes after it starts, and for 5 minutes after you hold BOOT for 3 seconds (or type `ble open` at the USB console).
- **Password.** `auth set <password>` at the USB console protects the web app, the API and the stream (HTTP Basic; any user name). Without a password, anyone on your network can watch.
- **Trust.** Changing WiFi, the name, the password or the board, or rebooting, needs a trusted console: USB, Bluetooth while the setup window is open, or the web with a password set (or through the camera's own access point).
- **Other web sites** cannot change anything: writes must come from the camera's own page, unless you turn on CORS in Settings for your own web app.

## Console

Over USB (115200 baud: `pio device monitor`), Bluetooth (the Connect page has a console, as does any Nordic UART app), or the web app's Terminal.
`help` lists the commands, and `help <command>` explains one in full.

When another app changes something, every open console says so, as the command that would do the same:
`# web (192.168.1.20): cam resolution video HD`, `# bluetooth: photo 1600x1200, 75 KB sent (like cam capture)`. The
web app's buttons and the Connect page's buttons are a way to learn the commands. In the browser the console
behaves like a serial terminal: whole rows of a monospace font, scrolling by lines, and it stays at the newest
line unless you scroll back. It shows what you type after the prompt. The web Terminal reconnects by itself
after a dropout, says so, and sends what you typed meanwhile; only if no WebSocket gets through does it use HTTP,
one command at a time.

| Command | What it does |
|---------|--------------|
| `help` | list commands, or explain one: `help cam resolution` |
| `info` | device name, firmware, board, sensor and id |
| `version` | firmware and library versions |
| `status` | one-screen summary: camera, stream, storage, network |
| `capabilities` | what this camera can do (as /api/capabilities) |
| `uptime` | time since boot |
| `stats` | frame rate, throughput, dropped frames, memory, network |
| `reboot` | restart the camera |
| `cam` | camera: info, resolution (video and photo), fps, quality, controls, capture |
| `snap` | take a photo and save it to the SD card, by time or under a name |
| `stream` | the MJPEG stream on port 81: start, stop, status, stats |
| `record` | video to the SD card (MJPEG AVI): start, stop, status |
| `timelapse` | photos at an interval to the SD card |
| `motion` | motion-triggered capture: enable, threshold, area, action |
| `fs` | files on the SD card: info, ls, stat, rm, mkdir, mount, format |
| `wifi` | WiFi: status, scan, connect (or try the saved one again), forget, access point |
| `ble` | Bluetooth: status, the WiFi setup window, always on |
| `name` | device name: mDNS (`<name>.local`), Bluetooth and access point |
| `config` | settings: show, save, reset |
| `time` | device clock: show, set, NTP |
| `peers` | other Pixelbrat cameras on this WiFi (mDNS) |
| `post` | send a new photo, or a file from the SD card, to a web address (HTTP POST) |
| `auth` | web password: status, set, off |
| `board` | board profile: pins, SD wiring, LED |

```text
pixelbrat> cam resolution video HD
pixelbrat> cam resolution photo UXGA
pixelbrat> cam quality 85
pixelbrat> record start 60
pixelbrat> motion action photo
pixelbrat> motion enable
pixelbrat> timelapse start 10000 0 3600
```

Settings (camera controls, both resolutions, frame rate, motion, WiFi, name) are kept across reboots.
A short press on BOOT saves a photo at the photo resolution; holding it for 3 seconds opens the Bluetooth setup window.

## HTTP API

JSON in and out; `GET /api` on a camera lists every route. The full list, with parameters, is in the [reference](https://deftio.github.io/pixelbrat/reference.html#api).

```sh
curl http://pixelbrat.local/api/capabilities                     # what this camera can do
curl -o shot.jpg "http://pixelbrat.local/capture"                 # a photo at the photo resolution
curl -X POST -H 'Content-Type: application/json' \
     -d '{"resolution":"HD","still_resolution":"UXGA","quality":85}' http://pixelbrat.local/api/camera
curl -X POST -H 'Content-Type: application/json' \
     -d '{"action":"start","seconds":60}' http://pixelbrat.local/api/record
curl -N http://pixelbrat.local/api/events                         # live events (SSE)
ffplay http://pixelbrat.local:81/stream                           # the stream
```

| Route | |
|-------|---|
| `GET /api/info`, `/api/capabilities`, `/api/status`, `/api/stats` | who it is, what it can do, what it is doing, how well |
| `GET`, `POST /api/camera` | video and photo resolutions (`resolution`, `still_resolution`), frame rate and every control, with ranges and defaults |
| `GET /api/resolutions`, `/api/framerates` | the sizes this sensor offers, and the frame rate presets |
| `GET /capture` | a photo at the photo resolution; `?save=1` also saves it; `?still=0` returns the latest video frame instead (fast); headers carry the size, frame number and timestamp, and `X-Epoch-Ms` when the clock is set |
| `GET /api/stream` | the stream's URL (port 81), with a token when a password is set |
| `GET`, `POST /api/record`, `/api/timelapse`, `/api/motion` | start, stop, configure, status; a timelapse can start in step with other cameras (`"align": true` or `"at_ms"`) |
| `GET`, `POST /api/time` | the clock: read it (to measure a camera's offset) and set it |
| `GET /api/peers` | other Pixelbrat cameras on the same WiFi, found by mDNS |
| `GET /api/files?path=/videos`, `GET`, `DELETE /files/<path>`, `GET /api/storage` | the SD card |
| `GET`, `POST /api/wifi` | which network it is on, why it is not, a scan; join, try again (`{"retry": true}`), forget, the access point and its password (`{"ap_password": "..."}`) |
| `GET`, `POST /api/config` | name, access point fallback, CORS, the clock, the stream |
| `GET /api/events` | Server-Sent Events: status, record, timelapse, motion, storage, log |
| `POST /api/cli` | any console command: `{"cmd": "help cam"}` |
| `/ws` | the console over a WebSocket |

A small client with no dependencies, [`tools/pixelbrat.py`](tools/pixelbrat.py), wraps the common ones:

```sh
python3 tools/pixelbrat.py pixelbrat.local info
python3 tools/pixelbrat.py pixelbrat.local snap shot.jpg
python3 tools/pixelbrat.py pixelbrat.local stream clip.mjpeg --seconds 10
python3 tools/pixelbrat.py pixelbrat.local cli "cam controls"
```

## The hub: every camera on one page

`tools/hub/pixelbrat_hub.py` runs on a computer at home (a Raspberry Pi is ideal; Mac, Linux and Windows work)
and reaches all your cameras at once. It finds them by mDNS, by a config file and through each camera's
`/api/peers`, and serves one page with every live picture and its state. From there, or the command line:
a photo from every camera at once, a timelapse that shoots on the same instants on every camera, clocks kept
in step, one camera's settings copied to the others, and every SD card mirrored to a folder. It adds the
cameras' passwords itself, so the browser needs none; it listens only on the computer it runs on unless you
share it, and then asks for a password of its own. Python 3.9+, standard library only (Bluetooth commands
need `bleak`). `python3 tools/hub/pixelbrat_hub.py serve`, then open http://127.0.0.1:8090/. Shared on the
network, it also takes files the cameras send it with `post` (`/hub/upload`).
Details, security and a systemd unit for a Pi: [tools/hub/README.md](tools/hub/README.md).

## Files on the SD card

| Folder | What goes there |
|--------|-----------------|
| `/photos` | photos saved from the app, the API, the BOOT button or `snap`: `20261212-143005.jpg`, or the name you gave (`snap door` → `door.jpg`) |
| `/videos` | recordings: `20261212-143005.avi` (MJPEG in AVI; plays in VLC, ffplay and the app's Files view) |
| `/timelapse/<time>/` | `frame_00001.jpg`, `frame_00002.jpg`, … |
| `/motion` | photos and clips saved by the motion trigger |

Names use the camera's clock (UTC). The web app sets the clock from your browser when it connects; `time ntp on` uses pool.ntp.org instead.
To make a video from a timelapse: `ffmpeg -framerate 24 -i frame_%05d.jpg -pix_fmt yuv420p timelapse.mp4`.

## How it works

One task owns the camera. It copies each frame into a small pool of shared, reference-counted slots in PSRAM, stamped with a sequence number and a timestamp.
The stream (one task per viewer), the recorder and the motion detector all read the newest slot without copying it again, so a recording, two viewers and motion detection share one capture. A photo at another size switches the sensor for a moment and takes a settled frame at that size.
The recorder writes AVI chunks as frames arrive and fixes up the header and index when it stops; motion detection decodes each checked frame at a reduced size and compares it with a slowly adapting background.

The web page is static, gzipped into flash at build time, and talks to the camera only through the public API, the event stream and the console.
The filters run in the browser on the JPEG frames, so the camera stays fast and simple.
The tables that describe the camera (console help, API routes, camera controls, resolutions, board pins) live once in `src/core/` and are exported to the website and the demo by `tools/export_device_data.py`, so the docs cannot drift from the firmware.

## Firmware size

The XIAO build is 1.75 MB (1,796,112 bytes), 54% of its 3.2 MB app partition, which leaves about 1.5 MB free.
The other two boards are within 25 KB of it. Pixelbrat's own code and its embedded web app are 238 KB, 13.6%;
the rest is libraries, and the largest is Bluetooth (about 537 KB with the controller and the Arduino BLE
library). `make size` prints this table from the linker map (`tools/size_report.py`; `--objects` lists every
file):

| Part | Flash KB | Share |
|------|---------:|------:|
| Web app: bitwrench.js, embedded gzipped | 47.0 | 2.7% |
| Web app: app.js, filters.js, term.js, index.html, logo, gzipped | 39.3 | 2.2% |
| Console: `src/cli.cpp` and xelp 0.4.5 | 33.4 | 1.9% |
| Network: `src/net.cpp` (HTTP API, events, WebSocket, WiFi) | 32.0 | 1.8% |
| Core: `src/core/` (JSON, AVI, motion, help, routes and other tables) | 27.8 | 1.6% |
| Device, recording/timelapse/motion, Bluetooth, SD card, camera, stream, settings (`src/`) | 58.2 | 3.3% |
| **Pixelbrat** | **237.7** | **13.6%** |
| Bluetooth: Bluedroid host | 315.4 | 18.0% |
| Bluetooth: mesh (unused; the prebuilt Arduino SDK links it) | 109.1 | 6.2% |
| Bluetooth: controller, and the Arduino BLE library | 112.5 | 6.4% |
| WiFi: driver, supplicant, Arduino WiFi | 241.5 | 13.8% |
| TCP/IP: lwIP, mDNS | 122.5 | 7.0% |
| Web server: ESPAsyncWebServer, AsyncTCP | 60.3 | 3.4% |
| Files: FATFS, SD/MMC, VFS, Arduino SD | 65.2 | 3.7% |
| Camera driver: esp32-camera, JPEG conversion | 51.5 | 2.9% |
| Radio: PHY and WiFi/Bluetooth coexistence | 39.8 | 2.3% |
| Crypto: mbedTLS (mostly for the WiFi supplicant) | 29.8 | 1.7% |
| Settings storage: NVS, Preferences | 21.9 | 1.3% |
| C/C++ runtime: newlib (60 KB of it printf and scanf), libstdc++ | 132.2 | 7.5% |
| FreeRTOS, ESP-IDF system and drivers, Arduino core, alignment | 214.3 | 12.2% |
| **Total** | **1753.9** | **100%** |

RAM: 188 KB of internal RAM is taken at start (84 KB of it code that must run from RAM, 76 KB zeroed data).
Frame slots and other buffers are allocated at run time, mostly in the 8 MB PSRAM.

## Project layout

| Path | What is there |
|------|---------------|
| `src/` | The firmware: `camera` (acquisition, frame slots, controls, photos), `stream` (port 81), `net` (WiFi, mDNS, HTTP API, events, access control), `jobs` (recording, timelapse, motion), `storage` (SD, format), `ble` (WiFi setup, photos and console), `cli` (xelp console), `settings` (NVS), `device` (state, LED, button, JSON) |
| `src/core/` | Hardware-free code with host tests: JSON, AVI writer, motion detector, timelapse clock, rate meters, paths, and the tables (help, routes, controls, resolutions, boards) |
| `web/index.html` | The page the camera serves; the app itself is `docs/js/app.js` |
| `docs/` | The website (GitHub Pages): pages, the app, the filters, the simulated camera, the Flash page; vendored bitwrench, quikdown, esptool-js and pako |
| `tools/` | Version stamping, web asset embedding, data export, a mock camera, a Python client, the size report |
| `test/test_core/` | C++ unit tests (Unity, `pio test -e native`) |
| `tests/` | JavaScript, Python and hardware tests |

## Tests

```sh
make test        # host tests, no hardware: C++ (native), JavaScript, Python, consistency
make build       # all three firmware targets
make test-hw     # a real camera: make test-hw HOST=pixelbrat.local
```

| Suite | What it checks |
|-------|----------------|
| C++, `pio test -e native` (Unity) | JSON writing and reading, resolutions and quality mapping, safe paths, rate meters, the AVI layout (parsed back) and rollover, motion detection (trigger, cooldown, noise, region), timelapse timing, help, controls, routes, board pins |
| JavaScript, `node --test` (no npm packages) | Every filter on real pixels; the mock camera answers in the firmware's shapes; every website page (tags, links, assets, sitemap); consistency across C++, JS, Python and docs (routes, commands, Bluetooth UUIDs, version, generated data) |
| Security, `node --test` | Secrets never leave the camera (no API, event, log or Bluetooth value carries a password), constant-time password checks, the Origin check and no framing, no third-party scripts on the website, Actions pinned to commits, vendored files matching their SHA-256 |
| Python, `unittest` | `tools/pixelbrat.py` and `tools/size_report.py` |
| Hardware, `make test-hw` | A real camera on the network: info, capabilities, capture, the stream, camera settings, the console, and (with a card) a short recording |

CI runs `make test` on pushes to `main` and on pull requests. GitHub also runs CodeQL code scanning, secret
scanning and Dependabot alerts; see [SECURITY.md](SECURITY.md#automated-checks).

## Development

| Task | Command |
|------|---------|
| Work on the web app without hardware | `node tools/mock_device.js`, then open http://127.0.0.1:8080/ (or `make serve` for the demo) |
| Work on the website | Edit `docs/*.html` (no build step); `make serve`, then open http://127.0.0.1:8000/ |
| After changing a table in `src/core/` | `make data` (rewrites `docs/js/device-data.js` and the reference page) |
| Bump the version | Edit `VERSION`, then `make version` |
| Flash and watch | `make flash ENV=esp32s3-eye`, `make monitor` |
| Release images | `make release-images` (`dist/`: full and upgrade images per board, licences, SHA-256 sums) |
| Firmware size by feature | `make size` |

To publish the website: *Settings → Pages → Deploy from a branch → `main` / `/docs`*.
The site's Docs page renders this README with [quikdown.js](https://github.com/deftio/quikdown), so keep its headings stable (they are anchor links).

Working with an AI coding agent? See [AGENTS.md](AGENTS.md). For a one-page summary for LLMs, see [llms.txt](llms.txt).

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `camera: not detected` | Reseat the camera ribbon (contacts the right way round), check the board choice with `board`, and power-cycle. |
| `pixelbrat.local` does not open | Use the address from `wifi status` on the USB console; Android often lacks mDNS. Stay on the same WiFi. |
| The Connect page cannot change WiFi | The setup window has closed: hold BOOT for 3 seconds, or type `ble open` at the USB console. |
| The Connect page does not find the camera | Bluetooth is off while the camera is on WiFi (it slows WiFi): hold BOOT for 3 seconds, or `ble open` at the USB console. |
| The camera keeps dropping off WiFi, or its address is unreachable | The 2.4 GHz link is weak or crowded (hotels and flats often are; your computer may be on 5 GHz and fine). Fit the antenna and move closer. `wifi status` says why it left; it rejoins by itself, and **Try again** in Settings → WiFi or `wifi connect` tries at once. Meanwhile Bluetooth (the Connect page) still takes photos and runs the console. |
| WiFi does not connect | `wifi status` says why: the network not found (out of range, or 5 GHz only), the password, or a weak signal. Fit the antenna: on the XIAO, the small one in the box clips onto the board's U.FL connector, and without it the range is a few metres. |
| The phone says the access point's password is wrong | `wifi status` on the USB console shows the password in use (`ap password`); set one you will remember with `wifi ap password <8-63 chars>`, Settings → WiFi or the Connect page. If a saved network is out of reach, the camera still looks for it every 2 minutes, and a phone joining just then can fail: try again, or `wifi forget` while you use the access point. Forget the network on the phone so it does not reuse an old password. |
| The Flash page does not connect | Close anything else holding the port (`pio device monitor`, another tab), use a data cable, and if needed hold BOOT while plugging in. The page lists more. |
| The camera is on WiFi but the browser cannot reach it | Be on the same network. Hotel, office and guest networks often keep devices apart: use the camera's own access point, or a phone hotspot. |
| Low frame rate | Lower the resolution or the JPEG quality, add light, move closer to the router; Diagnostics shows the measured rate and the WiFi signal. |
| No SD card | The card must be FAT32. Cards over 32 GB come formatted exFAT, which the camera cannot read: `fs format yes` at the console (or Format card in Files) makes any card FAT32, erasing it. On the XIAO the card sits on the camera board. |
| The picture is upside down or mirrored | Flip and Mirror in the Live view, or `cam vflip 1` / `cam hmirror 1`. |
| Recording stops by itself | The card is full or too slow; Record shows the reason. Try a lower resolution or frame rate, or a faster card. |
| The web console says it uses HTTP | No WebSocket got through in three tries: three web consoles are already open, the link is very weak, or the network blocks WebSockets. Commands still work one at a time; reload to try the WebSocket again. |

## Contributing

Bug reports, board reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).
Security issues go through [SECURITY.md](SECURITY.md), not public issues.
What the camera and the website do with your data: [PRIVACY.md](PRIVACY.md) (in short, nothing leaves your network).

## Version and licence

**Version 0.1.6**. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

Pixelbrat is © 2026 M. A. Chatterjee ([deftio](https://github.com/deftio)), released under the [BSD-2-Clause licence](LICENSE).
It is built with other people's code, which keeps its own licence: bitwrench, quikdown and xelp (BSD-2-Clause), esp32-camera and the Arduino-ESP32 core (Apache-2.0 and LGPL), ESPAsyncWebServer and AsyncTCP (LGPL), and on the website's Flash page esptool-js (Apache-2.0) and pako (MIT).
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists each one.
