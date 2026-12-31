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
let image = null;      // { bytes, kind: 'full' | 'app', name, board }
let transport = null;
let busy = false;
let logText = '';

bw.injectCSS(bw.css({
  '.fl_log': { height: '220px', overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: '12px', padding: '8px 10px' },
  '#fl-info': { overflowWrap: 'anywhere' },
  '.fl_pub': { display: 'flex', flexWrap: 'wrap', gap: '8px', margin: '0 0 12px' }
}), { id: 'fl-css' });

function say(t) { bw.patch('fl-msg', t || ''); }
function log(t) { logText = (logText + t).slice(-200000); bw.el('fl-log').scrollTop = bw.patch('fl-log', logText).scrollHeight; }
function bar(f) { bw.patch('fl-bar', { style: 'width:' + Math.round(f * 100) + '%' }); }
const terminal = { clean() { logText = ''; bw.patch('fl-log', ''); }, writeLine(d) { log(d + '\n'); }, write(d) { log(d); } };
const keep = () => bw.el('fl-keep').checked;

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
    bw.patch('fl-info', name + ': not an ESP32 firmware image. Use a -full.bin or -upgrade.bin from a release, or firmware.bin from your build.');
    return render();
  }
  image = { bytes, kind, name, board: boardOf(name) };
  bw.patch('fl-info', name + '\n' + (bytes.length / 1024).toFixed(0) + ' KB, ' +
    (kind === 'full' ? 'a full image (bootloader, partition table and app)' : 'an app image (the app alone)') +
    (image.board ? ', for ' + image.board : ', board not named in the file name') +
    '\nSHA-256 ' + await sha256(bytes));
  render();
}

function render() {
  const can = !!(navigator.serial && image) && !busy;
  bw.patch('fl-go', { disabled: !can });
  bw.patch('fl-keep', { disabled: busy, title: image && image.kind === 'app' ? 'An app image updates the app only; a clean install needs a -full.bin' : '' });
  // An app image cannot be a clean install. checked is the box's live state, a property (bitwrench #157).
  if (image && image.kind === 'app' && !keep()) bw.el('fl-keep').checked = true;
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
  const keeping = keep();
  if (!keeping && !confirm('Erase the whole flash, including the camera\'s WiFi, name and passwords, then install?')) return;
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
    bw.patch('fl-stop', { hidden: false });
    transport = new Transport(port, false);
    // 460800: CH340 USB-serial chips (the COM port of Freenove-type boards) drop out at 921600;
    // boards with the S3's own USB ignore the rate.
    const loader = new ESPLoader({ transport, baudrate: 460800, terminal, debugLogging: false });
    say('Connecting to the board…');
    const chip = await loader.main();
    if (!/ESP32-S3/.test(chip)) throw new Error('this is an ' + chip + ', and Pixelbrat runs on the ESP32-S3');
    const files = parts(keeping);
    const total = files.reduce((n, f) => n + f.data.length, 0);
    const before = files.map((f, i) => files.slice(0, i).reduce((n, g) => n + g.data.length, 0));
    say((keeping ? 'Writing (settings kept)' : 'Erasing, then writing') + ' to the ' + chip + '…');
    await loader.writeFlash({
      fileArray: files, flashSize: 'keep', flashMode: 'keep', flashFreq: 'keep', eraseAll: !keeping, compress: true,
      reportProgress: (i, written, size) => { bar((before[i] + written * files[i].data.length / size) / total); }
    });
    bar(1);
    say('Done. Restarting the camera…');
    await loader.after('hard_reset');
    say('Done: Pixelbrat is installed and the camera is restarting. If it does not start, press RESET or unplug it and plug it in again. ' +
      (keeping ? 'Its settings were kept.' : 'It starts as new: set its WiFi on the Connect page.'));
  } catch (e) {
    say('Flashing stopped: ' + (e && e.message ? e.message : e) + '. See "If it does not connect" below.');
  } finally {
    try { if (transport) await transport.disconnect(); } catch (e) { /* already closed */ }
    transport = null; busy = false; bw.patch('fl-stop', { hidden: true }); render();
  }
}

// Images published with the site (docs/firmware/manifest.json, written by tools/site_images.py), for
// the boards Pixelbrat has been run on: { "version", "images": [{ board, label, tested, file, size, sha256 }] }.
// Picking one downloads it, checks its SHA-256 against the manifest, and makes it the image to flash.
let manifest = null;
async function pickPublished(board) {
  const im = manifest && manifest.images.find((x) => x.board === board);
  if (!im) { image = null; bw.patch('fl-info', ''); return render(); }
  say('Downloading ' + im.file + '…');
  bw.patch('fl-pick', { disabled: true });
  try {
    const res = await fetch('firmware/' + im.file, { cache: 'no-cache' });
    if (!res.ok) return say('Could not download ' + im.file + ' (' + res.status + ').');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (await sha256(bytes) !== im.sha256) { image = null; render(); return say(im.file + ' did not download whole (its SHA-256 does not match): try again.'); }
    await useImage(bytes, im.file);
    bw.patch('fl-info', bw.el('fl-info').textContent + '\nRun on: ' + im.tested + '. SHA-256 matches the site\'s list.');
    say('');
  } catch (e) {
    say('Could not download ' + im.file + ': ' + (e && e.message ? e.message : e));
  } finally {
    bw.patch('fl-pick', { disabled: false });
  }
}

async function published() {
  try {
    const r = await fetch('firmware/manifest.json', { cache: 'no-cache' });
    if (!r.ok) return;
    const m = await r.json();
    if (!m.images || !m.images.length) return;
    manifest = m;
    bw.mount('#fl-published', [
      { t: 'label', a: { class: 'ps_field', for: 'fl-pick' }, c: [
        { t: 'span', c: 'Your board (Pixelbrat v' + m.version + ', built by this site, for the boards it has been run on):' },
        { t: 'select', a: { id: 'fl-pick', class: 'ps_input', onchange: (e) => pickPublished(e.target.value) }, c: [
          { t: 'option', a: { value: '' }, c: 'Choose a board…' }].concat(m.images.map((im) => (
          { t: 'option', a: { value: im.board }, c: im.label }))) }] },
      { t: 'p', a: { class: 'ps_small ps_muted' }, c: 'Another board, or a build of your own: choose a file instead.' }]);
  } catch (e) { /* no published images: the file picker is enough */ }
}

// The page's controls, as TACOs with their handlers.
function start() {
  bw.patch('fl-unsupported', { hidden: !!navigator.serial });
  bw.mount('#fl-file-ui', { t: 'input', a: { id: 'fl-file', type: 'file', accept: '.bin,application/octet-stream', class: 'ps_input',
    onchange: async (e) => {
      const f = e.target.files && e.target.files[0];
      if (f && bw.el('fl-pick')) bw.el('fl-pick').value = '';   // a file replaces the board's image
      if (f) await useImage(new Uint8Array(await f.arrayBuffer()), f.name);
    } } });
  bw.mount('#fl-keep-ui', { t: 'input', a: { id: 'fl-keep', type: 'checkbox', checked: true, onchange: render } });
  bw.mount('#fl-go-ui', [
    { t: 'button', a: { id: 'fl-go', type: 'button', class: 'ps_btn ps_btn_primary', disabled: true, onclick: flash }, c: 'Connect and flash' },
    { t: 'button', a: { id: 'fl-stop', type: 'button', class: 'ps_btn ps_btn_dark', hidden: true,
      onclick: async () => { try { if (transport) await transport.disconnect(); } catch (e) { /* closed */ } } }, c: 'Disconnect' }]);
  published();
  render();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
