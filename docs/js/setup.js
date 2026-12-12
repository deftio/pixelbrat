/* Pixelbrat setup over Web Bluetooth: WiFi provisioning and the Bluetooth console.
 *
 * The camera is always discoverable, but accepts WiFi changes (save, scan, forget)
 * only during its setup window: no WiFi saved, WiFi down, the first 5 minutes after
 * boot, or 5 minutes after a long press on BOOT (or `ble open` at the USB console).
 * Its status says whether the window is open (`setup`), and `refused` when it dropped
 * a write because it was not. Keep the UUIDs in step with src/ble.cpp (make test checks).
 */
(function () {
  'use strict';
  var U = function (n) { return 'b7e1000' + n + '-3c4d-4e8a-9f21-7069786c6272'; };
  var SVC = U(1), CH = { ssid: U(2), pass: U(3), cmd: U(4), status: U(5), nets: U(6) };
  var NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e', NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e', NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
  var enc = new TextEncoder(), dec = new TextDecoder();
  var dev = null, chars = {}, rx = null, scanTimer = null, last = null, consoleText = '';
  var CLOSED = 'The camera is not accepting WiFi changes right now (its setup window is closed). ' +
    'Hold BOOT on the camera for 3 seconds, or type ble open at its USB console, then try again within 5 minutes.';
  var $ = function (id) { return document.getElementById(id); };
  function say(t) { bw.patch('su-status', t); }

  document.addEventListener('DOMContentLoaded', function () {
    if (!(navigator.bluetooth && navigator.bluetooth.requestDevice)) {
      $('su-unsupported').hidden = false;
      $('su-connect').disabled = true;
    }
    $('su-connect').addEventListener('click', connect);
    $('su-disconnect').addEventListener('click', disconnect);
    $('su-scan').addEventListener('click', scan);
    $('su-save').addEventListener('click', save);
    $('su-forget').addEventListener('click', forget);
    $('su-con-in').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { send(e.target.value); e.target.value = ''; }
    });
    $('su-con-send').addEventListener('click', function () { send($('su-con-in').value); $('su-con-in').value = ''; });
  });

  async function connect() {
    try {
      dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [SVC] }], optionalServices: [SVC, NUS] });
      dev.addEventListener('gattserverdisconnected', function () { say('Disconnected.'); chars = {}; rx = null; out('\n(disconnected)\n'); });
      say('Connecting to ' + dev.name + '…');
      var gatt = await dev.gatt.connect();
      var svc = await gatt.getPrimaryService(SVC);
      for (var k in CH) chars[k] = await svc.getCharacteristic(CH[k]);
      // A notification can be cut to the BLE MTU, so treat it as a nudge and read the full value.
      await chars.status.startNotifications();
      chars.status.addEventListener('characteristicvaluechanged', readStatus);
      await readStatus();
      try {
        var nus = await gatt.getPrimaryService(NUS);
        rx = await nus.getCharacteristic(NUS_RX);
        var tx = await nus.getCharacteristic(NUS_TX);
        await tx.startNotifications();
        tx.addEventListener('characteristicvaluechanged', function (e) { out(dec.decode(e.target.value)); });
        out('Connected to ' + dev.name + '. Type help.\n');
        await rx.writeValueWithoutResponse(enc.encode('\n'));
      } catch (e) { out('(no Bluetooth console: ' + e.message + ')\n'); }
    } catch (e) { say('Bluetooth: ' + e.message); }
  }

  function disconnect() { if (dev && dev.gatt.connected) dev.gatt.disconnect(); }

  async function readStatus() {
    if (!chars.status) return null;
    var s;
    try { s = JSON.parse(dec.decode(await chars.status.readValue())); } catch (e) { return null; }
    last = s;
    say(dev.name + ' · firmware ' + s.fw + '\nWiFi: ' + s.state + (s.ssid ? ' (' + s.ssid + ')' : ' (none saved)') + (s.ip ? '\nAddress: ' + s.ip : '') +
      (s.ap ? '\nIts own access point is on.' : '') +
      (s.setup === false ? '\nSetup window: closed. Hold BOOT for 3 seconds to change WiFi.' : s.setup ? '\nSetup window: open' : '') +
      (s.refused ? '\n' + CLOSED : ''));
    if (s.ssid && !$('su-ssid').value) $('su-ssid').value = s.ssid;
    if (s.state === 'connected' && s.ip) {
      var url = 'http://' + s.ip + '/';
      bw.mount('#su-go', { t: 'div', a: { class: 'ps_note' }, c: [
        { t: 'div', a: { style: 'font-size:16px;font-weight:600' }, c: ['On WiFi. Open ', { t: 'a', a: { href: url, target: '_blank', rel: 'noopener' }, c: url }] },
        { t: 'div', c: 'or http://' + s.host + '.local/ on networks with mDNS. Stay on the same WiFi as the camera.' }
      ] });
    } else bw.clear('#su-go');
    if (s.scanning === undefined && scanTimer) { clearTimeout(scanTimer); scanTimer = null; showNets(); }
    return s;
  }

  async function canChange() {
    if (!chars.cmd) { say('Connect over Bluetooth first.'); return false; }
    var s = await readStatus();
    if (s && s.setup === false) { say(dev.name + '\n' + CLOSED); return false; }
    return true;
  }

  async function write(ch, text) { await chars[ch].writeValueWithResponse(enc.encode(text)); }

  async function scan() {
    if (!(await canChange())) return;
    bw.patch('su-scan-state', 'scanning…');
    try { await write('cmd', 'scan'); } catch (e) { bw.patch('su-scan-state', ''); return say('Write failed: ' + e.message); }
    scanTimer = setTimeout(showNets, 8000);   // fallback if the notification is missed
  }

  async function showNets() {
    scanTimer = null;
    bw.patch('su-scan-state', '');
    var list = [];
    try { list = JSON.parse(dec.decode(await chars.nets.readValue())); } catch (e) { /* empty */ }
    bw.mount('#su-nets', list.length ? list.map(function (n) {
      return { t: 'button', a: { type: 'button', class: 'ps_btn ps_btn_dark', onclick: function () { $('su-ssid').value = n[0]; $('su-pass').focus(); } },
        c: [{ t: 'span', c: n[0] }, { t: 'span', a: { class: 'ps_muted' }, c: (n[2] ? '🔒 ' : '') + n[1] + ' dBm' }] };
    }) : { t: 'span', a: { class: 'ps_muted' }, c: 'No networks found.' });
  }

  async function save() {
    var ssid = $('su-ssid').value, pass = $('su-pass').value;
    if (!ssid) return say('Enter a network name.');
    if (!(await canChange())) return;
    try {
      await write('ssid', ssid);
      await write('pass', pass);
      await write('cmd', 'connect');
      $('su-pass').value = '';
      say('Sent. Waiting for the camera to join "' + ssid + '"…');
    } catch (e) { say('Write failed: ' + e.message + '. Is the setup window still open? Hold BOOT on the camera for 3 seconds.'); }
  }

  async function forget() {
    if (!(await canChange())) return;
    var ssid = last && last.ssid;
    if (!ssid) return say(dev.name + '\nNo WiFi is saved, so there is nothing to forget.');
    if (!confirm('Forget "' + ssid + '"? The camera leaves that network and starts its own access point.')) return;
    try {
      await write('cmd', 'forget');
      say('Forgetting "' + ssid + '"…');
      setTimeout(readStatus, 1500);
    } catch (e) { say('Write failed: ' + e.message); }
  }

  // ---- the Bluetooth console (Nordic UART service) ----
  function out(s) {
    consoleText += s.replace(/\r/g, '');
    if (consoleText.length > 40000) consoleText = consoleText.slice(-30000);
    var el = $('su-console');
    el.textContent = consoleText;
    el.scrollTop = el.scrollHeight;
  }
  async function send(line) {
    if (!rx) { out('(connect first)\n'); return; }
    // The BLE MTU can be small: send in 20-byte pieces.
    var bytes = enc.encode(line + '\n');
    for (var i = 0; i < bytes.length; i += 20) await rx.writeValueWithoutResponse(bytes.slice(i, i + 20));
  }
})();
