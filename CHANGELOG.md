# Changelog

All notable changes to Pixelbrat are listed here. Versions match git tags and
[GitHub releases](https://github.com/deftio/pixelbrat/releases); the camera reports its version in `info`,
`GET /api/info` and the web app.

## v0.1.7 (unreleased)

Fixes for GitHub's code scanning (CodeQL) findings in the hub. The firmware is unchanged apart from its version;
the Flash page keeps the 0.1.6 images.

### Hub (`tools/hub/pixelbrat_hub.py`)
- **Headers from a camera stay on one line.** Every header the hub writes (proxied replies, the stream relay,
  `/frame`) has line breaks taken out first. A folded header from `http.client` was already re-folded on the
  way out, but the stream relay passed a lone CR inside a frame header through to the browser.
- **Uploads are checked to land inside the files folder** after resolving the path, on top of the name cleaning
  already there, and the path in the reply is worked out from the resolved folder.
- **mDNS no longer binds to every interface:** the query socket gets its port from the first send, and the
  listener on 5353 is bound to the mDNS group address. Windows refuses that bind; discovery there uses the
  unicast answers, as it already could.
- A `Content-Length` from a camera is passed on only when it is a number.

### Credits
Written with Claude (Anthropic), working in Claude Code. Reviewed and released by the maintainer.

## v0.1.6

Flash from the website, and a second board run.

### Website
- **Flash page: choose your board and flash**, no file needed. The site carries full images for the boards
  Pixelbrat has been run on (`docs/firmware/`, listed with their SHA-256 in `manifest.json`); the page checks
  each download against that list. A file of your own still works. `make site-images` builds them
  (`tools/site_images.py`, which lists the tested boards); `make test` checks the files match the manifest.
- The page flashes at 460800 baud instead of 921600: the CH340 USB-serial chip on Freenove-type boards stopped
  answering at 921600. Its advice for two-port boards now points at the COM/UART port, where the console is,
  and at power-only cables.
- **Connect page:** once connected over Bluetooth, **Take a photo** sits in the connection bar beside
  Disconnect, so it is in view straight away; the page scrolls to the photo as it arrives. On a phone the
  short facts sit two to a row, so the bar takes half the height.

### Boards
- **Run on an ESP32-S3 WROOM CAM clone of the Freenove board** (N16R8: 16 MB flash, 8 MB PSRAM; OV3660; CH340
  on the COM port): the `freenove-esp32s3-cam` build boots, finds the sensor and streams. The README says how
  to connect it.

### Credits
Written with Claude (Anthropic), working in Claude Code. Reviewed and released by the maintainer.

## v0.1.5 (unreleased)

Photos under a name, and files sent out from the camera.

### Firmware
- **`snap`**: take a photo and save it to the SD card. Alone, by time (`/photos/20261216-101500.jpg`, or
  `boot<n>-<seconds>` before the clock is set). With a name, to that file, replacing one of that name: a bare
  name goes in `/photos`, a path where it says, `.jpg` added when missing (`snap door`, `snap /garden/east`).
  With `inc`, an existing file is kept and the photo becomes `door-1.jpg`, `door-2.jpg` … Refuses other
  extensions, folders, and a file a recording or timelapse is writing.
- **`post <http://address> [path]`**: send a new photo, or a file from the card, to a web address with one HTTP
  POST (the file as the body; `X-Pixelbrat-Camera`, `X-Pixelbrat-Id`, `X-File-Name`, `X-File-Path`,
  `X-Epoch-Ms` say where it came from; `user:pass@` in the address goes as Basic auth). It runs in a task of its
  own, one at a time, with the result in the log; `post` alone shows the last one. Plain HTTP only. It needs a
  trusted console, like `wifi`, because it sends data to any address. Log lines never show the address's
  password or query.

### Hub
- `POST /hub/upload` takes what `post` sends and saves it as `<files>/<camera>/uploads/<name>`, numbered
  rather than replacing a file. It refuses the content types a cross-site form can send.

### Web app and website
- API guide: **Sending files out**, with the headers and a ten-line receiver. The console's trust list names
  `post`. The simulator's console knows `snap` and `post`, and its photo size estimate is now near the real
  one (it was four times too large).

### Tests
- Native: snapshot names (`snapPath`, `pathNumbered`) and post addresses (`postUrlCheck`, `urlForLog`).
  Python: uploads to the hub (saved, numbered, kept inside its folder, refused without the password or as a
  form).

### Credits
Written with Claude (Anthropic), working in Claude Code. Reviewed and released by the maintainer.

## v0.1.4 (unreleased)

Several cameras together: in step, side by side, and from one hub.

### Highlights
- **The hub** (`tools/hub/`): one program on a home computer (a Raspberry Pi is ideal) for every camera.
  It finds them (mDNS, a config file, `/api/peers`), shows them on one page, and proxies each one, adding its
  password on the hub's side. It can sync their clocks, start a timelapse on all of them on the same instants,
  take a photo from all at once, copy one camera's settings to the others and mirror their SD cards. Bluetooth
  scan, photo and WiFi setup need the optional `bleak` package. Python standard library otherwise; it listens
  on its own computer only unless shared, and then needs a password.
- **Timelapse in step:** `"align": true` puts the first photo on the next whole interval on the clock, and
  `"at_ms"` at a set time, so cameras with synced clocks shoot together. Console: `timelapse start 10000 0 0
  align` or `at=<epoch ms>`. Both need the clock set.

### Firmware
- `GET /api/time` reads the clock (`set`, `epoch_ms`, `uptime_ms`, `ntp`), so a client can measure each
  camera's offset.
- `GET /api/peers` and the `peers` command: other Pixelbrat cameras on the same WiFi, found by mDNS in a task
  of its own (the web server never waits for it).
- `/capture` adds `X-Epoch-Ms`, the frame's time on the clock, once the clock is set.
- The timelapse reports `align` and `first_at_ms`, and counts down to the first photo.

### Web app and website
- **Cameras** view: the other cameras on the WiFi, or added by address, with their live pictures side by side.
- Timelapse: "In step with other cameras".
- Connect page: **Several cameras** over Web Bluetooth: add cameras one by one, see their status, take a photo
  from all of them. The Bluetooth code the two sections share lives in `docs/js/blecam.js`.
- API guide: Several cameras (finding each other, one clock, photos at the same moment) and the hub.
- The mock and the simulator answer the new routes; the demo shows two simulated neighbours.

### Tests
- Native: aligned and scheduled starts. JS: the new routes against the mock, with the keys the firmware
  writes. Python: the hub (44 tests). The security check covers the hub's page.

### Credits
Written with Claude (Anthropic), working in Claude Code. Reviewed and released by the maintainer.

## v0.1.3 (unreleased)

Search engines and remote use.

### Website
- **Using it remotely** (API guide): scripts and other computers on your network (curl and Python examples),
  your own web page (CORS, and why an `https://` page cannot reach a camera's `http://` address), and outside
  your network (a VPN, or a reverse proxy with HTTPS; never port forwarding).
- Search: the sitemap lists every page (the Flash page was missing) with dates and priorities; every inner page
  carries structured data (what it is, and a breadcrumb); headings name the product; the demo has a heading
  and a fuller no-JavaScript description.
- The website test now checks every page in `docs/`, not a fixed list, plus Open Graph, Twitter, canonical
  URLs, one `h1` per page, and that the sitemap lists exactly the indexable pages.

### Credits
Written with Claude (Anthropic), working in Claude Code. Reviewed and released by the maintainer.

## v0.1.2 (unreleased)

A guide to every channel the camera talks over, web pages built with bitwrench alone, and a tighter stream token.

### Highlights
- **API guide** (`docs/api.html`, the new API tab): each channel (HTTP API, MJPEG stream, events, WebSocket and
  one-shot console, USB serial, the three Bluetooth services) with its format, password rules and examples, one
  task done over every channel, the console's trust rules, and a diagram.
- **The stream token opens only the stream.** On port 80 the HTTP API also accepted the stream URL's `?token=`
  in place of the password, so a leaked stream link could use the whole API (and, being trusted, change WiFi or
  the password). Now only `GET /stream` takes it. The mock does the same, and a test checks both.

### Web app and website
- Every page is built and updated with bitwrench calls only: no `getElementById`, `createElement`,
  `textContent =` or `addEventListener` on page elements (a test checks). The Connect and Flash pages build their
  controls as TACOs with their handlers; the app uses `bw.router` for its views, and each view's `o.unmount`
  stops its timers and subscriptions.
- The console view (`docs/js/term.js`) is a bitwrench component: `PixelbratTerm.view({...})` in a TACO, driven
  through its handle (`bw.el(id).bw.write(...)`).
- Headings inside cards are smaller, and the top bar's seven tabs fit a phone.

### Repository
- **Every update gets a new version** (AGENTS.md): a change to the firmware or the web app bumps `VERSION` by
  0.0.1. A test fails when such files changed since the commit that last set it; CI checks out the full history
  for it.
- Security settings on GitHub: secret scanning with push protection, Dependabot vulnerability alerts and
  security updates, and private vulnerability reporting (SECURITY.md). CI adds dependency review on pull
  requests (`actions/dependency-review-action` v5.0.1, pinned), failing on a moderate or worse vulnerability;
  runs time out, and a newer push cancels the run it replaces. Dependabot takes only releases a week old.
- bitwrench issues filed from this work: deftio/bitwrench#153 to #158 (CSS at-rule order, embedded header names,
  a terminal component, overall feedback, `bw.patch` with properties, styles and handlers, `o.mounted` order).

### Credits
- Written with Claude (Anthropic), working in Claude Code. Reviewed and released by the maintainer.

## v0.1.1 (unreleased)

The camera's own network made dependable and easy to switch to, firmware from the browser, and a size breakdown.

### Highlights
- **The access point works.** With no WiFi saved, the camera restarted every few seconds as soon as Bluetooth
  started beside its access point, so phones saw the network but could not join and blamed the password. Fixed.
- **Switch networks without erasing anything:** the camera's own network only, or back to the saved WiFi, from
  Settings → WiFi, the Connect page or the console. The choice holds across restarts.
- **Flash from the browser:** the new [Flash page](https://deftio.github.io/pixelbrat/flash.html) installs or
  updates the firmware from Chrome or Edge over USB and keeps the camera's settings.

### Firmware
- **Fixed:** with no network saved, the camera crash-looped when Bluetooth started after its access point
  (Bluetooth needs WiFi modem sleep, which an access point alone lacks). The access point now always keeps the
  station side, and turning on modem sleep adds it if missing.
- **Access point password:** made up at first start and shown by `wifi status` on USB (the one the running
  access point uses). A new one (`wifi ap password`, `{"ap_password": ...}` on `POST /api/wifi`, Settings → WiFi,
  or the Connect page's Bluetooth command `ap password`) applies at once: the access point restarts with it. It
  used to wait for the next start, so the old password stayed in use.
- **Gentler retries:** while the access point is on, the camera tries a saved network every 2 minutes instead of
  every 30 s, since each try takes the radio off the access point's channel and a phone joining then fails.
- **Switch networks without erasing:** `wifi ap only` (`{"ap_only": true}`, the Bluetooth command `ap only`)
  serves only the camera's own network and keeps the saved one untried, across restarts; `wifi connect` on its
  own goes back. `wifi status`, `/api/wifi` and the Bluetooth status report it.
- **xelp 0.4.5** for the consoles. Its layout check confirms that `include/xelp_ovr.h` reaches both xelp and the
  firmware; a mismatch is logged at start.

### Web app and website
- **Settings → WiFi** opens with "Which network to use" (the saved WiFi, or its own network only) and has a field
  for the access point's password. The Connect page has the same two controls, and both pages explain where the
  access point's password comes from and what to do when a phone says it is wrong.
- **Flash page** (`docs/flash.html`): Espressif's [esptool-js](https://github.com/espressif/esptool-js) 0.7.1 (its
  readable `lib/`, not the minified bundle) and [pako](https://github.com/nodeca/pako) 2.1.0, vendored with their
  licences. It takes a release's full image or an app image, shows its SHA-256, writes what `pio run -t upload`
  writes, and skips the settings area unless a clean install is chosen. In the top bar of every page.
- **Firmware size:** `tools/size_report.py` (`make size`) breaks the image down by feature from the linker map;
  the README has the table.
- `tools/version.py` now covers every page of the website.

### Repository
- GitHub topics for finding the project; `main` is protected (CI must pass, no force pushes or deletion).
- **Security checks:** CodeQL code scanning, Dependabot alerts and private vulnerability reporting turned on
  (secret scanning with push protection was already on). A new suite, `tests/js/security.test.mjs`, checks that
  secrets never leave the camera, the cross-site protections, that the website loads only its own scripts, that
  Actions are pinned, and that vendored files match `VENDOR_SHA256SUMS.txt` (`make vendor-sums`).
- **Stream token** (the `?token=` in a password-protected stream URL): now an HMAC-SHA256 of the password under a
  random key the camera makes at first boot and never shares, instead of a plain SHA-256 of the password and the
  MAC address, so a leaked URL can no longer be brute-forced back to the password. Existing stream URLs change
  once. Found by CodeQL.
- Dependabot proposes Actions updates at most every other month; `actions/setup-node` 7.2.0.

### Credits
- Written with Claude (Anthropic), working in Claude Code. Reviewed and released by the maintainer.

## v0.1.0 (unreleased)

The first release: firmware for ESP32-S3 camera boards, the web app it serves, and the website.

### Highlights
- **A camera you can use from any browser.** Live MJPEG stream, photos, AVI recording to the SD card,
  timelapse and a motion trigger, all from the page the camera serves itself, or from a script over a
  documented HTTP API. No cloud, no accounts.
- **Works without a network.** Over Bluetooth, the website's Connect page shows which camera it is and how fast
  it runs, takes full-size photos (1600x1200 in about 2 seconds), runs the console and sets up WiFi. Bluetooth
  starts when it is needed and steps aside once WiFi is back, so WiFi keeps its full speed.
- **Photos and video at their own sizes.** HD 1280x720 video and UXGA 1600x1200 photos by default; the camera
  switches the sensor for a photo and back, and says plainly how to change either.
- **Says what it is doing.** Which network it has joined or is serving, why WiFi failed, the sensor it found and
  what that sensor supports, measured frame rates rather than promises. Every console shows what the others
  changed, as the command that would do the same.
- **Any SD card.** `fs format yes` (or Format card in the app) makes cards that ship as exFAT usable.
- **34 filters in the browser**, chainable and recordable, so the camera only ever sends JPEG.
- **Try it first** in the [demo](https://deftio.github.io/pixelbrat/demo.html): the same web app on a simulated
  camera looking out over a mountain lake.
- Run on a Seeed Studio XIAO ESP32S3 Sense with an OV3660. The ESP32-S3-EYE and Freenove builds compile but
  have not been run yet: [board reports](https://github.com/deftio/pixelbrat/issues/new?template=board_report.yml)
  are very welcome.

### Firmware
- **Boards:** Seeed Studio XIAO ESP32S3 Sense, Espressif ESP32-S3-EYE, Freenove ESP32-S3 WROOM CAM (and boards
  with its pinout). Every build carries every profile; `board <name>` switches. Pin maps from the vendors'
  schematics and Espressif's `camera_pins.h`. Run on the XIAO ESP32S3 Sense with an OV3660; the other two build
  but have not been run yet (board reports welcome).
- **Camera:** one acquisition task fills shared, reference-counted frame slots in PSRAM, with sequence numbers
  and timestamps; frame rate follows demand (full speed while anything watches, 2 fps idle). Resolution, frame
  rate target, JPEG quality and every sensor control the driver offers, with ranges, defaults and the controls
  a sensor lacks reported as unsupported. Settings persist in NVS.
- **Stream:** MJPEG on port 81, up to four viewers, per-viewer frame rate cap, frame number and timestamp per part.
- **Capture:** `/capture`, a photo at the photo resolution (or the latest video frame), optionally saved to the
  SD card.
- **Two resolutions:** video (stream, recording, motion; default HD 1280x720) and photos (`/capture`, Bluetooth,
  timelapse, the BOOT button; default UXGA 1600x1200, or the sensor's largest). `cam resolution video|photo <size>`, two pickers in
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
- **Which network:** Settings → WiFi, the Connect page and `wifi status` say whether the camera has joined its
  saved network, is serving its own (the access point), or both, and when it next tries. **Try again** buttons,
  `wifi connect` on its own, `{"retry": true}` on `POST /api/wifi` and `retry` over Bluetooth rejoin the saved
  network with its saved password.
- **Bluetooth:** WiFi provisioning service with a setup window, photos (a fresh JPEG in offset-tagged pieces,
  paced by the stack's free buffers, with resend and a CRC-32; 30 to 45 KB/s, so 1600x1200 in about 2 s), and the console over Nordic UART.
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
  (`docs/js/term.js`) behave like a serial terminal: whole rows, line scrolling, follow the newest line, and show
  what you type after the prompt. The web Terminal retries the WebSocket, reconnects after a dropout (saying so,
  and sending what was typed meanwhile), spots a dead link with a heartbeat, and falls back to HTTP only when no
  WebSocket gets through.
- **Discoverable:** `GET /api/capabilities` reports the detected sensor, its resolutions, controls, storage
  and features, and says "unknown" rather than guessing.

### Web app and website
- **Web app** (`docs/js/app.js`, [bitwrench](https://github.com/deftio/bitwrench)), served by the camera and
  used unchanged by the demo: Live, Capture, Record, Timelapse, Files (with an in-page AVI player), Filters,
  Settings, Terminal and Diagnostics. Browser-side recording and timelapse need no SD card.
- **Filters** (`docs/js/filters.js`): 34 filters in eight groups, chainable, with presets, a kernel editor,
  histograms and an ASCII view.
- **Website** on GitHub Pages: home, a demo running the web app on a simulated camera (`docs/js/sim.js`, a
  drawn mountain lake at dusk with a boat that crosses now and then for the motion detector),
  a Connect page (WiFi setup, photos and a console over Web Bluetooth, the camera's state in one place: which camera, its
  photo size and its measured frame rates over WiFi and Bluetooth, and a link to its own app on the network), a connection indicator in the top bar of every page, a reference
  generated from the firmware's tables, and the README.
- **Tools:** `tools/pixelbrat.py` (Python client, standard library only), `tools/mock_device.js` (a pretend
  camera for working on the web app), `tools/export_device_data.py` (the firmware's tables for the website).
- **Tests:** native C++ (Unity), JavaScript (`node:test`), Python (`unittest`), and a hardware smoke test.

### Credits
- Written with Claude (Anthropic), working in Claude Code, from the project's specification and with
  [Firebrat](https://github.com/deftio/firebrat) as the reference design. Reviewed and released by the maintainer.
