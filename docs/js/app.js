/* Pixelbrat web app (bitwrench).
 *
 * One file, two homes: the camera serves it as /js/app.js, and the GitHub Pages demo
 * loads it with a simulated camera (sim.js). It talks to the camera only through the
 * public HTTP API (GET /api lists it), its event stream and its console, so it is
 * also a worked example of a client.
 *
 *   PixelbratApp.mount('#app', { base: '' })              a real camera (same origin)
 *   PixelbratApp.mount('#app', { sim: PixelbratSim.create() })   the demo
 *
 * <script src="/js/app.js" data-mount="#app"> mounts itself.
 *
 * Views: Live, Capture, Record, Timelapse, Files, Filters, Settings, Terminal,
 * Diagnostics. Live data arrives as Server-Sent Events (/api/events) and is
 * published on bw.pub topics: status, motion, record, timelapse, storage, log.
 */
(function (root) {
  'use strict';
  var F = root.PixelbratFilters;
  var VERSION = '0.1.5';

  // =====================================================================================
  // Transport: the real camera, or the simulation
  // =====================================================================================

  function deviceTransport(base) {
    base = base || '';
    function json(method, path, body) {
      var init = { method: method, headers: {} };
      if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
      return fetch(base + path, init).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (d) {
          // A 200 that does not parse was cut short on the way (a weak or busy WiFi link).
          if (!d && r.ok) throw new Error('the camera\'s reply was cut short: the WiFi link is weak or busy');
          d = d || {};
          if (!r.ok) { var e = new Error(d.error || (r.status + ' ' + r.statusText)); e.status = r.status; e.data = d; throw e; }
          return d;
        });
      });
    }
    return {
      simulated: false,
      get: function (p) { return json('GET', p); },
      post: function (p, b) { return json('POST', p, b || {}); },
      del: function (p) { return json('DELETE', p); },
      capture: function (q) {
        return fetch(base + '/capture' + (q || ''), { cache: 'no-store' }).then(function (r) {
          if (!r.ok) return r.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.error || r.statusText); });
          return r.blob().then(function (b) {
            return { blob: b, seq: +r.headers.get('X-Frame-Seq') || 0, ts: +r.headers.get('X-Timestamp') || 0,
              saved: r.headers.get('X-Saved-Path') || '', saveError: r.headers.get('X-Save-Error') || '' };
          });
        });
      },
      fileUrl: function (path, download) { return base + '/files' + encodePath(path) + (download ? '?download=1' : ''); },
      fileBlob: function (path) { return fetch(base + '/files' + encodePath(path)).then(function (r) { if (!r.ok) throw new Error(r.statusText); return r; }); },
      events: function (fn) {
        if (!root.EventSource) return function () {};
        var es = new EventSource(base + '/api/events');
        ['status', 'motion', 'record', 'timelapse', 'storage', 'log'].forEach(function (ev) {
          es.addEventListener(ev, function (m) { try { fn(ev, JSON.parse(m.data)); } catch (e) { /* not JSON */ } });
        });
        es.onerror = function () { fn('connection', { ok: false }); };
        es.onopen = function () { fn('connection', { ok: true }); };
        return function () { es.close(); };
      },
      // An interactive console: the WebSocket session, or one-shot POSTs if that fails.
      // The console: a WebSocket (one xelp session), kept up on a weak link. It retries the
      // opening, reconnects after a drop (saying so in the console), and spots a dead link with a
      // heartbeat: ENQ (0x05) every 12 s, which the camera answers with ACK (0x06) and does not
      // pass to the console. Only when the WebSocket cannot be opened at all does it fall back to
      // HTTP, one command at a time. onState(text) gets "WebSocket", "reconnecting…" or "HTTP".
      console: function (onOutput, onState) {
        var self = this, ws = null, open = false, everOpen = false, queue = [], fails = 0, retryTimer = null,
          beatTimer = null, lastHeard = 0, http = false, closed = false;
        var state = function (s) { if (onState) onState(s); };
        function post(line) { return self.post('/api/cli', { cmd: line }).then(function (d) { onOutput(d.output + 'pixelbrat> '); }, function (e) { onOutput('error: ' + e.message + '\npixelbrat> '); }); }
        function useHttp() {
          http = true; state('HTTP (one command at a time)');
          onOutput('\x1b[2K\r# no WebSocket console on this link; using HTTP, one command at a time\npixelbrat> ');
          // what was typed meanwhile, in order, each after its prompt
          queue.splice(0).reduce(function (p, l) { return p.then(function () { onOutput(l); return post(l.trim()); }); }, Promise.resolve());
        }
        function beat() {
          if (!open) return;
          if (Date.now() - lastHeard > 30000) { try { ws.close(); } catch (e) { /* gone */ } return; }   // no answer for 30 s: dead
          try { ws.send('\x05'); } catch (e) { /* closing */ }
        }
        function connect() {
          retryTimer = null;
          if (closed) return;
          try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'); } catch (e) { ws = null; return useHttp(); }
          var opening = setTimeout(function () { if (ws && !open) ws.close(); }, 8000);   // a handshake that hangs
          ws.onopen = function () {
            clearTimeout(opening);
            open = true; fails = 0; lastHeard = Date.now(); state('WebSocket');
            if (everOpen) onOutput('\x1b[2K\r# reconnected\n');
            everOpen = true;
            beatTimer = setInterval(beat, 12000);
          };
          ws.onmessage = function (m) {
            lastHeard = Date.now();
            var s = String(m.data).replace(/\x06/g, '');
            if (s) onOutput(s);
            // Commands typed while the link was down go out after the new session's prompt.
            if (s && queue.length) { var l = queue.shift(); onOutput(l); ws.send(l); }
          };
          ws.onclose = function () {
            clearTimeout(opening); clearInterval(beatTimer);
            var was = open;
            open = false; ws = null;
            if (closed || http) return;
            if (was) onOutput('\x1b[2K\r# connection to the camera lost; reconnecting…\n');
            fails++;
            if (!everOpen && fails >= 3) return useHttp();   // never opened: this link will not carry one
            state('reconnecting…');
            retryTimer = setTimeout(connect, Math.min(15000, 1000 * Math.pow(2, fails - 1)));
          };
        }
        connect();
        return {
          // true when sent now (the page shows it after the prompt); false when it waits for the link
          send: function (line) {
            if (http) { post(line); return true; }
            if (ws && open) { ws.send(line + '\n'); return true; }
            queue.push(line + '\n');
            onOutput('\x1b[2K\r# not connected: "' + line + '" goes out when the link is back\n');
            return false;
          },
          close: function () { closed = true; clearTimeout(retryTimer); clearInterval(beatTimer); if (ws) ws.close(); }
        };
      }
    };
  }

  function simTransport(sim) {
    function call(method, path, body) {
      return sim.request(method, path, body).then(function (r) {
        if (r.status >= 400) { var e = new Error((r.data && r.data.error) || String(r.status)); e.status = r.status; e.data = r.data; throw e; }
        return r.data;
      });
    }
    return {
      simulated: true, sim: sim,
      get: function (p) { return call('GET', p); },
      post: function (p, b) { return call('POST', p, b || {}); },
      del: function (p) { return call('DELETE', p); },
      capture: function (q) {
        return sim.request('GET', '/capture' + (q || '')).then(function (r) {
          return { blob: r.blob, seq: +r.headers['X-Frame-Seq'], ts: +r.headers['X-Timestamp'], saved: r.headers['X-Saved-Path'], saveError: '' };
        });
      },
      fileUrl: function () { return null; },
      fileBlob: function (path) {
        return sim.request('GET', '/files' + encodePath(path)).then(function (r) {
          if (r.status >= 400) throw new Error('not found');
          return new Response(r.blob);
        });
      },
      events: function (fn) {
        var offs = ['status', 'motion', 'record', 'timelapse', 'storage', 'log'].map(function (ev) { return sim.on(ev, function (d) { fn(ev, d); }); });
        setTimeout(function () { fn('connection', { ok: true }); }, 0);
        return function () { offs.forEach(function (o) { o(); }); };
      },
      console: function (onOutput) {
        setTimeout(function () { onOutput('Pixelbrat ' + VERSION + ' web console (simulated camera). Type help.\npixelbrat> '); }, 0);
        var off = sim.on('console', function (t) { onOutput('\x1b[2K# ' + t + '\npixelbrat> '); });
        return { send: function (line) { setTimeout(function () { onOutput(sim.cli(line) + 'pixelbrat> '); }, 30); }, close: off };
      }
    };
  }

  function encodePath(p) { return String(p).split('/').map(encodeURIComponent).join('/'); }

  // =====================================================================================
  // Helpers
  // =====================================================================================

  function fmtBytes(b) {
    if (b === undefined || b === null || isNaN(b)) return '–';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (b >= 1024 && i < 4) { b /= 1024; i++; }
    return (i ? b.toFixed(b < 10 ? 2 : 1) : Math.round(b)) + ' ' + u[i];
  }
  function fmtUptime(s) {
    s = Math.floor(s || 0);
    var d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60, x = s % 60;
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return (d ? d + 'd ' : '') + p(h) + ':' + p(m) + ':' + p(x);
  }
  function fmtTime(epoch) {
    if (!epoch) return '–';
    var d = new Date(epoch * 1000);
    return d.toLocaleDateString() + ' ' + d.toLocaleTimeString();
  }
  function stampName() {
    var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }
  function download(blob, name) { bw.saveClientFile(name, blob); }
  function offscreen() { return bw.create({ t: 'canvas' }); }   // an off-screen canvas for drawing frames
  function debounce(fn, ms) {
    var t = null;
    return function () { var a = arguments, s = this; clearTimeout(t); t = setTimeout(function () { fn.apply(s, a); }, ms); };
  }
  function ext(name) { var i = name.lastIndexOf('.'); return i < 0 ? '' : name.slice(i + 1).toLowerCase(); }

  // Small TACO builders for the app's own look (classes styled in RULES below).
  function card(title, content, opts) {
    opts = opts || {};
    return { t: 'section', a: { class: 'pb_card' + (opts.class ? ' ' + opts.class : ''), id: opts.id }, c: [
      title ? { t: 'header', a: { class: 'pb_card_head' }, c: [{ t: 'h3', c: title }, opts.aside || null] } : null,
      { t: 'div', a: { class: 'pb_card_body' }, c: content }
    ] };
  }
  function btn(text, onclick, variant, attrs) {
    var a = { class: 'pb_btn' + (variant ? ' pb_btn_' + variant : ''), type: 'button', onclick: onclick };
    if (attrs) for (var k in attrs) a[k] = attrs[k];
    return { t: 'button', a: a, c: text };
  }
  function field(label, control, hint) {
    return { t: 'label', a: { class: 'pb_field' }, c: [{ t: 'span', a: { class: 'pb_field_label' }, c: label }, control, hint ? { t: 'small', a: { class: 'pb_hint' }, c: hint } : null] };
  }
  function input(id, value, attrs) {
    var a = { class: 'pb_input', id: id, value: value === undefined ? '' : String(value) };
    if (attrs) for (var k in attrs) a[k] = attrs[k];
    return { t: 'input', a: a };
  }
  function select(id, options, value, onchange) {
    return { t: 'select', a: { class: 'pb_input', id: id, onchange: onchange }, c: options.map(function (o) {
      var v = typeof o === 'object' ? o.value : o, t = typeof o === 'object' ? o.text : o, a = { value: String(v) };
      if (String(v) === String(value)) a.selected = 'selected';
      return { t: 'option', a: a, c: t };
    }) };
  }
  function toggle(id, checked, onchange, label) {
    var a = { type: 'checkbox', id: id, onchange: onchange };
    if (checked) a.checked = 'checked';
    return { t: 'label', a: { class: 'pb_switch' }, c: [{ t: 'input', a: a }, { t: 'span', a: { class: 'pb_switch_track' } }, label ? { t: 'span', c: label } : null] };
  }
  function stat(label, id, value, sub) {
    return { t: 'div', a: { class: 'pb_stat' }, c: [
      { t: 'div', a: { class: 'pb_stat_label' }, c: label },
      { t: 'div', a: { class: 'pb_stat_value', id: id }, c: value === undefined ? '–' : String(value) },
      sub ? { t: 'div', a: { class: 'pb_stat_sub', id: id + '_sub' }, c: sub } : null
    ] };
  }
  // Mounts into an element only if it is still on the page: async replies can land
  // after the user has moved to another view.
  function put(id, content) { var e = bw.el(id); if (e) bw.mount(e, content); return e; }
  function val(id) { var e = bw.el(id); return e ? e.value : ''; }
  function checked(id) { var e = bw.el(id); return !!(e && e.checked); }
  function note(text, kind) { return { t: 'div', a: { class: 'pb_note' + (kind ? ' pb_note_' + kind : '') }, c: text }; }

  // =====================================================================================
  // Styles
  // =====================================================================================

  var mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  var LIGHT = {
    '--pb-bg': '#f4f6fa', '--pb-surface': '#ffffff', '--pb-surface-2': '#eef2f7', '--pb-text': '#121826', '--pb-muted': '#5b6478',
    '--pb-border': 'rgba(15,23,42,.10)', '--pb-accent': '#0891b2', '--pb-accent-2': '#c026d3', '--pb-accent-soft': 'rgba(8,145,178,.10)',
    '--pb-ok': '#15803d', '--pb-warn': '#b45309', '--pb-bad': '#dc2626', '--pb-code': '#f1f4f9', '--pb-stage': '#0b1020'
  };
  var DARK = {
    '--pb-bg': '#0b1020', '--pb-surface': '#121a2e', '--pb-surface-2': '#18223a', '--pb-text': '#e6edf7', '--pb-muted': '#93a0b8',
    '--pb-border': 'rgba(255,255,255,.08)', '--pb-accent': '#22d3ee', '--pb-accent-2': '#e879f9', '--pb-accent-soft': 'rgba(34,211,238,.12)',
    '--pb-ok': '#4ade80', '--pb-warn': '#fbbf24', '--pb-bad': '#f87171', '--pb-code': '#0a0f1d', '--pb-stage': '#05070d'
  };
  var RULES = {
    ':root': Object.assign({ '--pb-pad': '32px' }, LIGHT), 'html.bw_theme_alt': DARK,
    // GitHub's page column: 1012px wide, side padding 16 / 24 / 32px as the window grows
    '@media (max-width: 1011px)': { ':root': { '--pb-pad': '24px' } },
    '@media (max-width: 543px)': { ':root': { '--pb-pad': '16px' } },
    'html, body': { margin: 0, background: 'var(--pb-bg)', color: 'var(--pb-text)', font: '14.5px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
    '.pb_app': { minHeight: '100vh', display: 'flex', flexDirection: 'column' },
    '.pb_app *': { boxSizing: 'border-box' },
    '.pb_app [hidden]': { display: 'none !important' },
    '.pb_app a': { color: 'var(--pb-accent)' },
    '.pb_app :focus-visible': { outline: '2px solid var(--pb-accent)', outlineOffset: '2px' },
    // top bar
    '.pb_top': { position: 'sticky', top: 0, zIndex: 30, background: '#0a0e1a', color: '#e6edf7', borderBottom: '1px solid rgba(255,255,255,.07)' },
    '.pb_top_in': { display: 'flex', alignItems: 'center', gap: '14px', padding: '0 16px', height: '54px' },
    '.pb_brand': { display: 'flex', alignItems: 'center', gap: '9px', fontWeight: 700, fontSize: '17px', color: '#fff', textDecoration: 'none', whiteSpace: 'nowrap' },
    '.pb_brand img': { width: '28px', height: '28px' },
    '.pb_brand small': { fontWeight: 500, color: '#8b96ad', fontFamily: mono, fontSize: '12px' },
    '.pb_chips': { display: 'flex', gap: '6px', marginLeft: 'auto', alignItems: 'center', flexWrap: 'nowrap', overflow: 'hidden' },
    '.pb_chip': { fontSize: '12px', padding: '3px 9px', borderRadius: '999px', background: 'rgba(255,255,255,.07)', color: '#c9d2e3', whiteSpace: 'nowrap', fontFamily: mono },
    '.pb_chip.pb_on': { background: 'rgba(34,211,238,.16)', color: '#67e8f9' },
    '.pb_chip.pb_rec': { background: 'rgba(239,68,68,.2)', color: '#fca5a5' },
    '.pb_chip.pb_off': { background: 'rgba(248,113,113,.14)', color: '#fca5a5' },
    '.pb_icon_btn': { width: '34px', height: '34px', borderRadius: '8px', border: '1px solid rgba(255,255,255,.14)', background: 'transparent', color: '#d7deea', cursor: 'pointer', fontSize: '15px' },
    '.pb_icon_btn:hover': { background: 'rgba(255,255,255,.08)' },
    '.pb_nav': { display: 'flex', gap: '2px', padding: '0 12px 8px', overflowX: 'auto', scrollbarWidth: 'none' },
    '.pb_nav a': { color: '#aeb8cc', textDecoration: 'none', padding: '6px 12px', borderRadius: '7px', fontSize: '14px', fontWeight: 500, whiteSpace: 'nowrap' },
    '.pb_nav a:hover': { color: '#fff', background: 'rgba(255,255,255,.06)' },
    '.pb_nav a.pb_active': { color: '#04111a', background: 'linear-gradient(120deg,#22d3ee,#a78bfa)' },
    '.pb_banner': { background: 'linear-gradient(90deg, rgba(192,38,211,.18), rgba(8,145,178,.18))', color: 'var(--pb-text)', padding: '7px 16px', fontSize: '13px', borderBottom: '1px solid var(--pb-border)' },
    '.pb_main': { flex: 1, width: '100%', maxWidth: '1012px', margin: '0 auto', padding: '16px var(--pb-pad)', boxSizing: 'border-box' },
    // cards and layout
    '.pb_grid': { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 340px', gap: '16px', alignItems: 'start' },
    '.pb_grid2': { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '16px', alignItems: 'start' },
    '.pb_stack': { display: 'flex', flexDirection: 'column', gap: '16px' },
    '.pb_card': { background: 'var(--pb-surface)', border: '1px solid var(--pb-border)', borderRadius: '12px', overflow: 'hidden' },
    '.pb_card_head': { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '10px 14px', borderBottom: '1px solid var(--pb-border)', background: 'var(--pb-surface-2)' },
    '.pb_card_head h3': { margin: 0, fontSize: '14px', fontWeight: 650, letterSpacing: '.01em' },
    '.pb_card_body': { padding: '14px' },
    '.pb_row': { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
    '.pb_row > .pb_field': { flex: '1 1 140px', marginBottom: '6px' },
    '.pb_spacer': { flex: 1 },
    '.pb_muted': { color: 'var(--pb-muted)' },
    '.pb_mono': { fontFamily: mono, fontSize: '13px' },
    '.pb_hint': { display: 'block', color: 'var(--pb-muted)', fontSize: '12px', marginTop: '2px' },
    '.pb_note': { padding: '9px 12px', borderRadius: '8px', background: 'var(--pb-accent-soft)', fontSize: '13px', margin: '0 0 10px' },
    '.pb_note_warn': { background: 'rgba(245,158,11,.12)' },
    '.pb_note_bad': { background: 'rgba(239,68,68,.12)' },
    // controls
    '.pb_btn': { border: '1px solid var(--pb-border)', background: 'var(--pb-surface-2)', color: 'var(--pb-text)', borderRadius: '8px', padding: '7px 13px', fontSize: '14px', cursor: 'pointer', fontWeight: 550, whiteSpace: 'nowrap' },
    '.pb_btn:hover': { borderColor: 'var(--pb-accent)' },
    '.pb_btn:disabled': { opacity: 0.45, cursor: 'not-allowed' },
    '.pb_btn_primary': { background: 'var(--pb-accent)', color: '#04111a', borderColor: 'transparent' },
    '.pb_btn_rec': { background: '#dc2626', color: '#fff', borderColor: 'transparent' },
    '.pb_btn_ghost': { background: 'transparent' },
    '.pb_btn_sm': { padding: '3px 9px', fontSize: '12.5px' },
    '.pb_field': { display: 'block', marginBottom: '10px' },
    '.pb_field_label': { display: 'flex', justifyContent: 'space-between', fontSize: '12.5px', color: 'var(--pb-muted)', marginBottom: '3px', fontWeight: 550 },
    '.pb_input': { width: '100%', padding: '7px 9px', borderRadius: '8px', border: '1px solid var(--pb-border)', background: 'var(--pb-bg)', color: 'var(--pb-text)', fontSize: '14px', fontFamily: 'inherit' },
    'input[type=range].pb_range': { width: '100%', accentColor: 'var(--pb-accent)' },
    '.pb_ctl': { marginBottom: '9px' },
    '.pb_ctl_head': { display: 'flex', justifyContent: 'space-between', fontSize: '13px' },
    '.pb_ctl_head b': { fontFamily: mono, fontWeight: 500, color: 'var(--pb-accent)' },
    '.pb_switch': { display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13.5px', userSelect: 'none' },
    '.pb_switch input': { position: 'absolute', opacity: 0, width: '1px', height: '1px' },
    '.pb_switch_track': { width: '34px', height: '20px', borderRadius: '999px', background: 'var(--pb-surface-2)', border: '1px solid var(--pb-border)', position: 'relative', transition: 'background .15s', flex: 'none' },
    '.pb_switch_track::after': { content: '""', position: 'absolute', top: '2px', left: '2px', width: '14px', height: '14px', borderRadius: '50%', background: 'var(--pb-muted)', transition: 'transform .15s' },
    '.pb_switch input:checked + .pb_switch_track': { background: 'var(--pb-accent)' },
    '.pb_switch input:checked + .pb_switch_track::after': { transform: 'translateX(14px)', background: '#fff' },
    '.pb_switch input:focus-visible + .pb_switch_track': { outline: '2px solid var(--pb-accent)', outlineOffset: '2px' },
    'details.pb_group': { borderTop: '1px solid var(--pb-border)', padding: '8px 0' },
    'details.pb_group summary': { cursor: 'pointer', fontWeight: 600, fontSize: '13px', textTransform: 'capitalize', color: 'var(--pb-muted)' },
    'details.pb_group[open] summary': { marginBottom: '8px', color: 'var(--pb-text)' },
    // stage
    '.pb_stage': { position: 'relative', background: 'var(--pb-stage)', borderRadius: '12px', overflow: 'hidden', minHeight: '240px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
    '.pb_stage img, .pb_stage canvas': { display: 'block', width: '100%', height: 'auto', maxHeight: '72vh', objectFit: 'contain', margin: '0 auto' },
    '.pb_stage > div:first-child': { width: '100%' },
    '.pb_stage:fullscreen img, .pb_stage:fullscreen canvas': { maxHeight: '100vh' },
    '.pb_overlay': { position: 'absolute', left: '10px', top: '10px', display: 'flex', gap: '6px', flexWrap: 'wrap', pointerEvents: 'none' },
    '.pb_overlay span': { background: 'rgba(5,7,13,.65)', color: '#e6edf7', fontFamily: mono, fontSize: '12px', padding: '2px 8px', borderRadius: '6px' },
    '.pb_overlay .pb_recdot': { background: 'rgba(220,38,38,.85)' },
    '.pb_cams_grid': { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '16px', alignItems: 'start' },
    '.pb_cam_stage': { minHeight: '160px' },
    // Until the first frame arrives (or never, for a camera that is off), say so behind the picture.
    '.pb_cam_wait::before': { content: '"Connecting…"', position: 'absolute', color: '#93a0b8' },
    '.pb_stage_msg': { color: '#93a0b8', padding: '40px', textAlign: 'center' },
    '.pb_meter': { height: '8px', borderRadius: '999px', background: 'var(--pb-surface-2)', overflow: 'hidden' },
    '.pb_meter > div': { height: '100%', background: 'linear-gradient(90deg, var(--pb-accent), var(--pb-accent-2))', transition: 'width .25s' },
    // stats
    '.pb_stats': { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '10px' },
    '.pb_stat': { background: 'var(--pb-surface-2)', borderRadius: '10px', padding: '10px 12px' },
    '.pb_stat_label': { fontSize: '12px', color: 'var(--pb-muted)' },
    '.pb_stat_value': { fontSize: '21px', fontWeight: 650, fontFamily: mono, letterSpacing: '-.02em' },
    '.pb_stat_sub': { fontSize: '12px', color: 'var(--pb-muted)', fontFamily: mono },
    // tables
    'table.pb_table': { width: '100%', borderCollapse: 'collapse', fontSize: '13.5px' },
    '.pb_table th': { textAlign: 'left', fontWeight: 600, color: 'var(--pb-muted)', fontSize: '12px', padding: '6px 8px', borderBottom: '1px solid var(--pb-border)' },
    '.pb_table td': { padding: '7px 8px', borderBottom: '1px solid var(--pb-border)', verticalAlign: 'middle' },
    '.pb_table tr:hover td': { background: 'var(--pb-accent-soft)' },
    '.pb_table td.pb_num': { fontFamily: mono, textAlign: 'right', whiteSpace: 'nowrap' },
    '.pb_link': { background: 'none', border: 0, padding: 0, color: 'var(--pb-accent)', cursor: 'pointer', font: 'inherit', textAlign: 'left' },
    '.pb_crumbs': { display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap', fontFamily: mono, fontSize: '13px' },
    // gallery
    '.pb_gallery': { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '10px' },
    '.pb_thumb': { background: 'var(--pb-surface-2)', borderRadius: '10px', overflow: 'hidden', fontSize: '12px' },
    '.pb_thumb img': { width: '100%', display: 'block', aspectRatio: '4/3', objectFit: 'cover', cursor: 'zoom-in' },
    '.pb_thumb div': { padding: '6px 8px', display: 'flex', justifyContent: 'space-between', gap: '6px', fontFamily: mono },
    // terminal
    // docs/js/term.js sets the rest: whole rows of a monospace font, terminal scrolling
    '.pb_term': { background: '#05070d', color: '#d6f5ff', padding: '0 12px', borderRadius: '10px', margin: 0, outline: 'none' },
    '.pb_term:focus-visible': { boxShadow: '0 0 0 2px var(--pb-accent, #22d3ee)' },
    '.pb_term_in': { display: 'flex', gap: '8px', marginTop: '8px' },
    '.pb_term_in input': { fontFamily: mono },
    // filters
    '.pb_stage_pair': { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' },
    '.pb_stagewrap': { display: 'flex', flexDirection: 'column', gap: '6px' },
    '.pb_pipeline': { display: 'flex', flexDirection: 'column', gap: '8px' },
    '.pb_stage_item': { border: '1px solid var(--pb-border)', borderRadius: '10px', padding: '8px 10px', background: 'var(--pb-surface-2)' },
    '.pb_stage_item.pb_disabled': { opacity: 0.55 },
    '.pb_stage_title': { display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600, fontSize: '13.5px' },
    '.pb_kernel': { display: 'grid', gap: '4px', marginTop: '6px' },
    '.pb_kernel input': { width: '100%', padding: '4px', textAlign: 'center', fontFamily: mono, fontSize: '12.5px', borderRadius: '6px', border: '1px solid var(--pb-border)', background: 'var(--pb-bg)', color: 'var(--pb-text)' },
    'pre.pb_ascii': { margin: 0, background: '#05070d', color: '#e6edf7', fontFamily: mono, fontSize: '7px', lineHeight: '7px', letterSpacing: '0', padding: '10px', borderRadius: '10px', overflow: 'auto', maxHeight: '72vh' },
    'canvas.pb_hist': { width: '100%', height: '120px', background: 'var(--pb-code)', borderRadius: '8px', display: 'block' },
    'canvas.pb_spark': { width: '100%', height: '70px', display: 'block' },
    '.pb_log': { fontFamily: mono, fontSize: '12.5px', maxHeight: '260px', overflow: 'auto', margin: 0, whiteSpace: 'pre-wrap' },
    'pre.pb_json': { fontFamily: mono, fontSize: '12px', background: 'var(--pb-code)', padding: '10px', borderRadius: '8px', overflow: 'auto', maxHeight: '320px', margin: 0 },
    // modal and toasts
    '.pb_modal': { position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(3,6,12,.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' },
    '.pb_modal_box': { background: 'var(--pb-surface)', borderRadius: '12px', maxWidth: '96vw', maxHeight: '94vh', overflow: 'auto', padding: '12px' },
    '.pb_modal_box img, .pb_modal_box canvas': { maxWidth: '90vw', maxHeight: '78vh', display: 'block' },
    '.pb_toasts': { position: 'fixed', right: '16px', bottom: '16px', zIndex: 70, display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '380px' },
    '.pb_toast': { background: 'var(--pb-surface)', color: 'var(--pb-text)', border: '1px solid var(--pb-border)', borderLeft: '4px solid var(--pb-accent)', borderRadius: '10px', padding: '10px 14px', boxShadow: '0 8px 30px rgba(0,0,0,.35)', fontSize: '13.5px' },
    '.pb_toast.pb_bad': { borderLeftColor: 'var(--pb-bad)' },
    '.pb_foot': { textAlign: 'center', color: 'var(--pb-muted)', fontSize: '12px', padding: '18px' },
    '.pb_embedded .pb_top': { top: '52px' },
    // the bar, tabs and banner line up with the page column (as docs/site.js: 1012px, GitHub's padding)
    '.pb_top_in, .pb_nav, .pb_main': { maxWidth: '1012px', marginLeft: 'auto', marginRight: 'auto', paddingLeft: 'var(--pb-pad)', paddingRight: 'var(--pb-pad)', boxSizing: 'border-box' },
    '.pb_banner': { paddingLeft: 'max(var(--pb-pad), calc((100% - 1012px) / 2 + var(--pb-pad)))', paddingRight: 'var(--pb-pad)' },
    '@media (max-width: 760px)': { '.pb_embedded .pb_top': { position: 'static' } },
    '@media (max-width: 900px)': { '.pb_grid': { gridTemplateColumns: '1fr' }, '.pb_stage_pair': { gridTemplateColumns: '1fr' }, '.pb_chips .pb_chip_opt': { display: 'none' } },
    '@media (prefers-reduced-motion: reduce)': { '*': { transition: 'none !important', animation: 'none !important' } }
  };

  function loadStyles() {
    bw.loadStyles({
      primary: '#0891b2', secondary: '#c026d3',
      alternate: { primary: '#22d3ee', secondary: '#e879f9', background: '#0b1020', surface: '#121a2e' }
    });
    bw.injectCSS(bw.css(RULES, { minify: true }), { id: 'pb_app_css' });
    var dark = true;
    try { dark = localStorage.getItem('pb-theme') !== 'light'; } catch (e) { /* private mode */ }
    bw.setThemeMode(dark ? 'alternate' : 'primary');
  }

  // =====================================================================================
  // The app
  // =====================================================================================

  var T, S, cleanup = [];

  function toast(text, bad) {
    var box = bw.el('pb_toasts');
    if (!box) return;
    var el = bw.append(box, { t: 'div', a: { class: 'pb_toast' + (bad ? ' pb_bad' : ''), role: 'status' }, c: text });
    setTimeout(function () { bw.remove(el); }, bad ? 6500 : 3500);
  }
  function fail(e) { toast(e && e.message ? e.message : String(e), true); }

  function modal(content) {
    var host = bw.el('pb_modalhost');
    function close() { bw.clear(host); }
    bw.mount(host, { t: 'div', a: { class: 'pb_modal', tabindex: '-1', onkeydown: function (ev) { if (ev.key === 'Escape') close(); },
        onclick: function (ev) { if (ev.target === ev.currentTarget) close(); } },
      o: { mounted: function (el) { el.focus(); } }, c: {
      t: 'div', a: { class: 'pb_modal_box', role: 'dialog', 'aria-modal': 'true' }, c: [
        { t: 'div', a: { class: 'pb_row' }, c: [{ t: 'span', a: { class: 'pb_spacer' } }, btn('Close', close, 'ghost')] }, content] } });
    return close;
  }

  var VIEWS = [
    { id: 'live', label: 'Live', render: viewLive },
    { id: 'capture', label: 'Capture', render: viewCapture },
    { id: 'record', label: 'Record', render: viewRecord },
    { id: 'timelapse', label: 'Timelapse', render: viewTimelapse },
    { id: 'cameras', label: 'Cameras', render: viewCameras },
    { id: 'files', label: 'Files', render: viewFiles },
    { id: 'filters', label: 'Filters', render: viewFilters },
    { id: 'settings', label: 'Settings', render: viewSettings },
    { id: 'terminal', label: 'Terminal', render: viewTerminal },
    { id: 'diagnostics', label: 'Diagnostics', render: viewDiagnostics }
  ];

  function mount(target, opts) {
    opts = opts || {};
    T = opts.sim ? simTransport(opts.sim) : deviceTransport(opts.base || '');
    S = { info: null, caps: null, status: null, camera: null, storage: null, view: null, captures: [], logs: [], history: [],
      pipeline: [], filterState: {}, opts: opts };
    loadStyles();
    var logo = opts.logo || (T.simulated ? 'img/logo.svg' : '/img/logo.svg');
    bw.mount(target, { t: 'div', a: { class: 'pb_app' + (opts.embedded ? ' pb_embedded' : '') }, c: [
      { t: 'header', a: { class: 'pb_top' }, c: [
        { t: 'div', a: { class: 'pb_top_in' }, c: [
          { t: 'a', a: { class: 'pb_brand', href: '#live' }, c: [{ t: 'img', a: { src: logo, alt: '' } }, { t: 'span', a: { id: 'pb_name' }, c: 'Pixelbrat' }, { t: 'small', a: { id: 'pb_ver' }, c: '' }] },
          { t: 'div', a: { class: 'pb_chips' }, c: [
            { t: 'span', a: { class: 'pb_chip', id: 'pb_chip_conn' }, c: 'connecting' },
            { t: 'span', a: { class: 'pb_chip', id: 'pb_chip_fps' }, c: '– fps' },
            { t: 'span', a: { class: 'pb_chip pb_chip_opt', id: 'pb_chip_res' }, c: '' },
            { t: 'span', a: { class: 'pb_chip pb_chip_opt', id: 'pb_chip_sd' }, c: '' },
            { t: 'span', a: { class: 'pb_chip', id: 'pb_chip_rec', hidden: 'hidden' }, c: '● REC' }
          ] },
          { t: 'button', a: { class: 'pb_icon_btn', title: 'Light or dark', 'aria-label': 'Toggle light or dark theme', onclick: function () {
            var dark = !bw.hasClass(document.documentElement, 'bw_theme_alt');
            bw.setThemeMode(dark ? 'alternate' : 'primary');
            try { localStorage.setItem('pb-theme', dark ? 'dark' : 'light'); } catch (e) { /* ignore */ }
          } }, c: '◐' }
        ] },
        { t: 'nav', a: { class: 'pb_nav', 'aria-label': 'Views' }, c: VIEWS.map(function (v) {
          return { t: 'a', a: { href: '#' + v.id, id: 'pb_nav_' + v.id }, c: v.label };
        }) }
      ] },
      T.simulated ? { t: 'div', a: { class: 'pb_banner' }, c: [
        'Demo: a simulated camera running in your browser, with the same web app the camera serves. ',
        { t: 'a', a: { href: 'setup.html' }, c: 'Set up a real one' }, '.'] } : null,
      { t: 'main', a: { class: 'pb_main', id: 'pb_view' }, c: '' },
      { t: 'footer', a: { class: 'pb_foot' }, c: ['Pixelbrat ', { t: 'span', a: { id: 'pb_foot_ver' }, c: VERSION }, ' · ',
        { t: 'a', a: { href: T.simulated ? 'reference.html' : '/api' }, c: 'API' }, ' · ',
        { t: 'a', a: { href: 'https://github.com/deftio/pixelbrat', rel: 'noopener' }, c: 'source' }] },
      { t: 'div', a: { id: 'pb_toasts', class: 'pb_toasts', 'aria-live': 'polite' }, c: '' },
      { t: 'div', a: { id: 'pb_modalhost' }, c: '' }
    ] });

    T.events(function (ev, d) {
      if (ev === 'connection') { bw.patch('pb_chip_conn', d.ok ? (T.simulated ? 'simulated' : 'live') : 'offline'); bw.toggleClass('pb_chip_conn', 'pb_off', !d.ok); return; }
      if (ev === 'status') { S.status = d; header(); }
      if (ev === 'log') { S.logs.push(d); if (S.logs.length > 200) S.logs.shift(); }
      if (ev === 'storage') S.storage = d;
      bw.pub('pb.' + ev, d);
    });

    // On a weak link a reply can be cut short: try the first load a few times before giving up.
    function load(tries) {
      return Promise.all([T.get('/api/info'), T.get('/api/capabilities'), T.get('/api/status'), T.get('/api/camera')]).catch(function (e) {
        if (tries <= 1) throw e;
        put('pb_view', note('The camera answered slowly (' + e.message + '); trying again…', 'warn'));
        return new Promise(function (ok) { setTimeout(ok, 1500); }).then(function () { return load(tries - 1); });
      });
    }
    load(4).then(function (r) {
      S.info = r[0]; S.caps = r[1]; S.status = r[2]; S.camera = r[3];
      bw.patch('pb_name', S.info.name || 'Pixelbrat');
      bw.patch('pb_ver', 'v' + S.info.firmware);
      bw.patch('pb_foot_ver', S.info.firmware);
      document.title = (S.info.name || 'Pixelbrat') + ' · Pixelbrat';
      header();
      // The camera names files by its clock: set it from this browser if it has none.
      if (!T.simulated && !(S.status && S.status.time)) T.post('/api/time', { epoch_ms: Date.now() }).catch(function () {});
      startRouter();
    }, function (e) {
      put('pb_view', card('Cannot reach the camera', [note(e.message, 'bad'), { t: 'p', c: 'Check that it is powered and on this network, then reload. If the camera has Bluetooth on (it turns itself off a few minutes after WiFi is back), WiFi is slower until then. Hotel and guest networks may keep devices apart.' }]));
    });
    setInterval(function () { if (S.status && S.status.camera) { S.history.push({ t: Date.now(), fps: S.status.camera.fps }); if (S.history.length > 300) S.history.shift(); } }, 2000);
  }

  function header() {
    var s = S.status;
    if (!s || !s.camera || !s.storage || !s.record || !s.timelapse) return;
    bw.patch('pb_chip_fps', (s.camera.fps || 0).toFixed(1) + ' fps');
    bw.patch('pb_chip_res', s.camera.resolution + ' ' + s.camera.width + '×' + s.camera.height);
    bw.patch('pb_chip_sd', s.storage.mounted ? 'SD ' + fmtBytes(s.storage.free_bytes) + ' free' : 'no SD');
    bw.patch('pb_chip_rec', { hidden: !(s.record.active || s.timelapse.active) });
    bw.patch('pb_chip_rec', s.record.active ? '● REC ' + fmtUptime(s.record.seconds) : s.timelapse.active ? '◷ ' + s.timelapse.shots + ' shots' : '');
    bw.toggleClass('pb_chip_rec', 'pb_rec', true);
  }

  // bitwrench's router: #live, #files, ... (route keys without a slash match the app's links).
  // Each view mounts inside a root whose o.unmount runs what the view asked for with onLeave(),
  // so leaving a view (the router mounts the next one) stops its timers and subscriptions.
  function startRouter() {
    var routes = {};
    function show(v) {
      return function () {
        VIEWS.forEach(function (x) { bw.toggleClass('pb_nav_' + x.id, 'pb_active', x === v); });
        S.view = v.id;
        var mine = cleanup = [];
        return { t: 'div', a: { class: 'pb_viewroot' }, c: v.render(),
          o: { unmount: function () { mine.forEach(function (fn) { try { fn(); } catch (e) { /* ignore */ } }); } } };
      };
    }
    VIEWS.forEach(function (v) { routes[v.id] = show(v); });
    routes['/'] = routes['*'] = show(VIEWS[0]);
    bw.router({ target: '#pb_view', routes: routes });
  }
  function onLeave(fn) { cleanup.push(fn); }

  // =====================================================================================
  // Frames: the live stream (or the simulation's canvas) as a drawable source
  // =====================================================================================

  // Calls onFrame(source, w, h) for each new frame while it runs. Source is drawable
  // (img, canvas or ImageBitmap). Mode 'stream' draws the MJPEG stream; 'poll' fetches
  // /capture in a loop (always same-origin, works with any browser).
  function frameSource(onFrame, mode) {
    var stop = false, img = null, raf = 0, pending = false;
    if (T.simulated) {
      T.sim.viewer(1);
      var off = T.sim.on('frame', function () { onFrame(T.sim.canvas, T.sim.canvas.width, T.sim.canvas.height); });
      return { stop: function () { off(); T.sim.viewer(-1); }, mode: 'sim' };
    }
    if (mode === 'poll') {
      (function loop() {
        if (stop) return;
        T.capture('?still=0&fresh=1').then(function (c) { return createImageBitmap(c.blob); }).then(function (bmp) {
          if (!stop) onFrame(bmp, bmp.width, bmp.height);
          setTimeout(loop, 0);
        }, function () { setTimeout(loop, 1000); });
      })();
      return { stop: function () { stop = true; }, mode: 'poll' };
    }
    T.get('/api/stream').then(function (s) {
      if (stop) return;
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = s.url;
      // An <img> showing MJPEG fires no event per frame, so look at a tiny copy of it
      // each animation tick and pass it on only when it changed.
      var probe = offscreen(), pctx = probe.getContext('2d', { willReadFrequently: true }), last = '';
      probe.width = 12; probe.height = 9;
      (function tick() {
        if (stop) return;
        if (img.naturalWidth) {
          var sig = null;
          try { pctx.drawImage(img, 0, 0, 12, 9); sig = pctx.getImageData(0, 0, 12, 9).data.join(','); } catch (e) { sig = null; }
          if (sig === null || sig !== last) { last = sig; onFrame(img, img.naturalWidth, img.naturalHeight); }
        }
        raf = requestAnimationFrame(tick);
      })();
    }, fail);
    return { stop: function () { stop = true; cancelAnimationFrame(raf); if (img) img.src = ''; }, mode: 'stream' };
  }

  // =====================================================================================
  // Live
  // =====================================================================================

  function controlWidget(c, onchange) {
    var id = 'pb_ctl_' + c.name;
    if (c.kind === 'bool') return { t: 'div', a: { class: 'pb_ctl' }, c: toggle(id, c.value, function (e) { onchange(c, e.target.checked ? 1 : 0); }, c.label) };
    if (c.kind === 'enum')
      return field(c.label, select(id, c.options.map(function (o, i) { return { value: i, text: o }; }), c.value, function (e) { onchange(c, +e.target.value); }), c.help);
    return { t: 'div', a: { class: 'pb_ctl', title: c.help || '' }, c: [
      { t: 'div', a: { class: 'pb_ctl_head' }, c: [{ t: 'span', c: c.label }, { t: 'b', a: { id: id + '_v' }, c: String(c.value) + (c.unit || '') }] },
      { t: 'input', a: { type: 'range', class: 'pb_range', id: id, min: c.min, max: c.max, step: 1, value: c.value, 'aria-label': c.label,
        oninput: function (e) { bw.patch(id + '_v', e.target.value + (c.unit || '')); onchange(c, +e.target.value); } } }
    ] };
  }

  var pushCamera = (function () {
    var pending = {}, send = debounce(function () {
      var body = pending; pending = {};
      T.post('/api/camera', body).then(function (d) { S.camera = d.camera; }, function (e) {
        if (e.data && e.data.errors) Object.keys(e.data.errors).forEach(function (k) { toast(e.data.errors[k], true); });
        else fail(e);
        if (e.data && e.data.camera) S.camera = e.data.camera;
      });
    }, 160);
    return function (key, value) { pending[key] = value; send(); };
  })();

  function cameraPanel() {
    var cam = S.camera, caps = S.caps, groups = {};
    if (!cam || !cam.ok) return card('Camera', note(cam && cam.error ? cam.error : 'No camera detected.', 'bad'));
    cam.controls.forEach(function (c) { if (c.name === 'quality') return; (groups[c.group] = groups[c.group] || []).push(c); });
    var resOpts = (caps.camera.resolutions || []).map(function (wh, i) { return { value: caps.camera.resolution_names[i], text: wh[0] + '×' + wh[1] + ' ' + caps.camera.resolution_names[i] }; });
    var q = cam.controls.filter(function (c) { return c.name === 'quality'; })[0];
    return card('Camera', [
      field('Video resolution', select('pb_res', resOpts, cam.resolution && cam.resolution.name, function (e) { pushCamera('resolution', e.target.value); }), 'the stream, recording and motion detection'),
      field('Photo resolution', select('pb_still', resOpts, cam.still_resolution && cam.still_resolution.name, function (e) { pushCamera('still_resolution', e.target.value); }),
        'photos (Capture, Bluetooth, timelapse); the stream shows a frame or two at this size while one is taken'),
      field('Frame rate (target)', select('pb_fps', [0, 1, 2, 5, 10, 15, 20, 25, 30].map(function (f) { return { value: f, text: f ? f + ' fps' : 'as fast as possible' }; }), cam.fps_target,
        function (e) { pushCamera('fps', +e.target.value); }), 'a cap; the measured rate is shown on the picture'),
      q ? controlWidget(q, function (c, v) { pushCamera(c.name, v); }) : null,
      Object.keys(groups).map(function (g) {
        return { t: 'details', a: { class: 'pb_group', open: g === 'image' ? 'open' : undefined }, c: [{ t: 'summary', c: g }].concat(groups[g].map(function (c) {
          return controlWidget(c, function (cc, v) { pushCamera(cc.name, v); });
        })) };
      }),
      { t: 'div', a: { class: 'pb_row' }, c: [btn('Reset to defaults', function () {
        T.post('/api/cli', { cmd: 'cam reset' }).then(function () { return T.get('/api/camera'); }).then(function (c) { S.camera = c; route(); toast('Camera settings reset'); }, fail);
      }, 'ghost')] }
    ], { aside: { t: 'span', a: { class: 'pb_muted pb_mono' }, c: cam.sensor } });
  }

  function viewLive() {
    var src = null, viewCanvas = null, paused = false, lastSeq = 0;
    function startStage() {
      if (T.simulated) {
        T.sim.viewer(1);
        viewCanvas = bw.el('pb_live_canvas');
        var ctx = viewCanvas.getContext('2d');
        var off = T.sim.on('frame', function () {
          if (paused) return;
          var c = T.sim.canvas;
          if (viewCanvas.width !== c.width) { viewCanvas.width = c.width; viewCanvas.height = c.height; }
          ctx.drawImage(c, 0, 0);
        });
        onLeave(function () { off(); T.sim.viewer(-1); });
        return;
      }
      T.get('/api/stream').then(function (s) {
        if (S.view !== 'live') return;
        if (!s.enabled) { put('pb_live_stage_in', { t: 'div', a: { class: 'pb_stage_msg' }, c: 'The stream is stopped. Start it in the Terminal: stream start' }); return; }
        bw.patch('pb_live_img', { src: s.url });
      }, fail);
      onLeave(function () { var i = bw.el('pb_live_img'); if (i) i.src = ''; });
    }
    function snapshot() {
      T.capture('').then(function (c) { download(c.blob, 'pixelbrat-' + stampName() + '.jpg'); }, fail);
    }
    function saveSd() {
      T.capture('?save=1').then(function (c) { c.saved ? toast('Saved ' + c.saved) : toast(c.saveError || 'Not saved (no SD card?)', true); }, fail);
    }
    function recToggle() {
      var active = S.status && S.status.record.active;
      T.post('/api/record', { action: active ? 'stop' : 'start' }).then(function (d) {
        toast(d.record.active ? 'Recording to ' + d.record.path : 'Saved ' + d.record.path);
      }, fail);
    }
    function full() { var st = bw.el('pb_live_stage'); if (st.requestFullscreen) st.requestFullscreen(); }
    function pause() { paused = !paused; bw.patch('pb_live_pause', paused ? 'Resume' : 'Pause'); if (!T.simulated) { var i = bw.el('pb_live_img'); if (paused) { i.dataset.src = i.src; i.src = ''; } else { i.src = i.dataset.src; } } }

    var view = { t: 'div', a: { class: 'pb_grid' }, o: { mounted: startStage }, c: [
      { t: 'div', a: { class: 'pb_stack' }, c: [
        { t: 'div', a: { class: 'pb_stage', id: 'pb_live_stage' }, c: [
          { t: 'div', a: { id: 'pb_live_stage_in' }, c: T.simulated ? { t: 'canvas', a: { id: 'pb_live_canvas', width: 640, height: 480, 'aria-label': 'Live picture' } }
            : { t: 'img', a: { id: 'pb_live_img', alt: 'Live picture from the camera' } } },
          { t: 'div', a: { class: 'pb_overlay' }, c: [
            { t: 'span', a: { id: 'pb_ov_res' }, c: '' }, { t: 'span', a: { id: 'pb_ov_fps' }, c: '' },
            { t: 'span', a: { id: 'pb_ov_seq' }, c: '' }, { t: 'span', a: { id: 'pb_ov_rec', class: 'pb_recdot', hidden: 'hidden' }, c: '● REC' },
            { t: 'span', a: { id: 'pb_ov_motion', hidden: 'hidden' }, c: '' }
          ] }
        ] },
        { t: 'div', a: { class: 'pb_row' }, c: [
          btn('Snapshot', snapshot, 'primary', { title: 'Download the current frame' }),
          btn('Save to SD', saveSd),
          btn('Record', recToggle, 'rec', { id: 'pb_live_rec' }),
          { t: 'span', a: { class: 'pb_spacer' } },
          btn('Pause', pause, 'ghost', { id: 'pb_live_pause' }),
          btn('Fullscreen', full, 'ghost')
        ] },
        T.simulated ? null : { t: 'p', a: { class: 'pb_muted', style: 'margin:0;font-size:12.5px' }, c: [
          'Stream URL for other players (VLC, ffplay, a browser tab): ', { t: 'code', a: { id: 'pb_live_url' }, c: '…' }] }
      ] },
      { t: 'div', a: { class: 'pb_stack' }, c: [cameraPanel()] }
    ] };
    function upd(s) {
      bw.patch('pb_ov_res', s.camera.width + '×' + s.camera.height);
      bw.patch('pb_ov_fps', s.camera.fps.toFixed(1) + ' / ' + (s.camera.fps_target || '∞') + ' fps');
      bw.patch('pb_ov_seq', '#' + s.camera.seq);
      bw.patch('pb_ov_rec', { hidden: !s.record.active });
      bw.patch('pb_live_rec', s.record.active ? 'Stop recording' : 'Record');
      bw.patch('pb_live_rec', { disabled: !s.storage.mounted && !s.record.active });
      bw.patch('pb_ov_motion', { hidden: !s.motion.enabled });
    }
    setTimeout(function () {
      if (S.status) upd(S.status);
      if (!T.simulated) T.get('/api/stream').then(function (s) { bw.patch('pb_live_url', s.url || ''); }, function () {});
    }, 0);
    onLeave(bw.sub('pb.status', upd));
    onLeave(bw.sub('pb.motion', function (m) { bw.patch('pb_ov_motion', 'motion ' + (m.score * 100).toFixed(1) + '%' + (m.triggered ? ' ⚡' : '')); }));
    return view;
  }

  // =====================================================================================
  // Capture
  // =====================================================================================

  function viewCapture() {
    function take(save) {
      return T.capture(save ? '?save=1' : '').then(function (c) {
        var item = { url: URL.createObjectURL(c.blob), blob: c.blob, seq: c.seq, size: c.blob.size, at: new Date(), saved: c.saved };
        S.captures.unshift(item);
        if (S.captures.length > 60) URL.revokeObjectURL(S.captures.pop().url);
        if (save && !c.saved) toast(c.saveError || 'Not saved to SD', true);
        gallery();
      }, fail);
    }
    function burst() {
      var n = Math.max(1, Math.min(50, +val('pb_burst_n') || 5)), gap = Math.max(100, +val('pb_burst_ms') || 500), save = checked('pb_burst_sd'), i = 0;
      (function next() { if (i++ >= n) return; take(save).then(function () { setTimeout(next, gap); }); })();
    }
    function gallery() {
      put('pb_gallery', S.captures.length ? S.captures.map(function (c, i) {
        return { t: 'div', a: { class: 'pb_thumb' }, c: [
          { t: 'img', a: { src: c.url, alt: 'Capture ' + c.seq, onclick: function () { modal({ t: 'img', a: { src: c.url, alt: '' } }); } } },
          { t: 'div', c: [{ t: 'span', c: '#' + c.seq }, { t: 'span', c: fmtBytes(c.size) }] },
          { t: 'div', c: [
            { t: 'button', a: { class: 'pb_link', onclick: function () { download(c.blob, 'pixelbrat-' + c.seq + '.jpg'); } }, c: 'download' },
            c.saved ? { t: 'span', a: { class: 'pb_muted', title: c.saved }, c: 'on SD' } : null,
            { t: 'button', a: { class: 'pb_link', onclick: function () { URL.revokeObjectURL(c.url); S.captures.splice(i, 1); gallery(); } }, c: 'remove' }
          ] }
        ] };
      }) : { t: 'p', a: { class: 'pb_muted' }, c: 'Photos you take appear here (kept in this tab only).' });
    }
    setTimeout(gallery, 0);
    return { t: 'div', a: { class: 'pb_stack' }, c: [
      { t: 'div', a: { class: 'pb_grid2' }, c: [
        card('Take a photo', [
          { t: 'p', a: { class: 'pb_muted' }, c: 'A fresh JPEG straight from the sensor, at the photo resolution' + (S.camera && S.camera.still_resolution ? ' (' + S.camera.still_resolution.name + ' ' + S.camera.still_resolution.width + '×' + S.camera.still_resolution.height + ')' : '') + '. Change it in Live, under Camera: Photo resolution.' },
          { t: 'div', a: { class: 'pb_row' }, c: [btn('Take photo', function () { take(false); }, 'primary'), btn('Take and save to SD', function () { take(true); })] }
        ]),
        card('Burst', [
          { t: 'div', a: { class: 'pb_row' }, c: [
            field('Photos', input('pb_burst_n', 5, { type: 'number', min: 1, max: 50, style: 'width:90px' })),
            field('Every (ms)', input('pb_burst_ms', 500, { type: 'number', min: 100, step: 100, style: 'width:110px' }))
          ] },
          { t: 'div', a: { class: 'pb_row' }, c: [toggle('pb_burst_sd', false, null, 'Also save to SD'), { t: 'span', a: { class: 'pb_spacer' } }, btn('Start burst', burst, 'primary')] }
        ])
      ] },
      card('This session', { t: 'div', a: { class: 'pb_gallery', id: 'pb_gallery' }, c: '' }, { aside: btn('Download all', function () {
        S.captures.forEach(function (c, i) { setTimeout(function () { download(c.blob, 'pixelbrat-' + c.seq + '.jpg'); }, i * 250); });
      }, 'ghost') })
    ] };
  }

  // =====================================================================================
  // Browser-side recording (MediaRecorder on a canvas fed by frameSource)
  // =====================================================================================

  function browserRecorder(opts) {
    var cv = offscreen(), ctx = cv.getContext('2d'), rec = null, chunks = [], src = null, t0 = 0;
    var mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].filter(function (m) { return root.MediaRecorder && MediaRecorder.isTypeSupported(m); })[0];
    return {
      supported: !!(mime && cv.captureStream),
      start: function () {
        chunks = [];
        src = frameSource(function (img, w, h) {
          if (cv.width !== w) { cv.width = w; cv.height = h; }
          ctx.drawImage(img, 0, 0);
          if (opts.process) opts.process(ctx, w, h);
          if (opts.onFrame) opts.onFrame(canvas);
        }, opts.mode);
        rec = new MediaRecorder(cv.captureStream(opts.fps || 15), { mimeType: mime, videoBitsPerSecond: opts.bitrate || 4000000 });
        rec.ondataavailable = function (e) { if (e.data.size) chunks.push(e.data); };
        rec.onstop = function () { opts.onDone(new Blob(chunks, { type: mime.split(';')[0] }), mime.indexOf('mp4') >= 0 ? 'mp4' : 'webm'); };
        rec.start(1000);
        t0 = Date.now();
      },
      stop: function () { if (src) src.stop(); src = null; if (rec && rec.state !== 'inactive') rec.stop(); rec = null; },
      seconds: function () { return rec ? (Date.now() - t0) / 1000 : 0; },
      active: function () { return !!rec; }
    };
  }

  // =====================================================================================
  // Record (on the card, in the browser) and motion
  // =====================================================================================

  function viewRecord() {
    var br = null, brTimer = null, recActive = false;
    function recUpdate(r) {
      bw.patch('pb_rec_state', r.active ? 'Recording' : 'Idle');
      bw.toggleClass('pb_rec_state', 'pb_rec', r.active);
      bw.patch('pb_rec_path', r.path || '–');
      bw.patch('pb_rec_secs', fmtUptime(r.seconds));
      bw.patch('pb_rec_frames', String(r.frames));
      bw.patch('pb_rec_bytes', fmtBytes(r.bytes));
      recActive = !!r.active;
      bw.patch('pb_rec_go', r.active ? 'Stop' : 'Start recording');
      bw.patch('pb_rec_err', r.error ? 'Stopped: ' + r.error : '');
    }
    function go() {
      var active = recActive;
      var body = active ? { action: 'stop' } : { action: 'start', seconds: +val('pb_rec_limit') || 0, fps: +val('pb_rec_fps') || 0 };
      T.post('/api/record', body).then(function (d) { recUpdate(d.record); }, fail);
    }
    function brToggle() {
      if (br && br.active()) { br.stop(); return; }
      br = browserRecorder({ fps: 15, mode: val('pb_br_src'), onDone: function (blob, ext_) {
        clearInterval(brTimer);
        bw.patch('pb_br_go', 'Record in browser');
        bw.patch('pb_br_state', 'Saved ' + fmtBytes(blob.size));
        download(blob, 'pixelbrat-' + stampName() + '.' + ext_);
      } });
      if (!br.supported) { toast('This browser cannot record video (MediaRecorder)', true); return; }
      br.start();
      bw.patch('pb_br_go', 'Stop and download');
      brTimer = setInterval(function () { bw.patch('pb_br_state', 'Recording ' + fmtUptime(br.seconds())); }, 500);
    }
    onLeave(function () { if (br && br.active()) br.stop(); clearInterval(brTimer); });

    function motionPanel(m) {
      function push(body) { T.post('/api/motion', body).then(function (d) { motionShow(d.motion); }, fail); }
      return [
        { t: 'div', a: { class: 'pb_row' }, c: [toggle('pb_m_on', m.enabled, function (e) { push({ enabled: e.target.checked }); }, 'Motion detection'), { t: 'span', a: { class: 'pb_spacer' } },
          { t: 'span', a: { class: 'pb_mono', id: 'pb_m_score' }, c: '' }] },
        { t: 'div', a: { class: 'pb_meter', style: 'margin:8px 0 12px' }, c: { t: 'div', a: { id: 'pb_m_bar', style: 'width:0%' } } },
        { t: 'div', a: { class: 'pb_grid2', style: 'gap:10px' }, c: [
          field('Sensitivity: change per cell (1-255)', input('pb_m_thr', m.threshold, { type: 'number', min: 1, max: 255, onchange: function (e) { push({ threshold: +e.target.value }); } })),
          field('Area that must change (%)', input('pb_m_area', m.area, { type: 'number', min: 0.1, max: 100, step: 0.1, onchange: function (e) { push({ area: +e.target.value }); } })),
          field('Cooldown (s)', input('pb_m_cool', m.cooldown_s, { type: 'number', min: 0, max: 3600, onchange: function (e) { push({ cooldown_s: +e.target.value }); } })),
          field('Check every (ms)', input('pb_m_int', m.interval_ms, { type: 'number', min: 50, max: 10000, step: 50, onchange: function (e) { push({ interval_ms: +e.target.value }); } })),
          field('On motion', select('pb_m_act', [{ value: 'event', text: 'notify only' }, { value: 'photo', text: 'save a photo' }, { value: 'clip', text: 'record a clip' }], m.action,
            function (e) { push({ action: e.target.value }); }), 'photos and clips go to /motion on the SD card'),
          field('Clip length (s)', input('pb_m_clip', m.clip_s, { type: 'number', min: 1, max: 600, onchange: function (e) { push({ clip_s: +e.target.value }); } }))
        ] },
        field('Region (x, y, w, h as fractions; empty = whole frame)', input('pb_m_roi', m.roi.join(', '), { onchange: function (e) {
          var v = e.target.value.trim(), p = v ? v.split(/[\s,]+/).map(Number) : null;
          if (p && (p.length !== 4 || p.some(isNaN))) { toast('Region: four numbers, like 0.25, 0.25, 0.5, 0.5', true); return; }
          push({ roi: p });
        } })),
        { t: 'div', a: { class: 'pb_muted pb_mono', id: 'pb_m_info' }, c: '' }
      ];
    }
    function motionShow(m) {
      bw.patch('pb_m_info', m.events + ' events' + (m.last_event_ago_s ? ', last ' + m.last_event_ago_s + ' s ago' : '') + (m.last_file ? ', ' + m.last_file : '') + ' · ' + m.checked + ' frames checked');
    }
    T.get('/api/motion').then(function (m) { if (S.view !== 'record') return; put('pb_motion', motionPanel(m)); motionShow(m); }, fail);
    T.get('/api/record').then(recUpdate, fail);
    onLeave(bw.sub('pb.record', recUpdate));
    onLeave(bw.sub('pb.motion', function (m) {
      bw.patch('pb_m_score', (m.score * 100).toFixed(1) + '%' + (m.triggered ? ' ⚡ triggered' : m.active ? ' moving' : ''));
      var bar = bw.el('pb_m_bar');
      bw.patch('pb_m_bar', { style: 'width:' + Math.min(100, m.score * 100 * 4) + '%' });
      if (m.triggered) { toast('Motion' + (m.file ? ': ' + m.file : '')); T.get('/api/motion').then(motionShow, function () {}); }
    }));
    var sd = S.status && S.status.storage.mounted;
    return { t: 'div', a: { class: 'pb_grid2' }, c: [
      card('Record on the camera', [
        sd ? null : note('No SD card mounted: recording on the camera needs one. Record in the browser instead.', 'warn'),
        { t: 'p', a: { class: 'pb_muted' }, c: 'MJPEG in AVI, written to /videos on the SD card. Keeps running with no browser attached; files roll over at 1 GB.' },
        { t: 'div', a: { class: 'pb_row' }, c: [
          field('Stop after (s, 0 = never)', input('pb_rec_limit', 0, { type: 'number', min: 0, style: 'width:140px' })),
          field('Frame rate cap (0 = camera rate)', input('pb_rec_fps', 0, { type: 'number', min: 0, max: 60, style: 'width:140px' }))
        ] },
        btn('Start recording', go, 'rec', { id: 'pb_rec_go', disabled: sd ? undefined : 'disabled' }),
        { t: 'div', a: { class: 'pb_stats', style: 'margin-top:12px' }, c: [
          stat('State', 'pb_rec_state', 'Idle'), stat('Time', 'pb_rec_secs'), stat('Frames', 'pb_rec_frames'), stat('Size', 'pb_rec_bytes')] },
        { t: 'p', a: { class: 'pb_mono pb_muted' }, c: [{ t: 'span', a: { id: 'pb_rec_path' }, c: '' }, ' ', { t: 'span', a: { id: 'pb_rec_err' }, c: '' }] }
      ]),
      card('Record in this browser', [
        { t: 'p', a: { class: 'pb_muted' }, c: 'Records what this page receives into a WebM file you download. No SD card needed; stops when you leave the page.' },
        field('Source', select('pb_br_src', [{ value: 'stream', text: 'live stream (smooth)' }, { value: 'poll', text: 'snapshots (any browser)' }], 'stream')),
        { t: 'div', a: { class: 'pb_row' }, c: [btn('Record in browser', brToggle, 'primary', { id: 'pb_br_go' }), { t: 'span', a: { class: 'pb_mono', id: 'pb_br_state' }, c: '' }] }
      ]),
      card('Motion trigger', { t: 'div', a: { id: 'pb_motion' }, c: 'Loading…' })
    ] };
  }

  // =====================================================================================
  // Timelapse
  // =====================================================================================

  function viewTimelapse() {
    var shots = [], timer = null, tlActive = false;
    function upd(t) {
      bw.patch('pb_tl_state', t.active ? 'Running' : 'Idle');
      bw.patch('pb_tl_shots', String(t.shots));
      bw.patch('pb_tl_next', t.active ? (t.next_in_ms / 1000).toFixed(1) + ' s' + (!t.shots && t.first_at_ms ? ' (first)' : '') : '–');
      bw.patch('pb_tl_elapsed', fmtUptime(t.elapsed_s));
      bw.patch('pb_tl_dir', t.dir || '');
      tlActive = !!t.active;
      bw.patch('pb_tl_go', t.active ? 'Stop' : 'Start timelapse');
    }
    function go() {
      var running = tlActive;
      var body = running ? { action: 'stop' } : { action: 'start', interval_ms: Math.round((+val('pb_tl_iv') || 5) * 1000), count: +val('pb_tl_count') || 0, duration_s: Math.round((+val('pb_tl_dur') || 0) * 60), align: checked('pb_tl_align') };
      T.post('/api/timelapse', body).then(function (d) { upd(d.timelapse); }, fail);
    }
    function browserGo() {
      if (timer) { clearInterval(timer); timer = null; bw.patch('pb_btl_go', 'Start in browser'); return; }
      var iv = Math.max(200, (+val('pb_btl_iv') || 2) * 1000);
      shots = [];
      bw.patch('pb_btl_go', 'Stop');
      function shoot() {
        T.capture('?still=0&fresh=1').then(function (c) { return createImageBitmap(c.blob); }).then(function (b) { shots.push(b); bw.patch('pb_btl_n', shots.length + ' frames'); }, fail);
      }
      shoot();
      timer = setInterval(shoot, iv);
    }
    function makeVideo() {
      if (!shots.length) { toast('Take some frames first', true); return; }
      var fps = Math.max(1, +val('pb_btl_fps') || 12), i = 0, cv = offscreen(), ctx = cv.getContext('2d');
      cv.width = shots[0].width; cv.height = shots[0].height;
      var mime = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].filter(function (m) { return root.MediaRecorder && MediaRecorder.isTypeSupported(m); })[0];
      if (!mime) { toast('This browser cannot make video (MediaRecorder)', true); return; }
      var rec = new MediaRecorder(cv.captureStream(0)), chunks = [], track = rec.stream.getVideoTracks()[0];
      rec.ondataavailable = function (e) { if (e.data.size) chunks.push(e.data); };
      rec.onstop = function () { download(new Blob(chunks, { type: mime.split(';')[0] }), 'timelapse-' + stampName() + (mime.indexOf('mp4') >= 0 ? '.mp4' : '.webm')); bw.patch('pb_btl_n', shots.length + ' frames · video saved'); };
      rec.start();
      bw.patch('pb_btl_n', 'encoding…');
      (function frame() {
        if (i >= shots.length) { setTimeout(function () { rec.stop(); }, 200); return; }
        ctx.drawImage(shots[i++], 0, 0, cv.width, cv.height);
        if (track.requestFrame) track.requestFrame();
        setTimeout(frame, 1000 / fps);
      })();
    }
    onLeave(function () { if (timer) clearInterval(timer); });
    T.get('/api/timelapse').then(function (t) {
      upd(t);
      if (!t.active) {
        var c = S.opts && S.status;
        bw.patch('pb_tl_iv', { value: String(t.interval_ms / 1000) });
      }
    }, fail);
    onLeave(bw.sub('pb.timelapse', upd));
    var sd = S.status && S.status.storage.mounted;
    return { t: 'div', a: { class: 'pb_grid2' }, c: [
      card('Timelapse on the camera', [
        sd ? null : note('No SD card mounted: a timelapse on the camera needs one. Use the browser timelapse instead.', 'warn'),
        { t: 'p', a: { class: 'pb_muted' }, c: 'JPEGs at an interval to /timelapse/<time>/frame_00001.jpg… Runs without a browser.' },
        { t: 'div', a: { class: 'pb_row' }, c: [
          field('Every (s)', input('pb_tl_iv', 5, { type: 'number', min: 0.2, step: 0.1, style: 'width:110px' })),
          field('Photos (0 = no limit)', input('pb_tl_count', 0, { type: 'number', min: 0, style: 'width:130px' })),
          field('For (min, 0 = no limit)', input('pb_tl_dur', 0, { type: 'number', min: 0, style: 'width:130px' }))
        ] },
        { t: 'div', a: { class: 'pb_row' }, c: [toggle('pb_tl_align', false, null, 'In step with other cameras'),
          { t: 'small', a: { class: 'pb_hint' }, c: 'The first photo waits for the next whole interval on the clock, so cameras whose clocks agree shoot together.' }] },
        btn('Start timelapse', go, 'primary', { id: 'pb_tl_go', disabled: sd ? undefined : 'disabled' }),
        { t: 'div', a: { class: 'pb_stats', style: 'margin-top:12px' }, c: [
          stat('State', 'pb_tl_state', 'Idle'), stat('Photos', 'pb_tl_shots', 0), stat('Next in', 'pb_tl_next'), stat('Elapsed', 'pb_tl_elapsed')] },
        { t: 'p', a: { class: 'pb_mono pb_muted', id: 'pb_tl_dir' }, c: '' },
        { t: 'p', a: { class: 'pb_muted' }, c: ['Make a video from the photos on a computer, for example: ',
          { t: 'code', c: 'ffmpeg -framerate 24 -i frame_%05d.jpg -pix_fmt yuv420p timelapse.mp4' }] }
      ]),
      card('Timelapse in this browser', [
        { t: 'p', a: { class: 'pb_muted' }, c: 'Collects frames while this page is open, then turns them into a video here. Nothing is stored on the camera.' },
        { t: 'div', a: { class: 'pb_row' }, c: [
          field('Every (s)', input('pb_btl_iv', 2, { type: 'number', min: 0.2, step: 0.1, style: 'width:110px' })),
          field('Video fps', input('pb_btl_fps', 12, { type: 'number', min: 1, max: 60, style: 'width:110px' }))
        ] },
        { t: 'div', a: { class: 'pb_row' }, c: [btn('Start in browser', browserGo, 'primary', { id: 'pb_btl_go' }), btn('Make video', makeVideo), { t: 'span', a: { class: 'pb_mono', id: 'pb_btl_n' }, c: '' }] }
      ])
    ] };
  }

  // =====================================================================================
  // Cameras: this one and the other Pixelbrats on the same WiFi (GET /api/peers), side by side.
  // A page can show other cameras' streams (an <img> needs no CORS) but not control them: the cameras
  // refuse a browser's POST from another camera's page. Controlling them together is the hub's job.
  // =====================================================================================
  var CAMS_KEY = 'pb-cameras';
  function savedCams() { try { return JSON.parse(localStorage.getItem(CAMS_KEY) || '[]'); } catch (e) { return []; } }
  function storeCams(list) { try { localStorage.setItem(CAMS_KEY, JSON.stringify(list)); } catch (e) { /* private mode */ } }

  function viewCameras() {
    var live = true, peerList = [], again = null;
    function streamOf(p) { return 'http://' + p.ip + ':' + (p.stream || 81) + '/stream'; }
    function pageOf(p) { return 'http://' + p.ip + (p.port && p.port !== 80 ? ':' + p.port : '') + '/'; }
    function tile(p, i) {
      var id = 'pb_cam_' + i, pic;
      if (p.simulated) pic = { t: 'div', a: { class: 'pb_stage_msg' }, c: 'A simulated neighbour: a real one shows its live picture here.' };
      else if (!live) pic = { t: 'div', a: { class: 'pb_stage_msg' }, c: 'Live pictures off' };
      else pic = { t: 'img', a: { src: streamOf(p), alt: 'Live picture from ' + p.name, loading: 'lazy',
        onload: function () { bw.patch(id + '_pic', { class: 'pb_stage pb_cam_stage' }); },
        onerror: function () { put(id + '_pic', { t: 'div', a: { class: 'pb_stage_msg' }, c: 'No picture: the camera is off, its stream is stopped, or it has a password (open it).' }); } } };
      return card(p.name, [
        { t: 'div', a: { class: 'pb_stage pb_cam_stage' + (live && !p.simulated ? ' pb_cam_wait' : ''), id: id + '_pic' }, c: pic },
        { t: 'p', a: { class: 'pb_mono pb_muted' }, c: [p.ip, p.fw ? ' · fw ' + p.fw : '', p.sensor ? ' · ' + p.sensor : '', p.board ? ' · ' + p.board : ''].join('') },
        { t: 'div', a: { class: 'pb_row' }, c: [
          p.simulated ? null : { t: 'a', a: { class: 'pb_btn', href: pageOf(p), target: '_blank', rel: 'noopener' }, c: 'Open its web app' },
          p.manual ? btn('Remove', function () { storeCams(savedCams().filter(function (x) { return x !== p.ip; })); draw(); }, 'ghost') : null] }
      ]);
    }
    function selfTile() {
      var me = { name: (S.info && S.info.name) || 'this camera' };
      return card(me.name + ' (this one)', [
        { t: 'div', a: { class: 'pb_stage pb_cam_stage', id: 'pb_cam_self' }, c: T.simulated
          ? { t: 'canvas', a: { id: 'pb_cam_self_canvas', width: 320, height: 240, 'aria-label': 'Live picture' } }
          : { t: 'img', a: { id: 'pb_cam_self_img', alt: 'Live picture from this camera' } } },
        { t: 'p', a: { class: 'pb_mono pb_muted' }, c: S.info ? 'fw ' + S.info.firmware + ' · ' + S.info.sensor.model + ' · ' + S.info.board.name : '' }
      ]);
    }
    function startSelf() {
      if (!live) return;
      if (T.simulated) {
        T.sim.viewer(1);
        var cv = bw.el('pb_cam_self_canvas'), ctx = cv && cv.getContext('2d');
        var off = T.sim.on('frame', function () { var c = T.sim.canvas; if (!ctx) return; if (cv.width !== c.width) { cv.width = c.width; cv.height = c.height; } ctx.drawImage(c, 0, 0); });
        onLeave(function () { off(); T.sim.viewer(-1); });
        return;
      }
      T.get('/api/stream').then(function (st) { if (st.enabled && S.view === 'cameras') bw.patch('pb_cam_self_img', { src: st.url }); }, fail);
      onLeave(function () { var i = bw.el('pb_cam_self_img'); if (i) i.src = ''; });
    }
    function draw() {
      var manual = savedCams().filter(function (ip) { return !peerList.some(function (p) { return p.ip === ip; }); })
        .map(function (ip) { return { name: ip, ip: ip, manual: true }; });
      var all = peerList.concat(manual);
      put('pb_cams_grid', [selfTile()].concat(all.map(tile)));
      bw.patch('pb_cams_count', all.length ? all.length + (all.length === 1 ? ' other camera' : ' other cameras') : 'No other cameras found yet');
      startSelf();
    }
    function load() {
      T.get('/api/peers').then(function (d) {
        if (S.view !== 'cameras') return;
        peerList = d.peers || [];
        draw();
        bw.patch('pb_cams_scan', d.scanning ? 'Looking…' : d.age_ms === null ? '' : 'Looked ' + Math.round(d.age_ms / 1000) + ' s ago');
        if (d.scanning || d.age_ms === null) { clearTimeout(again); again = setTimeout(load, 3000); }
      }, fail);
    }
    function add() {
      var a = val('pb_cams_addr').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      if (!/^[A-Za-z0-9.-]+(:\d+)?$/.test(a)) { toast('An address like 192.168.1.43 or pixelbrat-2.local', true); return; }
      var list = savedCams();
      if (list.indexOf(a) < 0) list.push(a);
      storeCams(list);
      bw.el('pb_cams_addr').value = '';   // the property: bw.patch sets the attribute (bitwrench#157)
      draw();
    }
    function liveToggle() { live = checked('pb_cams_live'); draw(); }
    onLeave(function () { clearTimeout(again); });
    return { t: 'div', a: { class: 'pb_stack', id: 'pb_cams' }, o: { mounted: load }, c: [
      card('Cameras', [
        { t: 'p', a: { class: 'pb_muted' }, c: ['Other Pixelbrat cameras on this WiFi, found by mDNS (', { t: 'code', c: 'GET /api/peers' },
          '), with their live pictures. To control several together (sync clocks, a timelapse on all of them, copy settings, collect their files), run the hub: ',
          { t: 'code', c: 'tools/hub' }, ' in the Pixelbrat repository.'] },
        { t: 'div', a: { class: 'pb_row' }, c: [
          { t: 'span', a: { id: 'pb_cams_count' }, c: 'Looking…' }, { t: 'span', a: { class: 'pb_muted', id: 'pb_cams_scan' }, c: '' },
          { t: 'span', a: { class: 'pb_spacer' } },
          toggle('pb_cams_live', true, liveToggle, 'Live pictures'), btn('Look again', load, 'ghost')] },
        { t: 'div', a: { class: 'pb_row' }, c: [
          input('pb_cams_addr', '', { placeholder: 'Add by address: 192.168.1.43', 'aria-label': 'Add a camera by address', style: 'width:260px',
            onkeydown: function (e) { if (e.key === 'Enter') add(); } }), btn('Add', add)] },
        { t: 'p', a: { class: 'pb_hint' }, c: 'Each live picture is a stream from that camera; a camera with a web password shows none here. Cameras on their own access point cannot see each other.' }
      ]),
      { t: 'div', a: { class: 'pb_cams_grid', id: 'pb_cams_grid' }, c: [] }
    ] };
  }

  // =====================================================================================
  // Files
  // =====================================================================================

  function viewFiles() {
    var path = S.filesPath || '/', offset = 0;
    function load(p, off) {
      path = p; offset = off || 0; S.filesPath = p;
      T.get('/api/files?path=' + encodeURIComponent(p) + '&offset=' + offset + '&limit=200').then(render, function (e) {
        put('pb_files', note(e.status === 503 ? 'No SD card mounted.' : e.message, 'warn'));
      });
      T.get('/api/storage').then(function (s) {
        S.storage = s;
        var pct = s.total_bytes ? s.used_bytes / s.total_bytes * 100 : 0;
        if (s.formatting) { put('pb_storage', note('Formatting the card… a large card takes up to a minute.', 'warn')); return setTimeout(function () { load(path); }, 2500); }
        var actions = s.supported ? { t: 'div', a: { class: 'pb_row', style: 'margin-top:8px' }, c: [
          s.mounted ? null : btn('Mount card', function () { T.post('/api/cli', { cmd: 'fs mount' }).then(function (d) { toast(d.output.trim()); load(path); }, fail); }, 'sm'),
          btn('Format card…', format, 'sm')
        ] } : null;
        put('pb_storage', [s.mounted ? [
          { t: 'div', a: { class: 'pb_row pb_mono' }, c: [s.card + ' (' + s.interface + ')', { t: 'span', a: { class: 'pb_spacer' } }, fmtBytes(s.used_bytes) + ' used · ' + fmtBytes(s.free_bytes) + ' free of ' + fmtBytes(s.total_bytes)] },
          { t: 'div', a: { class: 'pb_meter', style: 'margin-top:6px' }, c: { t: 'div', a: { style: 'width:' + pct.toFixed(1) + '%' } } }
        ] : note(s.supported ? 'No card mounted. The camera reads FAT32 cards. Cards over 32 GB come as exFAT, which it cannot read: Format card makes any card FAT32 (and erases it).' : 'This board has no SD card slot.', 'warn'),
        s.format_error ? note('The last format failed: ' + s.format_error, 'bad') : null, actions]);
      }, function () {});
    }
    // Same as fs format yes at the console: erases the card, makes it FAT32. Needs trust on the web.
    function format() {
      if (!confirm('Erase everything on the SD card and format it FAT32? Recording and timelapse stop.')) return;
      T.post('/api/cli', { cmd: 'fs format yes' }).then(function (d) { toast(d.output.trim()); load(path); }, fail);
    }
    function crumbs() {
      var parts = path.split('/').filter(Boolean), out = [{ t: 'button', a: { class: 'pb_link', onclick: function () { load('/'); } }, c: 'sd:' }], acc = '';
      parts.forEach(function (p) { acc += '/' + p; var to = acc; out.push(' / ', { t: 'button', a: { class: 'pb_link', onclick: function () { load(to); } }, c: p }); });
      return out;
    }
    function open(e, full) {
      var x = ext(e.name);
      if (x === 'jpg' || x === 'jpeg' || x === 'png') {
        T.fileBlob(full).then(function (r) { return r.blob(); }).then(function (b) { modal({ t: 'img', a: { src: URL.createObjectURL(b), alt: e.name } }); }, fail);
      } else if (x === 'avi') {
        playAvi(full, e);
      } else {
        dl(full, e.name);
      }
    }
    function dl(full, name) {
      var u = T.fileUrl(full, true);
      if (u) bw.create({ t: 'a', a: { href: u, download: name } }).click();
      else T.fileBlob(full).then(function (r) { return r.blob(); }).then(function (b) { download(b, name); }, fail);
    }
    function del(full, name) {
      if (!confirm('Delete ' + full + '?')) return;
      T.del('/files' + encodePath(full)).then(function () { toast('Deleted ' + name); load(path, offset); }, fail);
    }
    function render(d) {
      var rows = d.entries.slice().sort(function (a, b) { return a.dir === b.dir ? (a.name < b.name ? 1 : -1) : a.dir ? -1 : 1; });
      put('pb_files', [
        { t: 'div', a: { class: 'pb_crumbs', style: 'margin-bottom:8px' }, c: crumbs() },
        rows.length ? { t: 'table', a: { class: 'pb_table' }, c: [
          { t: 'thead', c: { t: 'tr', c: [{ t: 'th', c: 'Name' }, { t: 'th', c: 'Size' }, { t: 'th', c: 'Modified' }, { t: 'th', c: '' }] } },
          { t: 'tbody', c: rows.map(function (e) {
            var full = (path === '/' ? '' : path) + '/' + e.name;
            return { t: 'tr', c: [
              { t: 'td', c: { t: 'button', a: { class: 'pb_link', onclick: function () { e.dir ? load(full) : open(e, full); } }, c: (e.dir ? '📁 ' : ext(e.name) === 'avi' ? '🎞 ' : '🖼 ') + e.name } },
              { t: 'td', a: { class: 'pb_num' }, c: e.dir ? '' : fmtBytes(e.size) },
              { t: 'td', a: { class: 'pb_muted' }, c: e.time > 1704067200 ? fmtTime(e.time) : '' },
              { t: 'td', a: { style: 'text-align:right;white-space:nowrap' }, c: [
                e.dir ? null : btn('Download', function () { dl(full, e.name); }, 'sm'), ' ',
                btn('Delete', function () { del(full, e.name); }, 'sm')] }
            ] };
          }) }
        ] } : { t: 'p', a: { class: 'pb_muted' }, c: 'Empty.' },
        d.total > d.offset + d.entries.length || d.offset ? { t: 'div', a: { class: 'pb_row', style: 'margin-top:8px' }, c: [
          btn('Previous', function () { load(path, Math.max(0, offset - 200)); }, 'sm', { disabled: d.offset ? undefined : 'disabled' }),
          { t: 'span', a: { class: 'pb_muted' }, c: (d.offset + 1) + '–' + (d.offset + d.entries.length) + ' of ' + d.total },
          btn('Next', function () { load(path, offset + 200); }, 'sm', { disabled: d.total > d.offset + d.entries.length ? undefined : 'disabled' })] } : null
      ]);
    }
    setTimeout(function () { load(path); }, 0);
    return { t: 'div', a: { class: 'pb_stack' }, c: [
      card('Storage', { t: 'div', a: { id: 'pb_storage' }, c: '…' }),
      card('Files', { t: 'div', a: { id: 'pb_files' }, c: 'Loading…' }, { aside: btn('Refresh', function () { load(path, offset); }, 'ghost') })
    ] };
  }

  // Plays an MJPEG AVI in the page: reads the header, then shows each '00dc' chunk
  // (a JPEG) at the recorded rate. Large files are read progressively.
  function playAvi(full, e) {
    var frames = [], usPer = 66667, idx = 0, playing = true, timer = null, done = false;
    var close = modal({ t: 'div', c: [
      { t: 'canvas', a: { id: 'pb_avi', width: 640, height: 480 } },
      { t: 'div', a: { class: 'pb_row', style: 'margin-top:8px' }, c: [
        btn('Pause', function () { playing = !playing; bw.patch('pb_avi_play', playing ? 'Pause' : 'Play'); if (playing) tick(); }, 'primary', { id: 'pb_avi_play' }),
        { t: 'input', a: { type: 'range', class: 'pb_range', id: 'pb_avi_seek', min: 0, max: 0, value: 0, style: 'flex:1;min-width:200px', oninput: function (ev) { idx = +ev.target.value; show(); } } },
        { t: 'span', a: { class: 'pb_mono', id: 'pb_avi_pos' }, c: '' },
        btn('Download', function () { var u = T.fileUrl(full, true); if (u) location.href = u; else T.fileBlob(full).then(function (r) { return r.blob(); }).then(function (b) { download(b, e.name); }); }, 'ghost')
      ] }
    ] });
    var canvas = bw.el('pb_avi'), ctx = canvas.getContext('2d');
    function show() {
      var f = frames[idx];
      if (!f) return;
      createImageBitmap(new Blob([f], { type: 'image/jpeg' })).then(function (b) {
        if (canvas.width !== b.width) { canvas.width = b.width; canvas.height = b.height; }
        ctx.drawImage(b, 0, 0);
      }, function () {});
      bw.patch('pb_avi_pos', (idx + 1) + ' / ' + frames.length + (done ? '' : '…') + ' · ' + (idx * usPer / 1e6).toFixed(1) + ' s');
      var s = bw.el('pb_avi_seek');
      if (s) { bw.patch(s, { max: Math.max(0, frames.length - 1) }); s.value = idx; }   // value: a property (bw.patch sets the attribute)
    }
    function tick() {
      clearTimeout(timer);
      if (!playing || !bw.el('pb_avi')) return;
      if (idx < frames.length - 1) { idx++; show(); }
      else if (done) { playing = false; bw.patch('pb_avi_play', 'Play'); idx = 0; return; }
      timer = setTimeout(tick, usPer / 1000);
    }
    T.fileBlob(full).then(function (r) {
      var reader = r.body && r.body.getReader ? r.body.getReader() : null, buf = new Uint8Array(0), pos = 0, headerRead = false;
      function append(chunk) { var n = new Uint8Array(buf.length - pos + chunk.length); n.set(buf.subarray(pos)); n.set(chunk, buf.length - pos); buf = n; pos = 0; }
      function u32(o) { return buf[o] | buf[o + 1] << 8 | buf[o + 2] << 16 | (buf[o + 3] << 24 >>> 0); }
      function fcc(o) { return String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]); }
      function parse() {
        if (!headerRead) {
          if (buf.length < 224) return;
          if (fcc(0) !== 'RIFF' || fcc(8) !== 'AVI ') { toast('Not an AVI file', true); close(); return; }
          usPer = u32(32) || 66667;
          pos = 224; headerRead = true;   // first chunk follows the movi fourcc (src/core/avi.h)
        }
        while (buf.length - pos >= 8) {
          var id = fcc(pos), len = u32(pos + 4);
          if (id === 'idx1') { pos = buf.length; done = true; break; }
          if (buf.length - pos < 8 + len) break;
          if (id === '00dc') frames.push(buf.slice(pos + 8, pos + 8 + len));
          pos += 8 + len + (len & 1);
          if (frames.length === 1) { show(); tick(); }
        }
      }
      if (!reader) return r.arrayBuffer().then(function (ab) { append(new Uint8Array(ab)); parse(); done = true; show(); });
      (function pump() {
        return reader.read().then(function (x) {
          if (x.done) { done = true; show(); return; }
          append(x.value); parse();
          if (!bw.el('pb_avi')) { reader.cancel(); return; }
          return pump();
        });
      })();
    }).catch(fail);
  }

  // =====================================================================================
  // Filters
  // =====================================================================================

  function viewFilters() {
    var src = null, work = offscreen(), wctx = work.getContext('2d', { willReadFrequently: true });
    var out, octx, orig, origCtx, hist, busy = false, frames = 0, t0 = Date.now(), ascii = false, scale = 1, showOrig = false, br = null;
    if (!S.pipeline.length) S.pipeline = F.PRESETS['Line drawing'].map(function (s) { return JSON.parse(JSON.stringify(s)); });

    function process(img, w, h) {
      if (busy) return;
      busy = true;
      try {
        var sw = Math.max(16, Math.round(w * scale)), sh = Math.max(16, Math.round(h * scale));
        if (work.width !== sw || work.height !== sh) { work.width = sw; work.height = sh; S.filterState = {}; }
        wctx.drawImage(img, 0, 0, sw, sh);
        var data;
        try { data = wctx.getImageData(0, 0, sw, sh); }
        catch (e) { toast('The browser will not let the page read the stream; switching to snapshots', true); restart('poll'); busy = false; return; }
        if (showOrig) { if (orig.width !== sw) { orig.width = sw; orig.height = sh; } origCtx.putImageData(data, 0, 0); }
        var res = F.run(S.pipeline, data, S.filterState);
        if (ascii) bw.patch('pb_f_ascii', F.toAscii(res, Math.min(160, Math.round(res.width / 4)), false));
        else {
          if (out.width !== res.width || out.height !== res.height) { out.width = res.width; out.height = res.height; }
          octx.putImageData(new ImageData(res.data, res.width, res.height), 0, 0);
        }
        drawHist(F.histogram(res));
        frames++;
        if (Date.now() - t0 > 1000) { bw.patch('pb_f_fps', (frames * 1000 / (Date.now() - t0)).toFixed(1) + ' fps processed · ' + res.width + '×' + res.height); frames = 0; t0 = Date.now(); }
      } finally { busy = false; }
    }
    function drawHist(hh) {
      var c = hist, x = c.getContext('2d'), w = c.width = c.clientWidth || 300, h = c.height = 120, max = 1;
      for (var i = 0; i < 256; i++) max = Math.max(max, hh.r[i], hh.g[i], hh.b[i]);
      x.clearRect(0, 0, w, h);
      x.globalCompositeOperation = 'lighter';
      [['r', 'rgba(248,113,113,.75)'], ['g', 'rgba(74,222,128,.75)'], ['b', 'rgba(96,165,250,.8)']].forEach(function (ch) {
        x.fillStyle = ch[1]; x.beginPath(); x.moveTo(0, h);
        for (var i2 = 0; i2 < 256; i2++) x.lineTo(i2 / 255 * w, h - Math.sqrt(hh[ch[0]][i2] / max) * (h - 4));
        x.lineTo(w, h); x.fill();
      });
      x.globalCompositeOperation = 'source-over';
    }
    function restart(mode) { if (src) src.stop(); S.filterState = {}; src = frameSource(process, mode || val('pb_f_src')); }
    function start() {
      out = bw.el('pb_f_out'); octx = out.getContext('2d');
      orig = bw.el('pb_f_orig'); origCtx = orig.getContext('2d');
      hist = bw.el('pb_f_hist');
      restart('stream');
      renderPipeline();
    }
    onLeave(function () { if (src) src.stop(); if (br && br.active()) br.stop(); });

    function renderPipeline() {
      put('pb_f_pipe', S.pipeline.length ? S.pipeline.map(function (s, i) {
        var f = F.byId(s.id);
        function set(k, v) { s.params[k] = v; if (f.temporal) S.filterState = {}; }
        function move(d) { var j = i + d; if (j < 0 || j >= S.pipeline.length) return; S.pipeline.splice(j, 0, S.pipeline.splice(i, 1)[0]); S.filterState = {}; renderPipeline(); }
        return { t: 'div', a: { class: 'pb_stage_item' + (s.on === false ? ' pb_disabled' : '') }, c: [
          { t: 'div', a: { class: 'pb_stage_title' }, c: [
            toggle('pb_fs_on_' + i, s.on !== false, function (e) { s.on = e.target.checked; renderPipeline(); }),
            { t: 'span', c: f.name }, { t: 'span', a: { class: 'pb_spacer' } },
            btn('↑', function () { move(-1); }, 'sm', { title: 'Earlier', 'aria-label': 'Move earlier' }),
            btn('↓', function () { move(1); }, 'sm', { title: 'Later', 'aria-label': 'Move later' }),
            btn('✕', function () { S.pipeline.splice(i, 1); S.filterState = {}; renderPipeline(); }, 'sm', { title: 'Remove', 'aria-label': 'Remove' })
          ] },
          f.help ? { t: 'small', a: { class: 'pb_hint' }, c: f.help } : null,
          f.params.map(function (p) {
            var id = 'pb_fp_' + i + '_' + p.id, v = s.params[p.id];
            if (p.type === 'bool') return { t: 'div', a: { style: 'margin-top:6px' }, c: toggle(id, v, function (e) { set(p.id, e.target.checked); }, p.label) };
            if (p.type === 'select') return field(p.label, select(id, p.options, v, function (e) { set(p.id, e.target.value); if (f.kernel) renderPipeline(); }));
            return { t: 'div', a: { class: 'pb_ctl', style: 'margin-top:6px' }, c: [
              { t: 'div', a: { class: 'pb_ctl_head' }, c: [{ t: 'span', c: p.label }, { t: 'b', a: { id: id + '_v' }, c: String(v) }] },
              { t: 'input', a: { type: 'range', class: 'pb_range', id: id, min: p.min, max: p.max, step: p.step, value: v, 'aria-label': p.label,
                oninput: function (e) { set(p.id, +e.target.value); bw.patch(id + '_v', e.target.value); } } }] };
          }),
          f.kernel ? kernelEditor(s, i) : null
        ] };
      }) : { t: 'p', a: { class: 'pb_muted' }, c: 'No filters: the original picture. Add one below or pick a preset.' });
    }
    function kernelEditor(s, i) {
      var n = s.params.size === '5' ? 5 : 3, m = s.params.matrix || [];
      while (m.length < n * n) m.push(0);
      s.params.matrix = m.slice(0, n * n);
      return { t: 'div', c: [
        { t: 'div', a: { class: 'pb_kernel', style: 'grid-template-columns:repeat(' + n + ',1fr)' }, c: s.params.matrix.map(function (v, k) {
          return { t: 'input', a: { type: 'number', step: 'any', value: String(v), 'aria-label': 'Kernel ' + Math.floor(k / n) + ',' + (k % n),
            oninput: function (e) { s.params.matrix[k] = parseFloat(e.target.value) || 0; } } };
        }) },
        { t: 'div', a: { class: 'pb_row', style: 'margin-top:6px' }, c: [['Identity', [0, 0, 0, 0, 1, 0, 0, 0, 0]], ['Sharpen', [0, -1, 0, -1, 5, -1, 0, -1, 0]], ['Edge', [-1, -1, -1, -1, 8, -1, -1, -1, -1]], ['Blur', [1, 2, 1, 2, 4, 2, 1, 2, 1]]].map(function (k) {
          return btn(k[0], function () { s.params.size = '3'; s.params.matrix = k[1].slice(); renderPipeline(); }, 'sm');
        }) }
      ] };
    }
    var groups = {};
    F.FILTERS.forEach(function (f) { (groups[f.group] = groups[f.group] || []).push(f); });
    var addSel = { t: 'select', a: { class: 'pb_input', id: 'pb_f_add', onchange: function (e) {
      if (!e.target.value) return;
      S.pipeline.push(F.stage(e.target.value)); e.target.value = ''; S.filterState = {}; renderPipeline();
    } }, c: [{ t: 'option', a: { value: '' }, c: '+ Add a filter…' }].concat(F.GROUPS.map(function (g) {
      return { t: 'optgroup', a: { label: g }, c: groups[g].map(function (f) { return { t: 'option', a: { value: f.id }, c: f.name }; }) };
    })) };

    return { t: 'div', a: { class: 'pb_grid' }, o: { mounted: start }, c: [
      { t: 'div', a: { class: 'pb_stack' }, c: [
        { t: 'div', a: { class: 'pb_stage_pair', id: 'pb_f_pair', style: 'grid-template-columns:1fr' }, c: [
          { t: 'div', a: { class: 'pb_stage', id: 'pb_f_orig_wrap', hidden: 'hidden' }, c: { t: 'canvas', a: { id: 'pb_f_orig', width: 320, height: 240, 'aria-label': 'Original' } } },
          { t: 'div', a: { class: 'pb_stage' }, c: [
            { t: 'canvas', a: { id: 'pb_f_out', width: 640, height: 480, 'aria-label': 'Filtered picture' } },
            { t: 'pre', a: { class: 'pb_ascii', id: 'pb_f_ascii', hidden: 'hidden' }, c: '' },
            { t: 'div', a: { class: 'pb_overlay' }, c: { t: 'span', a: { id: 'pb_f_fps' }, c: 'starting…' } }
          ] }
        ] },
        { t: 'div', a: { class: 'pb_row' }, c: [
          btn('Save PNG', function () { bw.el('pb_f_out').toBlob(function (b) { download(b, 'pixelbrat-filtered-' + stampName() + '.png'); }); }, 'primary'),
          btn('Record filtered', function () {
            if (br && br.active()) { br.stop(); return; }
            var outC = bw.el('pb_f_out');
            var mime = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].filter(function (m) { return root.MediaRecorder && MediaRecorder.isTypeSupported(m); })[0];
            if (!mime) { toast('This browser cannot record video', true); return; }
            var rec = new MediaRecorder(outC.captureStream(15), { mimeType: mime }), chunks = [];
            rec.ondataavailable = function (e) { if (e.data.size) chunks.push(e.data); };
            rec.onstop = function () { download(new Blob(chunks, { type: mime.split(';')[0] }), 'pixelbrat-filtered-' + stampName() + '.webm'); bw.patch('pb_f_rec', 'Record filtered'); };
            rec.start(1000);
            br = { active: function () { return rec.state !== 'inactive'; }, stop: function () { rec.stop(); } };
            bw.patch('pb_f_rec', 'Stop and download');
          }, null, { id: 'pb_f_rec' }),
          toggle('pb_f_cmp', false, function (e) {
            showOrig = e.target.checked;
            bw.patch('pb_f_orig_wrap', { hidden: !showOrig });
            bw.patch('pb_f_pair', { style: 'grid-template-columns:' + (showOrig ? '1fr 1fr' : '1fr') });
          }, 'Side by side'),
          toggle('pb_f_asc', false, function (e) {
            ascii = e.target.checked;
            bw.patch('pb_f_ascii', { hidden: !ascii }); bw.patch('pb_f_out', { hidden: ascii });
          }, 'ASCII')
        ] },
        card('Histogram', { t: 'canvas', a: { class: 'pb_hist', id: 'pb_f_hist' } })
      ] },
      { t: 'div', a: { class: 'pb_stack' }, c: [
        card('Filters', [
          field('Preset', select('pb_f_preset', [''].concat(Object.keys(F.PRESETS)).map(function (k) { return { value: k, text: k || 'choose…' }; }), '', function (e) {
            if (!e.target.value) return;
            S.pipeline = F.PRESETS[e.target.value].map(function (s) { return JSON.parse(JSON.stringify(s)); });
            S.filterState = {}; renderPipeline();
          })),
          { t: 'div', a: { class: 'pb_pipeline', id: 'pb_f_pipe' }, c: '' },
          { t: 'div', a: { style: 'margin-top:10px' }, c: addSel }
        ]),
        card('Processing', [
          T.simulated ? null : field('Source', select('pb_f_src', [{ value: 'stream', text: 'live stream (smooth)' }, { value: 'poll', text: 'snapshots (/capture)' }], 'stream', function () { restart(); }),
            'filters run in this browser; the camera only sends JPEG'),
          field('Work at', select('pb_f_scale', [{ value: 1, text: 'full size' }, { value: 0.5, text: 'half size (faster)' }, { value: 0.25, text: 'quarter size' }], 1, function (e) { scale = +e.target.value; S.filterState = {}; }))
        ])
      ] }
    ] };
  }

  // =====================================================================================
  // Settings
  // =====================================================================================

  function viewSettings() {
    function load() {
      Promise.all([T.get('/api/config'), T.get('/api/wifi')]).then(function (r) { render(r[0], r[1]); }, fail);
    }
    function save(body, msg) { return T.post('/api/config', body).then(function () { toast(msg || 'Saved'); }, fail); }
    // Which network the camera is on, in words: the saved one it joins, its own, or both.
    function wifiNow(w) {
      var t;
      if (w.ap_only) return 'Using its own network only, "' + w.ap.ssid + '", at http://192.168.4.1/' + (w.ap.clients ? ' (' + w.ap.clients + ' connected)' : '') + '. ' +
        (w.saved ? '"' + w.ssid + '" stays saved but is not tried, after restarts too, until you choose it again.' : 'No other network is saved.');
      if (w.connected) t = 'Joined "' + w.ssid + '", its saved network, at ' + w.ip + '. It rejoins it at every start.';
      else if (w.saved) t = 'Not on "' + w.ssid + '"' + (w.last_error ? ': ' + w.last_error : '') + '. ' +
        (w.retry_paused ? 'Retries are paused while someone is on its own network (each try would drop them).' : 'It tries again with the saved password every ' + (w.retry_s || 30) + ' s.');
      else t = 'No network saved.';
      if (w.ap.active) t += ' It is also serving its own network, "' + w.ap.ssid + '", at http://' + w.ap.ip + '/' + (w.ap.clients ? ' (' + w.ap.clients + ' connected)' : '') +
        (w.ap.forced ? ', kept on by request.' : w.connected ? ', until nobody is on it.' : '.');
      else if (!w.connected) t += w.ap_fallback ? ' Its own network starts if the saved one stays out of reach.' : ' Its own network is off (fallback off).';
      return t;
    }
    function wifiRender(w) {
      put('pb_wifi', [
        note(wifiNow(w), w.connected ? '' : 'warn'),
        { t: 'h4', c: 'Which network to use' },
        { t: 'div', a: { class: 'pb_row' }, c: [
          w.saved ? btn(w.connected ? 'On "' + w.ssid + '"' : 'Join "' + w.ssid + '"', function () {
            if (w.ap.active && w.ap.clients && !confirm('The camera switches channels to look for "' + w.ssid + '": if you are on its own network, this page may lose it for a few seconds. Go ahead?')) return;
            T.post('/api/wifi', { retry: true }).then(function () { toast('Joining "' + w.ssid + '" with its saved password…'); setTimeout(function () { T.get('/api/wifi').then(wifiRender); }, 8000); }, fail);
          }, w.connected ? '' : 'primary') : null,
          btn(w.ap_only ? 'Its own network only (now)' : 'Its own network only', function () {
            if (w.ap_only) return;
            if (!confirm('The camera serves only its own network, "' + w.ap.ssid + '"' + (w.saved ? ', and leaves "' + w.ssid + '" (it stays saved; choose it here or type wifi connect to go back)' : '') +
              '. If this page reaches the camera through ' + (w.connected ? '"' + w.ssid + '"' : 'another network') + ', it loses it: join "' + w.ap.ssid + '" and open http://192.168.4.1/. Go ahead?')) return;
            T.post('/api/wifi', { ap_only: true }).then(function () { toast('Switching to its own network, "' + w.ap.ssid + '"…'); setTimeout(function () { T.get('/api/wifi').then(wifiRender, function () {}); }, 3000); }, fail);
          }, w.ap_only ? 'primary' : '')] },
        { t: 'p', a: { class: 'pb_muted' }, c: 'Nothing is erased when you switch. Console: wifi connect (the saved network), wifi ap only (its own network only), wifi ap on (both). The choice holds after a restart.' },
        { t: 'div', a: { class: 'pb_stats' }, c: [
          stat('Network', 'pb_w_ssid', w.ssid || '–', w.state), stat('Address', 'pb_w_ip', w.ip || '–', w.hostname),
          stat('Signal', 'pb_w_rssi', w.connected ? w.rssi + ' dBm' : '–', w.connected ? 'channel ' + w.channel : ''),
          stat('Access point', 'pb_w_ap', w.ap_only ? 'only' : w.ap.active ? 'on' : 'off', w.ap.active ? w.ap.ssid + ' · ' + w.ap.ip : w.ap_fallback ? 'starts if WiFi fails' : 'fallback off')] },
        { t: 'h4', c: w.saved ? 'Join a different network' : 'Join a network' },
        w.saved ? { t: 'p', a: { class: 'pb_muted' }, c: 'It becomes the saved network in place of "' + w.ssid + '".' } : null,
        { t: 'p', a: { class: 'pb_muted' }, c: 'Changing WiFi from the web needs a password set on the camera (auth set, over USB), or a connection through the camera\'s own access point. Bluetooth setup works too.' },
        { t: 'div', a: { class: 'pb_row' }, c: [
          field('Network', input('pb_w_new', '', { list: 'pb_w_list', placeholder: 'SSID', autocomplete: 'off' })),
          field('Password', input('pb_w_pass', '', { type: 'password', autocomplete: 'new-password' }))
        ] },
        { t: 'datalist', a: { id: 'pb_w_list' }, c: (w.networks || []).map(function (n) { return { t: 'option', a: { value: n.ssid }, c: n.rssi + ' dBm' }; }) },
        { t: 'div', a: { class: 'pb_row' }, c: [
          btn('Join', function () {
            T.post('/api/wifi', { ssid: val('pb_w_new'), password: val('pb_w_pass') }).then(function () { toast('Joining ' + val('pb_w_new') + '…'); }, fail);
          }, w.saved && !w.connected ? '' : 'primary'),
          btn(w.scanning ? 'Scanning…' : 'Scan', function () { T.get('/api/wifi?scan=1').then(function () { setTimeout(function () { T.get('/api/wifi').then(wifiRender); }, 3500); toast('Scanning…'); }, fail); }),
          (w.networks || []).length ? { t: 'span', a: { class: 'pb_muted' }, c: w.networks.length + ' networks seen' } : null
        ] },
        { t: 'h4', c: 'Its own network (access point)' },
        { t: 'p', a: { class: 'pb_muted' }, c: 'Name "' + w.ap.ssid + '", address http://192.168.4.1/ once you have joined it. ' +
          'Its password was made up when the camera first started: the USB console shows it (wifi status). ' +
          'Set your own here, on the Connect page or with wifi ap password; it applies at once' + (w.ap.active ? ', and anyone on it (maybe this page) joins again with the new one.' : '.') },
        { t: 'div', a: { class: 'pb_row' }, c: [
          field('New access point password', input('pb_w_appass', '', { type: 'password', autocomplete: 'new-password', placeholder: '8-63 characters', minlength: 8, maxlength: 63 })),
          btn('Set', function () {
            var pw = val('pb_w_appass');
            if (pw.length < 8 || pw.length > 63) return toast('8 to 63 characters', 'error');
            T.post('/api/wifi', { ap_password: pw }).then(function () { toast(w.ap.active ? 'Saved: the access point restarts with it now' : 'Saved: used when the access point starts'); }, fail);
          })] }
      ]);
    }
    function render(cfg, w) {
      put('pb_settings', { t: 'div', a: { class: 'pb_grid2' }, c: [
        card('Device', [
          field('Name', { t: 'div', a: { class: 'pb_row' }, c: [input('pb_s_name', cfg.name, { style: 'flex:1' }),
            btn('Save', function () { save({ name: val('pb_s_name') }, 'Saved: applies after a reboot'); })] }, cfg.hostname + ' · Bluetooth and access point name'),
          { t: 'table', a: { class: 'pb_table' }, c: { t: 'tbody', c: [
            ['Board', cfg.board + (cfg.board === cfg.board_default ? '' : ' (build default: ' + cfg.board_default + ')')],
            ['Firmware', S.info.firmware + (S.info.simulated ? ' (simulated)' : '')],
            ['Sensor', S.info.sensor.model + ' ' + S.info.sensor.pid],
            ['Chip', S.info.chip.model + ' rev ' + S.info.chip.revision + ', ' + fmtBytes(S.info.chip.flash_bytes) + ' flash, ' + fmtBytes(S.info.chip.psram_bytes) + ' PSRAM'],
            ['Web password', cfg.auth ? 'set' : 'not set (auth set <password>, over USB)'],
            ['Boots', String(cfg.boot_count)],
            ['Last restart', cfg.last_restart || '–']
          ].map(function (r) { return { t: 'tr', c: [{ t: 'td', a: { class: 'pb_muted' }, c: r[0] }, { t: 'td', c: r[1] }] }; }) } }
        ]),
        card('Options', [
          { t: 'div', a: { class: 'pb_stack', style: 'gap:10px' }, c: [
            toggle('pb_s_apfb', cfg.ap_fallback, function (e) { save({ ap_fallback: e.target.checked }); }, 'Start an access point when WiFi is not available'),
            toggle('pb_s_ntp', cfg.ntp, function (e) { save({ ntp: e.target.checked }); }, 'Set the clock from pool.ntp.org (off: this browser sets it)'),
            toggle('pb_s_cors', cfg.cors, function (e) { save({ cors: e.target.checked }); }, 'Allow other web apps to use the API (CORS)'),
            { t: 'div', a: { class: 'pb_row' }, c: [btn('Set the camera clock from this browser', function () {
              T.post('/api/time', { epoch_ms: Date.now() }).then(function () { toast('Clock set'); }, fail);
            })] }
          ] }
        ]),
        card('WiFi', { t: 'div', a: { id: 'pb_wifi' }, c: '' }),
        card('Stream', [
          { t: 'p', a: { class: 'pb_muted' }, c: 'The MJPEG stream runs on port 81, up to four viewers. Stop it to free bandwidth for recording.' },
          { t: 'div', a: { class: 'pb_row' }, c: [
            btn('Start stream', function () { T.post('/api/cli', { cmd: 'stream start' }).then(function () { toast('Stream on'); }, fail); }),
            btn('Stop stream', function () { T.post('/api/cli', { cmd: 'stream stop' }).then(function () { toast('Stream stopped'); }, fail); })
          ] }
        ])
      ] });
      wifiRender(w);
    }
    setTimeout(load, 0);
    return { t: 'div', a: { id: 'pb_settings' }, c: 'Loading…' };
  }

  // =====================================================================================
  // Terminal
  // =====================================================================================

  // The console session opens on the first visit to Terminal and stays open while you use the
  // other views, so the Terminal shows what they did (the camera announces each change).
  var termSink = null;
  function termOut(s) {
    if (termSink) return termSink(s);
    S.termText = (S.termText || '') + s;
    if (S.termText.length > 80000) S.termText = S.termText.slice(-60000);
  }

  function viewTerminal() {
    var term = null, hist = S.termHistory || (S.termHistory = []), hpos = -1, input = null;
    function out(s) { termOut(s); }
    function send(line) {
      if (term) term.follow();
      if (line.trim()) { hist.push(line); if (hist.length > 100) hist.shift(); }
      hpos = -1;
      if (line.trim() === 'clear') { term.clear(); out('pixelbrat> '); return; }
      // Shown after the prompt, as a terminal shows what you type (the reply comes later); a
      // command waiting for the link is shown when it goes out.
      if (S.con.send(line) !== false) out(line + '\n');
    }
    function key(e) {
      if (term && term.pageKeys(e)) return;
      if (e.key === 'Enter') { send(e.target.value); e.target.value = ''; e.preventDefault(); }
      else if (e.key === 'ArrowUp' && hist.length) { hpos = hpos < 0 ? hist.length - 1 : Math.max(0, hpos - 1); e.target.value = hist[hpos]; e.preventDefault(); }
      else if (e.key === 'ArrowDown' && hpos >= 0) { hpos++; e.target.value = hpos < hist.length ? hist[hpos] : ''; if (hpos >= hist.length) hpos = -1; e.preventDefault(); }
    }
    function start() {
      term = bw.el('pb_term').bw;
      term.write(S.termText || '');
      termSink = function (s) { term.write(s); S.termText = term.text(); };
      if (!S.con) S.con = T.console(termOut, function (st) { S.conState = st; bw.patch('pb_term_state', st); });
      input = bw.el('pb_term_in');   // the parent's o.mounted runs before its children's
      input.focus();
    }
    onLeave(function () { termSink = null; });
    var quick = ['help', 'status', 'cam controls', 'cam resolution list', 'stats', 'fs ls', 'motion', 'help cam resolution'];
    return { t: 'div', a: { class: 'pb_stack' }, o: { mounted: start }, c: [
      card('Console', [
        PixelbratTerm.view({ id: 'pb_term', 'class': 'pb_term', label: 'Console output', fit: 0.58, minRows: 10, maxRows: 40,
          onclick: function () { if (!String(getSelection())) input.focus(); } }),
        { t: 'div', a: { class: 'pb_term_in' }, c: [
          { t: 'input', a: { class: 'pb_input', id: 'pb_term_in', placeholder: 'type a command (help lists them)', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Command', onkeydown: key } },
          btn('Send', function () { send(input.value); input.value = ''; input.focus(); }, 'primary')
        ] },
        { t: 'div', a: { class: 'pb_row', style: 'margin-top:8px' }, c: quick.map(function (q) { return btn(q, function () { send(q); }, 'sm'); }) }
      ], { aside: { t: 'span', a: { class: 'pb_muted', id: 'pb_term_state' }, c: T.simulated ? 'simulated' : S.conState || 'connecting…' } }),
      { t: 'p', a: { class: 'pb_muted' }, c: 'The same console is on USB serial (115200) and Bluetooth (Nordic UART). Commands that change WiFi, the name, the password or the board need trust on the web: see help auth.' }
    ] };
  }

  // =====================================================================================
  // Diagnostics
  // =====================================================================================

  function viewDiagnostics() {
    var timer = null, fpsHist = [], bpsHist = [];
    function spark(id, data, color, label) {
      var c = bw.el(id);
      if (!c) return;
      var w = c.width = c.clientWidth || 300, h = c.height = 70, x = c.getContext('2d'), max = Math.max.apply(null, data.concat([1]));
      x.clearRect(0, 0, w, h);
      x.strokeStyle = color; x.lineWidth = 2; x.beginPath();
      data.forEach(function (v, i) { var px = i / Math.max(1, data.length - 1) * w, py = h - 4 - v / max * (h - 16); if (i) x.lineTo(px, py); else x.moveTo(px, py); });
      x.stroke();
      x.fillStyle = color; x.font = '11px ' + mono; x.fillText(label + ' (max ' + (max >= 1000 ? fmtBytes(max) : max.toFixed(1)) + ')', 6, 12);
    }
    function poll() {
      T.get('/api/stats').then(function (s) {
        bw.patch('pb_d_fps', s.camera.fps.toFixed(1));
        bw.patch('pb_d_fps_sub', 'target ' + (s.camera.fps_target || '∞'));
        bw.patch('pb_d_frame', fmtBytes(s.camera.avg_frame_bytes));
        bw.patch('pb_d_bps', fmtBytes(s.camera.bytes_per_s) + '/s');
        bw.patch('pb_d_drop', String(s.camera.dropped));
        bw.patch('pb_d_drop_sub', s.camera.errors + ' errors · ' + s.camera.frames + ' frames');
        bw.patch('pb_d_view', s.stream.clients + ' / ' + s.stream.max_clients);
        bw.patch('pb_d_view_sub', s.stream.fps.toFixed(1) + ' fps sent · ' + s.stream.skipped + ' skipped');
        bw.patch('pb_d_heap', fmtBytes(s.memory.heap_free));
        bw.patch('pb_d_heap_sub', 'min ' + fmtBytes(s.memory.heap_min));
        bw.patch('pb_d_psram', fmtBytes(s.memory.psram_free));
        bw.patch('pb_d_psram_sub', 'of ' + fmtBytes(s.memory.psram_total));
        bw.patch('pb_d_rssi', s.network.rssi ? s.network.rssi + ' dBm' : '–');
        bw.patch('pb_d_up', fmtUptime(s.uptime_s));
        bw.patch('pb_d_motion', s.motion.decode_ms + ' ms');
        fpsHist.push(s.camera.fps); bpsHist.push(s.camera.bytes_per_s);
        if (fpsHist.length > 120) { fpsHist.shift(); bpsHist.shift(); }
        spark('pb_d_spark_fps', fpsHist, '#22d3ee', 'fps');
        spark('pb_d_spark_bps', bpsHist, '#e879f9', 'bytes/s');
        bw.patch('pb_d_stats', JSON.stringify(s, null, 2));
      }, function () {});
    }
    function latency() {
      var n = 5, times = [], t;
      (function one() {
        t = performance.now();
        T.capture('?still=0').then(function (c) {
          times.push(performance.now() - t);
          if (times.length < n) one();
          else bw.patch('pb_d_lat', 'capture round trip: ' + Math.min.apply(null, times).toFixed(0) + ' ms best, ' + (times.reduce(function (a, b) { return a + b; }) / n).toFixed(0) + ' ms mean (' + fmtBytes(c.blob.size) + ')');
        }, fail);
      })();
    }
    function logs() { bw.patch('pb_d_log', S.logs.map(function (l) { return '[' + fmtUptime(l.uptime_s) + '] ' + l.msg; }).join('\n') || '(nothing yet)'); }
    setTimeout(function () {
      poll(); logs();
      T.get('/api/info').then(function (i) { bw.patch('pb_d_info', JSON.stringify(i, null, 2)); });
      T.get('/api/capabilities').then(function (c) { bw.patch('pb_d_caps', JSON.stringify(c, null, 2)); });
    }, 0);
    timer = setInterval(poll, 2000);
    onLeave(function () { clearInterval(timer); });
    onLeave(bw.sub('pb.log', logs));
    return { t: 'div', a: { class: 'pb_stack' }, c: [
      card('Measured performance', [
        { t: 'div', a: { class: 'pb_stats' }, c: [
          stat('Camera fps', 'pb_d_fps', '–', ' '), stat('Avg frame', 'pb_d_frame'), stat('Throughput', 'pb_d_bps'),
          stat('Dropped', 'pb_d_drop', '–', ' '), stat('Viewers', 'pb_d_view', '–', ' '), stat('Heap free', 'pb_d_heap', '–', ' '),
          stat('PSRAM free', 'pb_d_psram', '–', ' '), stat('WiFi', 'pb_d_rssi'), stat('Uptime', 'pb_d_up'), stat('Motion decode', 'pb_d_motion')] },
        { t: 'div', a: { class: 'pb_grid2', style: 'margin-top:12px' }, c: [
          { t: 'canvas', a: { class: 'pb_spark', id: 'pb_d_spark_fps' } }, { t: 'canvas', a: { class: 'pb_spark', id: 'pb_d_spark_bps' } }] },
        { t: 'p', a: { class: 'pb_muted' }, c: 'Frame rate depends on resolution, JPEG quality, light (dark scenes expose longer) and the network. These are measured, not promised.' },
        { t: 'div', a: { class: 'pb_row' }, c: [btn('Measure capture latency', latency), { t: 'span', a: { class: 'pb_mono', id: 'pb_d_lat' }, c: '' }] }
      ]),
      { t: 'div', a: { class: 'pb_grid2' }, c: [
        card('Events', { t: 'pre', a: { class: 'pb_log', id: 'pb_d_log' }, c: '' }),
        card('/api/stats', { t: 'pre', a: { class: 'pb_json', id: 'pb_d_stats' }, c: '' }),
        card('/api/info', { t: 'pre', a: { class: 'pb_json', id: 'pb_d_info' }, c: '' }),
        card('/api/capabilities', { t: 'pre', a: { class: 'pb_json', id: 'pb_d_caps' }, c: '' })
      ] }
    ] };
  }

  // =====================================================================================

  root.PixelbratApp = { mount: mount, version: VERSION, deviceTransport: deviceTransport, simTransport: simTransport, fmtBytes: fmtBytes };

  var me = document.currentScript;
  if (me && me.getAttribute('data-mount')) {
    var go = function () { mount(me.getAttribute('data-mount'), { base: '' }); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  }
})(typeof self !== 'undefined' ? self : this);
