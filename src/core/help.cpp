#include "help.h"

#include <ctype.h>
#include <string.h>
#include <strings.h>

namespace pb {

// Keep in step with kCommands in src/cli.cpp (tests/js/consistency.test.mjs checks it).
// Top-level commands first, in the order `help` lists them; sub-topics after their command.
const HelpEntry HELP[] = {
    {"help", "list commands, or explain one: help cam resolution", "help\nhelp <command>\nhelp <command> <subcommand>",
     "Every command explains itself: arguments, ranges, units, defaults and an example.", "help cam\nhelp cam resolution"},
    {"info", "device name, firmware, board, sensor and id", "info", "", ""},
    {"version", "firmware and library versions", "version", "", ""},
    {"status", "one-screen summary: camera, stream, storage, network", "status", "", ""},
    {"capabilities", "what this camera can do (as /api/capabilities)", "capabilities",
     "Lists the sensor, resolutions, formats, controls, storage, transports and features found at boot.\n"
     "Anything that cannot be determined reliably is shown as unknown.",
     ""},
    {"uptime", "time since boot", "uptime", "", ""},
    {"stats", "frame rate, throughput, dropped frames, memory, network", "stats",
     "Measured figures, not targets: actual FPS depends on resolution, quality, light, exposure,\n"
     "network throughput and recording.",
     ""},
    {"reboot", "restart the camera", "reboot", "Over Bluetooth and the web console this needs trust (see help auth).", ""},

    {"cam", "camera: info, resolution (video and photo), fps, quality, controls, capture",
     "cam info | status | resolutions | formats | controls\n"
     "cam resolution [video | photo] [list | <w> <h> | <name>]\n"
     "cam fps [list | <n> | 0]\n"
     "cam quality [1-100]\n"
     "cam <control> [value]\n"
     "cam capture [save]\n"
     "cam reset",
     "Changes apply at once and are saved (see config). Controls depend on the sensor: `cam controls`\n"
     "lists the ones this camera has, with ranges, defaults and current values.",
     "cam resolution video HD\ncam resolution photo UXGA\ncam quality 80\ncam exposure_auto off"},
    {"cam info", "sensor model, id, maximum resolution, formats", "cam info", "", ""},
    {"cam status", "video and photo resolutions, fps target and measured, quality, frame counters", "cam status", "", ""},
    {"cam resolution", "show or set the video and photo resolutions",
     "cam resolution\ncam resolution list\ncam resolution video <name | width height>\ncam resolution photo <name | width height>",
     "Two sizes. Video is the stream, recording and motion detection (default HD 1280x720). Photo is\n"
     "every still: GET /capture, cam capture, Bluetooth photos and timelapse (default UXGA 1600x1200,\n"
     "or the sensor's largest if it is smaller). The sensor makes one size at a time, so a photo at\n"
     "another size switches it for a moment (the stream shows a frame or two at that size); while\n"
     "recording, photos come at the video size. Without video or photo, a size sets the video.\n"
     "\"cam resolution list\" shows what the installed sensor supports. Names are the driver's: QVGA,\n"
     "VGA, SVGA, XGA, HD, SXGA, UXGA, FHD, QXGA, ...",
     "cam resolution video HD\ncam resolution photo UXGA\ncam resolution photo 2048 1536"},
    {"cam resolutions", "resolutions the installed sensor supports", "cam resolutions", "Same as cam resolution list.",
     ""},
    {"cam formats", "pixel formats delivered (JPEG)", "cam formats",
     "Pixelbrat streams and stores JPEG straight from the sensor; no re-encoding on the device.", ""},
    {"cam fps", "target frame rate (a cap; 0 = as fast as possible)", "cam fps\ncam fps list\ncam fps <1-60>\ncam fps 0",
     "The target is a cap applied when frames are taken from the sensor. What you get is measured and shown\n"
     "separately; it depends on resolution, quality, exposure (dark scenes are slower) and the network.",
     "cam fps 15"},
    {"cam quality", "JPEG quality, 1-100 (higher is better and larger)", "cam quality\ncam quality <1-100>",
     "Maps linearly onto the driver's 4-63 scale (lower is better there). Very high quality at large\n"
     "resolutions can overflow the frame buffer; the driver then drops frames.",
     "cam quality 80"},
    {"cam controls", "every control this sensor supports: range, default, current", "cam controls", "", ""},
    {"cam capture", "take a photo at the photo resolution: details, or save it to the SD card", "cam capture\ncam capture save",
     "Without `save` it prints the photo's size, sequence number and timestamp. Photos use the photo\n"
     "resolution (cam resolution photo). Download photos over WiFi with GET /capture.",
     ""},
    {"cam reset", "restore the default camera settings", "cam reset", "", ""},

    {"snap", "take a photo and save it to the SD card, by time or under a name",
     "snap\nsnap <name | path>\nsnap <name | path> inc",
     "snap alone saves /photos/<date>-<time>.jpg (UTC; before the clock is set, boot<n>-<seconds>),\n"
     "adding -2, -3 ... when two photos share a second. With a name the photo goes to that file:\n"
     "a bare name goes in /photos, a path (with /) where it says, and .jpg is added when there is no\n"
     "extension. A file of that name is replaced. With inc it is kept and the photo is saved as\n"
     "<name>-1.jpg, <name>-2.jpg ... (the first number free). Folders are made as needed. Photos use\n"
     "the photo resolution (cam resolution photo).",
     "snap\nsnap door\nsnap /garden/east.jpg\nsnap door inc"},

    {"stream", "the MJPEG stream on port 81: start, stop, status, stats", "stream start | stop | status | stats",
     "`stream stop` disconnects viewers and refuses new ones until `stream start`. Open the stream at\n"
     "http://<camera>:81/stream (GET /stream on port 80 redirects there).",
     ""},
    {"stream stats", "resolution, target and measured fps, frame size, throughput, drops, clients", "stream stats", "",
     ""},

    {"record", "video to the SD card (MJPEG AVI): start, stop, status", "record start [seconds] [fps]\nrecord stop\nrecord status\nrecord formats",
     "Records to /videos/<time>.avi while it runs, with or without a browser attached. Files roll over\n"
     "at 1 GB. Needs a mounted SD card; without one, record in the browser instead.",
     "record start\nrecord start 60 10"},
    {"timelapse", "photos at an interval to the SD card",
     "timelapse start <interval_ms> [count] [duration_s] [align | at=<epoch_ms>]\ntimelapse stop\ntimelapse status",
     "Saves /timelapse/<time>/frame_00001.jpg, ... Stops after count photos or duration seconds\n"
     "(0 = no limit). Runs without a browser. Needs a mounted SD card.\n"
     "align: the first photo at the next whole multiple of the interval on the clock, so cameras with\n"
     "synchronised clocks and the same interval shoot together. at=: the first photo at that time.\n"
     "Both need the clock set (time).",
     "timelapse start 5000\ntimelapse start 60000 0 86400\ntimelapse start 10000 0 0 align"},
    {"motion", "motion-triggered capture: enable, threshold, area, action", "motion enable | disable | status\n"
     "motion threshold <1-255>\nmotion area <0.1-100 %>\nmotion cooldown <seconds>\nmotion interval <ms>\n"
     "motion action event | photo | clip [seconds]\nmotion roi <x> <y> <w> <h>   (fractions 0-1)\nmotion roi off",
     "Compares each checked frame (at reduced size) with a slowly adapting background. Threshold is the\n"
     "luminance change per cell; area is the share of cells that must change. Actions: event (notify only),\n"
     "photo (save a JPEG), clip (record a short video). Photo and clip need an SD card.",
     "motion threshold 25\nmotion area 2\nmotion action photo\nmotion enable"},

    {"fs", "files on the SD card: info, ls, stat, rm, mkdir, mount, format", "fs info\nfs ls [dir]\nfs stat <path>\nfs rm <path>\nfs mkdir <dir>\nfs mount | unmount\nfs format yes",
     "Paths are absolute, like /videos/20261212-120000.avi. rm removes a file or an empty directory.", "fs ls /timelapse"},
    {"fs info", "card present, mounted, type, capacity, used, free", "fs info", "", ""},
    {"fs format", "erase the card and make it FAT32 (needs trust)", "fs format yes",
     "Erases everything on the card. The camera reads FAT32 (FAT16 on small cards) but not exFAT, the\n"
     "format cards over 32 GB come in: this makes any card usable. Recording and timelapse stop first; a\n"
     "large card takes up to a minute, and fs info shows when it is done. Over the web it needs trust\n"
     "(see help auth).", "fs format yes"},

    {"wifi", "WiFi: status, scan, connect (or try the saved one again), forget, access point", "wifi status\nwifi scan\nwifi connect <ssid> [password]\nwifi connect\nwifi forget\n"
     "wifi ap [on | off]\nwifi ap only\nwifi ap password <8-63 chars>\nwifi fallback on | off",
     "Quote names with spaces: wifi connect \"My Network\" \"my password\". The network and password are\n"
     "saved: the camera joins it at every start and tries again every 30 s while it is out of reach\n"
     "(every 2 minutes while its access point is on, and not at all while someone is on it: each try\n"
     "disturbs them). wifi connect on its own tries the saved network now. With fallback on (default)\n"
     "the camera also serves its own network, the access point, when none is saved or the saved one\n"
     "cannot be reached for 20 s; it closes it once it is back on its WiFi with nobody connected.\n"
     "The access point's password is made up at first start; wifi status on USB shows it, and\n"
     "wifi ap password sets a new one, which applies at once (anyone on it joins again).\n"
     "wifi ap on keeps the access point on beside your WiFi; wifi ap only uses the access point alone\n"
     "and keeps the saved network without trying it (across restarts too), and wifi connect goes\n"
     "back to the saved network; wifi ap off returns to automatic. Nothing is erased either way.\n"
     "Changing WiFi needs trust (see help auth).",
     "wifi connect \"My Network\" \"secret\"\nwifi ap only\nwifi connect"},
    {"ble", "Bluetooth: status, the WiFi setup window, always on", "ble status\nble open | close\nble always on | off",
     "Bluetooth carries WiFi setup, photos and a console, under the device name (see name).\n"
     "It slows WiFi while it is on (the radio has to share), so by default it starts only when needed:\n"
     "no WiFi saved, WiFi out of reach for 20 seconds, `ble open` or a long press on BOOT. It turns\n"
     "itself off again once WiFi has been up for 2 minutes with nothing connected over Bluetooth; asking\n"
     "for it after that restarts the camera with it on. `ble always on` keeps it on from boot, for photos\n"
     "and the console over Bluetooth at any time.\n"
     "WiFi credentials are accepted over Bluetooth only while the setup window is open: no WiFi saved,\n"
     "WiFi down, 5 minutes after boot, or 5 minutes after `ble open` / a long press on BOOT.",
     ""},
    {"name", "device name: mDNS (<name>.local), Bluetooth and access point", "name\nname <name>",
     "Letters, digits and '-', up to 24 characters. Applies after a reboot.", "name pixelbrat-garage"},
    {"config", "settings: show, save, reset", "config show\nconfig save\nconfig reset\nconfig reset all",
     "Settings are saved automatically a moment after they change; `config save` writes them now.\n"
     "`config reset` restores camera and feature defaults; `config reset all` also forgets WiFi and the password.",
     ""},
    {"time", "device clock: show, set, NTP", "time\ntime set <epoch seconds>\ntime ntp on | off",
     "File names use the clock (UTC) when it is set. The web app sets it from your browser when it connects;\n"
     "NTP is off by default (no outside services unless you ask).\n"
     "Cameras that should shoot together (timelapse align) need their clocks set from one source:\n"
     "the hub, NTP, or POST /api/time.",
     ""},
    {"peers", "other Pixelbrat cameras on this WiFi (mDNS)", "peers",
     "Lists the cameras found by mDNS (_pixelbrat._tcp), not this one. Looks again when the last look\n"
     "is older than 30 s; the answer then comes on the next call. Empty when not on a WiFi network.",
     ""},
    {"post", "send a new photo, or a file from the SD card, to a web address (HTTP POST)",
     "post\npost <http://address> [path]",
     "Sends one HTTP POST whose body is the photo or file, with headers saying where it came from\n"
     "(X-Pixelbrat-Camera, X-Pixelbrat-Id, X-File-Name, X-File-Path, X-Epoch-Ms; see the API guide).\n"
     "Without a path it takes a new photo at the photo resolution. Plain http:// only; a user name and\n"
     "password in the address (http://user:pass@host/...) go as HTTP Basic auth. The hub takes uploads\n"
     "at /hub/upload. It runs in the background, one at a time: the result goes to the log, and post\n"
     "alone shows the last one. Over Bluetooth and the web console this needs trust (see help auth).",
     "post http://192.168.1.20:8090/hub/upload\npost http://pixelbrat:secret@hub.local:8090/hub/upload /videos/clip.avi"},
    {"auth", "web password: status, set, off", "auth status\nauth set <password>\nauth off",
     "With a password set, the web app, the API and the stream ask for it (HTTP Basic, user name ignored).\n"
     "Commands that change WiFi, the name, the password or the board, or reboot, need trust: the USB console,\n"
     "the Bluetooth console while the setup window is open, or the web console with a password set (or\n"
     "through the camera's own access point).",
     "auth set correct-horse"},
    {"board", "board profile: pins, SD wiring, LED", "board\nboard list\nboard <name>",
     "Every build knows every board; choosing another one saves it and reboots.", "board list"},
};
const size_t HELP_COUNT = sizeof(HELP) / sizeof(HELP[0]);

// Compare topic strings ignoring case and runs of spaces.
static bool topicEq(const char* a, const char* b) {
  while (*a == ' ') a++;
  while (*b == ' ') b++;
  while (*a && *b) {
    if (*a == ' ' || *b == ' ') {
      if (*a != ' ' || *b != ' ') return false;
      while (*a == ' ') a++;
      while (*b == ' ') b++;
      continue;
    }
    if (tolower((unsigned char)*a) != tolower((unsigned char)*b)) return false;
    a++;
    b++;
  }
  while (*a == ' ') a++;
  while (*b == ' ') b++;
  return *a == '\0' && *b == '\0';
}

const HelpEntry* helpFind(const char* topic) {
  if (!topic) return nullptr;
  for (size_t i = 0; i < HELP_COUNT; i++)
    if (topicEq(HELP[i].topic, topic)) return &HELP[i];
  return nullptr;
}

const char* helpSummary(const char* command) {
  const HelpEntry* e = helpFind(command);
  return e ? e->summary : "";
}

bool helpIsCommand(const HelpEntry& e) { return strchr(e.topic, ' ') == nullptr; }

}  // namespace pb
