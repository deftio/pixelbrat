/* Pixelbrat hub: the multiview page. Every camera's live picture, state and actions, from one page.
 *
 * Talks only to the hub that serves it (same origin, no camera passwords or tokens here):
 *   GET  /hub/api/cameras                    every camera and its state
 *   POST /hub/api/snap|sync|timelapse|match|pull|discover
 *   GET  /cam/<key>/frame.jpg?after=<seq>    the next frame from the hub's one stream per camera
 *   GET  /cam/<key>/stream                   the MJPEG stream (for a tab of its own, VLC, ffplay)
 * Built with bitwrench (TACO objects, bw.mount, bw.patch); styles are data (bw.css). Classes: ph_.
 */
(function () {
  'use strict';

  var S = { cams: [], keys: '', ids: {}, n: 0, loops: {}, gap: 0, busy: {} };
  var mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  // =====================================================================================
  // Styles (the camera app's colours: docs/js/app.js)
  // =====================================================================================

  var LIGHT = {
    '--ph-bg': '#f4f6fa', '--ph-surface': '#ffffff', '--ph-surface-2': '#eef2f7', '--ph-text': '#121826', '--ph-muted': '#5b6478',
    '--ph-border': 'rgba(15,23,42,.10)', '--ph-accent': '#0891b2', '--ph-ok': '#15803d', '--ph-warn': '#b45309', '--ph-bad': '#dc2626', '--ph-stage': '#0b1020'
  };
  var DARK = {
    '--ph-bg': '#0b1020', '--ph-surface': '#121a2e', '--ph-surface-2': '#18223a', '--ph-text': '#e6edf7', '--ph-muted': '#93a0b8',
    '--ph-border': 'rgba(255,255,255,.08)', '--ph-accent': '#22d3ee', '--ph-ok': '#4ade80', '--ph-warn': '#fbbf24', '--ph-bad': '#f87171', '--ph-stage': '#05070d'
  };
  var RULES = {
    ':root': LIGHT, 'html.bw_theme_alt': DARK,
    'html, body': { margin: 0, background: 'var(--ph-bg)', color: 'var(--ph-text)', font: '14.5px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
    '.ph_app *': { boxSizing: 'border-box' },
    '.ph_app a': { color: 'var(--ph-accent)' },
    '.ph_app [hidden]': { display: 'none !important' },
    '.ph_app :focus-visible': { outline: '2px solid var(--ph-accent)', outlineOffset: '2px' },
    '.ph_top': { position: 'sticky', top: 0, zIndex: 20, background: '#0a0e1a', color: '#e6edf7', borderBottom: '1px solid rgba(255,255,255,.07)' },
    '.ph_top_in': { display: 'flex', alignItems: 'center', gap: '12px', padding: '0 16px', height: '54px' },
    '.ph_brand': { display: 'flex', alignItems: 'center', gap: '9px', fontWeight: 700, fontSize: '17px', color: '#fff', whiteSpace: 'nowrap' },
    '.ph_brand img': { width: '28px', height: '28px' },
    '.ph_spacer': { flex: 1 },
    '.ph_chip': { fontSize: '12px', padding: '3px 9px', borderRadius: '999px', background: 'rgba(127,140,170,.16)', whiteSpace: 'nowrap', fontFamily: mono },
    '.ph_chip.ph_on': { background: 'rgba(34,211,238,.16)', color: 'var(--ph-accent)' },
    '.ph_chip.ph_rec': { background: 'rgba(239,68,68,.2)', color: 'var(--ph-bad)' },
    '.ph_chip.ph_off': { background: 'rgba(248,113,113,.14)', color: 'var(--ph-bad)' },
    '.ph_chip.ph_warn': { background: 'rgba(251,191,36,.14)', color: 'var(--ph-warn)' },
    '.ph_icon_btn': { width: '34px', height: '34px', borderRadius: '8px', border: '1px solid rgba(255,255,255,.14)', background: 'transparent', color: '#d7deea', cursor: 'pointer', fontSize: '15px' },
    '.ph_main': { padding: '14px 16px 40px', maxWidth: '1600px', margin: '0 auto' },
    '.ph_bar': { display: 'flex', flexWrap: 'wrap', gap: '10px 18px', alignItems: 'center', background: 'var(--ph-surface)', border: '1px solid var(--ph-border)',
      borderRadius: '12px', padding: '10px 14px', marginBottom: '12px' },
    '.ph_group': { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' },
    '.ph_group_label': { fontSize: '12px', color: 'var(--ph-muted)', textTransform: 'uppercase', letterSpacing: '.04em', marginRight: '2px' },
    '.ph_btn': { padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--ph-border)', background: 'var(--ph-surface-2)', color: 'var(--ph-text)',
      cursor: 'pointer', font: 'inherit', fontSize: '13.5px', textDecoration: 'none', whiteSpace: 'nowrap' },
    '.ph_btn:hover': { borderColor: 'var(--ph-accent)' },
    '.ph_btn:disabled': { opacity: 0.5, cursor: 'wait' },
    '.ph_btn.ph_primary': { background: 'var(--ph-accent)', color: '#04111a', borderColor: 'transparent', fontWeight: 600 },
    '.ph_btn.ph_small': { padding: '3px 9px', fontSize: '12.5px' },
    '.ph_input': { width: '72px', padding: '5px 7px', borderRadius: '7px', border: '1px solid var(--ph-border)', background: 'var(--ph-bg)', color: 'var(--ph-text)', font: 'inherit', fontSize: '13px' },
    '.ph_select': { padding: '5px 7px', borderRadius: '7px', border: '1px solid var(--ph-border)', background: 'var(--ph-bg)', color: 'var(--ph-text)', font: 'inherit', fontSize: '13px' },
    '.ph_check': { fontSize: '13px', color: 'var(--ph-muted)', display: 'flex', gap: '4px', alignItems: 'center' },
    '.ph_result': { background: 'var(--ph-surface)', border: '1px solid var(--ph-border)', borderRadius: '12px', padding: '10px 14px', marginBottom: '12px', fontSize: '13px' },
    '.ph_result h3': { margin: '0 0 4px', fontSize: '14px' },
    '.ph_result ul': { margin: 0, paddingLeft: '18px' },
    '.ph_result .ph_bad': { color: 'var(--ph-bad)' },
    '.ph_grid': { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '12px' },
    '.ph_card': { background: 'var(--ph-surface)', border: '1px solid var(--ph-border)', borderRadius: '12px', overflow: 'hidden', display: 'flex', flexDirection: 'column' },
    '.ph_card_head': { display: 'flex', alignItems: 'baseline', gap: '8px', padding: '8px 12px' },
    '.ph_card_head b': { fontSize: '15px' },
    '.ph_muted': { color: 'var(--ph-muted)' },
    '.ph_mono': { fontFamily: mono, fontSize: '12px' },
    '.ph_stage': { position: 'relative', background: 'var(--ph-stage)', aspectRatio: '4 / 3', display: 'block' },
    '.ph_stage img': { width: '100%', height: '100%', objectFit: 'contain', display: 'block' },
    '.ph_stage_msg': { position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#93a0b8', fontSize: '13px', padding: '12px', textAlign: 'center' },
    '.ph_chips': { display: 'flex', flexWrap: 'wrap', gap: '5px', padding: '8px 12px 0' },
    '.ph_card_foot': { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', padding: '8px 12px 10px' },
    '.ph_empty': { padding: '40px 16px', textAlign: 'center', color: 'var(--ph-muted)' },
    '.ph_foot': { textAlign: 'center', color: 'var(--ph-muted)', fontSize: '12.5px', padding: '20px' },
    '@media (prefers-reduced-motion: reduce)': { '*': { transition: 'none !important', animation: 'none !important' } }
  };

  function loadStyles() {
    bw.loadStyles({
      primary: '#0891b2', secondary: '#c026d3',
      alternate: { primary: '#22d3ee', secondary: '#e879f9', background: '#0b1020', surface: '#121a2e' }
    });
    bw.injectCSS(bw.css(RULES, { minify: true }), { id: 'ph_css' });
    var dark = true;
    try { dark = localStorage.getItem('pb-theme') !== 'light'; } catch (e) { /* private mode */ }
    bw.setThemeMode(dark ? 'alternate' : 'primary');
  }

  // =====================================================================================
  // Helpers
  // =====================================================================================

  function api(method, path, body) {
    var o = { method: method, cache: 'no-store', credentials: 'same-origin', headers: {} };
    if (body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(path, o).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || j.ok === false) throw new Error(j.error || ('HTTP ' + r.status));
        return j;
      });
    });
  }
  function camPath(k) { return '/cam/' + encodeURIComponent(k); }
  function idOf(k) { if (!S.ids[k]) S.ids[k] = 'ph_c' + (++S.n); return S.ids[k]; }
  function val(id) { var e = bw.el(id); return e ? e.value : ''; }
  function checked(id) { var e = bw.el(id); return !!(e && e.checked); }
  function bytes(n) {
    if (n === null || n === undefined) return '?';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i ? n.toFixed(1) : n) + ' ' + u[i];
  }
  function chip(text, kind, title) { return { t: 'span', a: { class: 'ph_chip' + (kind ? ' ph_' + kind : ''), title: title || '' }, c: text }; }
  function btn(text, onclick, kind, title) {
    return { t: 'button', a: { class: 'ph_btn' + (kind ? ' ph_' + kind : ''), type: 'button', title: title || '', onclick: onclick }, c: text };
  }
  function link(text, href, title) {
    return { t: 'a', a: { class: 'ph_btn ph_small', href: href, target: '_blank', rel: 'noopener', title: title || '' }, c: text };
  }

  // A button that runs one action at a time and shows the result in the panel.
  function act(name, title, fn, render) {
    if (S.busy[name]) return;
    S.busy[name] = true;
    showResult(title, [{ text: 'working…' }]);
    fn().then(function (j) { showResult(title, render(j)); refresh(); })
      .catch(function (e) { showResult(title, [{ text: e.message, bad: true }]); })
      .then(function () { S.busy[name] = false; });
  }
  function rows(list, ok) {
    return (list || []).map(function (r) {
      var bad = r.ok === false || !!r.error;
      return { text: (r.name || r.key) + ': ' + (bad ? r.error : ok(r)), bad: bad };
    });
  }
  function showResult(title, lines) {
    bw.mount('#ph_result', { t: 'div', a: { class: 'ph_result', role: 'status' }, c: [
      { t: 'div', a: { style: 'display:flex;align-items:center;gap:8px' }, c: [{ t: 'h3', c: title }, { t: 'span', a: { class: 'ph_spacer' } },
        btn('×', function () { bw.clear('#ph_result'); }, 'small', 'Close')] },
      { t: 'ul', c: lines.map(function (l) { return { t: 'li', a: { class: l.bad ? 'ph_bad' : '' }, c: l.text }; }) }
    ] });
  }
  function ms(v) { return v === null || v === undefined ? '?' : (v > 0 ? '+' : '') + Math.round(v) + ' ms'; }
  function clockText(c) {
    if (c.note) return c.note;
    return 'was ' + (c.before_ms === null || c.before_ms === undefined ? 'not set' : ms(c.before_ms)) + ', now ' + ms(c.after_ms) +
      ' (± ' + Math.round(c.error_ms || 0) + ' ms)' + (c.set_clock ? ', set' : '');
  }

  // =====================================================================================
  // Actions on every camera
  // =====================================================================================

  function snapAll(keys) {
    act('snap', 'Snapshot', function () { return api('POST', '/hub/api/snap', { save: checked('ph_snap_card'), cameras: keys }); }, function (j) {
      var out = rows(j.cameras, function (r) { return bytes(r.bytes) + ' → ' + r.path + (r.saved ? ' (and ' + r.saved + ' on the card)' : ''); });
      var t = j.cameras.map(function (r) { return r.epoch_ms; }).filter(Boolean);
      if (t.length > 1) out.push({ text: 'Capture times spread over ' + Math.round(Math.max.apply(null, t) - Math.min.apply(null, t)) + ' ms' });
      return out;
    });
  }
  function timelapse(action) {
    var body = { action: action };
    if (action === 'start') {
      body.interval_s = parseFloat(val('ph_tl_interval')) || 10;
      body.count = parseInt(val('ph_tl_count'), 10) || 0;
      body.duration_s = Math.round((parseFloat(val('ph_tl_hours')) || 0) * 3600);
      body.align = true;
    }
    act('timelapse', 'Timelapse ' + action, function () { return api('POST', '/hub/api/timelapse', body); }, function (j) {
      var r = j.result;
      if (action === 'stop') return rows(r, function (x) { return 'stopped, ' + ((x.timelapse || {}).shots || 0) + ' shots'; });
      var out = rows(r.cameras, function (x) {
        return 'started' + (x.first_at_ms ? ', first photo at ' + new Date(x.first_at_ms).toLocaleTimeString() : '') + (x.dir ? ' in ' + x.dir : '');
      });
      (r.clocks || []).forEach(function (c) { if (c.error) out.push({ text: (c.name || c.key) + ' clock: ' + c.error, bad: true }); });
      return out;
    });
  }
  function syncClocks() {
    act('sync', 'Clocks', function () { return api('POST', '/hub/api/sync', { force: true }); }, function (j) { return rows(j.cameras, clockText); });
  }
  function match(from) {
    act('match', 'Settings of ' + from, function () { return api('POST', '/hub/api/match', { from: from }); }, function (j) {
      return rows(j.cameras, function (x) {
        return (x.changed && x.changed.length ? 'changed ' + x.changed.join(', ') : 'already the same') +
          (x.errors && Object.keys(x.errors).length ? '; ' + Object.keys(x.errors).map(function (k) { return x.errors[k]; }).join('; ') : '') +
          (x.skipped && x.skipped.length ? '; not on this camera: ' + x.skipped.join(', ') : '');
      });
    });
  }
  function background(name, title) {
    act(name, title, function () { return api('POST', '/hub/api/' + name, {}); }, function () { return [{ text: 'started; the result shows here when done' }]; });
    S.watch = name;
  }
  function jobDone(name, j) {
    if (name === 'pull') {
      return rows(j.result, function (r) { return r.new + ' new (' + bytes(r.bytes) + '), ' + r.same + ' already here' + (r.skipped.length ? ', ' + r.skipped.length + ' skipped' : '') + ' → ' + r.folder; });
    }
    return [{ text: (S.cams.length) + ' camera(s)' }];
  }

  // =====================================================================================
  // The page
  // =====================================================================================

  function camCard(c) {
    var id = idOf(c.key);
    return { t: 'article', a: { class: 'ph_card', id: id }, c: [
      { t: 'div', a: { class: 'ph_card_head' }, c: [
        { t: 'b', c: c.name },
        { t: 'span', a: { class: 'ph_muted ph_mono' }, c: c.host },
        { t: 'span', a: { class: 'ph_spacer' } },
        { t: 'span', a: { class: 'ph_muted', style: 'font-size:12px' }, c: c.source }
      ] },
      { t: 'a', a: { class: 'ph_stage', href: camPath(c.key) + '/stream', target: '_blank', rel: 'noopener', title: 'Open the stream in a tab of its own' }, c: [
        { t: 'img', a: { id: id + '_img', alt: 'Live picture from ' + c.name, hidden: true } },
        { t: 'div', a: { class: 'ph_stage_msg', id: id + '_msg' }, c: 'connecting…' }
      ] },
      { t: 'div', a: { class: 'ph_chips', id: id + '_chips' }, c: chips(c) },
      { t: 'div', a: { class: 'ph_card_foot' }, c: [
        btn('Snap', function () { snapAll([c.key]); }, 'small', 'A photo from this camera, saved by the hub'),
        btn('Copy settings to others', function () { match(c.key); }, 'small', 'Give every other camera this camera\'s settings'),
        { t: 'span', a: { class: 'ph_spacer' } },
        link('Camera app ↗', c.app_url, 'The camera\'s own web app (your browser must reach the camera)')
      ] }
    ] };
  }

  function chips(c) {
    var out = [c.online ? chip('online', 'on') : chip('offline', 'off', c.error)];
    if (c.online) {
      out.push(chip((c.fps === null || c.fps === undefined ? '–' : c.fps) + ' fps'));
      if (c.resolution) out.push(chip(c.resolution));
      if (c.record.active) out.push(chip('● REC ' + c.record.seconds + ' s', 'rec', c.record.path));
      if (c.timelapse.active) out.push(chip('timelapse ' + c.timelapse.shots + (c.timelapse.next_in_ms ? ' · next ' + Math.ceil(c.timelapse.next_in_ms / 1000) + ' s' : ''), 'on'));
      out.push(c.storage.mounted ? chip('SD ' + bytes(c.storage.free_bytes) + ' free') : chip('no SD', 'warn'));
      if (c.clock && c.clock.after_ms !== null && c.clock.after_ms !== undefined) out.push(chip('clock ' + ms(c.clock.after_ms), Math.abs(c.clock.after_ms) > 50 ? 'warn' : '', 'offset from the hub at the last sync'));
      else if (c.time === null) out.push(chip('clock not set', 'warn'));
    }
    if (c.firmware) out.push(chip('v' + c.firmware));
    return out;
  }

  function bar() {
    return { t: 'section', a: { class: 'ph_bar', 'aria-label': 'Actions on every camera' }, c: [
      { t: 'div', a: { class: 'ph_group' }, c: [
        { t: 'span', a: { class: 'ph_group_label' }, c: 'All cameras' },
        btn('Snapshot all', function () { snapAll(); }, 'primary', 'A photo from every camera at once, saved by the hub'),
        { t: 'label', a: { class: 'ph_check' }, c: [{ t: 'input', a: { type: 'checkbox', id: 'ph_snap_card' } }, 'also on SD cards'] }
      ] },
      { t: 'div', a: { class: 'ph_group' }, c: [
        { t: 'span', a: { class: 'ph_group_label' }, c: 'Timelapse' },
        { t: 'label', a: { class: 'ph_check' }, c: ['every', { t: 'input', a: { class: 'ph_input', id: 'ph_tl_interval', type: 'number', min: '0.2', step: '0.1', value: '10' } }, 's'] },
        { t: 'label', a: { class: 'ph_check' }, c: ['photos', { t: 'input', a: { class: 'ph_input', id: 'ph_tl_count', type: 'number', min: '0', step: '1', value: '0', title: '0: no limit' } }] },
        { t: 'label', a: { class: 'ph_check' }, c: ['hours', { t: 'input', a: { class: 'ph_input', id: 'ph_tl_hours', type: 'number', min: '0', step: '0.5', value: '0', title: '0: no limit' } }] },
        btn('Start on all', function () { timelapse('start'); }, '', 'Sync clocks, then start on every camera; photos land on the same instants'),
        btn('Stop all', function () { timelapse('stop'); })
      ] },
      { t: 'div', a: { class: 'ph_group' }, c: [
        btn('Sync clocks', syncClocks, '', 'Set every camera\'s clock from the hub\'s and report what is left'),
        { t: 'span', a: { id: 'ph_match' }, c: matchPicker() },
        btn('Pull files', function () { background('pull', 'Pull files'); }, '', 'Copy new files from every SD card to the hub\'s folder'),
        btn('Find cameras', function () { background('discover', 'Find cameras'); }, '', 'mDNS and each camera\'s peers'),
        { t: 'label', a: { class: 'ph_check', title: 'Lower it to spare the WiFi' }, c: ['preview', { t: 'select', a: { class: 'ph_select', id: 'ph_rate', onchange: function () { S.gap = +val('ph_rate'); } }, c: [
          { t: 'option', a: { value: '0' }, c: 'full rate' }, { t: 'option', a: { value: '200' }, c: '5 fps' },
          { t: 'option', a: { value: '1000' }, c: '1 fps' }, { t: 'option', a: { value: '5000' }, c: 'every 5 s' }] }] }
      ] }
    ] };
  }

  function matchPicker() {
    return { t: 'span', a: { class: 'ph_group' }, c: [
      { t: 'select', a: { class: 'ph_select', id: 'ph_match_from', title: 'The camera whose settings the others get' },
        c: S.cams.map(function (c) { return { t: 'option', a: { value: c.key }, c: c.name }; }) },
      btn('Copy its settings to all', function () { var f = val('ph_match_from'); if (f) match(f); })
    ] };
  }

  function grid() {
    if (!S.cams.length) {
      return { t: 'div', a: { class: 'ph_empty' }, c: [
        'No cameras yet. The hub looks for them on your network (mDNS) every minute; you can also list them in the config file ',
        { t: 'code', c: '~/.config/pixelbrat/hub.json' }, ' or start the hub with ', { t: 'code', c: '--camera <address>' }, '.'] };
    }
    return { t: 'div', a: { class: 'ph_grid' }, c: S.cams.map(camCard) };
  }

  function mount() {
    loadStyles();
    bw.mount('#ph_app', { t: 'div', a: { class: 'ph_app' }, c: [
      { t: 'header', a: { class: 'ph_top' }, c: { t: 'div', a: { class: 'ph_top_in' }, c: [
        { t: 'div', a: { class: 'ph_brand' }, c: [{ t: 'img', a: { src: '/logo.svg', alt: '' } }, 'Pixelbrat hub'] },
        { t: 'span', a: { class: 'ph_spacer' } },
        { t: 'span', a: { class: 'ph_chip', id: 'ph_count' }, c: '…' },
        { t: 'button', a: { class: 'ph_icon_btn', title: 'Light or dark', 'aria-label': 'Toggle light or dark theme', onclick: function () {
          var dark = !bw.hasClass(document.documentElement, 'bw_theme_alt');
          bw.setThemeMode(dark ? 'alternate' : 'primary');
          try { localStorage.setItem('pb-theme', dark ? 'dark' : 'light'); } catch (e) { /* ignore */ }
        } }, c: '◐' }
      ] } },
      { t: 'main', a: { class: 'ph_main' }, c: [
        bar(),
        { t: 'div', a: { id: 'ph_result' }, c: '' },
        { t: 'div', a: { id: 'ph_grid' }, c: '' }
      ] },
      { t: 'footer', a: { class: 'ph_foot', id: 'ph_files' }, c: '' }
    ] });
    refresh();
    setInterval(refresh, 2000);
  }

  // =====================================================================================
  // Live state
  // =====================================================================================

  function refresh() {
    return api('GET', '/hub/api/cameras').then(function (j) {
      S.cams = j.cameras;
      var keys = S.cams.map(function (c) { return c.key; }).join('\n');
      if (keys !== S.keys) {   // cameras came or went: rebuild the grid, and the loops with it
        S.keys = keys;
        bw.mount('#ph_grid', grid());
        bw.mount('#ph_match', matchPicker());
        Object.keys(S.loops).forEach(function (k) { S.loops[k].stop = true; });
        S.loops = {};
        S.cams.forEach(function (c) { S.loops[c.key] = { seq: 0, url: null, stop: false, fail: 0 }; frameLoop(c.key); });
      } else {
        S.cams.forEach(function (c) { bw.mount('#' + idOf(c.key) + '_chips', chips(c)); });
      }
      var on = S.cams.filter(function (c) { return c.online; }).length;
      bw.patch('ph_count', on + ' of ' + S.cams.length + ' online');
      bw.patch('ph_files', 'Photos and pulled files: ' + j.files);
      if (S.watch && j.jobs[S.watch] && !j.jobs[S.watch].running) {
        var job = j.jobs[S.watch], name = S.watch;
        S.watch = null;
        showResult(name === 'pull' ? 'Pull files' : 'Find cameras', job.error ? [{ text: job.error, bad: true }] : jobDone(name, job));
      }
    }).catch(function (e) { bw.patch('ph_count', 'hub: ' + e.message); bw.toggleClass('ph_count', 'ph_off', true); });
  }

  // One camera's picture: ask the hub for the next frame after the one shown, as fast as they come
  // (or at the chosen preview rate). Short requests, so many cameras share the browser's connections.
  function frameLoop(k) {
    var st = S.loops[k], id = idOf(k);
    if (!st || st.stop) return;
    if (document.hidden) { setTimeout(function () { frameLoop(k); }, 1000); return; }
    var t0 = Date.now();
    fetch(camPath(k) + '/frame.jpg?after=' + st.seq, { cache: 'no-store', credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.error || ('HTTP ' + r.status)); });
      st.seq = +(r.headers.get('X-Hub-Seq') || st.seq);
      return r.blob();
    }).then(function (b) {
      if (st.stop) return;
      var url = URL.createObjectURL(b);
      bw.patch(id + '_img', { src: url, hidden: false });
      if (st.url) URL.revokeObjectURL(st.url);
      st.url = url;
      if (st.fail || !st.shown) bw.patch(id + '_msg', { hidden: true });
      st.fail = 0;
      st.shown = true;
      setTimeout(function () { frameLoop(k); }, Math.max(0, S.gap - (Date.now() - t0)));
    }).catch(function (e) {
      if (st.stop) return;
      st.fail++;
      bw.patch(id + '_msg', { hidden: false });
      bw.patch(id + '_msg', 'no picture: ' + e.message);
      bw.patch(id + '_img', { hidden: true });
      setTimeout(function () { frameLoop(k); }, Math.min(10000, 1000 * st.fail));
    });
  }

  mount();
})();
