/* A pretend Web Bluetooth with pretend Pixelbrat cameras, for tests (Node) and for checking the
 * Connect page in a headless browser (where navigator.bluetooth does not exist).
 *
 * Each camera serves the setup service (status, command), the photo service (control, info,
 * data) and the Nordic UART console, following src/ble.cpp and api.html#ble: `snap` captures,
 * the info notifies {"state":"sending",size,crc,...}, data notifications carry a 4-byte LE offset
 * and bytes, then "sent"; `resend <offset> <length>` and `auth <password>` work as on the camera.
 * One shared "radio" moves a fixed number of packets per tick across every camera that is
 * sending, so photos from several cameras at once share it, and it drops some packets.
 * UMD: require() in Node, or a global PixelbratFakeBle in a page.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PixelbratFakeBle = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var U = function (n) { return 'b7e1000' + n + '-3c4d-4e8a-9f21-7069786c6272'; };
  var SVC = U(1), PH = U(7), NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
  var enc = new TextEncoder(), dec = new TextDecoder();

  // Bit by bit, not the table blephoto.js uses, so the test does not check the code with itself.
  function crc32(b) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < b.length; i++) { c ^= b[i]; for (var k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function Target() { this.listeners = {}; }
  Target.prototype.addEventListener = function (t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); };
  Target.prototype.removeEventListener = function (t, f) { this.listeners[t] = (this.listeners[t] || []).filter(function (g) { return g !== f; }); };
  Target.prototype.dispatch = function (t) {
    var ev = { type: t, target: this };
    (this.listeners[t] || []).slice().forEach(function (f) { f(ev); });
  };

  function gone() { var e = new Error('GATT Server is disconnected. Cannot perform GATT operations.'); e.name = 'NetworkError'; return e; }

  function Char(cam, uuid, onWrite) {
    Target.call(this);
    this.cam = cam; this.uuid = uuid; this.onWrite = onWrite;
    this.value = new DataView(new ArrayBuffer(0));
    this.notifying = false;
  }
  Char.prototype = Object.create(Target.prototype);
  Char.prototype.readValue = function () {
    var self = this;
    return new Promise(function (ok, no) { setTimeout(function () { if (self.cam.connected) ok(self.value); else no(gone()); }, 2); });
  };
  Char.prototype.startNotifications = function () { if (!this.cam.connected) return Promise.reject(gone()); this.notifying = true; return Promise.resolve(this); };
  Char.prototype.set = function (bytes) { this.value = new DataView(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); };
  Char.prototype.notify = function (bytes) { this.set(bytes); if (this.notifying && this.cam.connected) this.dispatch('characteristicvaluechanged'); };
  Char.prototype.writeValueWithResponse = function (buf) {
    if (!this.cam.connected) return Promise.reject(gone());
    var u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf.buffer || buf);
    if (this.onWrite) this.onWrite(dec.decode(u8));
    return new Promise(function (ok) { setTimeout(ok, 1); });
  };
  Char.prototype.writeValueWithoutResponse = Char.prototype.writeValueWithResponse;

  // The shared radio: every tick, `perTick` packets in all, at most `perLink` per camera.
  function Radio(opts) {
    this.tickMs = opts.tickMs || 10;
    this.perTick = opts.perTick || 4;
    this.perLink = opts.perLink || 2;
    this.drop = opts.drop === undefined ? 0.03 : opts.drop;   // and a little more per extra sender
    this.seed = 12345;
    this.senders = [];
    this.timer = null;
  }
  Radio.prototype.rand = function () { this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff; return this.seed / 0x7fffffff; };
  Radio.prototype.add = function (cam) {
    if (this.senders.indexOf(cam) < 0) this.senders.push(cam);
    var self = this;
    if (!this.timer) this.timer = setInterval(function () { self.tick(); }, this.tickMs);
  };
  Radio.prototype.tick = function () {
    var s = this.senders = this.senders.filter(function (c) { return c.sending(); });
    if (!s.length) { clearInterval(this.timer); this.timer = null; return; }
    var budget = this.perTick, sent = {}, loss = this.drop + 0.02 * (s.length - 1), moved = true;
    while (budget > 0 && moved) {
      moved = false;
      for (var i = 0; i < s.length && budget > 0; i++) {
        var c = s[i];
        if (!c.sending() || (sent[c.id] || 0) >= this.perLink) continue;
        c.pump(this.rand() < loss);
        sent[c.id] = (sent[c.id] || 0) + 1;
        budget--; moved = true;
      }
    }
    s.forEach(function (c) { if (!c.sending()) c.finished(); });
  };

  function Camera(o, radio) {
    var self = this;
    this.id = o.id; this.name = o.name; this.radio = radio;
    this.status = o.status || {}; this.password = o.password || '';
    this.photo = o.photo; this.captureMs = o.captureMs === undefined ? 300 : o.captureMs;
    this.payload = o.payload || 240;
    this.width = o.width || 1600; this.height = o.height || 1200;
    this.connected = false; this.reachable = true; this.authed = false;
    this.shot = null; this.off = 0; this.end = 0; this.busy = false;
    this.ch = {
      status: new Char(this, U(5)), nets: new Char(this, U(6)),
      cmd: new Char(this, U(4)), ssid: new Char(this, U(2)), pass: new Char(this, U(3)),
      ctrl: new Char(this, U(8), function (t) { self.command(t); }), info: new Char(this, U(9)), data: new Char(this, U('a')),
      rx: new Char(this, '6e400002-b5a3-f393-e0a9-e50e24dcca9e', function (t) { if (/\n/.test(t)) self.ch.tx.notify(enc.encode('ok\r\npixelbrat> ')); }),
      tx: new Char(this, '6e400003-b5a3-f393-e0a9-e50e24dcca9e')
    };
    this.writes = [];          // to the setup service's command characteristic
    this.log = [];             // to the photo control characteristic
    this.ch.cmd.onWrite = function (t) { self.writes.push(t); };
    this.ch.nets.set(enc.encode('[]'));
    this.setStatus(this.status);
    var gatt = this.gatt = {
      device: null,
      get connected() { return self.connected; },
      connect: function () {
        return new Promise(function (ok, no) {
          setTimeout(function () {
            if (!self.reachable) return no(Object.assign(new Error('Connection attempt failed.'), { name: 'NetworkError' }));
            self.connected = true; ok(gatt);
          }, 20);
        });
      },
      disconnect: function () { if (self.connected) self.drop(); },
      getPrimaryService: function (uuid) {
        if (!self.connected) return Promise.reject(gone());
        var map = uuid === SVC ? { status: 1, nets: 1, cmd: 1, ssid: 1, pass: 1 } : uuid === PH ? { ctrl: 1, info: 1, data: 1 } : uuid === NUS ? { rx: 1, tx: 1 } : null;
        if (!map || (uuid === PH && o.noPhotos)) return Promise.reject(Object.assign(new Error('No Services matching UUID ' + uuid + ' found in Device.'), { name: 'NotFoundError' }));
        return Promise.resolve({ uuid: uuid, getCharacteristic: function (cu) {
          for (var k in map) if (self.ch[k].uuid === cu) return Promise.resolve(self.ch[k]);
          return Promise.reject(new Error('No Characteristics matching UUID ' + cu));
        } });
      }
    };
    this.device = new Target();
    this.device.id = this.id; this.device.name = this.name; this.device.gatt = gatt;
    gatt.device = this.device;
  }
  Camera.prototype.setStatus = function (s) {
    this.status = Object.assign({}, this.status, s);
    this.ch.status.notify(enc.encode(JSON.stringify(Object.assign({ name: this.name }, this.status))));
  };
  Camera.prototype.info = function (state, error) {
    var j = { state: state };
    if (error) j.error = error;
    if (this.shot) Object.assign(j, { size: this.shot.length, crc: crc32(this.shot), seq: 1, width: this.width, height: this.height });
    j.password = !!this.password;
    this.ch.info.notify(enc.encode(JSON.stringify(j)));
  };
  Camera.prototype.command = function (t) {
    var self = this;
    if (this.busy) return;    // one command at a time, as the camera
    this.busy = true;
    this.log.push(t);
    var m;
    function done() { self.busy = false; }
    if (/^auth /.test(t)) {
      var good = !this.password || t.slice(5) === this.password;
      this.authed = good && !!this.password;
      return setTimeout(function () { self.info(good ? 'ready' : 'error', good ? null : 'wrong password'); done(); }, good ? 5 : 200);
    }
    if (this.password && !this.authed) { setTimeout(function () { self.info('error', 'password needed: this camera has a web password; send auth <password> first'); done(); }, 5); return; }
    if (t === 'snap') {
      return setTimeout(function () {
        Promise.resolve(typeof self.photo === 'function' ? self.photo() : self.photo).then(function (bytes) {
          self.shot = bytes; self.off = 0; self.end = bytes.length;
          self.info('sending'); done();
          self.radio.add(self);
        });
      }, this.captureMs);
    }
    if ((m = /^resend (\d+) (\d+)$/.exec(t))) {
      if (!this.shot) { this.info('error', 'nothing to resend: snap first'); return done(); }
      this.off = +m[1]; this.end = Math.min(this.shot.length, +m[1] + +m[2]);
      this.info('sending'); done();
      return this.radio.add(this);
    }
    if (t === 'cancel') { this.off = this.end = 0; this.info('ready'); return done(); }
    this.info('error', 'unknown command'); done();
  };
  Camera.prototype.sending = function () { return this.connected && !!this.shot && this.off < this.end; };
  Camera.prototype.pump = function (lost) {
    var n = Math.min(this.payload, this.end - this.off), p = new Uint8Array(n + 4);
    new DataView(p.buffer).setUint32(0, this.off, true);
    p.set(this.shot.subarray(this.off, this.off + n), 4);
    if (!lost) this.ch.data.notify(p);
    this.off += n;
  };
  Camera.prototype.finished = function () { if (this.connected && this.shot) this.info('sent'); };
  Camera.prototype.drop = function () {
    var self = this;
    this.connected = false; this.authed = false; this.off = this.end = 0; this.busy = false;
    for (var k in this.ch) this.ch[k].notifying = false;
    setTimeout(function () { self.device.dispatch('gattserverdisconnected'); }, 0);
  };
  // For tests: the camera goes out of range (and stays out until comeBack).
  Camera.prototype.loseLink = function () { this.reachable = false; if (this.connected) this.drop(); };
  Camera.prototype.comeBack = function () { this.reachable = true; };

  // cams: [{ id, name, status, password, photo: Uint8Array | () => Promise<Uint8Array>, captureMs }]
  function create(cams, opts) {
    var radio = new Radio(opts || {});
    var cameras = cams.map(function (c) { return new Camera(c, radio); });
    var picked = [];
    var bluetooth = {
      // The user picks the next camera in the list that is not already connected; with none
      // left the chooser is "cancelled", as when the user closes it.
      requestDevice: function (o) {
        if (!o || !o.filters || o.filters[0].services[0] !== SVC) return Promise.reject(new TypeError('unexpected filter'));
        var c = cameras.filter(function (c) { return !c.connected && picked.indexOf(c) < 0; })[0] ||
          cameras.filter(function (c) { return !c.connected; })[0];
        if (bluetooth.cancelNext) { bluetooth.cancelNext = false; c = null; }
        if (!c) { var e = new Error('User cancelled the requestDevice() chooser.'); e.name = 'NotFoundError'; return Promise.reject(e); }
        picked.push(c);
        return new Promise(function (ok) { setTimeout(function () { ok(c.device); }, 10); });
      },
      getAvailability: function () { return Promise.resolve(true); },
      cancelNext: false
    };
    return { bluetooth: bluetooth, cameras: cameras, radio: radio, crc32: crc32 };
  }

  return { create: create, crc32: crc32 };
});
