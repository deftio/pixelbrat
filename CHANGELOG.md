# Changelog

All notable changes to Pixelbrat are listed here. Versions match git tags and
[GitHub releases](https://github.com/deftio/pixelbrat/releases); the camera reports its version in `info`,
`GET /api/info` and the web app.

## v0.1.0 (unreleased)

The first release: firmware for ESP32-S3 camera boards, its web app, and the website.

### Firmware
- **Boards:** Seeed Studio XIAO ESP32S3 Sense, Espressif ESP32-S3-EYE, Freenove ESP32-S3 WROOM CAM (and boards
  with its pinout). Every build carries every profile; `board <name>` switches. Pin maps from the vendors'
  schematics and Espressif's `camera_pins.h`. Built for all three; not yet run on each (board reports welcome).
- **Camera:** one acquisition task fills shared, reference-counted frame slots in PSRAM, with sequence numbers
  and timestamps; frame rate follows demand (full speed while anything watches, 2 fps idle). Resolution, frame
  rate target, JPEG quality and every sensor control the driver offers, with ranges, defaults and the controls
  a sensor lacks reported as unsupported. Settings persist in NVS.
- **Stream:** MJPEG on port 81, up to four viewers, per-viewer frame rate cap, frame number and timestamp per part.
- **Capture:** `/capture`, a photo at the photo resolution (or the latest video frame), optionally saved to the
  SD card.
- **Two resolutions:** video (stream, recording, motion; default HD 1280x720) and photos (`/capture`, Bluetooth,
  timelapse; default UXGA 1600x1200, or the sensor's largest). `cam resolution video|photo <size>`, two pickers in
  Live, `still_resolution` in the API.
- **Recording:** MJPEG AVI to the SD card with a proper index, a time limit and frame rate cap, rolling over at
  1 GB; status events every second.
- **Timelapse:** interval, count and duration; numbered JPEGs per run.
- **Motion trigger:** background-subtraction detector on reduced frames, with threshold, area, region,
  cooldown and check interval; notify, save a photo, or record a clip.
- **Storage:** SD over SD_MMC (1-bit) or SPI per board, file listing with paging, download, delete, safe paths.
- **Network:** WiFi station with retry and access point fallback (random password), mDNS (`_http._tcp`,
  `_pixelbrat._tcp`), HTTP API with JSON everywhere, Server-Sent Events, a WebSocket console, optional
  password (HTTP Basic) with a stream token, Origin checks on writes, optional CORS, trust rules for
  WiFi, name, password, board and reboot.
- **Bluetooth:** WiFi provisioning service with a setup window, photos (a fresh JPEG in offset-tagged pieces,
  paced by the stack's free buffers, with resend and a CRC-32; about 50 KB/s), and the console over Nordic UART.
  Bluetooth starts only when needed (no WiFi, WiFi out of reach, BOOT, `ble open`) or always (`ble always on`),
  because it needs WiFi modem sleep, which made WiFi several times slower. It turns itself off again once WiFi
  has been up for 2 minutes with nothing connected over it. `uptime` and Diagnostics show why the camera last
  restarted.
- **`fs format`** (and Format card in Files): erases the card and makes it FAT32, so exFAT cards (most over
  32 GB) work. The camera's FAT library has no exFAT, and ESP-IDF offers no switch for it.
- **WiFi diagnosis:** `wifi status`, `/api/wifi` (`last_error`) and the Bluetooth status say why joining
  failed, in words (network not found, password, weak signal).
- **Console:** [xelp](https://github.com/deftio/xelp) on USB serial, Bluetooth, the WebSocket and `POST /api/cli`,
  with detailed help for every command and subcommand. Changes made by another app (the web app, a script,
  the Connect page) are announced in every open console as the matching command. The browser consoles
  (`docs/js/term.js`) behave like a serial terminal: whole rows, line scrolling, follow the newest line.
- **Discoverable:** `GET /api/capabilities` reports the detected sensor, its resolutions, controls, storage
  and features, and says "unknown" rather than guessing.

### Web app and website
- **Web app** (`docs/js/app.js`, [bitwrench](https://github.com/deftio/bitwrench)), served by the camera and
  used unchanged by the demo: Live, Capture, Record, Timelapse, Files (with an in-page AVI player), Filters,
  Settings, Terminal and Diagnostics. Browser-side recording and timelapse need no SD card.
- **Filters** (`docs/js/filters.js`): 34 filters in eight groups, chainable, with presets, a kernel editor,
  histograms and an ASCII view.
- **Website** on GitHub Pages: home, a demo running the web app on a simulated camera (`docs/js/sim.js`),
  a Connect page (WiFi setup, photos and a console over Web Bluetooth, the camera's state in one place: which camera, its
  photo size and its measured frame rates over WiFi and Bluetooth, and a link to its own app on the network), a connection indicator in the top bar of every page, a reference
  generated from the firmware's tables, and the README.
- **Tools:** `tools/pixelbrat.py` (Python client, standard library only), `tools/mock_device.js` (a pretend
  camera for working on the web app), `tools/export_device_data.py` (the firmware's tables for the website).
- **Tests:** native C++ (Unity), JavaScript (`node:test`), Python (`unittest`), and a hardware smoke test.

### Credits
- Written with Claude (Anthropic), working in Claude Code, from the project's specification and with
  [Firebrat](https://github.com/deftio/firebrat) as the reference design. Reviewed and released by the maintainer.
