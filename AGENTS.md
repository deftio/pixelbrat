# AGENTS.md

Guidance for AI coding agents (and humans) working on Pixelbrat. Read README.md first for what the
product does; this file covers how the code fits together and the rules for changing it.
The original specification is `dev/pixelbrat-overview.md`.

## What this is

ESP32-S3 firmware (Arduino, PlatformIO) for camera boards (OV2640 / OV3660 / OV5640 class sensors), plus:
- a web app (`docs/js/app.js`, bitwrench.js) that the camera serves from flash and the website's demo runs
  unchanged on a simulated camera
- a GitHub Pages site in `docs/`: plain HTML + bitwrench.js, no build step

## Build, run, check

```sh
make test                              # host tests: data current, C++ native (Unity), JS (node:test), Python (unittest)
make build                             # all three firmware targets
pio run -e xiao-esp32s3-sense -t upload   # also esp32s3-eye, freenove-esp32s3-cam
pio device monitor                     # console at 115200; `help`, `status`, `cam controls`
make mock                              # the web app against tools/mock_device.js at http://127.0.0.1:8080/
make serve                             # the website (and the demo) at http://127.0.0.1:8000/
make data                              # after editing any table in src/core/
make test-hw HOST=<camera>             # smoke test against a real camera on the network
```

Before finishing a change: `make test` and `make build` pass, and the pages in `docs/` load without console
errors (`make serve`; open the demo and walk every view). With a camera, run `make test-hw`. A bug fix comes
with a test that fails without it. CI runs `make test` only; run `make build` yourself.

## Map

| Path | Role |
|------|------|
| `VERSION` | **The only place the version is set.** `tools/version.py` generates `include/version.h` (`PB_VERSION`) before each firmware build and writes the README, website pages, `llms.txt` and the bug template (`make version`). `--check` (in `make test`) fails if any copy is stale |
| `src/config.h` | Name, defaults, limits (frame slots, viewers, timeouts, folders) |
| `src/core/` | **Hardware-free code, unit-tested natively**: `json` (writer and a small reader), `avi` (header, index, rollover), `motion` (detector), `timelapse` (clock), `stats` (rate meters, formatting), `paths` (safe SD paths, names, `snap` names), `url` (addresses `post` sends to), and the tables: `help` (every command and subcommand), `routes` (the HTTP API), `controls` (camera controls), `resolutions`, `boards` (pin maps). Put new pure logic here |
| `src/camera.*` | Acquisition task (core 1): frame slots (ref-counted, PSRAM), demand-driven pacing, controls via the sensor's setters, supported-control probing |
| `src/stream.*` | The MJPEG server on port 81: accept task, one task per viewer, auth, CORS |
| `src/net.*` | WiFi (station, retry, AP fallback), mDNS, the HTTP API (ESPAsyncWebServer), SSE, WebSocket console, access control (password, Origin, trust) |
| `src/jobs.*` | Recording (AVI), timelapse, motion (decode, detect, act) tasks and their JSON |
| `src/post.*` | The `post` command: one HTTP POST of a new photo or an SD file to a web address, in a task of its own (the hub's `/hub/upload` receives it) |
| `src/storage.*` | SD card (SD_MMC 1-bit or SPI per board), listing, safe file operations |
| `src/ble.cpp` | Bluetooth, started only when needed: WiFi provisioning (setup window), photos (`src/core/link.*` for the packets; `docs/js/blephoto.js` puts them back together) and the Nordic UART console. UUIDs shared with `docs/js/blecam.js` (used by `setup.js` and `multicam.js`, the Connect page's one-camera and several-camera sections) and `docs/reference.html` |
| `src/cli.*` | The console on [xelp](https://github.com/deftio/xelp): one command table (`kCommands`), sessions for USB, Bluetooth, each WebSocket and one-shot HTTP; trust rules (`locked()`) |
| `src/settings.*` | NVS-backed settings, debounced saves |
| `src/device.*` | Shared state: device lock, board, id, clock, events, LED, BOOT button, and the JSON documents (`/api/info`, `capabilities`, `status`, `stats`, `camera`, `config`, `help`) |
| `web/index.html` | The camera's page: a bootstrap that loads `/bitwrench.js`, `/js/filters.js` and `/js/app.js`. Embedded with those files and `docs/img/logo.svg` by `tools/embed_web.py` (gzip, `include/web_assets.h`) |
| `docs/js/app.js` | **The web app**, one file for the camera and the demo. Transports: `deviceTransport` (fetch, EventSource, WebSocket) and `simTransport` (`docs/js/sim.js`). It uses only the public API |
| `docs/js/filters.js` | The browser filters (UMD; `require`-able in Node for tests) |
| `docs/js/term.js` | The console view for the web app's Terminal and the Connect page: whole rows, terminal scrolling, `ESC[2K` and `# ` notes. Embedded in the firmware with app.js |
| `docs/flash.html`, `docs/js/flash.js` | The Flash page: esptool-js over Web Serial. A full image is written as `pio run -t upload` writes it (bootloader, partitions, blank otadata, app), skipping NVS (0x9000) unless a clean install is asked for. `docs/firmware/manifest.json` lists images published with the site (none yet) |
| `docs/js/sim.js` | The simulated camera: the HTTP API, events and console, in the browser |
| `docs/js/device-data.js`, `docs/reference.html` (between the GENERATED markers) | **Generated** by `tools/export_device_data.py` from `src/core/*.cpp`. Never edit by hand; `make data` |
| `docs/` | The website, no build step: `index`, `demo`, `setup`, `flash`, `api` (how each channel carries data; links into `reference` for the tables), `reference`, `docs` (renders README.md with quikdown), `404`; `site.js` (theme, styles as `bw.css` data); `js/`; `img/`; `vendor/` |
| `tools/mock_device.js` | A pretend camera (Node, no dependencies) with the firmware's JSON shapes; used by tests |
| `tools/pixelbrat.py` | Python client, standard library only |
| `tools/hub/` | The hub: every camera from one computer (discovery, multiview page, a proxy that adds passwords, clock sync, timelapse in step, settings copy, SD mirroring, optional Bluetooth via `bleak`). Python standard library; its page is bitwrench (`ph_` classes). Tests in `tests/py/test_hub.py` |
| `test/test_core/` | Native C++ unit tests (`pio test -e native`) |
| `tests/js/`, `tests/py/`, `tests/hw/` | node:test suites, Python tests, hardware smoke test (skips without `PIXELBRAT_HOST`) |
| `lib/bitwrench/` | Vendored bitwrench embedded bundle (gzipped bitwrench.js served at `/bitwrench.js`) |
| `tools/size_report.py` | Where the firmware's bytes go, by feature, from the linker map (`make size`); the README's "Firmware size" table comes from it |
| `tools/notices.py`, `THIRD_PARTY_NOTICES.md` | Every bundled component and its licence; `make release-images` attaches the full texts |
| `tools/deps_snapshot.py` | Dependencies for GitHub's dependency graph (CI job `deps`) |

## Rules

- **Read bitwrench's own agent docs before touching UI code** (`docs/js/*.js`, `docs/site.js`):
  [llms.txt](https://github.com/deftio/bitwrench/blob/v2.1.17/llms.txt) and
  [agents.md](https://github.com/deftio/bitwrench/blob/v2.1.17/agents.md). Links are pinned to the vendored
  version (2.1.17). TACO objects (`{t, a, c, o}`), `bw.mount`, `bw.patch` (a plain object patches attributes),
  `bw.pub`/`bw.sub` for live data.
- **The web app uses only the public API.** If the app needs something, add it to the API (and to
  `src/core/routes.cpp`), the mock and the simulator; never a private side channel. That keeps the app an honest
  example client and keeps the demo truthful.
- **Report, do not invent.** Capabilities, controls, resolutions and sensor details come from the driver at run
  time. When something cannot be known, say `"unknown"`. Do not hard-code what a board "should" have.
- **One source for the tables.** Help text, routes, controls, resolutions and boards live in `src/core/*.cpp`.
  The console help, `/api`, `/api/help`, the website reference, the simulator and the mock all read them
  (through `make data` for the web). Edit the table, run `make data`, commit both.
- **Console commands** live in `kCommands` (`src/cli.cpp`); their help comes from `src/core/help.cpp`. Every
  command and subcommand has an entry (a test checks). Anything that changes WiFi, the name, the password or the
  board, or reboots, goes through `locked()`.
- **Never block the async web server.** ESPAsyncWebServer handlers run on the AsyncTCP task with a ~5 s
  watchdog: no long waits, no SD writes of unknown length, no synchronous scans longer than a couple of
  seconds. Hand work to a task. The stream has its own server and tasks for this reason.
- **Secrets never leave the camera.** No API, event, log or Bluetooth characteristic returns the WiFi password,
  the web password or (except on USB) the access point password.
- **Styles are data.** Write CSS as JS objects through `bw.css()` / `bw.injectCSS()`. Classes are prefixed `pb_`
  (the app) and `ps_` (the website).
- **Dark is the default theme** (`bw_theme_alt` on `<html>`, light is the toggle, stored as `pb-theme`). Theme
  seeds live in `docs/site.js` and `docs/js/app.js`.
- **Announce changes.** A web handler that changes something calls `announce(r, ...)` with the matching console
  command, and so does the simulator (`announce()` in `docs/js/sim.js`); a test checks.
- **Keep in step:** routes (`src/core/routes.cpp` ↔ `src/net.cpp` handlers ↔ `tools/mock_device.js` ↔
  `docs/js/sim.js`); console commands (`src/cli.cpp` ↔ `src/core/help.cpp`); BLE UUIDs (`src/ble.cpp` ↔
  `docs/js/blecam.js` ↔ `docs/reference.html`); JSON shapes (`src/device.cpp`, `src/jobs.cpp`, `src/net.cpp` ↔ the
  mock ↔ the simulator ↔ `docs/js/app.js`); the version (`VERSION` only). `make test` checks most of these.
- **Dependencies are pinned** and changed deliberately, after checking the publisher, the source repository and
  the release history. Vendored files keep their licence beside them, and `VENDOR_SHA256SUMS.txt` pins each one:
  after a deliberate update run `make vendor-sums` (the security tests fail on any unrecorded change).
- **Every update gets a new version.** A change set that touches the firmware or the web app (`src/`, `web/`,
  `lib/`, `platformio.ini`, `docs/js/`, `docs/site.js`, `docs/*.html`) bumps `VERSION` by 0.0.1 (0.1.1 → 0.1.2),
  runs `make version`, and opens a matching `CHANGELOG.md` section. One bump per batch of work, so two builds
  never share a number. A test fails when such files changed since the commit that last set `VERSION`.
- **Do not commit generated files by hand-editing them**: `include/version.h` and `include/web_assets.h` are build
  outputs (ignored); `docs/js/device-data.js` and the reference section are generated but committed.

## Gotchas

- **ESPAsyncWebServer matches a route as a prefix**: `server.on("/api", ...)` also answers `/api/status`, and the
  first handler added wins. So `/api` is added after every `/api/...` route; a test checks no route hides a later one.
- The web console's heartbeat: the page sends ENQ (0x05) alone every 12 s, `src/net.cpp` answers ACK (0x06) without
  passing it to xelp, and the page drops ACKs from the output. A test checks both sides.
- Arduino-ESP32 2.0.x (IDF 4.4), via `platform = espressif32@7.0.0`. BLE is Bluedroid (`std::string` values).
- **Bluetooth needs WiFi modem sleep** (IDF aborts in `coex_core_enable` otherwise), and modem sleep made WiFi
  replies 300 to 500 ms on a XIAO. So WiFi runs without it, and `bleStart()` turns it on just before Bluetooth
  starts. `bleStop()` switches Bluetooth off (and modem sleep with it) once WiFi has been up and Bluetooth idle for
  `BLE_IDLE_OFF_MS`; Bluedroid frees its memory and cannot start twice in one boot, so asking for Bluetooth after
  that restarts the camera (an `RTC_NOINIT` flag starts it at boot). A test checks the order.
- The XIAO's SD chip select (GPIO 21) is also its user LED: the LED is driven only when no card is mounted.
- `camera_fb_t` buffers go back to the driver at once: frames are copied into the slots, then released.
- A sensor's maximum resolution decides `cameraResolutionSupported()`; the frame buffers are sized for it at
  init (QSXGA, falling back to UXGA), so changing resolution never reallocates them.
- The stream's CORS echoes the page's Origin when its host matches the camera's, so the app can read stream
  pixels into a canvas for the filters. If a browser still taints the canvas, the app falls back to `/capture`.
