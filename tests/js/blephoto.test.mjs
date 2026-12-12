// The browser side of photos over Bluetooth (docs/js/blephoto.js): CRC, reassembly, and asking again for lost pieces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { crc32, Assembler } = require('../../docs/js/blephoto.js');

// What the firmware sends (src/core/link.cpp photoPacket): 4-byte LE offset, then bytes.
function packets(photo, mtuPayload, from = 0, to = photo.length) {
  const out = [];
  for (let off = from; off < to; off += mtuPayload - 4) {
    const n = Math.min(mtuPayload - 4, to - off), p = new Uint8Array(n + 4);
    new DataView(p.buffer).setUint32(0, off, true);
    p.set(photo.subarray(off, off + n), 4);
    out.push(new DataView(p.buffer));
  }
  return out;
}

test('crc32 matches zlib and the firmware test vector', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  const jpeg = fs.readFileSync(new URL('../fixtures/frame-1.jpg', import.meta.url));
  assert.equal(crc32(jpeg), zlib.crc32(jpeg));
  assert.equal(crc32(jpeg.subarray(100), crc32(jpeg.subarray(0, 100))), zlib.crc32(jpeg));
});

test('a photo comes back whole, then lost pieces are found and filled', () => {
  const photo = new Uint8Array(fs.readFileSync(new URL('../fixtures/frame-2.jpg', import.meta.url)));
  const a = new Assembler(photo.length, crc32(photo));
  const all = packets(photo, 182);
  let seed = 7;
  const lost = all.filter((p, i) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; if (seed % 10 === 0) return true; a.add(p); return false; });
  assert.ok(lost.length > 3 && !a.complete());
  const lostBytes = lost.reduce((n, p) => n + p.byteLength - 4, 0);
  assert.equal(a.missing().reduce((n, [, len]) => n + len, 0), lostBytes);   // adjacent losses merge into one range
  assert.equal(a.count, photo.length - lostBytes);
  for (const [off, len] of a.missing()) for (const p of packets(photo, 182, off, off + len)) a.add(p);
  assert.ok(a.complete() && a.ok());
  assert.deepEqual(Buffer.from(a.bytes), Buffer.from(photo));
  assert.equal(a.progress(), 1);
});

test('duplicates count once, and a bad CRC or a packet past the end is caught', () => {
  const photo = new Uint8Array(300).map((_, i) => i * 3);
  const a = new Assembler(300, crc32(photo) ^ 1);
  for (const p of packets(photo, 64)) { a.add(p); a.add(p); }
  assert.equal(a.count, 300);
  assert.ok(a.complete() && !a.ok());
  const b = new Assembler(10, 0);
  const p = new Uint8Array(4 + 8); new DataView(p.buffer).setUint32(0, 5, true);
  assert.equal(b.add(p), false);
  assert.equal(b.add(new Uint8Array(4)), false);
  assert.deepEqual(b.missing(), [[0, 10]]);
  assert.deepEqual(new Assembler(10, 0).missing(1), [[0, 10]]);
});
