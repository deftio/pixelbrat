// The browser side of photos over Bluetooth (docs/js/blephoto.js): CRC, reassembly, and asking again for lost pieces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { crc32, Assembler, Session } = require('../../docs/js/blephoto.js');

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

// A Session runs one connection's exchange. A hand-driven camera: each command the session
// writes is answered by the test, so the order of events is exact.
function driven() {
  const sent = [];
  let answer = () => {};
  const s = new Session(async text => { sent.push(text); setTimeout(() => answer(text), 0); });
  return { s, sent, on: f => { answer = f; } };
}

test('Session: pieces before the info are kept, a lost piece is asked for again, the photo checks out', async () => {
  const photo = new Uint8Array(fs.readFileSync(new URL('../fixtures/frame-3.jpg', import.meta.url)));
  const all = packets(photo, 200);
  const { s, sent, on } = driven();
  const progress = [];
  // Each notification arrives as its own task, as it does from a Bluetooth link.
  const later = f => setTimeout(f, 0);
  on(cmd => {
    if (cmd === 'snap') {
      s.data(all[0]);                     // before the info: kept for later
      later(() => s.info({ state: 'sending', size: photo.length, crc: crc32(photo), width: 160, height: 120 }));
      all.slice(1).forEach((p, i) => { if (i !== 4) later(() => s.data(p)); });   // one lost
      later(() => s.info({ state: 'sent' }));
    } else {
      const [, off, len] = cmd.split(' ').map(Number);
      later(() => s.info({ state: 'sending' }));
      for (const p of packets(photo, 200, off, off + len)) later(() => s.data(p));
      later(() => s.info({ state: 'sent' }));
    }
  });
  const states = [];
  const r = await s.take({ onProgress: a => progress.push(a.progress()), onState: st => states.push(st) });
  assert.deepEqual(Buffer.from(r.bytes), Buffer.from(photo));
  assert.equal(r.info.width, 160);
  assert.ok(r.secs >= 0);
  assert.deepEqual(states, ['taking']);
  assert.equal(sent[0], 'snap');
  assert.match(sent[1], /^resend \d+ \d+$/);
  assert.equal(sent.length, 2);
  assert.equal(progress.at(-1), 1);
  assert.equal(s.busy(), false);
});

test('Session: a web password is sent first; "password needed" is flagged so the page can ask for it', async () => {
  const { s, sent, on } = driven();
  on(cmd => s.info(cmd.startsWith('auth ') ? { state: 'error', error: 'wrong password' } : { state: 'error', error: 'password needed: send auth <password> first' }));
  await assert.rejects(s.take(), e => e.password === true && /password needed/.test(e.message));
  await assert.rejects(s.take({ password: 'nope' }), e => e.password === true && /wrong password/.test(e.message));
  assert.deepEqual(sent, ['snap', 'auth nope']);
});

test('Session: one photo at a time, and a dropped link ends it at once', async () => {
  const { s, on } = driven();
  on(() => {});                          // the camera never answers
  const t = s.take();
  assert.ok(s.busy());
  await assert.rejects(s.take(), /already on its way/);
  setTimeout(() => s.abort('Bluetooth disconnected'), 5);
  await assert.rejects(t, /Bluetooth disconnected/);
  assert.ok(!s.busy());
  s.data(new Uint8Array(10));            // after the photo: ignored
});

test('nextResend joins gaps that are close, so a few close losses cost one round trip', () => {
  const a = new Assembler(10000, 0);
  const put = (off, len) => { const p = new Uint8Array(4 + len); new DataView(p.buffer).setUint32(0, off, true); a.add(p); };
  put(0, 100); put(200, 100); put(400, 5000); put(5600, 4400);    // gaps: 100+100, 300+100, 5400+200
  assert.deepEqual(a.missing(), [[100, 100], [300, 100], [5400, 200]]);
  assert.deepEqual(a.nextResend(0), [100, 100]);
  assert.deepEqual(a.nextResend(2048), [100, 300], 'the first two are 100 bytes apart');
  assert.deepEqual(a.nextResend(6000), [100, 5500]);
  put(0, 10000);
  assert.equal(a.nextResend(2048), null);
});

test('Session: many scattered losses are all asked for again; a camera that sends nothing back is given up on', async () => {
  const photo = new Uint8Array(fs.readFileSync(new URL('../fixtures/frame-4.jpg', import.meta.url)));
  const all = packets(photo, 64);                  // ~80 small pieces
  const later = f => setTimeout(f, 0);
  const { s, sent, on } = driven();
  on(cmd => {
    if (cmd === 'snap') {
      later(() => s.info({ state: 'sending', size: photo.length, crc: crc32(photo) }));
      all.forEach((p, i) => { if (i % 7 !== 3) later(() => s.data(p)); });   // every 7th lost: more gaps than 6 rounds of old
      later(() => s.info({ state: 'sent' }));
    } else {
      const [, off, len] = cmd.split(' ').map(Number);
      later(() => s.info({ state: 'sending' }));
      for (const p of packets(photo, 64, off, off + len)) later(() => s.data(p));
      later(() => s.info({ state: 'sent' }));
    }
  });
  const r = await s.take();
  assert.deepEqual(Buffer.from(r.bytes), Buffer.from(photo));
  const resends = sent.filter(c => c.startsWith('resend ')).length;
  assert.ok(resends >= 1 && resends < 11, 'gaps 7 pieces (420 bytes) apart are joined: ' + resends + ' resends');

  const d = driven();
  d.on(cmd => {
    if (cmd === 'snap') { later(() => d.s.info({ state: 'sending', size: 100, crc: 0 })); later(() => d.s.info({ state: 'sent' })); }
    else { later(() => d.s.info({ state: 'sending' })); later(() => d.s.info({ state: 'sent' })); }   // resends bring nothing
  });
  await assert.rejects(d.s.take(), /still missing/);
  assert.equal(d.sent.filter(c => c.startsWith('resend ')).length, 3, 'three empty rounds, then it stops');
});
