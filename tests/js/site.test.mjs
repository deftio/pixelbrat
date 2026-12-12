// The website in docs/: every page well-formed for readers and search engines,
// every local link and asset present, the sitemap and manifest right.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const DOCS = new URL('../../docs/', import.meta.url).pathname;
const read = f => fs.readFileSync(path.join(DOCS, f), 'utf8');
const PAGES = ['index.html', 'demo.html', 'setup.html', 'reference.html', 'docs.html', '404.html'];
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
    assert.equal((h.match(/<h1[ >]/g) || []).length <= 1, true, 'at most one h1');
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
  for (const p of PAGES.filter(p => p !== '404.html')) assert.ok(s.includes('https://deftio.github.io/pixelbrat/' + (p === 'index.html' ? '' : p) + '</loc>'), p);
  assert.match(read('robots.txt'), /Sitemap: https:\/\/deftio\.github\.io\/pixelbrat\/sitemap\.xml/);
  assert.match(read('404.html'), /noindex/);
});

test('manifest icons and images exist', () => {
  const m = JSON.parse(read('site.webmanifest'));
  for (const i of m.icons) assert.ok(fs.existsSync(path.join(DOCS, i.src)), i.src);
  for (const f of ['img/og.png', 'img/screenshot.png', 'img/apple-touch-icon.png', 'img/logo.svg', '.nojekyll']) assert.ok(fs.existsSync(path.join(DOCS, f)), f);
});

test('JSON-LD on the home page parses and carries the version', () => {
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
