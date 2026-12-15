/* Pixelbrat Connect page: several cameras over Web Bluetooth at once.
 *
 * Each camera is added through the browser's own device picker (a click each: a page cannot
 * pick devices by itself), and gets a card with its state and status. "Photo from all" takes
 * a photo from every connected camera over the photo service. One PixelbratBle.Link per
 * camera (docs/js/blecam.js), each with its own PixelbratBlePhoto.Session, so the
 * connections share nothing but the radio. The one-camera section above (setup.js) is
 * separate: a camera connected there is not added here.
 */
(function () {
  'use strict';
  var B = PixelbratBle;
  var cams = [];          // { n, link, state: 'connecting' | 'on' | 'retrying' | 'lost', removing, retrying, quiet, url, why }
  var seq = 0, running = false;

  /* One after another, or several at once? On paper, two at a time is fastest; here is why.
   * A Bluetooth photo spends its time in three ways:
   *  1. the camera takes and encodes the picture (up to a second at a large photo size); the
   *     radio is idle meanwhile;
   *  2. the pieces stream at 30 to 45 KB/s on one link (measured, one camera);
   *  3. each lost piece costs a round trip (`resend`, wait for `sent`), again mostly waiting.
   * One after another, every camera's 1 and 3 add up, with the radio idle. And 2 is not limited
   * by the radio's capacity: the camera sends only while its Bluetooth stack has free buffers
   * (pumpPhoto in src/ble.cpp), so a link moves as many pieces as the computer gives it
   * connection events, which is far below what a 1 Mbit/s radio carries. A second link mostly
   * fills air time the first leaves unused, and its 1 and 3 overlap the other's 2.
   * With more links the computer's adapter has to fit every link's connection events into the
   * same time, so each link gets fewer, more pieces are dropped and each drop costs a round
   * trip: beyond two or three the total gains little, every camera's own time stretches, and
   * how much depends on the adapter. Hence two at a time by default, a choice of one or all,
   * and the page shows the measured times so you can compare on your own computer. These
   * numbers have not been measured with several cameras. A side benefit of running together:
   * the photos are taken closer in time. */
  var AT_ONCE = [['2', 'Two at a time'], ['1', 'One after another'], ['0', 'All at once']];

  function say(t) { bw.patch('mc-msg', t || ''); }
  function val(id) { var e = bw.el(id); return e ? e.value : ''; }
  function btn(id, text, onclick, kind, attrs) {
    return { t: 'button', a: Object.assign({ type: 'button', id: id, class: 'ps_btn ps_btn_' + (kind || 'dark'), onclick: onclick }, attrs), c: text };
  }
  function now() { return performance.now(); }
  function on(c) { return c.state === 'on' && c.link.connected(); }
  function busy(c) { return !!(c.link.photos && c.link.photos.busy()); }
  function id(c, part) { return 'mc-c' + c.n + (part ? '-' + part : ''); }

  function build(ble) {
    bw.mount('#mc-ui', [
      { t: 'div', a: { class: 'ps_actions ps_cam_bar' }, c: [
        btn('mc-add', 'Add a camera', add, 'primary', { disabled: !ble }),
        btn('mc-all', 'Photo from all', photoAll, 'dark', { disabled: true }),
        { t: 'label', a: { class: 'ps_cam_at', for: 'mc-at' }, c: ['Photos',
          { t: 'select', a: { id: 'mc-at', class: 'ps_input ps_cam_sel' }, c: AT_ONCE.map(function (o) { return { t: 'option', a: { value: o[0] }, c: o[1] }; }) }] },
        { t: 'span', a: { id: 'mc-count', class: 'ps_muted ps_small' } }] },
      { t: 'div', a: { id: 'mc-auth', class: 'ps_field', hidden: true }, c: [
        { t: 'label', a: { for: 'mc-pass' }, c: { t: 'span', c: 'These cameras have a web password; photos need it too (one password for all)' } },
        { t: 'input', a: { id: 'mc-pass', type: 'password', class: 'ps_input', autocomplete: 'off', spellcheck: 'false' } }] },
      { t: 'div', a: { id: 'mc-msg', class: 'ps_status', role: 'status' } },
      { t: 'p', a: { id: 'mc-empty', class: 'ps_muted ps_small' }, c: ble ? 'No cameras yet. Add a camera, pick it in the browser\'s list, then add the next.'
        : 'This browser has no Web Bluetooth: use Chrome or Edge.' },
      { t: 'div', a: { id: 'mc-grid', class: 'ps_camgrid' } }]);
    renderAll();
  }

  document.addEventListener('DOMContentLoaded', function () {
    build(!!(navigator.bluetooth && navigator.bluetooth.requestDevice));
    // Leaving the page ends every Bluetooth link: ask first.
    addEventListener('beforeunload', function (e) { if (cams.some(function (c) { return c.link.connected(); })) { e.preventDefault(); e.returnValue = ''; } });
  });

  // ---------------- the cards ----------------
  function card(c) {
    var name = c.link.name;
    return { t: 'article', a: { id: id(c), class: 'ps_cam', 'aria-labelledby': id(c, 'name') }, c: [
      { t: 'div', a: { class: 'ps_cam_head' }, c: [
        { t: 'span', a: { id: id(c, 'dot'), class: 'ps_dot ps_dot_sim', 'aria-hidden': 'true' } },
        { t: 'div', a: { class: 'ps_cam_title' }, c: [
          { t: 'h3', a: { id: id(c, 'name') }, c: name },
          { t: 'div', a: { id: id(c, 'state'), class: 'ps_small ps_muted', role: 'status' }, c: 'connecting…' }] }] },
      { t: 'div', a: { id: id(c, 'facts'), class: 'ps_cam_facts ps_small' } },
      { t: 'div', a: { class: 'ps_actions' }, c: [
        btn(id(c, 'snap'), 'Photo', function () { photoOne(c).catch(function () { /* shown on the card */ }); }, 'primary', { disabled: true }),
        { t: 'a', a: { id: id(c, 'app'), class: 'ps_btn ps_btn_dark', target: '_blank', rel: 'noopener', hidden: true }, c: 'Open its web app ↗' },
        btn(id(c, 'again'), 'Reconnect', function () { reconnect(c, [0]); }, 'dark', { hidden: true }),
        btn(id(c, 'rm'), 'Remove', function () { remove(c); }, 'dark', { title: 'Disconnect and remove from the list', 'aria-label': 'Disconnect and remove ' + name })] },
      { t: 'div', a: { class: 'ps_progress', 'aria-hidden': 'true' }, c: { t: 'div', a: { id: id(c, 'bar'), class: 'ps_progress_bar', style: 'width:0%' } } },
      { t: 'div', a: { id: id(c, 'msg'), class: 'ps_status' } },
      { t: 'img', a: { id: id(c, 'img'), class: 'ps_photo', alt: 'Photo from ' + name, hidden: true } },
      { t: 'a', a: { id: id(c, 'dl'), class: 'ps_btn ps_btn_dark ps_cam_dl', hidden: true }, c: 'Download' }] };
  }

  function stateText(c) {
    if (c.state === 'connecting') return 'connecting…';
    if (c.state === 'retrying') return 'link lost: connecting again (' + c.attempt + ' of ' + c.attempts + ')…';
    if (c.state === 'lost') return 'not connected' + (c.why ? ': ' + c.why : '');
    if (busy(c)) return 'connected · taking a photo';
    return 'connected over Bluetooth';
  }

  function row(k, v) { return { t: 'div', c: [{ t: 'span', a: { class: 'ps_fact_k' }, c: k }, ' ', { t: 'span', c: v }] }; }

  function render(c) {
    if (c.removing) return;
    var s = c.link.status, live = on(c), url = live ? B.appUrl(s) : '';
    bw.patch(id(c, 'dot'), { class: 'ps_dot ' + (live ? 'ps_dot_on' : c.state === 'lost' ? 'ps_dot_off' : 'ps_dot_sim') });
    bw.patch(id(c, 'state'), stateText(c));
    bw.patch(id(c, 'snap'), { disabled: !live || !c.link.photos || busy(c) || running });
    bw.patch(id(c, 'again'), { hidden: c.state !== 'lost' });
    bw.patch(id(c, 'app'), url ? { href: url, hidden: false } : { hidden: true });
    bw.mount('#' + id(c, 'facts'), s ? [row('Camera', B.cameraText(s)), row('WiFi', B.wifiShort(s)),
      row('Firmware', (s.fw || '–') + (live && !c.link.photos ? ' (no Bluetooth photos)' : ''))] : null);
  }

  function renderAll() {
    var n = cams.filter(on).length, ble = !!(navigator.bluetooth && navigator.bluetooth.requestDevice);
    bw.patch('mc-add', { disabled: !ble });
    bw.patch('mc-all', { disabled: running || !cams.some(function (c) { return on(c) && c.link.photos && !busy(c); }) });
    bw.patch('mc-at', { disabled: running });
    bw.patch('mc-count', cams.length ? n + ' of ' + cams.length + ' connected' : '');
    bw.patch('mc-empty', { hidden: cams.length > 0 });
    cams.forEach(render);
  }

  // ---------------- adding, losing and removing cameras ----------------
  async function add() {
    var dev;
    try { dev = await navigator.bluetooth.requestDevice(B.request()); } catch (e) {
      // NotFoundError: the picker was closed, or nothing was chosen.
      return say(e.name === 'NotFoundError' ? '' : 'Bluetooth: ' + e.message);
    }
    if (cams.some(function (c) { return c.link.dev === dev || c.link.dev.id === dev.id; })) return say(dev.name + ' is in the list already.');
    if (dev.gatt && dev.gatt.connected) return say(dev.name + ' is connected in the one-camera section above. Disconnect it there first, then add it here.');
    say('');
    var c = { n: ++seq, state: 'connecting' };
    c.link = new B.Link(dev, { onStatus: function () { render(c); }, onClose: function () { dropped(c); } });
    cams.push(c);
    bw.append('#mc-grid', card(c));
    renderAll();
    try {
      await c.link.open();
      c.state = 'on'; c.why = '';
    } catch (e) {
      c.state = 'lost'; c.why = e.message;
      quiet(c);
      say('Could not connect to ' + c.link.name + ': ' + e.message +
        (cams.filter(on).length >= 3 ? '. The computer\'s Bluetooth adapter may be at its limit: remove a camera and try again.' : ''));
    }
    renderAll();
  }

  // A link that failed half way is closed without counting as a loss (its disconnect event
  // comes later, and only if it was connected).
  function quiet(c) { if (c.link.connected()) { c.quiet = true; c.link.dev.gatt.disconnect(); } }

  // The camera went away (out of range, restarted, switched off): try again a few times,
  // which needs no picker for a device chosen on this page, then mark it lost.
  function dropped(c) {
    if (c.quiet) { c.quiet = false; return; }
    if (c.removing || c.retrying) return;
    renderAll();
    reconnect(c, [1000, 3000, 6000]);
  }

  async function reconnect(c, waits) {
    if (c.retrying || c.removing) return;
    c.retrying = true;
    c.attempts = waits.length;
    for (var i = 0; i < waits.length && !c.removing; i++) {
      c.state = 'retrying'; c.attempt = i + 1;
      renderAll();
      await new Promise(function (r) { setTimeout(r, waits[i]); });
      if (c.removing) break;
      try { await c.link.open(); c.state = 'on'; c.why = ''; break; } catch (e) {
        c.why = 'out of range, switched off or its Bluetooth is off';
        quiet(c);
      }
    }
    if (c.state !== 'on') c.state = 'lost';
    c.retrying = false;
    renderAll();
  }

  function remove(c) {
    c.removing = true;
    c.link.close();
    if (c.url) URL.revokeObjectURL(c.url);
    bw.remove(id(c));
    cams.splice(cams.indexOf(c), 1);
    renderAll();
  }

  // The status's rates change all the time, and the camera notifies only on changes: read each
  // camera every few seconds, one after another, and not while photos need the radio.
  setInterval(async function () {
    if (running || document.hidden) return;
    for (var i = 0; i < cams.length; i++) if (on(cams[i]) && !busy(cams[i])) await cams[i].link.readStatus();
  }, 4000);

  // ---------------- photos ----------------
  async function photoOne(c) {
    var t0 = now(), when = null;
    bw.patch(id(c, 'bar'), { style: 'width:0%' });
    bw.patch(id(c, 'msg'), 'Waiting…');
    try {
      if (!c.link.photos) throw new Error('this camera\'s firmware has no Bluetooth photos');
      var p = c.link.photos.take({
        password: val('mc-pass'),
        onState: function () { when = new Date(); bw.patch(id(c, 'msg'), 'Taking a photo…'); render(c); },
        onProgress: function (a, dt) {
          bw.patch(id(c, 'bar'), { style: 'width:' + Math.round(a.progress() * 100) + '%' });
          bw.patch(id(c, 'msg'), Math.round(a.count / 1024) + ' of ' + Math.round(a.size / 1024) + ' KB · ' + (a.count / 1024 / Math.max(dt, 0.01)).toFixed(1) + ' KB/s');
        }
      });
      renderAll();
      var r = await p;
      show(c, r, when || new Date());
      return r;
    } catch (e) {
      if (e.password) bw.patch('mc-auth', { hidden: false });
      bw.patch(id(c, 'msg'), 'Photo: ' + e.message + ' (' + ((now() - t0) / 1000).toFixed(1) + ' s)');
      throw e;
    } finally {
      renderAll();
    }
  }

  function show(c, r, when) {
    if (c.url) URL.revokeObjectURL(c.url);
    c.url = URL.createObjectURL(new Blob([r.bytes], { type: 'image/jpeg' }));
    var stamp = when.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    bw.patch(id(c, 'img'), { src: c.url, hidden: false });
    bw.patch(id(c, 'dl'), { href: c.url, hidden: false, download: c.link.name + '-' + stamp + '.jpg' });
    bw.patch(id(c, 'bar'), { style: 'width:100%' });
    bw.patch(id(c, 'msg'), 'Taken ' + when.toLocaleTimeString() + ' · ' + r.info.width + '×' + r.info.height + ' · ' +
      Math.round(r.info.size / 1024) + ' KB in ' + r.secs.toFixed(1) + ' s (' + (r.info.size / 1024 / r.secs).toFixed(1) + ' KB/s) · checked');
  }

  async function photoAll() {
    var list = cams.filter(function (c) { return on(c) && c.link.photos && !busy(c); });
    if (!list.length) return say('No connected camera can take a photo right now.');
    var limit = +val('mc-at') || list.length;
    var how = limit >= list.length ? (list.length > 1 ? 'all at once' : '') : limit === 1 ? 'one after another' : limit + ' at a time';
    running = true;
    list.forEach(function (c) { bw.patch(id(c, 'msg'), 'Waiting for its turn…'); bw.patch(id(c, 'bar'), { style: 'width:0%' }); });
    say('Taking ' + list.length + ' photo' + (list.length > 1 ? 's' : '') + (how ? ', ' + how : '') + '…');
    renderAll();
    var t0 = now();
    var res = await B.eachLimited(list, limit, photoOne);
    var secs = (now() - t0) / 1000, ok = res.filter(function (r) { return r.ok; });
    var kb = ok.reduce(function (n, r) { return n + r.value.info.size; }, 0) / 1024;
    running = false;
    say(ok.length + ' of ' + list.length + ' photo' + (list.length > 1 ? 's' : '') + ' in ' + secs.toFixed(1) + ' s' + (how ? ', ' + how : '') +
      (ok.length ? ' · ' + Math.round(kb) + ' KB, ' + (kb / secs).toFixed(1) + ' KB/s in all' : '') +
      (ok.length < list.length ? '. See each camera for what went wrong.' : ''));
    renderAll();
  }
})();
