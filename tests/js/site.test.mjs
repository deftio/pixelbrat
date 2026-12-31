// The website in docs/: every page well-formed for readers and search engines,
// every local link and asset present, the sitemap and manifest right.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const DOCS = new URL('../../docs/', import.meta.url).pathname;
const read = f => fs.readFileSync(path.join(DOCS, f), 'utf8');
// Every page in docs/, so a new page cannot miss these checks (flash and api once did).
const PAGES = fs.readdirSync(DOCS).filter(f => f.endsWith('.html')).sort();
const VERSION = fs.readFileSync(new URL('../../VERSION', import.meta.url), 'utf8').trim();

for (const page of PAGES) {
  test(`${page}: head, nav, footer, version`, () => {
    const h = read(page);
    assert.match(h, /^<!DOCTYPE html>\n<html lang="en" class="bw_theme_alt">/);
    const title = h.match(/<title>([^<]+)<\/title>/)[1];
    assert.ok(title.length >= 10 && title.length <= 90, 'title length ' + title.length);
    const desc = h.match(/<meta name="description" content="([^"]+)">/)[1];
    assert.ok(desc.length >= 20 && desc.length <= 300, 'description length');
    if (page === '404.html') assert.match(h, /<base href="\/pixelbrat\/">/, 'the 404 page works at any depth');
    else assert.match(h, /<link rel="canonical" href="https:\/\/deftio\.github\.io\/pixelbrat\//);
    assert.match(h, /<meta property="og:image" content="https:\/\/deftio\.github\.io\/pixelbrat\/img\/og\.png">/);
    assert.match(h, /<meta name="viewport"/);
    assert.ok(h.includes(`class="pb_ver">v${VERSION}<`), 'version in the bar');
    if (page !== 'demo.html') assert.ok(h.includes(`Pixelbrat v${VERSION} ·`), 'version in the footer');
    assert.ok(h.includes('<script src="vendor/bitwrench.umd.min.js"></script>\n<script src="site.js"></script>'));
    if (page !== '404.html') assert.ok(/class="ps_tab ps_active" aria-current="page"/.test(h), 'active tab');
    assert.equal((h.match(/<h1[ >]/g) || []).length, 1, 'exactly one h1');
    if (page !== '404.html') {
      for (const k of ['og:title', 'og:description', 'og:url', 'og:type']) assert.match(h, new RegExp(`<meta property="${k}" content="[^"]+">`), k);
      for (const k of ['twitter:card', 'twitter:title', 'twitter:description']) assert.match(h, new RegExp(`<meta name="${k}" content="[^"]+">`), k);
      const canon = h.match(/<link rel="canonical" href="([^"]+)">/)[1];
      assert.equal(h.match(/<meta property="og:url" content="([^"]+)">/)[1], canon, 'og:url is the canonical URL');
      assert.equal(canon, 'https://deftio.github.io/pixelbrat/' + (page === 'index.html' ? '' : page), 'canonical is this page');
      assert.ok(/application\/ld\+json/.test(h), 'structured data');
    }
  });

  test(`${page}: every local link, script and image exists`, () => {
    const h = read(page);
    for (const m of h.replace(/<base [^>]+>/, '').matchAll(/(?:href|src)="([^"#]+)(?:#[^"]*)?"/g)) {
      const u = m[1].replace(/^\/pixelbrat\//, '') || './';
      if (/^(https?:|mailto:|data:)/.test(u)) continue;
      const f = u === './' ? 'index.html' : u;
      assert.ok(fs.existsSync(path.join(DOCS, f)), `${page} -> ${u}`);
    }
    for (const m of h.matchAll(/href="#([^"]+)"/g)) assert.ok(h.includes(`id="${m[1]}"`), `${page} anchor #${m[1]}`);
  });
}

test('no page loads a third-party script', () => {
  for (const page of PAGES) for (const m of read(page).matchAll(/<script[^>]+src="([^"]+)"/g)) assert.ok(!/^https?:/.test(m[1]), page + ': ' + m[1]);
});

test('sitemap lists every indexable page, and robots.txt points to it', () => {
  const s = read('sitemap.xml');
  const listed = [...s.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]).sort();
  const want = PAGES.filter(p => p !== '404.html').map(p => 'https://deftio.github.io/pixelbrat/' + (p === 'index.html' ? '' : p)).sort();
  assert.deepEqual(listed, want, 'the sitemap lists exactly the indexable pages');
  assert.ok(!s.includes('404'), 'the 404 page is not in the sitemap');
  assert.match(read('robots.txt'), /Sitemap: https:\/\/deftio\.github\.io\/pixelbrat\/sitemap\.xml/);
  assert.match(read('404.html'), /noindex/);
});

test('manifest icons and images exist', () => {
  const m = JSON.parse(read('site.webmanifest'));
  for (const i of m.icons) assert.ok(fs.existsSync(path.join(DOCS, i.src)), i.src);
  for (const f of ['img/og.png', 'img/screenshot.png', 'img/apple-touch-icon.png', 'img/logo.svg', '.nojekyll']) assert.ok(fs.existsSync(path.join(DOCS, f)), f);
});

test('JSON-LD parses on every page; the home page carries the version', () => {
  for (const page of PAGES) for (const m of read(page).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    const j = JSON.parse(m[1]);
    if (page !== 'index.html') assert.equal(j['@graph'][0].url, 'https://deftio.github.io/pixelbrat/' + page, page);
  }
  for (const m of read('index.html').matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    const j = JSON.parse(m[1]);
    assert.equal(j.version, VERSION);
  }
});

test('the reference page is generated and carries every route', () => {
  const r = read('reference.html');
  assert.ok(r.includes('<!-- BEGIN GENERATED') && r.includes('<!-- END GENERATED -->'));
  const D = JSON.parse(read('js/device-data.js').match(/var data = ([\s\S]*?);\n  if \(typeof module/)[1]);
  for (const route of D.routes) assert.ok(r.includes(`<code>${route.path.replace(/&/g, '&amp;')}</code>`), route.path);
});

test('Flash page: published images are for tested boards, checked by SHA-256, at a rate CH340 boards keep up with', () => {
  const m = JSON.parse(read('firmware/manifest.json'));
  const py = fs.readFileSync(new URL('../../tools/site_images.py', import.meta.url), 'utf8');
  for (const im of m.images) {
    assert.ok(py.includes(`"${im.board}": (`), im.board + ' is in TESTED (tools/site_images.py)');
    assert.match(im.sha256, /^[0-9a-f]{64}$/);
    assert.ok(im.label && im.tested, im.board + ' has a label and says what it was run on');
  }
  const js = read('js/flash.js');
  assert.ok(js.includes('await sha256(bytes) !== im.sha256'), 'a download is checked against the manifest');
  const baud = +/baudrate: (\d+)/.exec(js)[1];
  assert.ok(baud <= 460800, 'flashing at ' + baud);
});

test('Connect page: once connected, Take a photo sits in the connection bar, beside Disconnect', () => {
  const js = read('js/setup.js');
  const bar = js.slice(js.indexOf("bw.mount('#su-conn-ui'"), js.indexOf("bw.mount('#su-photo-ui'"));
  assert.ok(/btn\('su-snap-top', 'Take a photo', snapHere/.test(bar), 'the bar has the photo button');
  assert.ok(js.includes("bw.patch('su-snap-top', { hidden: !on"), 'shown only while connected');
  assert.ok(/function snapHere\(\)[\s\S]*?return snap\(\);/.test(js), 'it takes the same photo as the card');
  assert.ok(read('setup.html').includes('<section id="su-photo" class="ps_card"'), 'the card it scrolls to');
});
