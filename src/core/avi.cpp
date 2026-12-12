#include "avi.h"

#include <string.h>

namespace pb {

static uint8_t* put4cc(uint8_t* p, const char* cc) { memcpy(p, cc, 4); return p + 4; }
static uint8_t* put32(uint8_t* p, uint32_t v) {
  p[0] = v & 0xFF; p[1] = (v >> 8) & 0xFF; p[2] = (v >> 16) & 0xFF; p[3] = (v >> 24) & 0xFF;
  return p + 4;
}
static uint8_t* put16(uint8_t* p, uint16_t v) { p[0] = v & 0xFF; p[1] = (v >> 8) & 0xFF; return p + 2; }

uint64_t aviFileSize(const AviInfo& in) {
  return (uint64_t)AVI_HEADER_SIZE + in.moviBytes + (in.indexed ? 8ull + 16ull * in.frames : 0ull);
}

void aviHeader(uint8_t* out, const AviInfo& in) {
  memset(out, 0, AVI_HEADER_SIZE);
  uint32_t fps1000 = in.usPerFrame ? (uint32_t)((1000000000ull + in.usPerFrame / 2) / in.usPerFrame) : 15000;
  uint32_t maxBps = in.usPerFrame ? (uint32_t)((uint64_t)in.maxChunk * 1000000ull / in.usPerFrame) : 0;
  uint32_t buf = in.maxChunk + 8;

  uint8_t* p = out;
  p = put4cc(p, "RIFF");
  p = put32(p, (uint32_t)(aviFileSize(in) - 8));
  p = put4cc(p, "AVI ");

  p = put4cc(p, "LIST");
  p = put32(p, 192);          // 'hdrl' + avih chunk (64) + strl list (124)
  p = put4cc(p, "hdrl");

  p = put4cc(p, "avih");
  p = put32(p, 56);
  p = put32(p, in.usPerFrame);
  p = put32(p, maxBps);
  p = put32(p, 0);                                  // padding granularity
  p = put32(p, in.indexed ? 0x10 : 0);              // AVIF_HASINDEX
  p = put32(p, in.frames);
  p = put32(p, 0);                                  // initial frames
  p = put32(p, 1);                                  // streams
  p = put32(p, buf);                                // suggested buffer size
  p = put32(p, in.width);
  p = put32(p, in.height);
  p += 16;                                          // reserved

  p = put4cc(p, "LIST");
  p = put32(p, 116);          // 'strl' + strh (64) + strf (48)
  p = put4cc(p, "strl");

  p = put4cc(p, "strh");
  p = put32(p, 56);
  p = put4cc(p, "vids");
  p = put4cc(p, "MJPG");
  p = put32(p, 0);            // flags
  p = put16(p, 0);            // priority
  p = put16(p, 0);            // language
  p = put32(p, 0);            // initial frames
  p = put32(p, 1000);         // scale
  p = put32(p, fps1000);      // rate: rate/scale = frames per second
  p = put32(p, 0);            // start
  p = put32(p, in.frames);    // length
  p = put32(p, buf);          // suggested buffer size
  p = put32(p, 0xFFFFFFFF);   // quality: default
  p = put32(p, 0);            // sample size: varies
  p = put16(p, 0);            // rcFrame
  p = put16(p, 0);
  p = put16(p, in.width);
  p = put16(p, in.height);

  p = put4cc(p, "strf");
  p = put32(p, 40);
  p = put32(p, 40);           // biSize
  p = put32(p, in.width);
  p = put32(p, in.height);
  p = put16(p, 1);            // planes
  p = put16(p, 24);           // bit count
  p = put4cc(p, "MJPG");      // compression
  p = put32(p, (uint32_t)in.width * in.height * 3);
  p = put32(p, 0);
  p = put32(p, 0);
  p = put32(p, 0);
  p = put32(p, 0);

  p = put4cc(p, "LIST");
  p = put32(p, 4 + in.moviBytes);
  p = put4cc(p, "movi");
  // p - out == AVI_HEADER_SIZE
}

void aviChunkHeader(uint8_t* out8, uint32_t len) { put32(put4cc(out8, "00dc"), len); }

void aviIndexHeader(uint8_t* out8, uint32_t frames) { put32(put4cc(out8, "idx1"), frames * 16); }

void aviIndexEntry(uint8_t* out16, uint32_t offset, uint32_t len) {
  uint8_t* p = put4cc(out16, "00dc");
  p = put32(p, 0x10);   // AVIIF_KEYFRAME: every JPEG stands alone
  p = put32(p, offset);
  put32(p, len);
}

void AviTracker::start(uint16_t w, uint16_t h) {
  info_ = AviInfo();
  info_.width = w;
  info_.height = h;
  firstUs_ = lastUs_ = 0;
}

uint32_t AviTracker::add(uint32_t len, int64_t tUs) {
  uint32_t offset = 4 + info_.moviBytes;
  info_.moviBytes += aviChunkSize(len);
  if (len > info_.maxChunk) info_.maxChunk = len;
  if (info_.frames == 0) firstUs_ = tUs;
  lastUs_ = tUs;
  info_.frames++;
  return offset;
}

bool AviTracker::full(uint32_t len, uint32_t maxBytes) const {
  uint64_t next = aviFileSize(info_) + aviChunkSize(len) + 8 + 16ull * (info_.frames + 1);
  return next > maxBytes;
}

double AviTracker::seconds() const { return info_.frames > 1 ? (double)(lastUs_ - firstUs_) / 1e6 : 0; }

AviInfo AviTracker::info(bool indexed) const {
  AviInfo i = info_;
  i.indexed = indexed;
  if (info_.frames > 1 && lastUs_ > firstUs_)
    i.usPerFrame = (uint32_t)((lastUs_ - firstUs_) / (info_.frames - 1));
  return i;
}

}  // namespace pb
