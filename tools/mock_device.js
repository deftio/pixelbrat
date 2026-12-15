#!/usr/bin/env node
/* A stand-in Pixelbrat on your computer, for working on the web app without a board.
 *
 *   node tools/mock_device.js [--port 8080] [--stream-port 8081] [--password secret]
 *
 * Serves web/index.html and the app files straight from the repository (edit, reload),
 * and answers the HTTP API with the same JSON shapes the firmware writes (src/device.cpp,
 * src/jobs.cpp, src/net.cpp). Frames are the JPEGs in tests/fixtures, cycled. The MJPEG
 * stream runs on its own port as on the camera (81 there). Files live in memory.
 * The WebSocket console is not emulated: the app falls back to POST /api/cli, as it
 * does on any camera whose WebSocket is busy.
 *
 * No dependencies: Node 18 or newer. The tests start it (tests/js/mock.test.mjs).
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const D = require(path.join(ROOT, 'docs/js/device-data.js'));

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function createMock(opts) {
  opts = opts || {};
  let PORT = opts.port === undefined ? 8080 : +opts.port, SPORT = opts.streamPort === undefined ? 8081 : +opts.streamPort;
  const password = opts.password || '';
  const frames = fs.readdirSync(path.join(ROOT, 'tests/fixtures')).filter(f => /^frame-\d+\.jpg$/.test(f)).sort()
    .map(f => fs.readFileSync(path.join(ROOT, 'tests/fixtures', f)));
  const boot = Date.now();
  const st = {
    name: 'pixelbrat', res: D.resolutions.find(r => r.name === 'QVGA'), still: D.resolutions.find(r => r.name === 'UXGA'), fps: 15, ctl: {}, streamOn: true, cors: false, ntp: false, apFallback: true,
    seq: 0, epoch: null, files: new Map(), dirs: new Set(['/', '/photos', '/videos', '/timelapse', '/motion']),
    record: null, timelapse: null, motion: { enabled: false, threshold: 25, area: 2, cooldown_s: 10, interval_ms: 250, action: 'event', clip_s: 10, roi: [0, 0, 1, 1], events: 0 }
  };
  D.controls.forEach(c => { st.ctl[c.name] = c.def; });
  const MAX = D.resolutions.find(r => r.name === 'UXGA').index;   // an OV2640
  const sse = new Set(), viewers = new Set();
  const uptime = () => Math.floor((Date.now() - boot) / 1000);
  const nowMs = () => st.epoch === null ? null : Math.round(st.epoch * 1000 + Date.now() - st.epochAt);
  const now = () => st.epoch === null ? null : Math.floor(nowMs() / 1000);
  // Other cameras this one 'finds' by mDNS (opts.peers: [{name, ip, port, ...}]), for multi-camera clients.
  const peers = (opts.peers || []).map(p => Object.assign({ host: p.name + '.local', port: 80, fw: D.version || '', board: 'xiao-esp32s3-sense', sensor: 'OV2640', stream: 81 }, p));
  const frame = () => frames[st.seq++ % frames.length];
  const TOTAL = 31914983424;
  const used = () => [...st.files.values()].reduce((a, f) => a + f.data.length, 0);
  const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

  // ---- JSON documents, field for field as the firmware writes them ----
  const resJson = r => ({ name: r.name, width: r.w, height: r.h, index: r.index });
  const info = () => ({ device: 'pixelbrat', name: st.name, id: 'pixelbrat-00c0de', firmware: D.version, built: 'mock',
    board: { name: D.boards[0].name, label: D.boards[0].label },
    sensor: { model: 'OV2640', pid: '0x0026', max_resolution: resJson(D.resolutions[MAX]) },
    chip: { model: 'ESP32-S3', cores: 2, revision: 0, cpu_mhz: 240, flash_bytes: 8388608, psram_bytes: 8388608, mac: '02:00:00:00:c0:de' },
    idf: 'mock', hostname: st.name + '.local', uptime_s: uptime() });
  const supported = D.resolutions.filter(r => r.index <= MAX);
  const caps = () => ({ device: 'pixelbrat', firmware: D.version,
    camera: { detected: true, sensor: 'OV2640', resolutions: supported.map(r => [r.w, r.h]), resolution_names: supported.map(r => r.name),
      formats: ['jpeg'], fps_target_supported: true, fps_max: 'unknown', controls: D.controls.map(c => c.name) },
    storage: { supported: true, present: true, mounted: true, interface: 'spi', total_bytes: TOTAL, free_bytes: TOTAL - used() },
    memory: { psram: true, psram_bytes: 8388608 },
    transports: { serial: true, ble: true, wifi: true, websocket: true, sse: true },
    features: { streaming: true, capture: true, recording: true, timelapse: true, motion_trigger: true, motion_actions_on_device: true,
      browser_filters: true, password: true, mdns: true, ap_fallback: true },
    board: { name: D.boards[0].name, label: D.boards[0].label, led: true, button: true } });
  const recordJson = () => { const r = st.record || st.lastRecord || {};
    return { active: !!st.record, path: r.path || '', frames: r.frames || 0, bytes: r.bytes || 0, seconds: r.start ? +(((r.end || Date.now()) - r.start) / 1000).toFixed(1) : 0,
      limit_s: r.limit || 0, fps: r.fps || 0, skipped: 0, files: r.path ? 1 : 0, format: 'avi-mjpeg', storage: true }; };
  const tlJson = () => { const t = st.timelapse || st.lastTimelapse || {};
    return { active: !!st.timelapse, dir: t.dir || '', shots: t.shots || 0, skipped: 0, next_in_ms: st.timelapse ? Math.max(0, t.next - Date.now()) : 0,
      elapsed_s: t.start && Date.now() > t.start ? Math.floor(((t.end || Date.now()) - t.start) / 1000) : 0, interval_ms: t.interval_ms || 5000, count: t.count || 0, duration_s: t.duration_s || 0,
      align: !!t.align, first_at_ms: t.first_at_ms || 0, storage: true }; };
  const motionJson = () => Object.assign({}, st.motion, { score: st.motion.enabled ? 0.004 : 0, active: false, last_event_ago_s: 0, checked: st.motion.enabled ? st.seq : 0,
    decode_ms: 4, last_file: '', storage: true });
  const status = () => ({ name: st.name, uptime_s: uptime(), time: now(),
    camera: { ok: true, sensor: 'OV2640', resolution: st.res.name, width: st.res.w, height: st.res.h, still_resolution: st.still.name, still_width: st.still.w, still_height: st.still.h, fps_target: st.fps, fps: st.fps || 20, quality: st.ctl.quality, seq: st.seq },
    stream: { enabled: st.streamOn, clients: viewers.size, fps: viewers.size ? st.fps : 0 },
    record: { active: !!st.record, path: recordJson().path, seconds: Math.round(recordJson().seconds) },
    timelapse: { active: !!st.timelapse, shots: tlJson().shots, next_in_ms: tlJson().next_in_ms },
    motion: { enabled: st.motion.enabled, score: motionJson().score, events: st.motion.events },
    storage: { mounted: true, total_bytes: TOTAL, free_bytes: TOTAL - used() },
    wifi: { state: 'connected', ssid: 'mock-network', ip: '127.0.0.1', rssi: -50, ap: false, ap_ip: '' },
    ble: { on: false, always: false, connected: false, setup_open: false }, auth: !!password });
  const stats = () => ({ uptime_s: uptime(),
    camera: { frames: st.seq, dropped: 0, errors: 0, fps: st.fps || 20, fps_target: st.fps, avg_frame_bytes: frames[0].length, bytes_per_s: frames[0].length * (st.fps || 20), last_seq: st.seq, pool_bytes: 4 * 65536, demand: viewers.size },
    stream: { enabled: st.streamOn, port: SPORT, clients: viewers.size, max_clients: 4, served: 0, frames_sent: 0, bytes_sent: 0, skipped: 0, fps: 0, bytes_per_s: 0 },
    record: { active: !!st.record, frames: recordJson().frames, skipped: 0, bytes: recordJson().bytes },
    motion: { checked: motionJson().checked, decode_ms: 4 },
    memory: { heap_free: 180000, heap_min: 150000, heap_largest: 110000, psram_total: 8388608, psram_free: 7000000 },
    network: { rssi: -50, sse_clients: sse.size, ws_clients: 0, ap_clients: 0 } });
  const camera = () => ({ ok: true, sensor: 'OV2640', resolution: resJson(st.res), still_resolution: resJson(st.still), fps_target: st.fps,
    controls: D.controls.map(c => Object.assign({ name: c.name, label: c.label, group: c.group, kind: c.kind, min: c.min, max: c.max, default: c.def, value: st.ctl[c.name], unit: c.unit, help: c.help },
      c.kind === 'enum' ? { options: c.options } : {})), unsupported: [] });
  const config = () => ({ name: st.name, hostname: st.name + '.local', board: D.boards[0].name, board_default: D.boards[0].name, wifi_ssid: 'mock-network',
    ap_fallback: st.apFallback, ap_ssid: 'pixelbrat-00c0de', auth: !!password, cors: st.cors, ntp: st.ntp, stream_enabled: st.streamOn, record_fps: 0,
    timelapse: { interval_ms: 5000, count: 0, duration_s: 0 }, boot_count: 1, last_restart: 'power on' });
  const wifi = scan => Object.assign({ state: 'connected', ssid: 'mock-network', saved: true, retry_s: 30, retry_paused: false, ap_only: false, connected: true, ip: '127.0.0.1', rssi: -50, last_error: '', channel: 6, mac: '02:00:00:00:c0:de',
    hostname: st.name + '.local', ap_fallback: st.apFallback, ap: { active: false, forced: false, ssid: 'pixelbrat-00c0de', ip: '', clients: 0 }, scanning: false },
    scan ? { networks: [{ ssid: 'mock-network', rssi: -50, secure: true, channel: 6 }, { ssid: 'neighbours', rssi: -78, secure: true, channel: 11 }] } : {});
  const storage = () => ({ supported: true, formatting: false, format_error: '', present: true, mounted: true, interface: 'spi', card: 'SDHC', total_bytes: TOTAL, used_bytes: used(), free_bytes: TOTAL - used() });

  function publish(ev, data) { const m = `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`; sse.forEach(r => r.write(m)); }
  function save(p, data) { st.files.set(p, { data, time: now() || Math.floor(Date.now() / 1000) }); }

  // A minimal MJPEG AVI, enough for the app's player (layout as src/core/avi.h).
  function avi(jpegs, fps) {
    const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
    const chunks = jpegs.map(j => Buffer.concat([Buffer.from('00dc'), u32(j.length), j, j.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]));
    const movi = Buffer.concat(chunks);
    const hdr = Buffer.alloc(224);
    hdr.write('RIFF', 0); hdr.write('AVI ', 8); hdr.write('LIST', 12); hdr.writeUInt32LE(208 - 20 + 4, 16); hdr.write('hdrl', 20);
    hdr.write('avih', 24); hdr.writeUInt32LE(56, 28); hdr.writeUInt32LE(Math.round(1e6 / fps), 32);
    hdr.write('LIST', 212); hdr.writeUInt32LE(movi.length + 4, 216); hdr.write('movi', 220);
    const out = Buffer.concat([hdr, movi, Buffer.from('idx1'), u32(0)]);
    out.writeUInt32LE(out.length - 8, 4);
    return out;
  }

  const cli = line => {
    const a = line.trim().split(/\s+/), c = a[0] || '';
    if (c === '' ) return '';
    if (c === 'help') {
      const topic = a.slice(1).join(' ');
      if (!topic) return D.help.filter(h => !h.topic.includes(' ')).map(h => '  ' + h.topic.padEnd(12) + h.summary).join('\n') + '\n';
      const h = D.help.find(x => x.topic === topic);
      return h ? `${h.topic}: ${h.summary}\nusage:\n  ${h.usage.split('\n').join('\n  ')}\n${h.details}\n` : `no help for "${topic}"\n`;
    }
    if (c === 'status') return `${st.name}  up ${uptime()} s\n  camera   OV2640 ${st.res.name} (mock)\n`;
    if (c === 'version') return D.version + ' (mock)\n';
    if (c === 'stream' && a[1] === 'start') { st.streamOn = true; return 'stream on\n'; }
    if (c === 'stream' && a[1] === 'stop') { st.streamOn = false; return 'stream off\n'; }
    if (c === 'cam' && a[1] === 'reset') { D.controls.forEach(x => { st.ctl[x.name] = x.def; }); return 'camera settings reset\n'; }
    return `${c}: not in the mock (the camera knows it: help ${c})\n`;
  };

  function authorized(req, url) {
    if (!password) return true;
    const h = req.headers.authorization || '';
    if (h.startsWith('Basic ')) {
      const p = Buffer.from(h.slice(6), 'base64').toString().split(':').slice(1).join(':');
      if (p === password) return true;
    }
    return url && url.searchParams.get('token') === token();
  }
  // As the firmware: HMAC-SHA256 of the password under a random key that never leaves the camera.
  const tokenKey = crypto.randomBytes(32);
  const token = () => password ? crypto.createHmac('sha256', tokenKey).update('pixelbrat-stream:' + password).digest('hex').slice(0, 32) : '';

  function send(res, code, body, headers) {
    const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
    res.writeHead(code, Object.assign({ 'Content-Type': isJson ? 'application/json' : 'text/plain', 'Cache-Control': 'no-store' }, st.cors ? { 'Access-Control-Allow-Origin': '*' } : {}, headers || {}));
    res.end(isJson ? JSON.stringify(body) : body);
  }
  const err = (res, code, msg) => send(res, code, { ok: false, error: msg });

  const STATIC = { '/': 'web/index.html', '/index.html': 'web/index.html', '/js/app.js': 'docs/js/app.js', '/js/filters.js': 'docs/js/filters.js',
    '/js/term.js': 'docs/js/term.js',
    '/img/logo.svg': 'docs/img/logo.svg', '/bitwrench.js': 'docs/vendor/bitwrench.umd.min.js' };
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };

  function body(req) {
    return new Promise(resolve => { let s = ''; req.on('data', d => { s += d; }); req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { resolve(null); } }); });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method;
    if (STATIC[p] && m === 'GET') {
      const f = path.join(ROOT, STATIC[p]);
      return send(res, 200, fs.readFileSync(f), { 'Content-Type': MIME[path.extname(f)] });
    }
    if (m === 'OPTIONS') return st.cors ? send(res, 204, '', { 'Access-Control-Allow-Methods': 'GET, POST, DELETE', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' }) : err(res, 404, 'not found');
    // As the firmware: the stream token opens GET /stream (the redirect) and nothing else here.
    if (!authorized(req, m === 'GET' && p === '/stream' ? url : null)) return send(res, 401, { ok: false, error: 'password required' }, { 'WWW-Authenticate': 'Basic realm="pixelbrat"' });
    if ((m === 'POST' || m === 'DELETE') && !st.cors && req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
      return err(res, 403, 'cross-origin request refused (turn on CORS in Settings to allow it)');
    let j = {};
    if (m === 'POST') {
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return err(res, 415, 'send JSON (Content-Type: application/json)');
      j = await body(req);
      if (j === null) return err(res, 400, 'invalid JSON');
    }
    const ok = (k, v) => send(res, 200, Object.assign({ ok: true }, k ? { [k]: v } : {}));
    const route = m + ' ' + p;
    switch (route) {
      case 'GET /api': return send(res, 200, { routes: D.routes.map(r => ({ method: r.method, path: r.path, summary: r.summary, params: r.params })) });
      case 'GET /api/info': return send(res, 200, info());
      case 'GET /api/capabilities': return send(res, 200, caps());
      case 'GET /api/status': return send(res, 200, status());
      case 'GET /api/stats': return send(res, 200, stats());
      case 'GET /api/camera': return send(res, 200, camera());
      case 'GET /api/resolutions': return send(res, 200, { current: resJson(st.res), still: resJson(st.still), max: resJson(D.resolutions[MAX]), resolutions: supported.map(resJson) });
      case 'GET /api/framerates': return send(res, 200, { target: st.fps, measured: st.fps || 20, min: 0, max: 60, max_achievable: 'unknown',
        note: 'the target is a cap; what you get depends on resolution, quality, light and the network', presets: [0, 1, 2, 5, 10, 15, 20, 25, 30] });
      case 'GET /stream': res.writeHead(302, { Location: `http://${(req.headers.host || 'localhost').split(':')[0]}:${SPORT}/stream${password ? '?token=' + token() : ''}` }); return res.end();
      case 'GET /api/stream': return send(res, 200, { url: `http://${(req.headers.host || 'localhost').split(':')[0]}:${SPORT}/stream${password ? '?token=' + token() : ''}`, port: SPORT, enabled: st.streamOn, clients: viewers.size, max_clients: 4 });
      case 'POST /api/camera': {
        const errors = {};
        if (j.resolution !== undefined) { const r = supported.find(x => x.name === String(j.resolution).toUpperCase()); if (r) st.res = r; else errors.resolution = 'not supported by this sensor: ' + j.resolution; }
        if (j.still_resolution !== undefined) { const r = supported.find(x => x.name === String(j.still_resolution).toUpperCase()); if (r) st.still = r; else errors.still_resolution = 'not supported by this sensor: ' + j.still_resolution; }
        if (j.fps !== undefined) st.fps = Math.max(0, Math.min(60, +j.fps));
        D.controls.forEach(c => { if (j[c.name] !== undefined) { const v = +j[c.name]; if (v < c.min || v > c.max) errors[c.name] = `${c.name}: ${c.min} to ${c.max}`; else st.ctl[c.name] = v; } });
        const good = !Object.keys(errors).length;
        return send(res, good ? 200 : 400, { ok: good, errors, camera: camera() });
      }
      case 'GET /capture': {
        const f = frame();
        const h = { 'Content-Type': 'image/jpeg', 'X-Frame-Seq': String(st.seq), 'X-Timestamp': (Date.now() / 1000).toFixed(6), ...(nowMs() === null ? {} : { 'X-Epoch-Ms': String(nowMs()) }), 'X-Frame-Size': url.searchParams.get('still') === '0' ? `${st.res.w}x${st.res.h}` : `${st.still.w}x${st.still.h}`,
          'Access-Control-Expose-Headers': 'X-Frame-Seq, X-Timestamp, X-Epoch-Ms, X-Frame-Size, X-Saved-Path, X-Save-Error' };
        if (url.searchParams.get('save') === '1') { const sp = '/photos/' + stamp() + '-' + st.seq + '.jpg'; save(sp, f); h['X-Saved-Path'] = sp; }
        return send(res, 200, f, h);
      }
      case 'GET /api/storage': return send(res, 200, storage());
      case 'GET /api/files': {
        const dir = (url.searchParams.get('path') || '/').replace(/\/+$/, '') || '/';
        if (!st.dirs.has(dir)) return err(res, 404, 'no such folder: ' + dir);
        const pre = dir === '/' ? '/' : dir + '/';
        const names = new Map();
        st.dirs.forEach(d => { if (d !== dir && d.startsWith(pre) && !d.slice(pre.length).includes('/')) names.set(d.slice(pre.length), { name: d.slice(pre.length), dir: true, size: 0, time: 0 }); });
        st.files.forEach((f, k) => { if (k.startsWith(pre) && !k.slice(pre.length).includes('/')) names.set(k.slice(pre.length), { name: k.slice(pre.length), dir: false, size: f.data.length, time: f.time }); });
        const all = [...names.values()], off = +(url.searchParams.get('offset') || 0), lim = Math.min(1000, +(url.searchParams.get('limit') || 500));
        return send(res, 200, { path: dir, entries: all.slice(off, off + lim), total: all.length, offset: off, limit: lim });
      }
      case 'GET /api/record': return send(res, 200, recordJson());
      case 'POST /api/record':
        if (j.action === 'start' && !st.record) {
          st.record = { path: '/videos/' + stamp() + '.avi', start: Date.now(), frames: 0, bytes: 0, limit: +j.seconds || 0, fps: +j.fps || 0, jpegs: [] };
          st.record.timer = setInterval(() => { const f = frame(); st.record.jpegs.push(f); st.record.frames++; st.record.bytes += f.length + 8; publish('record', recordJson()); }, 1000 / (st.fps || 15));
        } else if (j.action === 'stop' && st.record) {
          clearInterval(st.record.timer); st.record.end = Date.now(); save(st.record.path, avi(st.record.jpegs, st.fps || 15));
          st.lastRecord = st.record; st.record = null; publish('record', recordJson());
        }
        return ok('record', recordJson());
      case 'GET /api/timelapse': return send(res, 200, tlJson());
      case 'POST /api/timelapse':
        if (j.action === 'start' && !st.timelapse) {
          const iv = Math.max(200, +j.interval_ms || 5000);
          let delay = 0, n = null;   // as the firmware's timelapseFirstDelay
          if (j.at_ms || j.align) {
            n = nowMs();
            if (n === null || n < 1704067200000) return err(res, 409, 'clock not set: POST /api/time or time ntp on');
            if (j.at_ms) {
              delay = j.at_ms - n;
              if (delay < 0) return err(res, 409, 'at_ms is in the past');
              if (delay > 86400000) return err(res, 409, 'at_ms is more than 24 h ahead');
            } else delay = (iv - n % iv) % iv;
          }
          const t = st.timelapse = { dir: '/timelapse/' + stamp(), interval_ms: iv, count: +j.count || 0, duration_s: +j.duration_s || 0, start: Date.now() + delay, shots: 0,
            align: !!j.align && !j.at_ms, first_at_ms: j.at_ms || j.align ? n + delay : 0 };
          st.dirs.add(t.dir); t.next = t.start;
          t.timer = setInterval(() => { if (Date.now() < t.next) return; t.shots++; save(`${t.dir}/frame_${String(t.shots).padStart(5, '0')}.jpg`, frame()); t.next += t.interval_ms; publish('timelapse', tlJson()); }, 50);
        } else if (j.action === 'stop' && st.timelapse) { clearInterval(st.timelapse.timer); st.timelapse.end = Date.now(); st.lastTimelapse = st.timelapse; st.timelapse = null; }
        return ok('timelapse', tlJson());
      case 'GET /api/motion': return send(res, 200, motionJson());
      case 'POST /api/motion':
        ['enabled', 'threshold', 'area', 'cooldown_s', 'interval_ms', 'action', 'clip_s'].forEach(k => { if (j[k] !== undefined) st.motion[k] = j[k]; });
        if (j.roi !== undefined) st.motion.roi = j.roi || [0, 0, 1, 1];
        return ok('motion', motionJson());
      case 'GET /api/wifi': return send(res, 200, wifi(true));
      case 'POST /api/wifi': return password ? ok('wifi', wifi(false)) : err(res, 403, 'changing WiFi from the web needs a password set (auth set) or the camera\'s own access point');
      case 'GET /api/config': return send(res, 200, config());
      case 'POST /api/config':
        if ((j.name !== undefined || j.ap_fallback !== undefined) && !password) return err(res, 403, 'changing the name or the access point needs a password set (auth set) or the camera\'s own access point');
        if (j.name !== undefined) st.name = j.name;
        if (j.ap_fallback !== undefined) st.apFallback = !!j.ap_fallback;
        if (j.cors !== undefined) st.cors = !!j.cors;
        if (j.ntp !== undefined) st.ntp = !!j.ntp;
        return ok('config', config());
      case 'GET /api/time': { const n = nowMs(); return send(res, 200, { set: n !== null && n >= 1704067200000, epoch_ms: n, uptime_ms: Date.now() - boot, ntp: st.ntp }); }
      case 'GET /api/peers': return send(res, 200, { peers, age_ms: 1000, scanning: false });
      case 'POST /api/time':
        if (typeof j.epoch_ms !== 'number') return err(res, 400, 'send {"epoch_ms": <milliseconds since 1970>}');
        st.epoch = j.epoch_ms / 1000; st.epochAt = Date.now();
        return ok('time', now());
      case 'POST /api/cli':
        if (typeof j.cmd !== 'string' || j.cmd.length > 250) return err(res, 400, 'send {"cmd": "<command line>"} (up to 250 characters)');
        return send(res, 200, { ok: true, cmd: j.cmd, output: cli(j.cmd) });
      case 'GET /api/help': {
        const t = url.searchParams.get('topic');
        if (!t) return send(res, 200, { commands: D.help.filter(h => !h.topic.includes(' ')).map(h => ({ name: h.topic, summary: h.summary })) });
        const h = D.help.find(x => x.topic === t);
        return h ? send(res, 200, h) : err(res, 404, `no help for "${t}"`);
      }
      case 'GET /api/events':
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`event: status\ndata: ${JSON.stringify(status())}\n\n`);
        sse.add(res); req.on('close', () => sse.delete(res));
        return;
    }
    if (p.startsWith('/files/')) {
      const fp = decodeURIComponent(p.slice(6));
      if (fp.includes('..')) return err(res, 400, 'bad path');
      if (m === 'GET') {
        const f = st.files.get(fp);
        if (!f) return err(res, 404, 'no such file: ' + fp);
        return send(res, 200, f.data, Object.assign({ 'Content-Type': fp.endsWith('.jpg') ? 'image/jpeg' : fp.endsWith('.avi') ? 'video/x-msvideo' : 'application/octet-stream' },
          url.searchParams.get('download') === '1' ? { 'Content-Disposition': `attachment; filename="${path.basename(fp)}"` } : {}));
      }
      if (m === 'DELETE') {
        if (st.files.delete(fp)) return ok();
        if (st.dirs.has(fp) && ![...st.files.keys()].some(k => k.startsWith(fp + '/'))) { st.dirs.delete(fp); return ok(); }
        return err(res, 404, 'no such file, or a folder that is not empty: ' + fp);
      }
    }
    return err(res, 404, 'not found: ' + p + ' (GET /api lists the API)');
  });

  // ---- the MJPEG stream, on its own port like the camera ----
  const streamServer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/stream' && url.pathname !== '/') { res.writeHead(404); return res.end(); }
    if (!authorized(req, url)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="pixelbrat"' }); return res.end('password required'); }
    if (!st.streamOn || viewers.size >= 4) { res.writeHead(503); return res.end('stream unavailable'); }
    const h = { 'Content-Type': 'multipart/x-mixed-replace; boundary=pixelbratframe', 'Cache-Control': 'no-store' };
    const origin = req.headers.origin;
    if (st.cors) h['Access-Control-Allow-Origin'] = '*';
    else if (origin) { try { if (new URL(origin).hostname === (req.headers.host || '').split(':')[0]) h['Access-Control-Allow-Origin'] = origin; } catch (e) { /* ignore */ } }
    res.writeHead(200, h);
    viewers.add(res);
    const cap = +(url.searchParams.get('fps') || 0);
    const t = setInterval(() => {
      const f = frame();
      res.write(`--pixelbratframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${f.length}\r\nX-Frame-Seq: ${st.seq}\r\nX-Timestamp: ${(Date.now() / 1000).toFixed(6)}\r\n\r\n`);
      res.write(f); res.write('\r\n');
    }, 1000 / Math.max(1, Math.min(cap || st.fps || 20, st.fps || 20)));
    req.on('close', () => { clearInterval(t); viewers.delete(res); });
  });

  const statusTimer = setInterval(() => publish('status', status()), 2000);
  return {
    // Port 0 picks free ports; the promise resolves to {port, streamPort}.
    listen() {
      return Promise.all([new Promise(r => server.listen(PORT, '127.0.0.1', r)), new Promise(r => streamServer.listen(SPORT, '127.0.0.1', r))])
        .then(() => { PORT = server.address().port; SPORT = streamServer.address().port; return { port: PORT, streamPort: SPORT }; });
    },
    close() { clearInterval(statusTimer); sse.forEach(r => r.end()); viewers.forEach(r => r.end()); if (st.record) clearInterval(st.record.timer); if (st.timelapse) clearInterval(st.timelapse.timer);
      return Promise.all([new Promise(r => server.close(r)), new Promise(r => streamServer.close(r))]); },
    state: st, token
  };
}

module.exports = { createMock };

if (require.main === module) {
  // --peers name=ip[:port],...  pretend to find these cameras by mDNS (GET /api/peers)
  const peers = arg('peers', '').split(',').filter(Boolean).map(x => { const [name, addr] = x.split('='); const [ip, port] = (addr || '').split(':'); return { name, ip, port: +port || 80 }; });
  const mock = createMock({ port: arg('port', 8080), streamPort: arg('stream-port', 8081), password: arg('password', ''), peers });
  mock.listen().then(a => console.log(`mock Pixelbrat at http://127.0.0.1:${a.port}/  (stream on port ${a.streamPort}; Ctrl-C to stop)`));
}
