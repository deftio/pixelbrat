/* Pixelbrat: a photo over Bluetooth, put back together.
 *
 * The camera sends a JPEG as data notifications, each a 4-byte little-endian offset and
 * then bytes of the photo (src/core/link.h). Notifications can be lost, so this keeps
 * track of what arrived, says which ranges are missing (to ask for with
 * `resend <offset> <length>`), and checks the CRC-32 the camera announced.
 * A Session runs the whole exchange for one Bluetooth connection (auth, snap, pieces, resends,
 * check), so a page can hold one per camera; it knows nothing of the page or of Web Bluetooth.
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

  // The next range to ask for again: the first gap, joined with the gaps after it that start
  // within `join` bytes of it, so a few close losses cost one round trip, not several.
  Assembler.prototype.nextResend = function (join) {
    var gaps = this.missing(), first = gaps[0];
    if (!first) return null;
    var end = first[0] + first[1];
    for (var i = 1; i < gaps.length && gaps[i][0] - end <= (join || 0); i++) end = gaps[i][0] + gaps[i][1];
    return [first[0], end - first[0]];
  };

  Assembler.prototype.complete = function () { return this.count === this.size; };
  Assembler.prototype.ok = function () { return this.complete() && crc32(this.bytes) === this.crc; };
  Assembler.prototype.progress = function () { return this.size ? this.count / this.size : 0; };

  // ---------------- one connection's photo exchange (api.html#ble-photo) ----------------
  // send(text) writes the control characteristic and returns a promise. The page feeds the
  // session what the camera says: info(object) for each info notification (read and parsed),
  // data(value) for each data notification. One photo at a time per session.
  function now() { return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now(); }

  function Session(send) {
    this.send = send;
    this.waiters = [];
    this.job = null;      // { t0, asm, early, onProgress }
  }

  Session.prototype.busy = function () { return !!this.job; };

  Session.prototype.info = function (i) {
    var w = this.waiters;
    this.waiters = [];
    w.forEach(function (f) { f(i); });
  };

  // The next info in one of `states` (or an error), within `ms`. Each notification is its own
  // task, so a waiter set up right after the previous info resolves is in place for the next.
  Session.prototype.next = function (states, ms) {
    var self = this;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('the camera did not answer')); }, ms || 15000);
      (function wait() {
        self.waiters.push(function (i) {
          if (states.indexOf(i.state) >= 0 || i.state === 'error') { clearTimeout(timer); resolve(i); } else wait();
        });
      })();
    });
  };

  Session.prototype.data = function (packet) {
    var job = this.job;
    if (!job) return;
    // Pieces can arrive before the info that says how big the photo is: keep a copy.
    if (!job.asm) {
      var u8 = packet instanceof Uint8Array ? packet : packet instanceof ArrayBuffer ? new Uint8Array(packet)
        : new Uint8Array(packet.buffer, packet.byteOffset, packet.byteLength);
      job.early.push(u8.slice());
      return;
    }
    job.asm.add(packet);
    if (job.onProgress) job.onProgress(job.asm, (now() - job.t0) / 1000);
  };

  // Ends a photo in progress at once (the link went away), rather than after a timeout.
  Session.prototype.abort = function (why) { this.info({ state: 'error', error: why || 'disconnected' }); };

  function fail(msg) {
    var e = new Error(msg);
    e.password = /password/.test(msg || '');   // the camera has a web password: ask for it
    return e;
  }

  // Takes one photo: resolves { bytes, info, secs }, or rejects with what went wrong.
  // opts: password (sent as `auth` first), onProgress(assembler, seconds), onState('taking'),
  // stall (give up after this many resends in a row that bring nothing; 3).
  Session.prototype.take = async function (opts) {
    opts = opts || {};
    if (this.job) throw new Error('a photo is already on its way');
    var job = this.job = { t0: now(), early: [], onProgress: opts.onProgress };
    try {
      if (opts.password) {
        var waitAuth = this.next(['ready']);
        await this.send('auth ' + opts.password);
        var a = await waitAuth;
        if (a.state === 'error') throw fail(a.error);
      }
      if (opts.onState) opts.onState('taking');
      var waitStart = this.next(['sending']);
      await this.send('snap');
      var info = await waitStart;
      if (info.state === 'error') throw fail(info.error);
      job.asm = new Assembler(info.size, info.crc);
      job.early.forEach(function (p) { job.asm.add(p); });
      job.early = [];
      var done = await this.next(['sent'], 120000);
      if (done.state === 'error') throw fail(done.error);
      // Ask again for what the radio dropped, one range per round trip (gaps less than 2 KB
      // apart in one), for as long as the resends bring something: a busy radio (several
      // cameras at once) can drop more pieces than a few rounds would cover.
      var stall = opts.stall || 3, idle = 0;
      for (var round = 0; round < 500 && idle < stall && !job.asm.complete(); round++) {
        var miss = job.asm.nextResend(2048), before = job.asm.count;
        var waitSent = this.next(['sent'], 30000);
        await this.send('resend ' + miss[0] + ' ' + miss[1]);
        var r = await waitSent;
        if (r.state === 'error') throw fail(r.error);
        idle = job.asm.count > before ? 0 : idle + 1;
      }
      if (!job.asm.complete()) throw fail('pieces still missing after retries; try again closer to the camera');
      if (!job.asm.ok()) throw fail('the photo arrived damaged (CRC mismatch); try again');
      return { bytes: job.asm.bytes, info: info, secs: (now() - job.t0) / 1000 };
    } finally {
      this.job = null;
    }
  };

  return { crc32: crc32, Assembler: Assembler, Session: Session };
});
