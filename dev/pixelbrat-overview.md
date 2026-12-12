# **Pixelbrat — Mini Spec**

**A little camera with big ideas.**

Pixelbrat is an open-source, headless ESP32-S3 remote camera with live streaming, remote capture, timelapse, optional local storage and browser-side image processing.

A sibling project to [firebrat](https://github.com/deftio/firebrat?utm_source=chatgpt.com), it demonstrates bitwrench and xelp through a useful, reproducible embedded application built from commodity hardware.

Repository: `github.com/deftio/pixelbrat`

## **1. The Brat family**

Three complementary projects demonstrating increasingly sophisticated imaging applications using inexpensive hardware and common software libraries.

| Capability           | Firebrat                           | Pixelbrat                | Metrobrat (working name)              |
| -------------------- | ---------------------------------- | ------------------------ | ------------------------------------- |
| Purpose              | Thermal imaging                    | Remote camera            | Optical metrology and computer vision |
| Hardware             | ESP32 + thermal sensor             | ESP32-S3 CAM             | One or more cameras                   |
| Local display        | Yes                                | No                       | Not required                          |
| Live streaming       | Thermal frames                     | JPEG/MJPEG               | Multiple image streams                |
| Still capture        | Thermal images                     | Photographs              | Images and measurement data           |
| Video recording      | Potential extension                | Yes, with storage        | Video and analytical data             |
| Timelapse            | Potential extension                | Yes                      | Optional                              |
| Local storage        | Board-dependent                    | Optional SD card         | Board or host storage                 |
| Image processing     | Thermal interpolation and palettes | Filters and enhancements | Computer vision algorithms            |
| Motion detection     | Potential extension                | Optional trigger         | Core capability                       |
| Object detection     | —                                  | —                        | Yes                                   |
| Object counting      | —                                  | —                        | Yes                                   |
| Object tracking      | —                                  | —                        | Yes                                   |
| Speed estimation     | —                                  | —                        | Yes, with calibration                 |
| Distance measurement | —                                  | —                        | Yes, with calibration                 |
| Multi-camera support | —                                  | Independent devices      | Coordinated cameras                   |
| Browser UI           | bitwrench                          | bitwrench                | bitwrench                             |
| CLI                  | xelp                               | xelp                     | xelp                                  |
| Serial control       | Yes                                | Yes                      | Yes, where applicable                 |
| BLE control          | Yes                                | Yes                      | Yes, where applicable                 |
| Wi-Fi control        | Yes                                | Yes                      | Yes                                   |
| Cloud dependency     | None                               | None                     | None required                         |

**Firebrat** sees heat.\
**Pixelbrat** captures the world.\
**Metrobrat** measures it.

Metrobrat is a provisional name derived from *metrology*. It is intentionally a separate project and could consume Pixelbrat camera streams without requiring specialized camera firmware.

## **2. Design philosophy**

- Commodity hardware, preferably boards already lying around the bench.
- Self-contained, headless operation.
- Device-hosted browser interface.
- No cloud, accounts, dedicated applications or external services.
- Leverage browser computation rather than burdening the ESP32 unnecessarily.
- Consistent device functionality across all control transports.
- Discoverable, well-documented APIs and CLI commands.
- Graceful degradation based on available hardware.
- Minimal dependencies.
- Easy to build, understand, modify and extend.

A Sunday afternoon project, not a product development program.

## **3. Hardware**

| Component                | Description                                          |
| ------------------------ | ---------------------------------------------------- |
| Processor                | ESP32-S3, preferably with PSRAM                      |
| Camera                   | Board-supported camera sensor, e.g. OV2640 or OV5640 |
| Storage                  | Optional microSD card                                |
| Persistent configuration | Internal flash/NVS                                   |
| Wireless connectivity    | Wi-Fi and BLE                                        |
| Wired connectivity       | USB serial or UART                                   |
| Display                  | None                                                 |
| Power                    | USB or external battery                              |
| Status indicator         | Onboard LED, where available                         |
| Controls                 | Optional onboard button                              |
| Board support            | Configurable pin definitions and hardware profiles   |

The firmware should discover and report available capabilities wherever possible.

For example, a board without an SD card should still provide live streaming, browser-side capture, image processing and remote control.

## **4. System architecture**

All control interfaces share the same underlying device functions. Avoid maintaining separate implementations of camera control for HTTP, BLE and serial.

High-bandwidth image and video transfers primarily use Wi-Fi. BLE and serial provide provisioning, configuration, diagnostics and CLI access.

## **5. Core functionality**

| Feature             | Description                                                                          |
| ------------------- | ------------------------------------------------------------------------------------ |
| Live view           | Continuous JPEG/MJPEG streaming                                                      |
| Still capture       | Capture, download or store photographs                                               |
| Video recording     | Record to SD card when available                                                     |
| Timelapse           | Configurable interval, duration or frame count                                       |
| File browser        | Remotely list, inspect, download and delete files                                    |
| BLE pairing         | Device discovery, pairing and configuration                                          |
| Wi-Fi provisioning  | Configure network credentials via BLE or serial                                      |
| Wi-Fi modes         | Station and standalone access point                                                  |
| Camera controls     | Resolution, frame rate, quality, exposure, gain, brightness, contrast and saturation |
| Device discovery    | mDNS with configurable device name                                                   |
| Persistent settings | Restore configuration after reboot                                                   |
| Image enhancements  | Browser-side filters and adjustments                                                 |
| Remote CLI          | Independent xelp sessions over serial, BLE and Wi-Fi                                 |
| Diagnostics         | FPS, memory, uptime, RSSI, storage and frame statistics                              |
| Motion trigger      | Optional autonomous motion-triggered capture                                         |

Recording and timelapse should continue without requiring an active browser connection.

## **6. Capabilities and discoverability**

A key design principle is that **the device should tell the user what it can do**, rather than requiring the user to know its hardware configuration or consult the source code.

Both the API and CLI should expose:

| Category        | Discoverable information                                                 |
| --------------- | ------------------------------------------------------------------------ |
| Device          | Name, firmware version, board type, unique identifier                    |
| Camera          | Sensor model, supported resolutions and pixel formats                    |
| Resolution      | Available options and currently selected resolution                      |
| Frame rate      | Supported targets where known, configured target and actual measured FPS |
| Image quality   | Supported JPEG quality range and current setting                         |
| Camera controls | Supported parameters, ranges, defaults and current values                |
| Storage         | Presence, mounted state, total capacity, used and available space        |
| Files           | Directory listings, filenames, sizes and timestamps                      |
| Recording       | Supported modes, active recordings and elapsed time                      |
| Timelapse       | Interval, capture count, duration and status                             |
| Connectivity    | Available transports, IP address, RSSI and connection state              |
| Memory          | Available heap, PSRAM and frame-buffer statistics                        |
| Commands        | Available commands, descriptions, arguments and examples                 |
| APIs            | Available endpoints, methods and parameters                              |

Do not hardcode camera capabilities that may differ between boards or sensors.

Where a capability cannot be determined reliably, report it as unknown rather than inventing a value. In particular, achievable frame rate depends on resolution, compression, lighting, exposure, network throughput and recording activity.

## **7. xelp CLI**

Pixelbrat provides a full multi-instance xelp CLI over all three primary transports:

- USB serial / UART.
- Bluetooth LE.
- Wi-Fi, using a suitable interactive network transport.

Each connection has its own CLI session while operating on shared device state.

### **Example commands**

Illustrative command syntax, subject to existing xelp conventions.

```
help
help cam
help cam resolution
help record
help fs

info
version
status
capabilities
uptime
reboot

cam info
cam status
cam resolutions
cam resolution 640 480
cam formats
cam fps list
cam fps 15
cam quality
cam quality 80
cam controls
cam exposure auto
cam brightness 0
cam capture

stream start
stream stop
stream status
stream stats

record start
record stop
record status
record formats

timelapse start 5000
timelapse stop
timelapse status

motion enable
motion disable
motion threshold 25
motion status

fs info
fs ls
fs ls /captures
fs stat <filename>
fs rm <filename>
fs mkdir <directory>

wifi scan
wifi connect <ssid> <password>
wifi status
wifi ap

ble status
ble name pixelbrat

config show
config save
config reset

stats
```

### **Help and command discovery**

Every command should provide meaningful help, including applicable arguments, ranges, units, defaults and examples.

For instance:

```
> help cam resolution

Set or query camera capture resolution.

Usage:
  cam resolution
  cam resolution list
  cam resolution <width> <height>

Use "cam resolution list" to display resolutions
supported by the installed camera.
```

```
> cam resolution list

Supported resolutions:
  160x120    QQVGA
  320x240    QVGA
  640x480    VGA       [current]
  800x600    SVGA
  1280x720   HD
  1600x1200  UXGA
```

```
> stream stats

Resolution:       640x480
Target FPS:       15
Actual FPS:       12.8
Average frame:    28.4 KB
Throughput:       363.5 KB/s
Dropped frames:   3
Active clients:   1
```

```
> fs info

Device:           microSD
Status:           mounted
Filesystem:       FAT32
Capacity:         32.0 GB
Used:             2.4 GB
Available:        29.6 GB
```

These are illustrative outputs, not measured performance or guaranteed hardware capabilities.

Commands should return useful errors when hardware or functionality is unavailable, such as `SD card not mounted`.

## **8. HTTP API**

Provide a small, consistent and scriptable HTTP interface alongside the CLI.

| Method | Endpoint            | Purpose                                |
| ------ | ------------------- | -------------------------------------- |
| GET    | `/`                 | bitwrench web application              |
| GET    | `/api`              | API discovery and documentation        |
| GET    | `/api/info`         | Device information                     |
| GET    | `/api/capabilities` | Hardware and firmware capabilities     |
| GET    | `/api/status`       | Current operating state                |
| GET    | `/api/stats`        | Runtime and performance statistics     |
| GET    | `/api/camera`       | Camera settings and supported controls |
| POST   | `/api/camera`       | Update camera settings                 |
| GET    | `/api/resolutions`  | Supported resolutions                  |
| GET    | `/api/framerates`   | Available frame rate information       |
| GET    | `/stream`           | Live MJPEG stream                      |
| GET    | `/capture`          | Current JPEG frame                     |
| GET    | `/api/storage`      | Storage availability and capacity      |
| GET    | `/api/files`        | Directory and file listing             |
| GET    | `/files/{path}`     | File download                          |
| DELETE | `/files/{path}`     | Delete file                            |
| GET    | `/api/record`       | Recording status                       |
| POST   | `/api/record`       | Start or stop recording                |
| GET    | `/api/timelapse`    | Timelapse status                       |
| POST   | `/api/timelapse`    | Configure or control timelapse         |
| GET    | `/api/config`       | Device configuration                   |
| POST   | `/api/config`       | Update configuration                   |
| GET    | `/api/help`         | CLI command discovery                  |
| POST   | `/api/cli`          | Execute xelp command                   |

An optional WebSocket endpoint can provide interactive CLI sessions, asynchronous notifications and potentially binary frame delivery.

### **Example capabilities response**

```
{
  "device": "pixelbrat",
  "firmware": "0.1.0",
  "camera": {
    "sensor": "OV2640",
    "resolutions": [
      [160, 120],
      [320, 240],
      [640, 480],
      [800, 600],
      [1600, 1200]
    ],
    "formats": ["jpeg"],
    "fps_target_supported": true
  },
  "storage": {
    "supported": true,
    "present": true,
    "mounted": true,
    "total_bytes": 32000000000,
    "free_bytes": 29600000000
  },
  "transports": {
    "serial": true,
    "ble": true,
    "wifi": true
  },
  "features": {
    "streaming": true,
    "capture": true,
    "recording": true,
    "timelapse": true,
    "motion_trigger": false
  }
}
```

The bitwrench UI should consume capability information to populate controls dynamically. This also makes it easier for third-party scripts and Metrobrat to discover and configure cameras.

Where practical, CLI help and API capability descriptions should derive from shared definitions.

## **9. Browser UI**

The complete application is served from Pixelbrat using bitwrench. No external CDN dependencies for core functionality.

# **pixelbrat**

Connected

640 × 48012.8 FPSSD: 29.6 GB free

Capture

Record

Timelapse

Files

**Camera**

OV2640

Resolution

640 × 480&#x20;

Target frame rate

15 FPS&#x20;

JPEG quality

80%

**Storage**

2.4 / 32 GB

Filters

CLI

Settings

Illustrative bitwrench UI concept with simulated camera and device information.

Primary views:

| View        | Functionality                                               |
| ----------- | ----------------------------------------------------------- |
| Live        | Camera feed, resolution, FPS and quick capture              |
| Capture     | Still photography and download                              |
| Record      | Start/stop video recording and display recording statistics |
| Timelapse   | Configure and monitor capture sequences                     |
| Files       | Browse thumbnails, files, directories and storage usage     |
| Filters     | Live browser-side image processing                          |
| Settings    | Camera, connectivity, naming and persistent configuration   |
| Terminal    | Interactive xelp CLI with help                              |
| Diagnostics | Device information and performance statistics               |

## **10. Browser-side image processing**

Start with lightweight, dependency-free JavaScript implementations using Canvas. More computationally intensive implementations can optionally use Web Workers, WASM or GPU acceleration.

| Category           | Algorithms                                               |
| ------------------ | -------------------------------------------------------- |
| Basic enhancements | Brightness, contrast, gamma, saturation                  |
| Color              | Grayscale, sepia, negative, RGB channel isolation        |
| Edge detection     | Sobel, Prewitt, Roberts, Laplacian                       |
| Convolution        | Gaussian blur, sharpen, emboss, box blur                 |
| Artistic           | Posterization, pixelation, thresholding, ASCII rendering |
| Geometry           | Rotation, flip, crop, digital zoom                       |
| Temporal           | Frame averaging, noise reduction, frame differencing     |
| Histogram          | RGB/luminance histograms, contrast stretching            |
| Experimental       | User-editable convolution kernels                        |
| Fun effects        | Image overlays, distortion and simple decorative filters |

An editable convolution kernel would make a particularly good educational demonstration.

**Live convolution kernel — UI demonstration**

Sobel X

Divisor

Kernel sum: 0

&#x20;Copy kernel

Interactive kernel editor concept. Positive and negative coefficients are visualized separately.

Processing should not modify the original stream. Allow the user to save either original or processed images.

## **11. Storage and recording**

The SD card is optional and should not be required for normal camera operation.

| Operation                  | Without SD                                | With SD  |
| -------------------------- | ----------------------------------------- | -------- |
| Live streaming             | Yes                                       | Yes      |
| Still image download       | Yes                                       | Yes      |
| Browser-side image capture | Yes                                       | Yes      |
| Browser-side recording     | Possible                                  | Possible |
| Autonomous image capture   | No persistent image storage by default    | Yes      |
| Autonomous video recording | No                                        | Yes      |
| Autonomous timelapse       | No persistent sequence storage by default | Yes      |
| Remote file management     | Limited to exposed internal storage       | Yes      |
| Motion-triggered recording | Limited                                   | Yes      |

Suggested storage formats:

- JPEG for individual photographs.
- Timestamped JPEG sequences for timelapse.
- MJPEG/AVI or another simple container for device-side video recording.
- Optional browser-generated video exports.

Storage should report capacity, available space, mounted state and recording errors. Handle missing cards, full cards, interrupted writes and unexpected card removal gracefully.

No need to implement a software H.264 encoder on the ESP32.

## **12. Motion-triggered capture**

An optional enhancement using lightweight motion detection on the device.

Possible implementation:

- Periodically acquire or derive a low-resolution luminance frame.
- Compare against a previous frame or background reference.
- Calculate changed-pixel count and magnitude.
- Apply configurable threshold and minimum trigger interval.
- Capture a photograph or initiate recording.

Parameters could include sensitivity, cooldown, capture duration and region of interest.

This is deliberately simple motion detection, not object classification or tracking. Those belong in Metrobrat.

## **13. Implementation considerations**

- Stream JPEG directly from the camera driver where practical.
- Use PSRAM for frame buffers where available.
- Minimize copying of image data.
- Bound buffering and handle slow clients gracefully.
- Timestamp frames as close to acquisition as practical.
- Maintain frame sequence numbers for downstream analysis.
- Expose actual measured frame rate separately from requested frame rate.
- Avoid unnecessary coupling between acquisition, streaming and storage.
- Provide independent xelp sessions sharing common device functionality.
- Keep CLI help synchronized with supported features.
- Protect shared hardware state against concurrent commands.
- Provide basic network access protection and safe file-path handling.
- Avoid exposing stored credentials through logs or diagnostics.
- Reuse relevant patterns from Firebrat rather than inventing new infrastructure.

Frame timestamps and sequence numbers are particularly useful because Metrobrat can later consume these streams for motion analysis without modifying Pixelbrat firmware.

## **14. Metrobrat — future sibling project**

Metrobrat is a separate experimental computer vision and optical metrology playground.

Its potential experiments include:

| Category      | Experiments                                                            |
| ------------- | ---------------------------------------------------------------------- |
| Detection     | Color blobs, contours, connected components, ML object detection       |
| Tracking      | Centroids, persistent object IDs, trajectories                         |
| Counting      | Line crossing, directional counting, region occupancy                  |
| Motion        | Optical flow, motion vectors, heatmaps                                 |
| Measurement   | Calibrated dimensions, distances and angles                            |
| Velocity      | Object speed and acceleration                                          |
| Calibration   | Lens distortion, reference markers, homography                         |
| Multi-camera  | Discovery, coordination, synchronization and calibration               |
| 3D geometry   | Stereo disparity, triangulation, depth estimation                      |
| Visualization | Bounding boxes, vectors, trajectories, charts and measurement overlays |
| Fun           | Face landmarks, funny ears, mustaches and other tracked overlays       |
| Data export   | CSV, JSON, images and measurement histories                            |

Example applications might include counting marbles, measuring toy car speeds, tracking moving objects on a workbench or measuring mechanical motion.

Pixelbrat provides the eyes. Metrobrat provides the interpretation.

Physical measurements will require appropriate spatial and temporal calibration, especially when combining multiple cameras.

## **15. bitwrench and xelp showcase**

These projects are intended to be real embedded applications that naturally exercise the libraries.

| Library capability            | Firebrat | Pixelbrat           | Metrobrat              |
| ----------------------------- | -------- | ------------------- | ---------------------- |
| Device-hosted UI              | ✓        | ✓                   | Where applicable       |
| Dynamic UI composition        | ✓        | ✓                   | ✓                      |
| Canvas integration            | ✓        | ✓                   | ✓                      |
| Live data visualization       | ✓        | ✓                   | ✓                      |
| Responsive layout             | ✓        | ✓                   | ✓                      |
| Interactive hardware controls | ✓        | ✓                   | ✓                      |
| File management               | —        | ✓                   | ✓                      |
| Browser-side computation      | ✓        | ✓                   | ✓                      |
| Analytical overlays           | Thermal  | Image               | Vision and measurement |
| Multi-device UI               | —        | Independent cameras | ✓                      |
| xelp multi-instance CLI       | ✓        | ✓                   | ✓                      |
| Serial/BLE/Wi-Fi CLI          | ✓        | ✓                   | Where applicable       |
| Help and capability discovery | ✓        | ✓                   | ✓                      |
| Remote diagnostics            | ✓        | ✓                   | ✓                      |

The applications should also provide reusable examples of embedded HTTP servers, streaming, asynchronous events, device configuration, storage management and browser-side computation.

They are practical library demonstrations, not artificial component galleries.

## **16. Success criteria**

Take an ESP32-S3 camera board from the parts drawer, flash Pixelbrat and:

- Connect and configure it through BLE or serial.
- Open its web interface from a phone or laptop.
- View live video and inspect available camera resolutions and frame rates.
- Capture photographs and apply image filters.
- Record video and configure autonomous timelapse when an SD card is present.
- Browse and retrieve stored files remotely.
- Discover device capabilities through the API.
- Control and diagnose the entire device through xelp over serial, BLE and Wi-Fi.
- Get meaningful help without reading the firmware source.

No custom hardware. No external infrastructure. No unnecessary complexity.

The specific HTTP endpoints, CLI syntax, recording container and board support above are proposed implementation choices rather than fixed requirements. The intent is to keep Pixelbrat small, useful, discoverable and enjoyable to build — while rounding out bitwrench's embedded examples and exercising xelp against real hardware.