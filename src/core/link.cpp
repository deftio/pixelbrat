#include "link.h"

#include <ctype.h>
#include <stdlib.h>
#include <string.h>

namespace pb {

const char* resetReasonText(int reason) {
  switch (reason) {
    case 1: return "power on";
    case 2: return "reset pin";
    case 3: return "restart (reboot, update or settings)";
    case 4: return "crash (panic)";
    case 5: return "crash (interrupt watchdog)";
    case 6: return "crash (task watchdog)";
    case 7: return "crash (watchdog)";
    case 8: return "wake from deep sleep";
    case 9: return "power dip (brownout): check the supply and cable";
    case 10: return "SDIO reset";
    case 0: return "unknown (a reset over USB, as when flashing, reads this way)";
    default: return "unknown";
  }
}

const char* wifiReasonText(int reason) {
  switch (reason) {
    case 0: return "";
    case 201: return "network not found: out of range, or 5 GHz only (the camera needs 2.4 GHz)";
    case 202: return "the network did not accept the password";
    case 15: case 204: return "the password was not accepted, or the signal is too weak to finish joining";
    case 2: case 4: case 200: return "no answer from the network (weak signal: check the antenna)";
    case 203: return "the network refused the camera";
    case 3: case 8: return "the network disconnected the camera";
    case 205: return "connection failed";
    default: return "could not connect";
  }
}

bool constEq(const char* a, const char* b) {
  size_t la = strlen(a), lb = strlen(b);
  uint8_t d = la != lb;
  for (size_t i = 0; i < la; i++) d |= (uint8_t)(a[i] ^ b[i % (lb ? lb : 1)]);
  return d == 0;
}

uint32_t crc32(const uint8_t* data, size_t len, uint32_t crc) {
  crc = ~crc;
  for (size_t i = 0; i < len; i++) {
    crc ^= data[i];
    for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1)));
  }
  return ~crc;
}

static const char* word(const char* s, const char* w) {   // s starts with word w, then space or end
  size_t n = strlen(w);
  if (strncmp(s, w, n) != 0) return nullptr;
  if (s[n] && s[n] != ' ') return nullptr;
  s += n;
  while (*s == ' ') s++;
  return s;
}

static bool number(const char*& s, uint32_t& v) {
  if (!isdigit((unsigned char)*s)) return false;
  char* end;
  unsigned long x = strtoul(s, &end, 10);
  if (x > 0xFFFFFFFFul) return false;
  v = (uint32_t)x;
  s = end;
  while (*s == ' ') s++;
  return true;
}

PhotoCmd parsePhotoCmd(const char* text) {
  PhotoCmd c;
  if (!text) return c;
  while (*text == ' ') text++;
  const char* rest;
  if ((rest = word(text, "snap"))) {
    if (!*rest) c.kind = PHOTO_SNAP;
  } else if ((rest = word(text, "cancel"))) {
    if (!*rest) c.kind = PHOTO_CANCEL;
  } else if ((rest = word(text, "resend"))) {
    if (number(rest, c.offset) && number(rest, c.length) && !*rest && c.length) c.kind = PHOTO_RESEND;
  } else if ((rest = word(text, "auth"))) {
    c.arg = rest;
    c.kind = PHOTO_AUTH;
  }
  if (c.kind == PHOTO_BAD) c.offset = c.length = 0;
  return c;
}

size_t photoPacket(uint8_t* out, size_t cap, const uint8_t* photo, size_t photoLen, uint32_t offset) {
  if (cap <= kPhotoHeader || offset >= photoLen) return 0;
  size_t n = photoLen - offset;
  if (n > cap - kPhotoHeader) n = cap - kPhotoHeader;
  out[0] = offset & 0xff;
  out[1] = (offset >> 8) & 0xff;
  out[2] = (offset >> 16) & 0xff;
  out[3] = (offset >> 24) & 0xff;
  memcpy(out + kPhotoHeader, photo + offset, n);
  return n + kPhotoHeader;
}

}  // namespace pb
