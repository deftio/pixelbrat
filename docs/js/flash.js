/*
 * The Flash page: installs or updates Pixelbrat over Web Serial with Espressif's esptool-js
 * (docs/vendor/esptool-js-0.7.1, Apache-2.0), the browser version of the esptool PlatformIO uses.
 *
 * Images:
 *  - a full image (pixelbrat-v<version>-<board>-full.bin, from `make release-images`): bootloader at 0x0,
 *    partition table at 0x8000, otadata at 0xe000, app at 0x10000, gaps filled with 0xff;
 *  - an app image (-upgrade.bin, or .pio/build/<board>/firmware.bin): the app alone, for 0x10000.
 * Keeping settings means never writing the NVS partition (0x9000-0xdfff), as `pio run -t upload` does.
 * The otadata area is written blank, so the board boots the app at 0x10000 even after an OTA update.
 * A clean install erases the whole flash first, then writes the full image.
 */
import { ESPLoader, Transport } from '../vendor/esptool-js-0.7.1/lib/index.js';

const NVS = 0x9000, OTADATA = 0xe000, APP = 0x10000, PARTS = 0x8000;
const $ = (id) => document.getElementById(id);
let image = null;      // { bytes, kind: 'full' | 'app', name, board }
let transport = null;
let busy = false;

bw.injectCSS(bw.css({
  '.fl_log': { height: '220px', overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: '12px', padding: '8px 10px' },
  '#fl-info': { overflowWrap: 'anywhere' },
  '.fl_pub': { display: 'flex', flexWrap: 'wrap', gap: '8px', margin: '0 0 12px' }
}), { id: 'fl-css' });

function say(t) { $('fl-msg').textContent = t || ''; }
function log(t) { const el = $('fl-log'); el.textContent += t; el.scrollTop = el.scrollHeight; }
function bar(f) { $('fl-bar').style.width = Math.round(f * 100) + '%'; }
const terminal = { clean() { $('fl-log').textContent = ''; }, writeLine(d) { log(d + '\n'); }, write(d) { log(d); } };

async function sha256(bytes) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}

// What a file is: an ESP image starts with 0xe9; a full one has the partition table (0xaa50) at 0x8000.
function classify(bytes) {
  if (bytes.length < 1024 || bytes[0] !== 0xe9) return null;
  if (bytes.length > PARTS + 2 && bytes[PARTS] === 0xaa && bytes[PARTS + 1] === 0x50) return bytes.length > APP ? 'full' : null;
  return 'app';
}
function boardOf(name) {
  const m = /(xiao-esp32s3-sense|esp32s3-eye|freenove-esp32s3-cam)/.exec(name || '');
  return m ? m[1] : '';
}

async function useImage(bytes, name) {
  const kind = classify(bytes);
  if (!kind) {
    image = null;
    $('fl-info').textContent = name + ': not an ESP32 firmware image. Use a -full.bin or -upgrade.bin from a release, or firmware.bin from your build.';
    return render();
  }
  image = { bytes, kind, name, board: boardOf(name) };
  $('fl-info').textContent = name + '\n' + (bytes.length / 1024).toFixed(0) + ' KB, ' +
    (kind === 'full' ? 'a full image (bootloader, partition table and app)' : 'an app image (the app alone)') +
    (image.board ? ', for ' + image.board : ', board not named in the file name') +
    '\nSHA-256 ' + await sha256(bytes);
  render();
}

function render() {
  const can = !!(navigator.serial && image) && !busy;
  $('fl-go').disabled = !can;
  $('fl-keep').disabled = busy;
  if (image && image.kind === 'app' && !$('fl-keep').checked) $('fl-keep').checked = true;   // an app image cannot be a clean install
  $('fl-keep').title = image && image.kind === 'app' ? 'An app image updates the app only; a clean install needs a -full.bin' : '';
}

// The parts to write, as `pio run -t upload` writes them.
function parts(keep) {
  const b = image.bytes;
  const blankOta = new Uint8Array(APP - OTADATA).fill(0xff);
  if (image.kind === 'app') return [{ data: blankOta, address: OTADATA }, { data: b, address: APP }];
  if (!keep) return [{ data: b, address: 0 }];
  return [
    { data: b.slice(0, NVS), address: 0 },              // bootloader and partition table
    { data: blankOta, address: OTADATA },
    { data: b.slice(APP), address: APP }
  ];
}

async function flash() {
  if (!image || busy) return;
  const keep = $('fl-keep').checked;
  if (!keep && !confirm('Erase the whole flash, including the camera\'s WiFi, name and passwords, then install?')) return;
  busy = true; render(); bar(0); terminal.clean();
  let port;
  try {
    say('Choose the board\'s port in the list the browser shows…');
    port = await navigator.serial.requestPort();
  } catch (e) {
    busy = false; render();
    return say('No port chosen.');
  }
  try {
    $('fl-stop').hidden = false;
    transport = new Transport(port, false);
    const loader = new ESPLoader({ transport, baudrate: 921600, terminal, debugLogging: false });
    say('Connecting to the board…');
    const chip = await loader.main();
    if (!/ESP32-S3/.test(chip)) throw new Error('this is an ' + chip + ', and Pixelbrat runs on the ESP32-S3');
    const files = parts(keep);
    const total = files.reduce((n, f) => n + f.data.length, 0);
    const before = files.map((f, i) => files.slice(0, i).reduce((n, g) => n + g.data.length, 0));
    say((keep ? 'Writing (settings kept)' : 'Erasing, then writing') + ' to the ' + chip + '…');
    await loader.writeFlash({
      fileArray: files, flashSize: 'keep', flashMode: 'keep', flashFreq: 'keep', eraseAll: !keep, compress: true,
      reportProgress: (i, written, size) => { bar((before[i] + written * files[i].data.length / size) / total); }
    });
    bar(1);
    say('Done. Restarting the camera…');
    await loader.after('hard_reset');
    say('Done: Pixelbrat is installed and the camera is restarting. If it does not start, press RESET or unplug it and plug it in again. ' +
      (keep ? 'Its settings were kept.' : 'It starts as new: set its WiFi on the Connect page.'));
  } catch (e) {
    say('Flashing stopped: ' + (e && e.message ? e.message : e) + '. See "If it does not connect" below.');
  } finally {
    try { if (transport) await transport.disconnect(); } catch (e) { /* already closed */ }
    transport = null; busy = false; $('fl-stop').hidden = true; render();
  }
}

// Images published with the site (docs/firmware/manifest.json), when there are any:
// { "version": "x.y.z", "images": [{ "board": "xiao-esp32s3-sense", "label": "...", "file": "pixelbrat-...-full.bin" }] }
async function published() {
  try {
    const r = await fetch('firmware/manifest.json', { cache: 'no-cache' });
    if (!r.ok) return;
    const m = await r.json();
    if (!m.images || !m.images.length) return;
    const box = $('fl-published');
    const row = document.createElement('div');
    row.className = 'fl_pub';
    for (const im of m.images || []) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ps_btn ps_btn_dark';
      b.textContent = (im.label || im.board) + ' · v' + m.version;
      b.onclick = async () => {
        say('Downloading ' + im.file + '…');
        const res = await fetch('firmware/' + im.file);
        if (!res.ok) return say('Could not download ' + im.file + ' (' + res.status + ').');
        await useImage(new Uint8Array(await res.arrayBuffer()), im.file);
        say('');
      };
      row.appendChild(b);
    }
    const p = document.createElement('p');
    p.textContent = 'This site\'s build of Pixelbrat v' + m.version + ', for your board:';
    box.append(p, row, Object.assign(document.createElement('p'), { className: 'ps_small ps_muted', textContent: 'Or a file of your own:' }));
  } catch (e) { /* no published images: the file picker is enough */ }
}

function start() {
  if (!navigator.serial) $('fl-unsupported').hidden = false;
  $('fl-file').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) await useImage(new Uint8Array(await f.arrayBuffer()), f.name);
  });
  $('fl-keep').addEventListener('change', render);
  $('fl-go').addEventListener('click', flash);
  $('fl-stop').addEventListener('click', async () => { try { if (transport) await transport.disconnect(); } catch (e) { /* closed */ } });
  published();
  render();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
