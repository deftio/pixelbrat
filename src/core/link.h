// Pixelbrat core: plain-language WiFi failures, and photos over Bluetooth.
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace pb {

// Why the camera could not join (or left) its WiFi, from the ESP-IDF disconnect
// reason code, in words a person can act on. Never null.
const char* wifiReasonText(int reason);

// Why the chip last restarted (esp_reset_reason_t, IDF 4.4 numbering), in words.
const char* resetReasonText(int reason);

// How long something has been true, for "out of reach for 20 s" rules. Feed it the state and the
// time; it reads the elapsed milliseconds across millis() wrap-around, and 0 while the state is false.
// Bluetooth may switch itself off (to give WiFi its full speed back) when it is not kept on,
// WiFi is up, nothing is connected over Bluetooth, the setup window is closed and no photo is
// being sent. bleLoop() waits until this has held for BLE_IDLE_OFF_MS.
inline bool bleIdle(bool always, bool wifiUp, bool connected, bool setupOpen, bool sending) {
  return !always && wifiUp && !connected && !setupOpen && !sending;
}

class Since {
 public:
  uint32_t update(bool state, uint32_t nowMs) {
    if (!state) { on_ = false; return 0; }
    if (!on_) { on_ = true; since_ = nowMs; }
    return nowMs - since_;
  }

 private:
  bool on_ = false;
  uint32_t since_ = 0;
};

// Strings compared in time that depends only on their lengths (passwords).
bool constEq(const char* a, const char* b);

// CRC-32 (IEEE 802.3, the zlib one). Pass the previous result to continue.
uint32_t crc32(const uint8_t* data, size_t len, uint32_t crc = 0);

// ---- Photos over Bluetooth ----
//
// The client writes a command to the control characteristic; the camera answers on
// the info characteristic (JSON) and sends the JPEG as data notifications. Each data
// notification is a 4-byte little-endian offset followed by up to (MTU - 7) bytes of
// the photo, so a client can place every piece and ask again for any it missed.
//
//   snap                 take a fresh photo and send it all
//   resend <off> <len>   send that byte range of the current photo again
//   cancel               stop sending
//   auth <password>      needed first when the camera has a web password
enum PhotoCmdKind { PHOTO_BAD = 0, PHOTO_SNAP, PHOTO_RESEND, PHOTO_CANCEL, PHOTO_AUTH };

struct PhotoCmd {
  PhotoCmdKind kind = PHOTO_BAD;
  uint32_t offset = 0, length = 0;
  const char* arg = nullptr;   // auth: points into the parsed text
};

PhotoCmd parsePhotoCmd(const char* text);

static const size_t kPhotoHeader = 4;

// Writes one data packet (offset + bytes) for `photo` starting at `offset`, at most
// `cap` bytes in all. Returns its length, 0 when offset is past the end.
size_t photoPacket(uint8_t* out, size_t cap, const uint8_t* photo, size_t photoLen, uint32_t offset);

}  // namespace pb
