// The Connect page's shared Bluetooth code (docs/js/blecam.js): the picker's filter, status in
// words, the n-at-a-time runner, and a Link per camera, against pretend cameras (fakeble.cjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const B = require('../../docs/js/blecam.js');
const Fake = require('./fakeble.cjs');
const jpeg = n => new Uint8Array(fs.readFileSync(new URL(`../fixtures/frame-${n}.jpg`, import.meta.url)));
const enc = new TextEncoder();

test('the picker asks for cameras by their setup service, with the photo and console services', () => {
  const r = B.request();
  assert.deepEqual(r.filters, [{ services: [B.SVC] }]);
  for (const u of [B.SVC, B.PH, B.NUS]) assert.ok(r.optionalServices.includes(u));
  assert.equal(B.SVC, 'b7e10001-3c4d-4e8a-9f21-7069786c6272');
  assert.equal(B.PH_CH.data, 'b7e1000a-3c4d-4e8a-9f21-7069786c6272');
});

test('status: JSON from any value type, null for anything else', () => {
  const bytes = enc.encode('{"state":"connected","ip":"192.168.1.40"}');
  assert.equal(B.parseJson(bytes).ip, '192.168.1.40');
  assert.equal(B.parseJson(new DataView(bytes.buffer)).state, 'connected');
  assert.equal(B.parseJson(bytes.buffer).state, 'connected');
  assert.equal(B.parseJson(enc.encode('{"state":"conn')), null);   // cut to the MTU
  assert.equal(B.parseJson(enc.encode('42')), null);
  assert.equal(B.parseJson(null), null);
});

test('status in words: camera, WiFi in short, and the app address only when it is on your WiFi', () => {
  assert.equal(B.cameraText(null), '–');
  assert.equal(B.cameraText({ camera: 'none', board: 'XIAO' }), 'no camera found on XIAO');
  assert.equal(B.cameraText({ camera: 'OV3660', board: 'XIAO', res: 'UXGA 1600x1200', max: 'QXGA 2048x1536' }),
    'OV3660 on XIAO · photos UXGA 1600×1200 (up to QXGA 2048×1536)');
  assert.equal(B.wifiShort({ state: 'connected', ssid: 'Home', ip: '192.168.1.40' }), 'on "Home" at 192.168.1.40');
  assert.equal(B.wifiShort({ state: 'connecting', ssid: 'Home', why: 'no AP found', ap: true, ap_name: 'pixelbrat-ab12cd' }),
    'not on "Home": no AP found · serves pixelbrat-ab12cd');
  assert.equal(B.wifiShort({ ap_only: true, ap: true, ap_name: 'pixelbrat-ab12cd' }), 'its own network only, pixelbrat-ab12cd');
  assert.equal(B.wifiShort({ state: 'idle', ssid: '' }), 'no WiFi saved');
  assert.equal(B.appUrl({ state: 'connected', ip: '192.168.1.40' }), 'http://192.168.1.40/');
  assert.equal(B.appUrl({ state: 'connecting', ip: '192.168.1.40' }), '');
  assert.equal(B.appUrl({ state: 'connected', ip: '' }), '');
  assert.equal(B.appUrl({ state: 'connected', ip: 'evil.example/"><x' }), '', 'only an address');
});

test('eachLimited: never more than n at once, results in order, failures kept, never rejects', async () => {
  let running = 0, most = 0;
  const order = [];
  const res = await B.eachLimited([30, 10, 20, 5, 15], 2, async (ms, i) => {
    running++; most = Math.max(most, running); order.push(i);
    await new Promise(r => setTimeout(r, ms));
    running--;
    if (i === 3) throw new Error('four');
    return ms * 2;
  });
  assert.equal(most, 2);
  assert.deepEqual(order, [0, 1, 2, 3, 4], 'started in list order');
  assert.deepEqual(res.map(r => r.ok), [true, true, true, false, true]);
  assert.equal(res[2].value, 40);
  assert.equal(res[3].error.message, 'four');
  assert.deepEqual(await B.eachLimited([], 3, () => 1), []);
  most = 0;
  await B.eachLimited([1, 2, 3], 10, async () => { running++; most = Math.max(most, running); await null; running--; });
  assert.equal(most, 3, 'a limit above the list size runs them all');
  most = 0;
  await B.eachLimited([1, 2, 3], 0, async () => { running++; most = Math.max(most, running); await null; running--; });
  assert.equal(most, 1, 'a limit below 1 runs one at a time');
});

function cameras(opts) {
  return Fake.create([
    { id: 'a', name: 'pixelbrat-aaaaaa', photo: jpeg(1), status: { fw: '0.1.4', state: 'connected', ssid: 'Home', ip: '192.168.1.41', camera: 'OV2640' } },
    { id: 'b', name: 'pixelbrat-bbbbbb', photo: jpeg(2), status: { fw: '0.1.4', state: 'idle', ssid: '', ap: true, ap_name: 'pixelbrat-bbbbbb', camera: 'OV3660' } },
    { id: 'c', name: 'pixelbrat-cccccc', photo: jpeg(3), password: 'secret', status: { fw: '0.1.4', state: 'idle', camera: 'OV5640' } }
  ], Object.assign({ tickMs: 2, perTick: 4, perLink: 2, drop: 0.05 }, opts));
}

test('Link: opens a picked camera, reads its status, takes photos from several at once, each whole', async () => {
  const fake = cameras();
  const links = [];
  for (let i = 0; i < 3; i++) {
    const dev = await fake.bluetooth.requestDevice(B.request());
    const l = new B.Link(dev);
    await l.open();
    links.push(l);
  }
  assert.deepEqual(links.map(l => l.name), ['pixelbrat-aaaaaa', 'pixelbrat-bbbbbb', 'pixelbrat-cccccc']);
  assert.equal(links[0].status.ip, '192.168.1.41');
  assert.ok(links.every(l => l.connected() && l.photos));
  // a status notification is read in full and handed on
  let seen = null;
  links[1].onStatus = s => { seen = s; };
  fake.cameras[1].setStatus({ state: 'connected', ssid: 'Home', ip: '192.168.1.42' });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(seen && seen.ip, '192.168.1.42');

  const res = await B.eachLimited(links, 2, (l, i) => l.photos.take({ password: i === 2 ? 'secret' : '' }));
  res.forEach((r, i) => {
    assert.ok(r.ok, r.error && r.error.message);
    assert.deepEqual(Buffer.from(r.value.bytes), Buffer.from(jpeg(i + 1)), 'camera ' + i);
  });
  // the radio did drop pieces, so resends were needed somewhere
  assert.ok(fake.cameras.some(c => c.log.some(t => t.startsWith('resend '))));
  assert.deepEqual(fake.cameras[2].log.slice(0, 2), ['auth secret', 'snap']);
  links.forEach(l => l.close());
  assert.ok(links.every(l => !l.connected()));
});

test('Link: a lost camera ends its photo at once, says so, and reconnects without a picker', async () => {
  const fake = cameras({ tickMs: 20 });
  let closed = 0;
  const l = new B.Link(await fake.bluetooth.requestDevice(B.request()), { onClose: () => { closed++; } });
  await l.open();
  const t = l.photos.take();
  setTimeout(() => fake.cameras[0].loseLink(), 340);   // mid-transfer
  await assert.rejects(t, /disconnected/);
  assert.equal(closed, 1);
  assert.ok(!l.connected() && l.photos === null);
  await assert.rejects(l.open(), /failed/);           // still out of range
  fake.cameras[0].comeBack();
  await l.open();
  assert.ok(l.connected() && l.photos);
  const p = await l.photos.take();
  assert.deepEqual(Buffer.from(p.bytes), Buffer.from(jpeg(1)));
  // closing on purpose does not report a loss
  l.close();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(closed, 1);
});

test('Link: firmware without Bluetooth photos still gives its status', async () => {
  const fake = Fake.create([{ id: 'x', name: 'old', noPhotos: true, status: { fw: '0.0.9', camera: 'OV2640' } }]);
  const l = await new B.Link(await fake.bluetooth.requestDevice(B.request())).open();
  assert.equal(l.status.fw, '0.0.9');
  assert.equal(l.photos, null);
  l.close();
});
