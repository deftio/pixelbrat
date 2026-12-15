/* Pixelbrat Connect page: a real camera over Web Bluetooth (WiFi setup, photos, console),
 * and the way to its own web app on the same WiFi.
 *
 * The Bluetooth link lives only as long as this page: browsers drop it when you leave.
 * The page says so, shows the link's state in the site's top bar (site.js psConn), and
 * asks before you navigate away while connected.
 *
 * The camera accepts WiFi changes (save, scan, forget) only during its setup window: no
 * WiFi saved, WiFi down, the first 5 minutes after boot, or 5 minutes after a long press
 * on BOOT (or `ble open` at the USB console). Photos follow the web password: none set,
 * anyone in range may take one; set, the page sends `auth <password>` first.
 * Keep the UUIDs in step with src/ble.cpp (make test checks).
 */
(function () {
  'use strict';
  var U = function (n) { return 'b7e1000' + n + '-3c4d-4e8a-9f21-7069786c6272'; };
  var SVC = U(1), CH = { ssid: U(2), pass: U(3), cmd: U(4), status: U(5), nets: U(6) };
  var PH = U(7), PH_CH = { ctrl: U(8), info: U(9), data: U('a') };
  var NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e', NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e', NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';
  var enc = new TextEncoder(), dec = new TextDecoder();
  var dev = null, chars = {}, ph = {}, rx = null, scanTimer = null, last = null, term = null, hist = [], hpos = -1;
  var CLOSED = 'The camera is not accepting WiFi changes right now (its setup window is closed). ' +
    'Hold BOOT on the camera for 3 seconds, or type ble open at its USB console, then try again within 5 minutes.';
  var STORE = 'pb-camera';
  function say(t) { bw.patch('su-msg', t || ''); }
  function connected() { return !!(dev && dev.gatt && dev.gatt.connected); }
  function val(id) { var e = bw.el(id); return e ? e.value : ''; }
  // What the user typed lives in the input's value property; bw.patch(ref, { value }) sets the
  // attribute instead (bitwrench #157), so this sets the property.
  function setVal(id, v) { var e = bw.el(id); if (e) e.value = v; }

  // ---------------- the page's controls, as TACOs with their handlers ----------------
  function btn(id, text, onclick, kind, attrs) {
    return { t: 'button', a: Object.assign({ type: 'button', id: id, class: 'ps_btn ps_btn_' + (kind || 'dark'), onclick: onclick }, attrs), c: text };
  }
  function field(id, label, attrs) {
    return { t: 'label', a: { class: 'ps_field', for: id }, c: [{ t: 'span', c: label },
      { t: 'input', a: Object.assign({ id: id, class: 'ps_input', autocomplete: 'off', spellcheck: 'false' }, attrs) }] };
  }
  function conKey(e) {
    if (term.pageKeys(e)) return;
    if (e.key === 'Enter') { send(e.target.value); e.target.value = ''; }
    else if (e.key === 'ArrowUp' && hist.length) { hpos = hpos < 0 ? hist.length - 1 : Math.max(0, hpos - 1); e.target.value = hist[hpos]; e.preventDefault(); }
    else if (e.key === 'ArrowDown' && hpos >= 0) { hpos++; e.target.value = hpos < hist.length ? hist[hpos] : ''; if (hpos >= hist.length) hpos = -1; e.preventDefault(); }
  }

  function build(ble) {
    var saved = remembered();
    bw.patch('su-unsupported', { hidden: ble });
    bw.mount('#su-conn-ui', [
      btn('su-connect', 'Connect over Bluetooth', connect, 'primary', { disabled: !ble }),
      btn('su-disconnect', 'Disconnect', disconnect, 'dark', { hidden: true })]);
    bw.mount('#su-photo-ui', [
      { t: 'div', a: { class: 'ps_actions' }, c: [btn('su-snap', 'Take a photo', snap, 'primary', { disabled: true }),
        { t: 'a', a: { id: 'su-photo-dl', class: 'ps_btn ps_btn_dark', hidden: true }, c: 'Download' }] },
      { t: 'div', a: { id: 'su-photo-auth', class: 'ps_field', hidden: true }, c: [
        { t: 'label', a: { for: 'su-photo-pass' }, c: { t: 'span', c: 'This camera has a web password; photos need it too' } },
        { t: 'input', a: { id: 'su-photo-pass', type: 'password', class: 'ps_input', autocomplete: 'off', spellcheck: 'false' } }] },
      { t: 'div', a: { class: 'ps_progress', 'aria-hidden': 'true' }, c: { t: 'div', a: { id: 'su-photo-bar', class: 'ps_progress_bar', style: 'width:0%' } } },
      { t: 'div', a: { id: 'su-photo-msg', class: 'ps_status', role: 'status' } },
      { t: 'img', a: { id: 'su-photo-img', class: 'ps_photo', alt: 'The photo taken over Bluetooth', hidden: true } }]);
    bw.mount('#su-wifi-ui', [
      { t: 'div', a: { class: 'ps_actions' }, c: [btn('su-scan', 'Scan for networks', scan), ' ', { t: 'span', a: { id: 'su-scan-state', class: 'ps_muted' } }] },
      { t: 'div', a: { id: 'su-nets', class: 'ps_nets' } },
      field('su-ssid', 'Network name (SSID): 2.4 GHz only', { type: 'text', placeholder: 'MyNetwork' }),
      field('su-pass', 'Password', { type: 'password', placeholder: 'leave empty for an open network' }),
      { t: 'div', a: { class: 'ps_actions' }, c: [
        btn('su-save', 'Save and connect', save, 'primary'),
        btn('su-retry', 'Try saved WiFi again', retry, 'dark', { hidden: true }),
        btn('su-aponly', 'Use its own network only', apOnly, 'dark', { disabled: true }),
        btn('su-forget', 'Forget saved WiFi', forget)] }]);
    bw.mount('#su-ap-ui', [
      field('su-appass', 'New access point password (8 to 63 characters)', { type: 'password', autocomplete: 'new-password', minlength: 8, maxlength: 63 }),
      { t: 'div', a: { class: 'ps_actions' }, c: btn('su-apset', 'Set access point password', setApPass) }]);
    bw.mount('#su-open-ui', [
      { t: 'input', a: { id: 'su-addr', class: 'ps_input', style: 'flex:1;min-width:200px', placeholder: '192.168.1.40 or pixelbrat-f99e34.local',
        autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Camera address', value: saved ? saved.ip || saved.host || '' : '',
        onkeydown: function (e) { if (e.key === 'Enter') openApp(e.target.value); } } },
      btn('su-open', 'Open the camera\'s app', function () { openApp(val('su-addr')); }, 'primary')]);
    bw.mount('#su-console-ui', [
      PixelbratTerm.view({ id: 'su-console', 'class': 'ps_console', label: 'Console output', rows: 16,
        onclick: function () { if (!String(getSelection())) bw.el('su-con-in').focus(); } }),
      { t: 'div', a: { class: 'ps_actions' }, c: [
        { t: 'input', a: { id: 'su-con-in', class: 'ps_input', style: 'flex:1;font-family:ui-monospace,Menlo,monospace', placeholder: 'command',
          autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Command', onkeydown: conKey } },
        btn('su-con-send', 'Send', function () { send(val('su-con-in')); setVal('su-con-in', ''); }, 'primary')] }]);
    term = bw.el('su-console').bw;
  }

  document.addEventListener('DOMContentLoaded', function () {
    build(!!(navigator.bluetooth && navigator.bluetooth.requestDevice));
    showRemembered();
    render();
    // Leaving the page ends the Bluetooth link: ask first.
    addEventListener('beforeunload', function (e) { if (connected()) { e.preventDefault(); e.returnValue = ''; } });
  });

  // ---------------- connection state, shown in one place ----------------
  function render() {
    var on = connected(), s = last;
    bw.patch('su-connect', { hidden: on });
    bw.patch('su-disconnect', { hidden: !on });
    bw.patch('su-snap', { disabled: !on || !!job });
    bw.patch('su-dot', { class: 'ps_dot ' + (on ? 'ps_dot_on' : 'ps_dot_off') });
    bw.patch('su-head', on ? 'Connected over Bluetooth to ' + dev.name : 'Not connected');
    bw.patch('su-sub', on ? 'This page holds the Bluetooth link: it ends if you leave or close the page.'
      : 'Bluetooth reaches about 10 m and needs no network. The link lasts while this page is open.');
    if (window.psConn) window.psConn(on ? 'on' : 'off', on ? 'Bluetooth: ' + dev.name + (s && s.camera && s.camera !== 'none' ? ' · ' + s.camera : '') : 'Not connected');

    var bt = on ? dev.name + (s ? ' · firmware ' + s.fw : '') : 'not connected';
    var wifi = '–', app = '–';
    if (on && s) {
      wifi = wifiText(s, dev.name);
      if (s.state === 'connected' && s.ip) app = { t: 'a', a: { href: 'http://' + s.ip + '/', target: '_blank', rel: 'noopener' }, c: 'http://' + s.ip + '/ ↗' };
      else if (s.ap) app = ['on its own network: join ', { t: 'code', c: s.ap_name || dev.name }, ', then open ', { t: 'code', c: 'http://192.168.4.1/' }];
      else app = 'once the camera is on your WiFi';
    }
    bw.patch('su-retry', { hidden: !(on && s && s.ssid && s.state !== 'connected') });
    bw.patch('su-retry', s && s.ssid ? (s.ap_only ? 'Join "' + s.ssid + '" again' : 'Try "' + s.ssid + '" again') : 'Try saved WiFi again');
    bw.patch('su-aponly', { disabled: !on || !s || !!s.ap_only });
    bw.patch('su-aponly', s && s.ap_only ? 'On its own network only' : 'Use its own network only');
    if (on) bw.mount('#su-facts', [fact('Bluetooth', bt), fact('Camera', cameraText(s)), fact('Frame rate', rateText(s)), fact('WiFi', wifi), fact('Camera app', app)]);
    else bw.clear('#su-facts');
    // Bluetooth slows WiFi; by default it turns itself off once WiFi is up and nothing is connected.
    if (!on || !s) return bw.clear('#su-bleopt');
    bw.mount('#su-bleopt', { t: 'div', a: { class: 'ps_bleopt' }, c: [
      { t: 'label', a: { class: 'ps_check' }, c: [
        { t: 'input', a: { type: 'checkbox', id: 'su-always', checked: s.always ? 'checked' : undefined, onchange: function (e) { setAlways(e.target.checked); } } },
        ' Keep Bluetooth on after a restart (photos and console over Bluetooth any time; WiFi runs slower)'] },
      !s.always && s.state === 'connected'
        ? { t: 'span', c: [' · ', { t: 'a', a: { href: '#', onclick: function (e) { e.preventDefault(); restart(); } }, c: 'Restart the camera' }, ' to give WiFi its full speed now (after you disconnect, Bluetooth turns itself off within a few minutes anyway)'] }
        : null
    ] });
  }

  // What the camera says it is. Older firmware sends only the sensor name.
  // Which network the camera is on: the saved one it joins (station), its own (access point), or both.
  function wifiText(s, apName) {
    var t;
    if (s.ap_only) return 'on its own network only, ' + (s.ap_name || apName) + ', at http://192.168.4.1/' + (s.ssid ? '; "' + s.ssid + '" stays saved, not tried (Join it again below)' : '');
    if (s.state === 'connected') t = 'joined "' + s.ssid + '", its saved network' + (s.rssi ? ' (' + s.rssi + ' dBm' + (s.rssi < -80 ? ', weak' : '') + ')' : '');
    else if (s.ssid) t = 'not on "' + s.ssid + '"' + (s.why ? ': ' + s.why : '') + '. ' + (s.retry_s === 0
      ? 'Retries are paused while someone is on its own network'
      : 'It keeps trying with the saved password every ' + (s.retry_s || 30) + ' s' + (s.ap ? ' (less often while its own network is on)' : ''));
    else t = 'no network saved: choose one below';
    if (s.ap) t += '. It also serves its own network, ' + (s.ap_name || apName) + ', at http://192.168.4.1/ (password: the one you set, or wifi status on USB)' + (s.state === 'connected' ? '; closing it soon, as it is back on WiFi' : '');
    return t;
  }

  function cameraText(s) {
    if (!s) return '–';
    if (!s.camera || s.camera === 'none') return 'no camera found' + (s.board ? ' on ' + s.board : '');
    return s.camera + (s.board ? ' on ' + s.board : '') +
      (s.res ? ' · photos ' + s.res.replace('x', '×') + (s.max && s.max !== s.res ? ' (up to ' + s.max.replace('x', '×') + ')' : '') : '') +
      (s.video ? ' · video ' + s.video.replace('x', '×') : '');
  }
  // Measured, never promised: the camera's own rate, what WiFi viewers get, and what
  // Bluetooth delivered for the last photo this page took.
  function rateText(s) {
    if (!s || s.fps === undefined) return '–';
    var parts = [];
    parts.push('camera ' + s.fps.toFixed(1) + ' fps' + (s.idle ? ' (idle: it speeds up to ' + (s.target || 'full') + ' fps when watched)' : ' (target ' + (s.target || 'as fast as it can') + ')'));
    if (s.state === 'connected') parts.push(s.viewers ? 'WiFi stream ' + s.sent.toFixed(1) + ' fps to ' + s.viewers + ' viewer' + (s.viewers > 1 ? 's' : '') : 'WiFi stream: nobody watching');
    if (lastPhoto) parts.push('Bluetooth photo ' + lastPhoto.w + '×' + lastPhoto.h + ' in ' + lastPhoto.secs.toFixed(1) + ' s (' + (1 / lastPhoto.secs).toFixed(1) + ' fps)');
    else parts.push('Bluetooth: take a photo to measure');
    return parts.join(' · ');
  }

  async function setAlways(on) {
    if (!(await canChange())) return render();
    try { await write('cmd', on ? 'always on' : 'always off'); act('Keep Bluetooth on: ' + (on ? 'on' : 'off'), 'ble always ' + (on ? 'on' : 'off')); setTimeout(readStatus, 600); } catch (e) { say('Write failed: ' + e.message); }
  }
  async function restart() {
    if (!(await canChange())) return;
    if (!confirm('Restart the camera? This page loses its Bluetooth link; the camera comes back on WiFi in a few seconds.')) return;
    try { await write('cmd', 'restart'); act('Restart the camera', 'reboot'); say('Restarting. Open the camera\'s app below once it is back on WiFi.'); } catch (e) { say('Write failed: ' + e.message); }
  }
  function fact(k, v) { return { t: 'div', a: { class: 'ps_fact' }, c: [{ t: 'span', a: { class: 'ps_fact_k' }, c: k }, { t: 'span', c: v }] }; }

  async function connect() {
    try {
      dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [SVC] }], optionalServices: [SVC, PH, NUS] });
      dev.addEventListener('gattserverdisconnected', function () {
        chars = {}; ph = {}; rx = null;
        out('\n(disconnected)\n');
        say('Bluetooth disconnected.');
        render();
      });
      say('Connecting to ' + dev.name + '…');
      var gatt = await dev.gatt.connect();
      var svc = await gatt.getPrimaryService(SVC);
      for (var k in CH) chars[k] = await svc.getCharacteristic(CH[k]);
      // A notification can be cut to the BLE MTU, so treat it as a nudge and read the full value.
      await chars.status.startNotifications();
      chars.status.addEventListener('characteristicvaluechanged', readStatus);
      await readStatus();
      say('');
      try {
        var p = await gatt.getPrimaryService(PH);
        for (var j in PH_CH) ph[j] = await p.getCharacteristic(PH_CH[j]);
        await ph.info.startNotifications();
        ph.info.addEventListener('characteristicvaluechanged', photoInfo);
        await ph.data.startNotifications();
        ph.data.addEventListener('characteristicvaluechanged', photoData);
        bw.patch('su-photo-msg', '');
      } catch (e) { ph = {}; bw.patch('su-photo-msg', 'This camera\'s firmware has no Bluetooth photos.'); }
      try {
        var nus = await gatt.getPrimaryService(NUS);
        rx = await nus.getCharacteristic(NUS_RX);
        var tx = await nus.getCharacteristic(NUS_TX);
        await tx.startNotifications();
        tx.addEventListener('characteristicvaluechanged', function (e) { out(dec.decode(e.target.value)); });
        out('Connected to ' + dev.name + '. Type help.\n');
        await rx.writeValueWithoutResponse(enc.encode('\n'));
      } catch (e) { out('(no Bluetooth console: ' + e.message + ')\n'); }
      render();
    } catch (e) { say('Bluetooth: ' + e.message); render(); }
  }

  function disconnect() { if (connected()) dev.gatt.disconnect(); }

  // The rates change all the time but the camera notifies only on changes: read every few
  // seconds while connected (not during a photo, which needs the radio).
  var lastPhoto = null;
  setInterval(function () { if (connected() && !job && !document.hidden) readStatus(); }, 4000);

  async function readStatus() {
    if (!chars.status) return null;
    var s;
    try { s = JSON.parse(dec.decode(await chars.status.readValue())); } catch (e) { return null; }
    last = s;
    if (s.refused) say(CLOSED);
    if (s.ssid && !val('su-ssid')) setVal('su-ssid', s.ssid);
    bw.patch('su-window', s.setup === false ? 'Setup window: closed. Hold BOOT on the camera for 3 seconds to change WiFi.' : s.setup ? 'Setup window: open.' : '');
    if (s.state === 'connected' && s.ip) remember({ name: dev.name, ip: s.ip, host: s.host ? s.host + '.local' : '', ssid: s.ssid, seen: Date.now() });
    if (s.scanning === undefined && scanTimer) { clearTimeout(scanTimer); scanTimer = null; showNets(); }
    render();
    return s;
  }

  async function canChange() {
    if (!chars.cmd) { say('Connect over Bluetooth first.'); return false; }
    var s = await readStatus();
    if (s && s.setup === false) { say(CLOSED); return false; }
    return true;
  }

  async function write(ch, text) { await chars[ch].writeValueWithResponse(enc.encode(text)); }

  // ---------------- WiFi ----------------
  async function scan() {
    if (!(await canChange())) return;
    bw.patch('su-scan-state', 'scanning…');
    try { await write('cmd', 'scan'); act('Scan for networks', 'wifi scan'); } catch (e) { bw.patch('su-scan-state', ''); return say('Write failed: ' + e.message); }
    scanTimer = setTimeout(showNets, 8000);   // fallback if the notification is missed
  }

  async function showNets() {
    scanTimer = null;
    bw.patch('su-scan-state', '');
    var list = [];
    try { list = JSON.parse(dec.decode(await chars.nets.readValue())); } catch (e) { /* empty */ }
    bw.mount('#su-nets', list.length ? list.map(function (n) {
      return { t: 'button', a: { type: 'button', class: 'ps_btn ps_btn_dark', onclick: function () { setVal('su-ssid', n[0]); bw.el('su-pass').focus(); } },
        c: [{ t: 'span', c: n[0] }, { t: 'span', a: { class: 'ps_muted' }, c: (n[2] ? '🔒 ' : '') + n[1] + ' dBm' + (n[1] < -80 ? ' · weak' : '') }] };
    }) : { t: 'span', a: { class: 'ps_muted' }, c: 'No networks found.' });
  }

  async function save() {
    var ssid = val('su-ssid'), pass = val('su-pass');
    if (!ssid) return say('Enter a network name.');
    if (!(await canChange())) return;
    try {
      await write('ssid', ssid);
      await write('pass', pass);
      await write('cmd', 'connect');
      act('Save and connect', 'wifi connect "' + ssid + '"' + (pass ? ' ********' : ''));
      setVal('su-pass', '');
      say('Sent. Waiting for the camera to join "' + ssid + '"…');
    } catch (e) { say('Write failed: ' + e.message + '. Is the setup window still open? Hold BOOT on the camera for 3 seconds.'); }
  }

  // Rejoin the saved network now, with its saved password (the camera also tries every 30 s).
  async function retry() {
    if (!(await canChange())) return;
    var ssid = last && last.ssid;
    if (!ssid) return say('No WiFi is saved: choose a network and Save and connect.');
    try {
      await write('cmd', 'retry');
      act('Try "' + ssid + '" again', 'wifi connect');
      say('Trying "' + ssid + '" again with its saved password…');
    } catch (e) { say('Write failed: ' + e.message); }
  }

  // A new password for the camera's own network: the password characteristic carries it, then
  // the command applies it (the camera restarts its access point with it at once).
  async function setApPass() {
    var pw = val('su-appass');
    if (pw.length < 8 || pw.length > 63) return say('The access point password needs 8 to 63 characters.');
    if (!(await canChange())) return;
    try {
      await write('pass', pw);
      await write('cmd', 'ap password');
      act('Set access point password', 'wifi ap password ********');
      setVal('su-appass', '');
      say(last && last.ap ? 'Saved: the camera\'s own network restarts with the new password now. Join it again with that password.'
        : 'Saved: the camera\'s own network uses it when it starts.');
    } catch (e) { say('Write failed: ' + e.message + '. Is the setup window still open? Hold BOOT on the camera for 3 seconds.'); }
  }

  // Its own network only: the saved network stays saved, and Try/Join again goes back to it.
  async function apOnly() {
    if (!(await canChange())) return;
    var ssid = last && last.ssid;
    if (!confirm('The camera serves only its own network' + (ssid ? ' and leaves "' + ssid + '", which stays saved' : '') + '. Go ahead?')) return;
    try {
      await write('cmd', 'ap only');
      act('Use its own network only', 'wifi ap only');
      say('Switching to its own network' + (ssid ? '; "' + ssid + '" stays saved' : '') + '…');
      setTimeout(readStatus, 1500);
    } catch (e) { say('Write failed: ' + e.message); }
  }

  async function forget() {
    if (!(await canChange())) return;
    var ssid = last && last.ssid;
    if (!ssid) return say('No WiFi is saved, so there is nothing to forget.');
    if (!confirm('Forget "' + ssid + '"? The camera leaves that network and starts its own access point.')) return;
    try {
      await write('cmd', 'forget');
      act('Forget saved WiFi', 'wifi forget');
      say('Forgetting "' + ssid + '"…');
      setTimeout(readStatus, 1500);
    } catch (e) { say('Write failed: ' + e.message); }
  }

  // ---------------- a photo over Bluetooth ----------------
  var job = null;          // { t0, asm }
  var infoWaiters = [];

  async function photoInfo() {
    var i;
    try { i = JSON.parse(dec.decode(await ph.info.readValue())); } catch (e) { return; }
    var w = infoWaiters.slice();
    infoWaiters = [];
    w.forEach(function (f) { f(i); });
  }
  function nextInfo(states, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('the camera did not answer')); }, ms || 15000);
      (function wait() {
        infoWaiters.push(function (i) {
          if (states.indexOf(i.state) >= 0 || i.state === 'error') { clearTimeout(timer); resolve(i); } else wait();
        });
      })();
    });
  }
  function photoData(e) {
    if (!job) return;
    var v = e.target.value;
    // Pieces can arrive before the info that says how big the photo is: keep them.
    if (!job.asm) { job.early.push(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength))); return; }
    job.asm.add(v);
    var a = job.asm, dt = (performance.now() - job.t0) / 1000;
    bw.patch('su-photo-bar', { style: 'width:' + Math.round(a.progress() * 100) + '%' });
    bw.patch('su-photo-msg', Math.round(a.count / 1024) + ' of ' + Math.round(a.size / 1024) + ' KB · ' + (a.count / 1024 / Math.max(dt, 0.01)).toFixed(1) + ' KB/s');
  }
  async function ctrl(text) { await ph.ctrl.writeValueWithResponse(enc.encode(text)); }

  async function snap() {
    if (!ph.ctrl) return bw.patch('su-photo-msg', 'Connect over Bluetooth first.');
    if (job) return;
    job = { t0: performance.now(), early: [] };
    render();
    bw.patch('su-photo-bar', { style: 'width:0%' });
    try {
      var pw = val('su-photo-pass');
      if (pw) {
        var waitAuth = nextInfo(['ready']);
        await ctrl('auth ' + pw);
        var a = await waitAuth;
        if (a.state === 'error') throw new Error(a.error);
      }
      bw.patch('su-photo-msg', 'Taking a photo…');
      var waitStart = nextInfo(['sending']);
      await ctrl('snap');
      var info = await waitStart;
      if (info.state === 'error') {
        if (/password/.test(info.error)) bw.patch('su-photo-auth', { hidden: false });
        throw new Error(info.error);
      }
      job.asm = new PixelbratBlePhoto.Assembler(info.size, info.crc);
      job.early.forEach(function (p) { job.asm.add(p); });
      job.early = [];
      var done = await nextInfo(['sent'], 120000);
      if (done.state === 'error') throw new Error(done.error);
      // Ask again for anything the radio dropped, a few times.
      for (var round = 0; round < 6 && !job.asm.complete(); round++) {
        var miss = job.asm.missing(1)[0];
        var waitSent = nextInfo(['sent'], 30000);
        await ctrl('resend ' + miss[0] + ' ' + miss[1]);
        var r = await waitSent;
        if (r.state === 'error') throw new Error(r.error);
      }
      if (!job.asm.complete()) throw new Error('pieces still missing after retries; try again closer to the camera');
      if (!job.asm.ok()) throw new Error('the photo arrived damaged (CRC mismatch); try again');
      var secs = (performance.now() - job.t0) / 1000;
      showPhoto(job.asm.bytes, info, secs);
      act('Take a photo: ' + info.width + '×' + info.height + ', ' + Math.round(info.size / 1024) + ' KB in ' + secs.toFixed(1) + ' s, checked', 'cam capture');
    } catch (e) {
      bw.patch('su-photo-msg', 'Photo: ' + e.message);
      act('Take a photo: failed, ' + e.message, 'cam capture');
    } finally {
      job = null;
      render();
    }
  }

  function showPhoto(bytes, info, secs) {
    var old = bw.el('su-photo-img').getAttribute('src');
    if (old && old.indexOf('blob:') === 0) URL.revokeObjectURL(old);
    var url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    bw.patch('su-photo-img', { src: url, hidden: false });
    bw.patch('su-photo-dl', { href: url, hidden: false,
      download: (dev ? dev.name : 'pixelbrat') + '-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.jpg' });
    lastPhoto = { w: info.width, h: info.height, secs: secs };
    bw.patch('su-photo-bar', { style: 'width:100%' });
    bw.patch('su-photo-msg', info.width + '×' + info.height + ' · ' + Math.round(info.size / 1024) + ' KB in ' + secs.toFixed(1) + ' s (' +
      (info.size / 1024 / secs).toFixed(1) + ' KB/s) · checked');
  }

  // ---------------- the camera's own app, on the same WiFi ----------------
  function remembered() { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { return null; } }
  function remember(c) {
    try { localStorage.setItem(STORE, JSON.stringify(c)); } catch (e) { /* private mode */ }
    if (!val('su-addr')) setVal('su-addr', c.ip);
    showRemembered();
  }
  function showRemembered() {
    var c = remembered();
    if (!c || !c.ip) return bw.clear('#su-last');
    var url = 'http://' + c.ip + '/';
    bw.mount('#su-last', { t: 'p', a: { class: 'ps_small ps_muted' }, c: [
      'Last seen: ' + c.name + ' at ', { t: 'a', a: { href: url, target: '_blank', rel: 'noopener' }, c: url },
      (c.host ? ' (' + c.host + ')' : '') + (c.ssid ? ' on "' + c.ssid + '"' : '') + ', ' + new Date(c.seen).toLocaleString() + '. ',
      { t: 'a', a: { href: '#', onclick: function (e) { e.preventDefault(); try { localStorage.removeItem(STORE); } catch (x) { /* ignore */ } showRemembered(); } }, c: 'Forget' }
    ] });
  }
  function openApp(addr) {
    addr = (addr || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!addr) return bw.patch('su-open-msg', 'Enter the camera\'s address, for example 192.168.1.40 or pixelbrat-f99e34.local');
    if (!/^[a-z0-9.\-:[\]]+$/i.test(addr)) return bw.patch('su-open-msg', 'That does not look like an address.');
    bw.patch('su-open-msg', '');
    window.open('http://' + addr + '/', '_blank', 'noopener');
  }

  // ---------------- the Bluetooth console (Nordic UART service) ----------------
  // What a button just did, in the console, with the command that does the same there. The
  // camera tells its other consoles (USB, the web app's Terminal) itself.
  function act(what, cmd) { term.note(what + (cmd ? '  (console: ' + cmd + ')' : '')); }
  function out(s) {
    term.write(s);
  }
  async function send(line) {
    term.follow();
    // Show what was typed after the prompt, as a terminal does. The camera does not echo over
    // Bluetooth (BLE terminal apps show what they send themselves), and a local echo is instant.
    term.write(line + '\n');
    if (line.trim()) { hist.push(line); if (hist.length > 100) hist.shift(); }
    hpos = -1;
    if (!rx) { out('(connect first)\n'); return; }
    // The BLE MTU can be small: send in 20-byte pieces.
    var bytes = enc.encode(line + '\n');
    for (var i = 0; i < bytes.length; i += 20) await rx.writeValueWithoutResponse(bytes.slice(i, i + 20));
  }
})();
