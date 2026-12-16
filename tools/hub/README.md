# Pixelbrat hub

One program on a computer at home that reaches all your Pixelbrat cameras at once: every live picture on one
page, a photo from every camera in one click, timelapses that shoot on the same instants, clocks kept in step,
settings copied from one camera to the others, and the SD cards mirrored to a folder. A Raspberry Pi left
running is the typical home for it; a Mac, Linux or Windows machine works the same.

- **Python 3.9 or newer, standard library only.** Nothing to install for everything but Bluetooth.
- **Run it from a Pixelbrat checkout**: it uses `tools/pixelbrat.py` (the camera client) and serves bitwrench from
  `docs/vendor/`.
- Cameras need firmware 0.1.4 or newer for clock measurement, aligned timelapses and `/api/peers`. Older
  cameras still work for the picture, photos, settings and files; their clocks are set but not measured.

```sh
python3 tools/hub/pixelbrat_hub.py list            # which cameras it finds
python3 tools/hub/pixelbrat_hub.py serve           # then open http://127.0.0.1:8090/
```

## Finding the cameras

The hub puts together, in this order, and lists each camera once (by address):

1. the **config file** (below);
2. `--camera [NAME=]HOST` on the command line (repeatable), e.g. `-c 192.168.1.41 -c door=pixelbrat-2.local:80`;
3. **mDNS**: every camera announces `_pixelbrat._tcp` on its WiFi. The hub asks with its own small multicast DNS
   querier (no Avahi or Bonjour library needed); `--mdns-timeout` sets how long it listens (2 s), `--no-mdns` skips it;
4. **peers**: each camera's `GET /api/peers` (the cameras it sees itself); `--no-peers` skips it.

`serve` looks again every minute, so a camera switched on later shows up by itself. A camera found by mDNS that
gets a new address keeps its place.

## Config file

Optional. `~/.config/pixelbrat/hub.json` by default; `--config` picks another.

```json
{
  "cameras": {
    "garden": {"host": "192.168.1.41", "password": "the garden camera's web password"},
    "door":   {"host": "pixelbrat-2.local"}
  },
  "password": "used for any camera without its own",
  "hub_password": "for the hub's page when shared on the network",
  "listen": "127.0.0.1",
  "port": 8090,
  "files": "~/pixelbrat-files",
  "sync_every_min": 10,
  "pull_every_min": 0,
  "allow_hosts": ["hub.home.arpa"],
  "mdns": true,
  "peers": true
}
```

Every key is optional. A camera found by mDNS or as a peer gets the password listed under its name, else
`"password"`, else the `PIXELBRAT_PASSWORD` environment variable. The hub warns if a config file holding
passwords can be read by other users: `chmod 600 ~/.config/pixelbrat/hub.json`.

## Commands

Options that every command takes, before or after the command: `--config FILE`, `-c/--camera [NAME=]HOST`,
`--no-mdns`, `--no-peers`, `--mdns-timeout S`, `--files DIR` (where photos and pulled files go; default
`./pixelbrat-files`), `-v` (log requests and background work). Commands that act on cameras take camera keys
or names; none means all of them. `--help` after any command shows its options.

| Command | What it does |
|---------|--------------|
| `list [--json]` | Finds the cameras and prints each one's key, address, where it was found, firmware, frame rate, recording, timelapse and free SD space. |
| `serve` | The multiview page and the camera proxy (below). `--listen ADDR` (127.0.0.1), `--port N` (8090), `--no-auth`, `--allow-host NAME`, `--sync-every MIN` (10; 0 off), `--pull-every MIN` (0, off), `--poll S` (status every 2 s), `--stream-fps N` (cap what each camera streams to the hub). |
| `sync [--force] [--threshold MS]` | Measures each camera's clock against this computer's and sets the ones more than 20 ms off (or not set); `--force` sets them all. Prints the offset before and after, and the uncertainty. |
| `snap [CAMERA...] [--save]` | A photo from every camera at once, at its photo resolution, saved as `FILES/<camera>/hub-snaps/<time>-<camera>.jpg`. `--save` also keeps a copy on each camera's card. With clocks set it reports how far apart the capture times were. |
| `timelapse start [CAMERA...]` | Syncs the clocks, then starts the same timelapse on every camera. `--interval S` (5), `--count N` (0: no limit), `--duration S` (0: no limit). By default each camera's first photo falls on the next whole multiple of the interval in clock time (`"align": true`), so with synced clocks they shoot together; `--at S` instead starts all of them S seconds from now; `--no-align` starts each at once; `--no-sync` skips the clock sync. |
| `timelapse stop` / `timelapse status` | Stops every camera's timelapse / shows each one's state. |
| `pull [CAMERA...] [--every MIN]` | Mirrors every SD card into `FILES/<camera>/` (same folders as on the card). Downloads files that are missing here or have another size; leaves the rest. Skips the file a camera is recording. `--every MIN` keeps going. |
| `match SOURCE [TARGET...]` | Copies SOURCE's camera settings (video and photo resolution, frame rate, every control) to the others. Leaves out what is already the same, and controls a camera does not have or whose range does not fit; prints what changed. |
| `ble scan` / `ble snap NAME [OUT]` / `ble wifi NAME SSID` | Bluetooth, below. |

Exit status: 0 when every camera did it, 1 when one did not (each line says why), 2 for a bad config file.

## The page

`serve`, then open `http://127.0.0.1:8090/` (or the address it prints). One card per camera with its live picture,
name, address and state (frame rate, resolution, recording, timelapse shots and the next one, free SD space,
clock offset at the last sync, firmware). Click a picture to open that camera's stream in a tab of its own.

Across the top: **Snapshot all** (optionally also on the cards), **Timelapse** (interval, number of photos,
hours; start and stop on all), **Sync clocks**, **Copy its settings to all** (pick the camera), **Pull files**,
**Find cameras**, and the preview rate (full, 5 fps, 1 fps, every 5 s) to spare the WiFi. Each card also has
**Snap**, **Copy settings to others** and **Camera app**, which opens the camera's own web app at its own
address (your browser must reach the camera for that one; everything else goes through the hub). Dark by
default; the ◐ button switches.

The page is plain HTML and bitwrench (`tools/hub/index.html`, `tools/hub/hub.js`), served by the hub with the
vendored `docs/vendor/bitwrench.umd.min.js`. Nothing comes from another site.

### What the hub serves

| Path | |
|------|---|
| `GET /` | the page |
| `GET /hub/api/cameras` | every camera: name, address, source, online, error, firmware, board, sensor, fps, resolution, record, timelapse, storage, clock, whether the hub has a password for it (never the password) |
| `POST /hub/api/snap` `{"save": bool, "cameras": [...]}` | a photo from each camera, saved by the hub |
| `POST /hub/api/sync` `{"force": bool}` | clock sync; per camera `before_ms`, `after_ms`, `rtt_ms`, `error_ms`, `set_clock` |
| `POST /hub/api/timelapse` `{"action": "start", "interval_s", "count", "duration_s", "align", "delay_s"}` | as the `timelapse` command; `"stop"`, `"status"` too |
| `POST /hub/api/match` `{"from": "garden", "cameras": [...]}` | as the `match` command |
| `POST /hub/api/pull`, `POST /hub/api/discover` | start in the background; the result appears under `jobs` in `/hub/api/cameras` |
| `POST /hub/upload` | a file from a camera's `post` command (raw body, its own `Content-Type`), saved as `<files>/<camera>/uploads/<X-File-Name>`, numbered `-1`, `-2` … rather than replacing a file. The camera's folder is the one `pull` uses when the hub knows it, else its `X-Pixelbrat-Camera`. Up to 1 GB. Cameras reach the hub only when it listens on the network (`--listen 0.0.0.0`, with a hub password): `post http://pixelbrat:<hub password>@<computer>:8090/hub/upload` |
| `GET /cam/<key>/stream` | that camera's MJPEG stream, through the hub (for a tab, VLC or `ffplay`) |
| `GET /cam/<key>/frame.jpg?after=N` | the next frame newer than `N` (the `X-Hub-Seq` header of the last one); what the page uses |
| `/cam/<key>/api/...`, `/cam/<key>/capture`, `/cam/<key>/files/...` | the camera's own API, proxied: GET, POST and DELETE; events (`api/events`) and downloads are passed through as they come |

**One stream per camera.** A camera serves at most four stream viewers. The hub opens one stream to each
camera while anyone watches and shares it with every viewer (keeping only the newest frame, so a slow viewer
skips frames rather than piling them up), and closes it 10 seconds after the last viewer leaves. The page
fetches frames one at a time rather than holding an MJPEG connection per camera, because a browser allows only
six connections to one address: with more cameras than that, held streams would stall the page.

## Security

The hub holds your cameras' passwords and adds them to every request it forwards, so **whoever can open the
hub's page can see and control every camera.** It is built around that:

- **It listens only on this computer by default** (`127.0.0.1`). `--listen 0.0.0.0` (or one of the computer's
  addresses) shares it on your network, and then it **requires a hub password** (HTTP Basic; any user name),
  from `PIXELBRAT_HUB_PASSWORD`, `"hub_password"` in the config, or `--hub-password` (visible to other users
  in `ps`: prefer the others). Without one it refuses to start unless you pass `--no-auth`.
- **Passwords never reach the browser.** The browser talks to the hub only, with no camera password, stream
  token or CORS; the hub rewrites `/api/stream`'s URL to its own `/cam/<key>/stream`. No page, API answer, log
  line or error message carries a camera or hub password (the page and `/hub/api/cameras` say only whether the
  hub has one).
- **Other web sites cannot drive it.** Like the camera, it refuses a POST or DELETE whose `Origin` is not the
  hub's own address, a POST that is not JSON (a plain cross-site form cannot send JSON; `/hub/upload` instead
  refuses the types a form can send), and any request a
  browser marks `Sec-Fetch-Site: cross-site`.
- **DNS rebinding is refused**: the `Host` header must be an IP address, `localhost`, a `.local` name, this
  computer's own name, or one you allow with `--allow-host` / `"allow_hosts"`.
- Its pages are sent with `X-Frame-Options: DENY`, a Content Security Policy that allows only its own scripts,
  `nosniff`, `no-store` and `no-referrer`.
- **Pulled files stay in their folder.** A path from a camera with `..`, `.`, a drive letter, a backslash or a
  control character is skipped, and nothing is written outside `FILES/<camera>/` (symbolic links included).
- **No encryption**: like the cameras, the hub speaks plain HTTP, so on a shared network its password crosses
  it in the clear. Keep it on your home network; to reach it from outside use a VPN (WireGuard, Tailscale), not
  port forwarding. See [Using it remotely](https://deftio.github.io/pixelbrat/api.html#remote).

## Raspberry Pi as a service

Any Pi with Raspberry Pi OS and Python 3.9 or newer (Bookworm has 3.11). Put the cameras in the config file or
let mDNS find them, then run the hub with systemd so it starts at boot:

```sh
git clone https://github.com/deftio/pixelbrat.git ~/pixelbrat
mkdir -p ~/.config/pixelbrat && nano ~/.config/pixelbrat/hub.json && chmod 600 ~/.config/pixelbrat/hub.json
python3 ~/pixelbrat/tools/hub/pixelbrat_hub.py list      # check it sees the cameras
```

`/etc/systemd/system/pixelbrat-hub.service` (change `pi` to your user):

```ini
[Unit]
Description=Pixelbrat hub
Wants=network-online.target
After=network-online.target

[Service]
User=pi
WorkingDirectory=/home/pi
# the hub password: here, or "hub_password" in ~/.config/pixelbrat/hub.json
Environment=PIXELBRAT_HUB_PASSWORD=choose-one
ExecStart=/usr/bin/python3 /home/pi/pixelbrat/tools/hub/pixelbrat_hub.py serve --listen 0.0.0.0 --files /home/pi/pixelbrat-files --pull-every 30
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/home/pi/pixelbrat-files

[Install]
WantedBy=multi-user.target
```

```sh
mkdir -p ~/pixelbrat-files
sudo systemctl daemon-reload && sudo systemctl enable --now pixelbrat-hub
journalctl -u pixelbrat-hub -f        # its log
```

Then open `http://raspberrypi.local:8090/` from any computer or phone at home. If the unit file holds the hub
password, `sudo chmod 600` it. Pulling to a USB disk: point `--files` and `ReadWritePaths` at its mount point.

## Bluetooth (optional)

For cameras that are not on WiFi yet, or out of its reach. Needs [bleak](https://github.com/hbldh/bleak)
(MIT, maintained since 2018), pinned to the version checked:

```sh
python3 -m pip install --user bleak==3.1.0
```

Without it, these commands say how to install it, and the rest of the hub does not need it. Bluetooth is on
when the camera has no WiFi saved or cannot reach it, for a while after `ble open` on a console, or after
holding BOOT for 3 seconds.

- `ble scan [--timeout S]`: Pixelbrat cameras advertising nearby, with their Bluetooth address and signal.
- `ble snap NAME|ADDRESS [OUT.jpg]`: a photo over the Bluetooth photo service, at the camera's photo
  resolution, put back together from its pieces (lost pieces asked for again) and checked against the camera's
  CRC-32. A camera with a web password needs `PIXELBRAT_PASSWORD`.
- `ble wifi NAME|ADDRESS SSID`: joins that network. Asks for the WiFi password (not shown, never logged) and
  follows the camera until it is connected, then prints its address. The camera accepts this only while its
  setup window is open.

## Limits

- Clock sync is as good as the round trip: on a home LAN, typically within 10 to 50 ms;
  over a weak WiFi link, worse (the `±` figure is the bound for each camera). Each camera's timelapse then follows its own crystal; `serve` re-syncs
  every 10 minutes by default.
- The hub does not transcode or record streams; it relays JPEG frames as the cameras send them.
- A camera listed twice under different addresses that do not resolve to the same IP shows twice.
