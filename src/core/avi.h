// Pixelbrat core: the byte layout of an MJPEG AVI file (RIFF AVI 1.0).
//
// Recording writes a placeholder header, then one '00dc' chunk per JPEG frame,
// then an 'idx1' index, and finally rewrites the header with the real frame count,
// size and frame interval. This file builds those bytes; it does no I/O, so the
// layout is unit-tested on the host (test/test_core) and checked against a parser.
//
//   RIFF 'AVI '
//     LIST 'hdrl'  avih | LIST 'strl' (strh 'vids' 'MJPG' | strf BITMAPINFOHEADER)
//     LIST 'movi'  '00dc' <jpeg> ...
//     idx1         {'00dc', AVIIF_KEYFRAME, offset from 'movi', size} per frame
#pragma once
#include <stddef.h>
#include <stdint.h>

namespace pb {

const size_t AVI_HEADER_SIZE = 224;           // everything before the first frame chunk
const uint32_t AVI_MOVI_OFFSET = 220;         // file offset of the 'movi' fourcc (idx1 offsets count from here)
const uint32_t AVI_MAX_BYTES = 1000000000u;   // keep each file under 1 GB (AVI 1.0 players, FAT32)

struct AviInfo {
  uint16_t width = 0, height = 0;
  uint32_t frames = 0;
  uint32_t usPerFrame = 66667;     // 15 fps until measured
  uint32_t moviBytes = 0;          // all frame chunks: 8-byte headers + data + pad
  uint32_t maxChunk = 0;           // largest frame, bytes
  bool indexed = false;            // an idx1 follows the movi list
};

// Fills out[AVI_HEADER_SIZE].
void aviHeader(uint8_t* out, const AviInfo& info);
// The 8-byte '00dc' chunk header for a frame of len bytes.
void aviChunkHeader(uint8_t* out8, uint32_t len);
// Bytes a frame occupies in the movi list (header + data + pad to an even length).
inline uint32_t aviChunkSize(uint32_t len) { return 8 + len + (len & 1); }
// idx1 header and one 16-byte entry. `offset` is the chunk's position relative to
// the 'movi' fourcc (the first frame is at 4).
void aviIndexHeader(uint8_t* out8, uint32_t frames);
void aviIndexEntry(uint8_t* out16, uint32_t offset, uint32_t len);
// Total file size for info (header + movi + index when indexed).
uint64_t aviFileSize(const AviInfo& info);

// Running totals while recording: where the next frame goes, and when to roll over.
class AviTracker {
 public:
  void start(uint16_t w, uint16_t h);
  // Records a frame of len bytes captured at tUs; returns its idx1 offset.
  uint32_t add(uint32_t len, int64_t tUs);
  // True when adding a frame of len bytes would pass maxBytes (start a new file).
  bool full(uint32_t len, uint32_t maxBytes = AVI_MAX_BYTES) const;
  AviInfo info(bool indexed) const;   // with the measured frame interval
  uint32_t frames() const { return info_.frames; }
  double seconds() const;             // span between first and last frame
 private:
  AviInfo info_;
  int64_t firstUs_ = 0, lastUs_ = 0;
};

}  // namespace pb
