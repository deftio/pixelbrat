// Pixelbrat: build-time configuration. Board pins live in src/core/boards.cpp.
#pragma once

#define PB_NAME          "Pixelbrat"
#include "version.h"     // PB_VERSION, generated from VERSION by tools/version.py
#define PB_HOSTNAME      "pixelbrat"     // default device name: http://pixelbrat.local/

#ifndef PB_DEFAULT_BOARD
#define PB_DEFAULT_BOARD "xiao-esp32s3-sense"
#endif

// ---- Camera and frames ----
#define PB_FRAME_SLOTS         4          // shared JPEG buffers (PSRAM); a slow consumer holds at most one
#define PB_IDLE_FPS            2          // acquisition rate with nobody watching (keeps exposure settled)
#define PB_DEFAULT_FRAMESIZE   8          // VGA
#define PB_DEFAULT_FPS         15

// ---- Streaming ----
#define PB_STREAM_PORT         81
#define PB_MAX_STREAM_CLIENTS  4
#define PB_STREAM_SEND_TIMEOUT_MS 5000    // a viewer that cannot take a frame in this long is dropped

// ---- Consoles ----
#define PB_MAX_WS_SESSIONS     3          // web consoles (/ws), each its own xelp session
#define PB_HTTP_CLI_MAX_OUTPUT 16384

// ---- Storage paths ----
#define PB_DIR_PHOTOS    "/photos"
#define PB_DIR_VIDEOS    "/videos"
#define PB_DIR_TIMELAPSE "/timelapse"
#define PB_DIR_MOTION    "/motion"

// ---- WiFi and Bluetooth ----
#define PB_WIFI_CONNECT_TIMEOUT_MS (20UL * 1000UL)   // then the access point fallback starts (if enabled)
#define BLE_BOOT_WINDOW_MS   (5UL * 60UL * 1000UL)   // Bluetooth WiFi setup open after boot
#define BLE_MANUAL_WINDOW_MS (5UL * 60UL * 1000UL)   // after `ble open` or a long press on BOOT
#define BLE_NOTIFY_PER_TICK  8
#define BLE_PHOTO_PER_TICK   12          // photo packets per 10 ms at most, while the stack has free buffers
