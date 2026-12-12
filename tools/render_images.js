#!/usr/bin/env node
/* Renders the website's images from the real pages, so they always show the current app:
 *
 *   docs/img/screenshot.png        the web app (demo page, simulated camera), 1280x800
 *   docs/img/og.png                the social card, 1200x630
 *   docs/img/apple-touch-icon.png  the logo on the dark background, 180x180
 *
 *   node tools/render_images.js    (needs Playwright: npm i -g playwright, or NODE_PATH to one)
 *
 * Serves docs/ itself on a free local port; nothing is fetched from the internet.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const DOCS = path.resolve(__dirname, '..', 'docs');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json' };

function serve() {
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(DOCS, path.normalize(p));
    if (!f.startsWith(DOCS) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}

(async () => {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await chromium.launch();

  // 1. The app, as on the camera: hide the website's bar and the demo banner.
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  await p.goto(base + 'demo.html#live');
  await p.addStyleTag({ content: '.ps_topnav, .pb_banner { display: none !important } .pb_embedded .pb_top { top: 0 !important }' });
  await p.evaluate(() => { window.pixelbratSim.request('POST', '/api/motion', { enabled: true }); });
  await p.waitForTimeout(4500);
  await p.screenshot({ path: path.join(DOCS, 'img/screenshot.png') });

  // 2. The social card.
  const shot = 'data:image/png;base64,' + fs.readFileSync(path.join(DOCS, 'img/screenshot.png')).toString('base64');
  const logo = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(DOCS, 'img/logo.svg')).toString('base64');
  const og = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await og.setContent(`<!DOCTYPE html><html><body style="margin:0;width:1200px;height:630px;overflow:hidden;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
    background:linear-gradient(120deg,#07152b 0%,#0b3b5c 40%,#155e75 65%,#6b21a8 100%);color:#fff;position:relative">
    <div style="position:absolute;inset:0;opacity:.16;background-image:linear-gradient(rgba(255,255,255,.4) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.4) 1px,transparent 1px);background-size:26px 26px"></div>
    <div style="position:absolute;left:64px;top:84px;width:520px">
      <div style="display:flex;align-items:center;gap:18px"><img src="${logo}" width="96" height="96"><b style="font-size:66px;letter-spacing:-.03em">Pixelbrat</b></div>
      <div style="font-size:34px;font-weight:700;line-height:1.2;margin:28px 0 18px">Open-source firmware for ESP32-S3 camera boards</div>
      <div style="font-size:22px;line-height:1.5;color:rgba(255,255,255,.85)">Live stream · photos · SD recording · timelapse · motion trigger · browser filters · photos and setup over Bluetooth</div>
    </div>
    <img src="${shot}" style="position:absolute;left:640px;top:110px;width:640px;border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.18)">
  </body></html>`);
  await og.waitForTimeout(300);
  await og.screenshot({ path: path.join(DOCS, 'img/og.png') });

  // 3. The touch icon.
  const ic = await browser.newPage({ viewport: { width: 180, height: 180 } });
  await ic.setContent(`<!DOCTYPE html><html><body style="margin:0;width:180px;height:180px;background:#0b1020;display:flex;align-items:center;justify-content:center"><img src="${logo}" width="136" height="136"></body></html>`);
  await ic.waitForTimeout(200);
  await ic.screenshot({ path: path.join(DOCS, 'img/apple-touch-icon.png') });

  await browser.close();
  srv.close();
  console.log('wrote docs/img/screenshot.png, og.png, apple-touch-icon.png');
})().catch(e => { console.error(e); process.exit(1); });
