// The HTTP API as the firmware defines it, checked against the mock camera
// (tools/mock_device.js), which the web app and the Python tests run against.
// Every key the firmware writes in a JSON document must be in the mock's answer,
// so the app is tested against the real shapes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createMock } = require('../../tools/mock_device.js');
const D = require('../../docs/js/device-data.js');
const src = f => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');

let mock, base, sport;
before(async () => { mock = createMock({ port: 0, streamPort: 0 }); const a = await mock.listen(); base = `http://127.0.0.1:${a.port}`; sport = a.streamPort; });
after(() => mock.close());

const get = p => fetch(base + p).then(r => r.json());
const post = (p, b, h) => fetch(base + p, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, h || {}), body: JSON.stringify(b) });

// Keys written by one C++ function: .kv("k" / .kvReal("k" / .key("k").
function body(file, signature) {
  const s = src(file), i = s.indexOf(signature);
  assert.ok(i >= 0, signature + ' in ' + file);
  let depth = 0, j = s.indexOf('{', i);
  for (let k = j; k < s.length; k++) { if (s[k] === '{') depth++; else if (s[k] === '}' && --depth === 0) return s.slice(j, k); }
}
const keysOf = code => new Set([...code.matchAll(/\.(?:kv|kvReal|key)\("([a-z_0-9]+)"/g)].map(m => m[1]));
function allKeys(obj, out = new Set()) {
  if (Array.isArray(obj)) obj.forEach(v => allKeys(v, out));
  else if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) { out.add(k); allKeys(v, out); }
  return out;
}

const DOCS = [
  ['/api/info', 'src/device.cpp', 'std::string deviceInfoJson'],
  ['/api/capabilities', 'src/device.cpp', 'std::string deviceCapabilitiesJson'],
  ['/api/status', 'src/device.cpp', 'std::string deviceStatusJson'],
  ['/api/stats', 'src/device.cpp', 'std::string deviceStatsJson'],
  ['/api/stats', 'src/stream.cpp', 'void streamJson'],
  ['/api/camera', 'src/device.cpp', 'std::string deviceCameraJson'],
  ['/api/resolutions', 'src/device.cpp', 'std::string deviceResolutionsJson'],
  ['/api/framerates', 'src/device.cpp', 'std::string deviceFrameratesJson'],
  ['/api/config', 'src/device.cpp', 'std::string deviceConfigJson'],
  ['/api/wifi', 'src/net.cpp', 'void netWifiJson'],
  ['/api/storage', 'src/storage.cpp', 'void storageJson'],
  ['/api/record', 'src/jobs.cpp', 'void recordJson'],
  ['/api/timelapse', 'src/jobs.cpp', 'void timelapseJson'],
  ['/api/motion', 'src/jobs.cpp', 'void motionJson'],
];

for (const [path, file, sig] of DOCS) {
  test(`${path} has every key ${sig.split(' ').pop()} writes`, async () => {
    let want = keysOf(body(file, sig));
    if (sig.endsWith('deviceCameraJson') || sig.endsWith('deviceResolutionsJson') || sig.endsWith('deviceInfoJson')) want = new Set([...want, 'name', 'width', 'height', 'index']);
    if (sig.endsWith('deviceCapabilitiesJson')) want.delete('error');   // only when no camera
    if (sig.endsWith('deviceCameraJson')) { want.delete('error'); }
    ['error'].forEach(k => { if (/recordJson|timelapseJson/.test(sig)) want.delete(k); });
    const have = allKeys(await get(path));
    const missing = [...want].filter(k => !have.has(k));
    assert.deepEqual(missing, [], `the mock's ${path} lacks ${missing.join(', ')}`);
  });
}

test('every GET route in the table answers on the mock', async () => {
  for (const r of D.routes.filter(r => r.method === 'GET')) {
    if (r.path === '/api/events' || r.path === '/ws' || r.path === '/stream') continue;
    const p = r.path.replace('{path}', 'nope.jpg');
    const res = await fetch(base + p, { redirect: 'manual' });
    const text = await res.text();
    assert.ok(!/not found: /.test(text) || p.startsWith('/files/'), `${r.method} ${p} -> ${res.status}`);
  }
});

test('the route table matches the firmware handlers in src/net.cpp', () => {
  const net = src('src/net.cpp');
  const handled = new Set();
  for (const m of net.matchAll(/server\.on\("([^"]+)", HTTP_(GET|POST|DELETE)/g)) handled.add(m[2] + ' ' + m[1].replace('/files/*', '/files/{path}'));
  for (const m of net.matchAll(/onJson\("([^"]+)", HTTP_POST/g)) handled.add('POST ' + m[1]);
  handled.add('GET /api/events'); handled.add('GET /ws'); handled.add('GET /');   // AsyncEventSource, AsyncWebSocket, index alias
  assert.ok(/AsyncEventSource events\("\/api\/events"\)/.test(net));
  assert.ok(/AsyncWebSocket ws\("\/ws"\)/.test(net));
  const table = new Set(D.routes.map(r => r.method + ' ' + r.path));
  const undocumented = [...handled].filter(h => !table.has(h) && h !== 'GET /bitwrench.js');
  const unhandled = [...table].filter(t => !handled.has(t));
  assert.deepEqual(undocumented, [], 'handlers missing from src/core/routes.cpp');
  assert.deepEqual(unhandled, [], 'routes with no handler');
});

test('the simulator implements every route', () => {
  const sim = src('docs/js/sim.js');
  for (const r of D.routes) {
    if (r.path === '/' || r.path === '/ws' || r.path === '/api/events' || r.path === '/stream') continue;
    const p = r.path.replace('/{path}', '/');
    assert.ok(sim.includes(`'${p}`), `sim.js handles ${r.method} ${r.path}`);
  }
});

test('writes: JSON only, same origin only, and errors are JSON', async () => {
  let r = await fetch(base + '/api/record', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"action":"start"}' });
  assert.equal(r.status, 415);
  r = await post('/api/camera', { quality: 50 }, { Origin: 'http://evil.example' });
  assert.equal(r.status, 403);
  r = await post('/api/camera', { quality: 500 });
  assert.equal(r.status, 400);
  const j = await r.json();
  assert.equal(j.ok, false); assert.ok(j.errors.quality);
});

test('WiFi and the name need trust; secrets never appear', async () => {
  assert.equal((await post('/api/wifi', { ssid: 'x', password: 'yyyyyyyy' })).status, 403);
  assert.equal((await post('/api/config', { name: 'x' })).status, 403);
  const all = JSON.stringify([await get('/api/config'), await get('/api/wifi'), await get('/api/status')]);
  assert.ok(!/pass(word)?"\s*:/.test(all), 'no password field in any document');
});

test('capture returns a JPEG with its frame headers', async () => {
  const r = await fetch(base + '/capture?fresh=1');
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.ok(+r.headers.get('x-frame-seq') > 0);
  const b = new Uint8Array(await r.arrayBuffer());
  assert.equal(b[0], 0xff); assert.equal(b[1], 0xd8);
});

test('the stream is multipart MJPEG on its own port, and echoes a same-host Origin', async () => {
  const ctl = new AbortController();
  const r = await fetch(`http://127.0.0.1:${sport}/stream`, { signal: ctl.signal, headers: { Origin: `http://127.0.0.1:1234` } });
  assert.match(r.headers.get('content-type'), /multipart\/x-mixed-replace; boundary=pixelbratframe/);
  assert.equal(r.headers.get('access-control-allow-origin'), 'http://127.0.0.1:1234');
  const reader = r.body.getReader();
  const { value } = await reader.read();
  assert.match(Buffer.from(value).toString('latin1'), /--pixelbratframe/);
  ctl.abort();
});

test('a recording made on the mock is a playable AVI layout', async () => {
  await post('/api/record', { action: 'start' });
  await new Promise(r => setTimeout(r, 400));
  const stop = await (await post('/api/record', { action: 'stop' })).json();
  const avi = new Uint8Array(await (await fetch(base + '/files' + stop.record.path)).arrayBuffer());
  const fcc = o => String.fromCharCode(...avi.slice(o, o + 4));
  assert.equal(fcc(0), 'RIFF'); assert.equal(fcc(8), 'AVI '); assert.equal(fcc(220), 'movi'); assert.equal(fcc(224), '00dc');
});

// SECURITY.md: the stream token is for the stream only. A leaked stream URL must not open the API.
test('the stream token opens the stream, not the API', async () => {
  const m = createMock({ port: 0, streamPort: 0, password: 'sekret12' });
  const a = await m.listen();
  try {
    const b = `http://127.0.0.1:${a.port}`, basic = { Authorization: 'Basic ' + Buffer.from('u:sekret12').toString('base64') };
    const url = (await (await fetch(b + '/api/stream', { headers: basic })).json()).url;
    const token = new URL(url).searchParams.get('token');
    assert.match(token, /^[0-9a-f]{32}$/);
    assert.equal((await fetch(b + '/api/status?token=' + token)).status, 401);
    assert.equal((await fetch(b + '/api/wifi?token=' + token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"forget":true}' })).status, 401);
    assert.equal((await fetch(b + '/stream?token=' + token, { redirect: 'manual' })).status, 302);
    const s = await fetch(`http://127.0.0.1:${a.streamPort}/stream?token=${token}`);
    assert.equal(s.status, 200);
    await s.body.cancel();
  } finally { await m.close(); }
  // The firmware: only GET /stream passes the token to the password check on port 80.
  const net = src('src/net.cpp');
  const fn = net.slice(net.indexOf('static bool authorizedReq'), net.indexOf('\n}\n', net.indexOf('static bool authorizedReq')));
  assert.match(fn, /streamReq = r->method\(\) == HTTP_GET && r->url\(\) == "\/stream"/);
  assert.match(fn, /String token = streamReq &&/);
});

// ---- several cameras: the clock, timelapses in step, peers ----

test('GET /api/time: not set, then set; the firmware writes the same keys', async () => {
  const m = createMock({ port: 0, streamPort: 0 });
  const a = await m.listen(), b = `http://127.0.0.1:${a.port}`;
  try {
    let t = await fetch(b + '/api/time').then(r => r.json());
    assert.equal(t.set, false);
    assert.equal(t.epoch_ms, null);
    const cap = await fetch(b + '/capture');
    assert.equal(cap.headers.get('x-epoch-ms'), null, 'no wall-clock time on a photo until the clock is set');
    const when = Date.now();
    await fetch(b + '/api/time', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ epoch_ms: when }) });
    t = await fetch(b + '/api/time').then(r => r.json());
    assert.equal(t.set, true);
    assert.ok(Math.abs(t.epoch_ms - Date.now()) < 1000);
    const ms = +(await fetch(b + '/capture')).headers.get('x-epoch-ms');
    assert.ok(Math.abs(ms - Date.now()) < 1000, 'X-Epoch-Ms once set');
  } finally { m.close(); }
  const fw = src('src/net.cpp');
  const route = fw.slice(fw.indexOf('server.on("/api/time", HTTP_GET'), fw.indexOf('onJson("/api/time", HTTP_POST'));
  assert.deepEqual([...keysOf(route)].sort(), ['epoch_ms', 'ntp', 'set', 'uptime_ms']);
  assert.match(fw, /addHeader\("X-Epoch-Ms"/);
});

test('timelapse in step: align and at_ms need the clock; the first photo waits', async () => {
  const m = createMock({ port: 0, streamPort: 0 });
  const a = await m.listen(), b = `http://127.0.0.1:${a.port}`;
  const P = (p, x) => fetch(b + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(x) });
  try {
    let r = await P('/api/timelapse', { action: 'start', interval_ms: 5000, align: true });
    assert.equal(r.status, 409);
    assert.match((await r.json()).error, /clock not set/);
    await P('/api/time', { epoch_ms: Date.now() });
    r = await P('/api/timelapse', { action: 'start', interval_ms: 60000, at_ms: Date.now() - 10 });
    assert.equal(r.status, 409, 'at_ms in the past');
    const at = Date.now() + 3000;
    r = await P('/api/timelapse', { action: 'start', interval_ms: 60000, at_ms: at });
    const t = (await r.json()).timelapse;
    assert.equal(t.active, true);
    assert.equal(t.shots, 0);
    assert.ok(Math.abs(t.first_at_ms - at) < 50, 'first_at_ms is the planned time');
    // The camera's clock was set from ours a few ms ago and may trail it by that much.
    assert.ok(t.next_in_ms > 2000 && t.next_in_ms <= 3100, 'counting down to the first photo: ' + t.next_in_ms);
    await P('/api/timelapse', { action: 'stop' });
    r = await P('/api/timelapse', { action: 'start', interval_ms: 10000, align: true });
    const u = (await r.json()).timelapse;
    assert.equal(u.align, true);
    assert.equal(u.first_at_ms % 10000, 0, 'aligned to a whole interval on the clock');
    await P('/api/timelapse', { action: 'stop' });
  } finally { m.close(); }
  // The firmware parses both, and reports both.
  const net = src('src/net.cpp');
  assert.match(net, /getNumber\("at_ms"/);
  assert.match(net, /getBool\("align"/);
  assert.match(body('src/jobs.cpp', 'void timelapseJson('), /kv\("first_at_ms"/);
});

test('GET /api/peers lists other cameras, with the keys the firmware writes', async () => {
  const m = createMock({ port: 0, streamPort: 0, peers: [{ name: 'pixelbrat-2', ip: '192.168.1.41' }] });
  const a = await m.listen();
  try {
    const d = await fetch(`http://127.0.0.1:${a.port}/api/peers`).then(r => r.json());
    assert.equal(d.peers.length, 1);
    assert.equal(d.peers[0].host, 'pixelbrat-2.local');
    const fwKeys = keysOf(body('src/net.cpp', 'void netPeersJson('));
    for (const k of [...fwKeys]) assert.ok(k in d || k in d.peers[0], 'mock has ' + k);
    for (const k of Object.keys(d.peers[0])) assert.ok(fwKeys.has(k), 'firmware writes ' + k);
  } finally { m.close(); }
});
