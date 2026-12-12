/* Pixelbrat: a photo over Bluetooth, put back together.
 *
 * The camera sends a JPEG as data notifications, each a 4-byte little-endian offset and
 * then bytes of the photo (src/core/link.h). Notifications can be lost, so this keeps
 * track of what arrived, says which ranges are missing (to ask for with
 * `resend <offset> <length>`), and checks the CRC-32 the camera announced.
 * UMD: a browser global (PixelbratBlePhoto) and require()-able in Node for tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PixelbratBlePhoto = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  // CRC-32 (zlib); pass the previous result to continue.
  function crc32(bytes, crc) {
    crc = (crc || 0) ^ 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function Assembler(size, crc) {
    this.size = size;
    this.crc = crc >>> 0;
    this.bytes = new Uint8Array(size);
    this.got = new Uint8Array(size);   // 1 where a byte arrived
    this.count = 0;                    // bytes received (each counted once)
    this.packets = 0;
  }

  // One data notification: a DataView, ArrayBuffer or Uint8Array. Returns false if it does not fit.
  Assembler.prototype.add = function (packet) {
    var u8 = packet instanceof Uint8Array ? packet
      : packet instanceof ArrayBuffer ? new Uint8Array(packet)
        : new Uint8Array(packet.buffer, packet.byteOffset, packet.byteLength);
    if (u8.length < 5) return false;
    var off = (u8[0] | (u8[1] << 8) | (u8[2] << 16) | (u8[3] << 24)) >>> 0;
    var n = u8.length - 4;
    if (off + n > this.size) return false;
    this.bytes.set(u8.subarray(4), off);
    for (var i = off; i < off + n; i++) if (!this.got[i]) { this.got[i] = 1; this.count++; }
    this.packets++;
    return true;
  };

  // Missing ranges as [offset, length], at most `max` of them.
  Assembler.prototype.missing = function (max) {
    var out = [], i = 0, size = this.size;
    max = max || Infinity;
    while (i < size && out.length < max) {
      if (this.got[i]) { i++; continue; }
      var s = i;
      while (i < size && !this.got[i]) i++;
      out.push([s, i - s]);
    }
    return out;
  };

  Assembler.prototype.complete = function () { return this.count === this.size; };
  Assembler.prototype.ok = function () { return this.complete() && crc32(this.bytes) === this.crc; };
  Assembler.prototype.progress = function () { return this.size ? this.count / this.size : 0; };

  return { crc32: crc32, Assembler: Assembler };
});
