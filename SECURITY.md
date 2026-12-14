# Security policy

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Use GitHub's private vulnerability reporting:

> [Report a vulnerability](https://github.com/deftio/pixelbrat/security/advisories/new)

That creates a private advisory visible only to you and the maintainer. If you cannot use it, email
<deftio@deftio.com> with "pixelbrat security" in the subject.

Pixelbrat is maintained by one person. Expect an acknowledgement within a week. Fixes ship in the next
release, or straight away if the issue is serious. You will be credited in the release notes and the
advisory unless you ask not to be.

## Supported versions

| Version | Supported |
|---------|-----------|
| Latest release on `main` | Yes |
| Anything older | No: update the firmware |

## Threat model

Pixelbrat is a camera for your own network. It speaks plain HTTP, so **do not expose it to the internet**
(no port forwarding); use a VPN to reach it from outside. Know what it does and does not protect:

| Surface | Without a password | With a password (`auth set`) |
|---------|--------------------|------------------------------|
| **Web app, API, events, WebSocket console** (port 80) | Anyone on the same network can watch, take photos, record, change camera settings and read or delete files on the SD card. | Every request needs the password (HTTP Basic, compared in constant time). It still crosses the network in the clear: HTTP has no TLS. |
| **Stream** (port 81) | Anyone on the network can watch. | Needs the password, or a token derived from it with a random key that never leaves the camera (`GET /api/stream`; HMAC-SHA256, so a leaked stream URL does not reveal the password; it changes when the password changes). |
| **WiFi, name, password, board, reboot** | Only from a trusted console: USB, Bluetooth while the setup window is open, or the web through the camera's own access point. | Also from the web with the password. |
| **Other web sites in your browser** | Cannot write: `POST` and `DELETE` must come from the camera's own page (Origin check; JSON content type required), unless you turn on CORS. The page cannot be framed (`X-Frame-Options: DENY`). | Same. |
| **Bluetooth, WiFi setup** | Change the camera's WiFi only while the **setup window** is open: no WiFi saved, WiFi not connected, 5 minutes after power-up, or 5 minutes after holding BOOT for 3 seconds (`ble open`). The password characteristic is write-only. | Same. |
| **Bluetooth photos** | Anyone in Bluetooth range (about 10 m) can take a photo while Bluetooth is on. | Send `auth <password>` first (compared in constant time, with a 1-second delay after a wrong one). Bluetooth here has no pairing, so the password crosses the air unencrypted. |
| **Bluetooth console** (Nordic UART) | Read-only and camera commands; anything that can lock the owner out needs the setup window. | Same. |
| **When Bluetooth is on** | Only when needed: no WiFi saved, WiFi out of reach for 20 seconds, BOOT held for 3 seconds or `ble open`, until WiFi has been up for 2 minutes with nothing connected over Bluetooth; or always, with `ble always on` (trusted console). | Same. |
| **Access point** | WPA2 with a random 10-character password generated on first boot, shown only on the USB console. A new one can be set from a trusted console (USB, Bluetooth in the setup window, the web with the password or through the access point itself) and applies at once. | Same. |
| **USB console** | Everything. Physical access is full access. | Same. |
| **Flash** | Someone holding the camera can read its flash, including the saved WiFi password and the web password. Flash encryption is not enabled. | Same. |

Secrets never leave the camera: the WiFi password, the access point password (except on USB) and the web
password are not returned by any API, event, console command or Bluetooth characteristic.

In scope:

- Changing WiFi, the name, the password or the board, or rebooting, **without** the trust described above.
- Reading a stored password over any interface.
- Bypassing the password, or using the stream token for anything but the stream.
- Path traversal on the SD card (`/files/...`, `/api/files`, `fs`), or touching files outside it.
- Memory-safety bugs reachable from the network or Bluetooth (HTTP handlers, the stream server's request
  parser, the JSON reader, the console parser, Bluetooth characteristics).
- Script injection in the web app or the website: a value from the device (SSID, file name, device name)
  rendered as markup.
- Cross-site requests that change state while CORS is off.
- The website (`docs/`) loading anything from a third party other than the documented
  `raw.githubusercontent.com` README fetch.

Out of scope:

- The absence of TLS on the local web server (documented above).
- Watching without a password on your own network (documented above; set one).
- Denial of service by flooding the camera with WiFi or Bluetooth traffic.
- Physical attacks: USB access, reading flash, JTAG.

## Dependencies

Firmware libraries are pinned to exact versions in `platformio.ini`. The bitwrench embedded bundle is vendored
in `lib/`, and the website's bitwrench.js, quikdown.js, esptool-js and pako (the Flash page) in `docs/vendor/`,
each with its licence; esptool-js and pako are their readable published sources, not minified bundles. Updates
are made deliberately, after checking the publisher, source repository and release history, and every vendored
file is pinned by SHA-256 in `VENDOR_SHA256SUMS.txt`. GitHub Actions are pinned to commit SHAs. The website loads
no third-party scripts.

## Automated checks

- **On GitHub:** CodeQL code scanning (C/C++, JavaScript, Python and the workflows; extended queries), secret
  scanning with push protection, Dependabot vulnerability alerts, and Dependabot version updates for the
  Actions at most every other month.
- **In `make test`** (`tests/js/security.test.mjs`, run by CI): no API, event, log, announcement or Bluetooth
  value carries a stored password, and the access point password is printed only on USB; the Bluetooth password
  characteristic is write-only and needs the setup window; passwords are compared in constant time; the Origin
  check, `X-Frame-Options: DENY` and CORS off by default are in place; the website loads no third-party scripts
  and uses no `eval`; every Action is pinned to a commit with a read-only token; every vendored file matches its
  recorded SHA-256. The C++ tests cover SD path traversal and the JSON reader; `tests/js/api.test.mjs` checks
  same-origin writes, trust and secrets against the mock camera.
