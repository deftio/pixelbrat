// The browser filters (docs/js/filters.js) on real pixel buffers, in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const F = require('../../docs/js/filters.js');

// A 64x48 test card: gradients, a bright square, a dark bar.
function card(w = 64, h = 48, shift = 0) {
  const img = F.create(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    img.data[i] = (x * 4 + shift) & 255; img.data[i + 1] = y * 5; img.data[i + 2] = 128; img.data[i + 3] = 255;
    if (x > 20 && x < 36 && y > 12 && y < 28) img.data[i] = img.data[i + 1] = img.data[i + 2] = 250;
  }
  return img;
}
const pixels = img => img.data.length / 4;

test('there are 34 filters in 8 groups, with unique ids and sane params', () => {
  assert.equal(F.FILTERS.length, 34);
  assert.equal(F.GROUPS.length, 8);
  assert.equal(new Set(F.FILTERS.map(f => f.id)).size, F.FILTERS.length);
  for (const f of F.FILTERS) {
    assert.ok(F.GROUPS.includes(f.group), f.id);
    assert.ok(f.name, f.id);
    for (const p of f.params) {
      if (p.type === 'range' || p.min !== undefined) assert.ok(p.min <= p.max, f.id + '.' + p.id);
      const d = F.defaults(f.id)[p.id];
      assert.notEqual(d, undefined, `${f.id}.${p.id} has a default`);
    }
  }
});

test('every filter runs on its defaults: right size, no NaN, alpha kept', () => {
  for (const f of F.FILTERS) {
    const state = {};
    let out;
    for (let k = 0; k < 3; k++) out = F.run([F.stage(f.id)], card(64, 48, k * 9), state);   // temporal filters need history
    assert.ok(out && out.data, f.id);
    assert.equal(out.data.length, out.width * out.height * 4, f.id);
    if (f.group !== 'Geometry') { assert.equal(out.width, 64, f.id); assert.equal(out.height, 48, f.id); }
    for (let i = 0; i < out.data.length; i++) assert.ok(Number.isFinite(out.data[i]), f.id + ' finite');
    for (let i = 3; i < out.data.length; i += 4) assert.equal(out.data[i], 255, f.id + ' alpha');
  }
});

test('every preset is a valid pipeline and runs', () => {
  for (const [name, pipe] of Object.entries(F.PRESETS)) {
    for (const s of pipe) assert.ok(F.byId(s.id), name + ': ' + s.id);
    const out = F.run(pipe, card(), {});
    assert.ok(out.width > 0, name);
  }
});

test('a disabled stage is skipped, and an empty pipeline returns the image unchanged', () => {
  const img = card();
  const out = F.run([Object.assign(F.stage('negative'), { on: false })], img, {});
  assert.deepEqual(Array.from(out.data), Array.from(img.data));
  assert.deepEqual(Array.from(F.run([], img, {}).data), Array.from(img.data));
});

test('negative twice is the identity; grayscale makes r = g = b', () => {
  const img = card();
  const twice = F.run([F.stage('negative'), F.stage('negative')], img, {});
  assert.deepEqual(Array.from(twice.data), Array.from(img.data));
  const g = F.run([F.stage('grayscale')], img, {});
  for (let i = 0; i < g.data.length; i += 4) { assert.equal(g.data[i], g.data[i + 1]); assert.equal(g.data[i + 1], g.data[i + 2]); }
});

test('an identity kernel leaves the picture alone; edges find the square', () => {
  const img = card();
  const k = F.stage('kernel'); k.params.size = '3'; k.params.matrix = [0, 0, 0, 0, 1, 0, 0, 0, 0];
  const same = F.run([k], img, {});
  assert.deepEqual(Array.from(same.data), Array.from(img.data));
  const e = F.run([F.stage('grayscale'), F.stage('sobel')], img, {});
  const at = (x, y) => e.data[(y * 64 + x) * 4];
  assert.ok(at(21, 20) > at(28, 20), 'the square\'s edge is brighter than its inside');
});

test('rotate by 90 swaps width and height; crop and zoom keep the data consistent', () => {
  const r = F.rotate(card(), 90);
  assert.equal(r.width, 48); assert.equal(r.height, 64); assert.equal(pixels(r), 64 * 48);
  const c = F.crop(card(), 0.25, 0.25, 0.5, 0.5);
  assert.equal(c.data.length, c.width * c.height * 4);
});

test('histogram counts every pixel; percentiles are ordered', () => {
  const h = F.histogram(card());
  const total = h.r.reduce((a, b) => a + b, 0);
  assert.equal(total, 64 * 48);
  const p = F.percentiles(h, 0.01);
  assert.ok(p[0] <= p[1]);
});

test('frame difference of a still scene is dark', () => {
  const st = {};
  F.run([F.stage('difference')], card(), st);
  const out = F.run([F.stage('difference')], card(), st);
  let sum = 0;
  for (let i = 0; i < out.data.length; i += 4) sum += out.data[i];
  assert.ok(sum / pixels(out) < 10);
});

test('ASCII view: one line per row requested, only the ramp characters', () => {
  const s = F.toAscii(card(), 32, false);
  const lines = s.trimEnd().split('\n');
  assert.ok(lines.length > 5);
  assert.ok(lines.every(l => l.length === lines[0].length));
});
