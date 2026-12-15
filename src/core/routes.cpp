#include "routes.h"

namespace pb {

const Route ROUTES[] = {
    {"GET", "/", "the web app (bitwrench), served from flash", ""},
    {"GET", "/api", "API discovery: every endpoint, method and parameters", ""},
    {"GET", "/api/info", "device information: name, firmware, board, sensor, id", ""},
    {"GET", "/api/capabilities", "hardware and firmware capabilities, discovered at boot", ""},
    {"GET", "/api/status", "current operating state", ""},
    {"GET", "/api/stats", "runtime and performance statistics (measured)", ""},
    {"GET", "/api/camera", "camera settings and every supported control with range, default and value", ""},
    {"POST", "/api/camera", "update camera settings",
     "JSON: {\"resolution\": \"HD\" | [1280, 720] (video), \"still_resolution\": \"UXGA\" (photos), \"fps\": 15, \"quality\": 80, \"<control>\": <value>, ...}"},
    {"GET", "/api/resolutions", "resolutions the sensor supports, the video one (current) and the photo one (still)", ""},
    {"GET", "/api/framerates", "frame rate: target, measured, limits", ""},
    {"GET", "/api/stream", "stream URL (carries an access token when a password is set)", ""},
    {"GET", "/stream", "live MJPEG stream (redirects to port 81)", "query: fps=<max per second>"},
    {"GET", "/capture", "a photo at the photo resolution (headers carry size, sequence number and timestamp)",
     "query: save=1 also stores it on the SD card; still=0 returns the latest video frame instead (fast; fresh=1 waits for a new one)"},
    {"GET", "/api/storage", "storage: present, mounted, capacity, used, free", ""},
    {"GET", "/api/files", "directory listing", "query: path=/videos (default /), offset=0, limit=500 (at most 1000)"},
    {"GET", "/files/{path}", "download a file", "query: download=1 adds Content-Disposition: attachment"},
    {"DELETE", "/files/{path}", "delete a file or an empty directory", ""},
    {"GET", "/api/record", "recording status", ""},
    {"POST", "/api/record", "start or stop recording to the SD card",
     "JSON: {\"action\": \"start\" | \"stop\", \"seconds\": 0, \"fps\": 0}"},
    {"GET", "/api/timelapse", "timelapse status", ""},
    {"POST", "/api/timelapse", "configure, start or stop a timelapse",
     "JSON: {\"action\": \"start\" | \"stop\", \"interval_ms\": 5000, \"count\": 0, \"duration_s\": 0, \"align\": false, \"at_ms\": 0} (align, at_ms: start in step with other cameras; need the clock set)"},
    {"GET", "/api/motion", "motion detection settings and state", ""},
    {"POST", "/api/motion", "configure motion detection",
     "JSON: {\"enabled\": true, \"threshold\": 25, \"area\": 2.0, \"cooldown_s\": 10, \"interval_ms\": 250, "
     "\"action\": \"event\" | \"photo\" | \"clip\", \"clip_s\": 10, \"roi\": [x, y, w, h] | null}"},
    {"GET", "/api/wifi", "WiFi status (the saved network, the access point) and the last scan", "query: scan=1 starts a new scan"},
    {"POST", "/api/wifi", "join a network or change the access point (needs trust)",
     "JSON: {\"ssid\": \"...\", \"password\": \"...\"} | {\"retry\": true} (the saved network, now) | {\"ap\": true | false} | {\"ap_only\": true} (its own network only, the saved one kept; false or retry joins it again) | {\"ap_password\": \"8-63 chars\"} (applies at once) | {\"forget\": true}"},
    {"GET", "/api/config", "device configuration (never secrets)", ""},
    {"POST", "/api/config", "update configuration",
     "JSON: {\"name\": \"...\", \"ap_fallback\": true, \"cors\": false, \"ntp\": false, \"save\": true}"},
    {"GET", "/api/time", "the device clock: set, epoch_ms (null when not set), uptime_ms, ntp", ""},
    {"POST", "/api/time", "set the device clock", "JSON: {\"epoch_ms\": 1765540800000}"},
    {"GET", "/api/peers", "other Pixelbrat cameras on this WiFi, found by mDNS (the last result; looks again after 30 s)", ""},
    {"GET", "/api/help", "console command discovery (the same text as `help`)", "query: topic=cam resolution"},
    {"POST", "/api/cli", "run one console command and return its output", "JSON: {\"cmd\": \"cam status\"}"},
    {"GET", "/api/events", "Server-Sent Events: status, motion, record, timelapse, storage, log", ""},
    {"GET", "/ws", "WebSocket console: one xelp session per connection (text lines)", ""},
};
const size_t ROUTE_COUNT = sizeof(ROUTES) / sizeof(ROUTES[0]);

}  // namespace pb
