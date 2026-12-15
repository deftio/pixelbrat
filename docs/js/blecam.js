/* Pixelbrat: what the Connect page needs to talk to a camera over Bluetooth, shared by the
 * one-camera flow (setup.js) and the several-cameras section (multicam.js).
 *
 *  - the UUIDs (keep in step with src/ble.cpp and reference.html; make test checks) and the
 *    device picker's filter,
 *  - reading the setup service's status (JSON) and saying it in words,
 *  - Link: one camera's connection (status, photos), for pages that hold several,
 *  - eachLimited: run a job over a list, at most n at a time.
 * No page code here. UMD: a browser global (PixelbratBle) and require()-able in Node for tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./blephoto.js'));
  else root.PixelbratBle = factory(root.PixelbratBlePhoto);
})(typeof self !== 'undefined' ? self : this, function (BlePhoto) {
  'use strict';
  var U = function (n) { return 'b7e1000' + n + '-3c4d-4e8a-9f21-7069786c6272'; };
  var SVC = U(1), CH = { ssid: U(2), pass: U(3), cmd: U(4), status: U(5), nets: U(6) };
  var PH = U(7), PH_CH = { ctrl: U(8), info: U(9), data: U('a') };
  var NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e', NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e', NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
  var enc = new TextEncoder(), dec = new TextDecoder();

  // What navigator.bluetooth.requestDevice is asked for: cameras advertise the setup service.
  function request() { return { filters: [{ services: [SVC] }], optionalServices: [SVC, PH, NUS] }; }

  // A characteristic's value (DataView, ArrayBuffer or bytes) as JSON; null if it is not.
  function parseJson(v) {
    if (!v) return null;
    var u8 = v instanceof Uint8Array ? v : v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    try { var j = JSON.parse(dec.decode(u8)); return j && typeof j === 'object' ? j : null; } catch (e) { return null; }
  }

  // What the camera says it is. Older firmware sends only the sensor name.
  function cameraText(s) {
    if (!s) return '–';
    if (!s.camera || s.camera === 'none') return 'no camera found' + (s.board ? ' on ' + s.board : '');
    return s.camera + (s.board ? ' on ' + s.board : '') +
      (s.res ? ' · photos ' + s.res.replace('x', '×') + (s.max && s.max !== s.res ? ' (up to ' + s.max.replace('x', '×') + ')' : '') : '') +
      (s.video ? ' · video ' + s.video.replace('x', '×') : '');
  }

  // The network in a few words, for a card with little room (setup.js has the long form).
  function wifiShort(s) {
    if (!s) return '–';
    if (s.ap_only) return 'its own network only' + (s.ap_name ? ', ' + s.ap_name : '');
    var t = s.state === 'connected' ? 'on "' + s.ssid + '"' + (s.ip ? ' at ' + s.ip : '')
      : s.ssid ? 'not on "' + s.ssid + '"' + (s.why ? ': ' + s.why : '') : 'no WiFi saved';
    if (s.ap) t += ' · serves ' + (s.ap_name || 'its own network');
    return t;
  }

  // The camera's own web app, when it reports an address on your WiFi; '' otherwise.
  function appUrl(s) {
    if (!s || s.state !== 'connected' || !s.ip || !/^[0-9a-f.:[\]]+$/i.test(s.ip)) return '';
    return 'http://' + s.ip + '/';
  }

  // Runs job(item, index) for every item, at most `limit` at once, in list order. Never
  // rejects: resolves to [{ ok: true, value } | { ok: false, error }] in the items' order.
  function eachLimited(items, limit, job) {
    var results = new Array(items.length), next = 0;
    limit = Math.max(1, Math.min(limit || 1, items.length || 1));
    function worker() {
      if (next >= items.length) return Promise.resolve();
      var i = next++;
      return Promise.resolve().then(function () { return job(items[i], i); })
        .then(function (v) { results[i] = { ok: true, value: v }; }, function (e) { results[i] = { ok: false, error: e }; })
        .then(worker);
    }
    var workers = [];
    for (var w = 0; w < limit; w++) workers.push(worker());
    return Promise.all(workers).then(function () { return results; });
  }

  // ---------------- one camera's connection ----------------
  // A BluetoothDevice the user picked, opened for status and photos (no console: a page with
  // several cameras has no room for several terminals). onStatus(status) on every new status,
  // onClose() when the link drops for any reason.
  function Link(dev, opts) {
    opts = opts || {};
    this.dev = dev;
    this.name = dev.name || 'pixelbrat';
    this.chars = {};
    this.ph = {};
    this.photos = null;            // a PixelbratBlePhoto.Session, when the firmware has photos
    this.status = null;
    this.onStatus = opts.onStatus || function () {};
    this.onClose = opts.onClose || function () {};
    var self = this;
    this.closed = function () {
      self.chars = {}; self.ph = {};
      if (self.photos) self.photos.abort('Bluetooth disconnected');
      self.photos = null;
      self.onClose();
    };
    this.dev.addEventListener('gattserverdisconnected', this.closed);
  }

  Link.prototype.connected = function () { return !!(this.dev.gatt && this.dev.gatt.connected); };

  // Connects (again, after a drop: no picker needed for a device chosen on this page).
  Link.prototype.open = async function () {
    var self = this;
    var gatt = await this.dev.gatt.connect();
    var svc = await gatt.getPrimaryService(SVC);
    this.chars.status = await svc.getCharacteristic(CH.status);
    this.chars.cmd = await svc.getCharacteristic(CH.cmd);
    // A notification can be cut to the BLE MTU, so treat it as a nudge and read the full value.
    await this.chars.status.startNotifications();
    // After a reconnect the browser may hand back the same characteristic objects: wire each once.
    if (!this.chars.status.pbWired) { this.chars.status.pbWired = true; this.chars.status.addEventListener('characteristicvaluechanged', function () { self.readStatus(); }); }
    await this.readStatus();
    try {
      var p = await gatt.getPrimaryService(PH);
      for (var j in PH_CH) this.ph[j] = await p.getCharacteristic(PH_CH[j]);
      var ph = this.ph;
      this.photos = new BlePhoto.Session(function (text) { return ph.ctrl.writeValueWithResponse(enc.encode(text)); });
      await ph.info.startNotifications();
      if (!ph.info.pbWired) {
        ph.info.pbWired = true;
        ph.info.addEventListener('characteristicvaluechanged', async function (e) {
          var i = parseJson(await e.target.readValue().catch(function () { return null; }));
          if (i && self.photos) self.photos.info(i);
        });
      }
      await ph.data.startNotifications();
      if (!ph.data.pbWired) { ph.data.pbWired = true; ph.data.addEventListener('characteristicvaluechanged', function (e) { if (self.photos) self.photos.data(e.target.value); }); }
    } catch (e) { this.ph = {}; this.photos = null; }
    return this;
  };

  Link.prototype.readStatus = async function () {
    if (!this.chars.status) return null;
    var s = parseJson(await this.chars.status.readValue().catch(function () { return null; }));
    if (s) { this.status = s; this.onStatus(s); }
    return s;
  };

  // Ends the link on purpose; the page then forgets it (gattserverdisconnected still fires).
  Link.prototype.close = function () {
    this.dev.removeEventListener('gattserverdisconnected', this.closed);
    var was = this.connected();
    if (was) this.dev.gatt.disconnect();
    this.chars = {}; this.ph = {};
    if (this.photos) this.photos.abort('disconnected');
    this.photos = null;
  };

  return {
    U: U, SVC: SVC, CH: CH, PH: PH, PH_CH: PH_CH, NUS: NUS, NUS_RX: NUS_RX, NUS_TX: NUS_TX,
    request: request, parseJson: parseJson, cameraText: cameraText, wifiShort: wifiShort, appUrl: appUrl,
    eachLimited: eachLimited, Link: Link
  };
});
