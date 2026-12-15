// Things that live in more than one place, kept in step (AGENTS.md, "Keep in step").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const read = f => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const ROOT = new URL('../../', import.meta.url).pathname;
const reEscape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');   // a literal string inside a RegExp
const join = (...p) => p.join('/').replace(/\/+/g, '/');
const existsSync = fs.existsSync, readdirSync = fs.readdirSync;
const D = require('../../docs/js/device-data.js');
const VERSION = read('VERSION').trim();

test('every console command has help, and every top-level help topic is a command', () => {
  const cli = read('src/cli.cpp');
  const table = cli.slice(cli.indexOf('kCommands[] = {'), cli.indexOf('};', cli.indexOf('kCommands[] = {')));
  const cmds = [...table.matchAll(/CMD\(\w+, "([^"]+)"\)/g)].map(m => m[1]);
  assert.ok(cmds.length >= 20, 'found the command table');
  const topics = D.help.filter(h => !h.topic.includes(' ')).map(h => h.topic);
  assert.deepEqual([...cmds].sort(), [...topics].sort());
  for (const h of D.help) {
    assert.ok(h.summary && h.usage, h.topic + ' has a summary and usage');
    if (h.topic.includes(' ')) assert.ok(topics.includes(h.topic.split(' ')[0]), h.topic + ' belongs to a command');
  }
});

// The Connect page's Bluetooth code: setup.js (one camera), blecam.js (UUIDs, filter, status
// wording, a link per camera, shared with multicam.js) and blephoto.js (the photo exchange).
const connectPage = () => ['docs/js/setup.js', 'docs/js/blecam.js', 'docs/js/blephoto.js', 'docs/js/multicam.js'].map(read).join('\n');

test('Bluetooth UUIDs agree: firmware, Connect page, reference', () => {
  const ble = read('src/ble.cpp'), setup = connectPage(), ref = read('docs/reference.html');
  const uuids = [...ble.matchAll(/#define \w+\s+"([0-9a-f-]{36})"/g)].map(m => m[1]);
  assert.equal(uuids.length, 13);
  const ours = uuids.filter(u => u.startsWith('b7e1'));
  assert.equal(ours.length, 10);
  // blecam.js builds ours as 'b7e1000' + n + the shared tail, n = 1..9, a
  assert.ok(setup.includes("'b7e1000' + n + '-3c4d-4e8a-9f21-7069786c6272'"));
  for (const u of ours) {
    assert.equal(u.slice(8), '-3c4d-4e8a-9f21-7069786c6272');
    const n = u[7];
    assert.ok(setup.includes(/\d/.test(n) ? `U(${n})` : `U('${n}')`), 'setup.js uses ' + u);
    assert.ok(ref.includes(u), 'reference.html lists ' + u);
  }
  for (const u of uuids.filter(u => u.startsWith('6e4'))) { assert.ok(setup.includes(u), 'setup.js has ' + u); assert.ok(ref.includes(u), 'reference has ' + u); }
  // the commands the Connect page writes are the ones the firmware accepts
  for (const c of ['connect', 'forget', 'scan']) { assert.ok(ble.includes(`v == "${c}"`)); assert.ok(setup.includes(`'${c}'`)); }
  for (const c of ['snap', 'resend ', 'auth ']) assert.ok(setup.includes(`'${c}`), 'the Connect page sends ' + c);
  // Both sections of the page pick cameras with the same filter, and setup.js keeps its own copy of nothing.
  assert.ok(!/'b7e1000|6e40000/.test(read('docs/js/setup.js') + read('docs/js/multicam.js')), 'UUIDs live in blecam.js only');
  for (const f of ['docs/js/setup.js', 'docs/js/multicam.js']) assert.ok(read(f).includes('requestDevice(B.request())'), f + ' uses the shared filter');
});

test('the version is the same everywhere, and the changelog has a section for it', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(D.version, VERSION);
  assert.ok(read('docs/js/app.js').includes(`var VERSION = '${VERSION}'`));
  assert.ok(read('README.md').includes(`**Version ${VERSION}**`));
  assert.ok(read('README.md').includes(`badge/version-${VERSION}-`));
  assert.ok(read('.github/ISSUE_TEMPLATE/bug_report.yml').includes(`"Pixelbrat ${VERSION} `));
  assert.match(read('CHANGELOG.md'), new RegExp(`^## v${reEscape(VERSION)} `, 'm'));
});

test('llms.txt is identical in the repository root and on the website', () => {
  assert.equal(read('llms.txt'), read('docs/llms.txt'));
  assert.ok(read('llms.txt').includes(`- Version ${VERSION},`));
});

test('the bitwrench version is the same in every vendored copy and in `version`', () => {
  const v = read('lib/bitwrench/bitwrench_embedded.h').match(/BITWRENCH_EMBEDDED_VERSION "([^"]+)"/)[1];
  assert.ok(read('docs/vendor/bitwrench.umd.min.js').startsWith(`/*! bitwrench v${v} `));
  assert.ok(read('tests/js/vendor/bitwrench-verify.mjs').includes(`bitwrench-verify v${v}`));
  assert.match(read('src/cli.cpp'), new RegExp(`"${reEscape(v)}"\\);`), 'cmdVersion prints the vendored version');
  assert.ok(read('AGENTS.md').includes(`bitwrench/blob/v${v}/`));
});

test('the theme seeds agree between the website and the app', () => {
  const seeds = s => s.match(/primary: '(#[0-9a-f]{6})', secondary: '(#[0-9a-f]{6})'/i).slice(1).concat(
    s.match(/alternate: \{ primary: '(#[0-9a-f]{6})', secondary: '(#[0-9a-f]{6})', background: '(#[0-9a-f]{6})', surface: '(#[0-9a-f]{6})'/i).slice(1));
  const site = read('docs/site.js').replace(/\n\s+/g, ' ');
  assert.deepEqual(seeds(site), seeds(read('docs/js/app.js')));
  assert.ok(read('docs/site.js').includes("'pb-theme'") && read('docs/js/app.js').includes("'pb-theme'"));
});

test('the board table in the README names every board profile', () => {
  const readme = read('README.md'), ini = read('platformio.ini');
  for (const b of D.boards) {
    assert.ok(readme.includes('`' + b.name + '`'), 'README lists ' + b.name);
    assert.ok(ini.includes(`[env:${b.name}]`), 'platformio.ini builds ' + b.name);
  }
});

test('the camera page loads exactly what embed_web.py embeds', () => {
  const page = read('web/index.html'), embed = read('tools/embed_web.py');
  for (const m of page.matchAll(/src="(\/[^"]+)"/g)) {
    if (m[1] === '/bitwrench.js') continue;   // served from lib/bitwrench by net.cpp
    assert.ok(embed.includes(`"${m[1].slice(1)}")`), 'embedded: ' + m[1]);
  }
  assert.ok(read('docs/js/app.js').includes("'/img/logo.svg'") && embed.includes('"img/logo.svg")'));
  // No inline script (the page has a CSP): every <script> element has a src and no body.
  const scripts = page.split(/<script\b/i).slice(1);
  assert.ok(scripts.length > 0);
  for (const s of scripts) {
    const tag = s.slice(0, s.indexOf('>')), body = s.slice(s.indexOf('>') + 1, s.toLowerCase().indexOf('</script'));
    assert.ok(/\ssrc=/.test(tag) && body.trim() === '', 'inline script: <script' + tag + '>');
  }
});

test('the filter count quoted in the docs is the real one', () => {
  const n = require('../../docs/js/filters.js').FILTERS.length;
  for (const f of ['README.md', 'docs/index.html', 'llms.txt', 'CHANGELOG.md']) assert.ok(read(f).includes(`${n} `) && /\b(\d+) (browser-side )?filters/.test(read(f)), f);
  for (const f of ['README.md', 'docs/index.html', 'llms.txt', 'CHANGELOG.md']) for (const m of read(f).matchAll(/\b(\d+) (?:browser-side )?filters/g)) assert.equal(+m[1], n, f);
});

test('docs and site never mention analytics or third-party trackers', () => {
  for (const f of ['docs/index.html', 'docs/demo.html', 'docs/setup.html', 'docs/reference.html', 'docs/docs.html', 'web/index.html'])
    assert.ok(!/goatcounter|google-analytics|gtag\(/i.test(read(f)), f);
});

test('Bluetooth turns WiFi modem sleep on before it starts (on a XIAO, IDF aborts in coex_core_enable otherwise)', () => {
  const ble = read('src/ble.cpp');
  const start = ble.slice(ble.indexOf('static void bleStart('));
  const ps = start.indexOf('netPowerSave(true)'), init = start.indexOf('BLEDevice::init(');
  assert.ok(ps > 0 && init > ps, 'netPowerSave(true) comes before BLEDevice::init');
  assert.equal((ble.match(/BLEDevice::init\(/g) || []).length, 1, 'Bluetooth starts in one place');
  for (const f of ['src/main.cpp', 'src/net.cpp', 'src/cli.cpp', 'src/device.cpp']) assert.ok(!/BLEDevice::init|btStart\(/.test(read(f)), f);
});

test('nothing claims exFAT cards work (the framework builds FatFs with FF_FS_EXFAT 0)', () => {
  for (const f of ['README.md', 'docs/index.html', 'docs/js/app.js', 'src/storage.cpp', 'src/core/help.cpp'])
    assert.doesNotMatch(read(f), /FAT32 or exFAT|exFAT or FAT32/, f);
});

test('the camera details the Connect page shows are the ones the Bluetooth status sends', () => {
  const ble = read('src/ble.cpp'), setup = connectPage(), ref = read('docs/reference.html');
  for (const k of ['board', 'res', 'video', 'max', 'fps', 'target', 'idle', 'viewers', 'sent']) {
    assert.match(ble, new RegExp('kv(Real)?\\("' + k + '"'), 'ble.cpp sends ' + k);
    assert.match(setup, new RegExp('s\\.' + k + '\\b'), 'setup.js reads ' + k);
    assert.ok(ref.includes('<code>"' + k + '"</code>'), 'reference.html documents ' + k);
  }
  assert.match(ble, /j\.size\(\) > BLE_ATTR_MAX/, 'status never passes the 512-byte attribute limit');
});

test('every web change is announced in the consoles, on the camera and in the simulator', () => {
  const net = read('src/net.cpp'), sim = read('docs/js/sim.js');
  const blocks = net.split(/\n  (?=onJson\(|server\.on\()/).filter(b => /HTTP_(POST|DELETE)/.test(b.split('\n')[0]));
  assert.ok(blocks.length >= 8, 'found the handlers');
  for (const b of blocks) {
    const route = b.match(/"([^"]+)"/)[1];
    if (route === '/api/time') continue;           // the browser setting the clock, not a change anyone makes
    assert.match(b, /announce\(r, /, route + ' announces');
  }
  for (const p of ["'/api/cli'", "'/api/record'", "'/api/timelapse'", "'/api/motion'", "'/api/config'", "'/api/camera'"])
    assert.ok(sim.slice(sim.indexOf('P && path === ' + p)).slice(0, 1200).includes('announce('), 'sim announces ' + p);
  const ble = read('src/ble.cpp');
  for (const w of ['wifi connect', 'wifi forget', 'wifi scan', 'reboot', 'ble always', 'photo'])
    assert.ok(ble.includes('"bluetooth: ' + w), 'Bluetooth announces ' + w);
});

test('GET /api/storage has the same keys on the camera, the mock and the simulator', () => {
  const fw = read('src/storage.cpp');
  const body = fw.slice(fw.indexOf('void storageJson('), fw.indexOf('.endObject();', fw.indexOf('void storageJson(')));
  const keys = [...body.matchAll(/\.kv\("(\w+)"/g)].map(m => m[1]).sort();
  assert.ok(keys.includes('formatting') && keys.includes('format_error'), 'firmware reports formatting');
  const mock = read('tools/mock_device.js'), sim = read('docs/js/sim.js');
  const objKeys = src => [...src.matchAll(/(\w+):/g)].map(m => m[1]).sort();
  const m = mock.slice(mock.indexOf('const storage = () => ({'), mock.indexOf('});', mock.indexOf('const storage = () => ({')));
  const s = sim.slice(sim.indexOf('function storageJson()'), sim.indexOf('};', sim.indexOf('function storageJson()')));
  assert.deepEqual(objKeys(m.slice(m.indexOf('({'))), keys, 'mock');
  assert.deepEqual(objKeys(s.slice(s.indexOf('return {'))), keys, 'simulator');
});

test('the XIAO LED (the SD chip select) is left alone while a card is mounted or being formatted', () => {
  const dev = read('src/device.cpp');
  const fn = dev.slice(dev.indexOf('static bool ledUsable()'), dev.indexOf('}', dev.indexOf('static bool ledUsable()')));
  assert.match(fn, /storageMounted\(\)/);
  assert.match(fn, /storageFormatting\(\)/);   // a format failed with "error while writing" without this
});

test('two resolutions: video and photo, in the firmware, the mock, the simulator and the app', () => {
  const cfg = read('src/config.h');
  assert.match(cfg, /PB_DEFAULT_FRAMESIZE\s+11\b/, 'video defaults to HD 1280x720');
  assert.match(cfg, /PB_DEFAULT_STILLSIZE\s+13\b/, 'photos default to UXGA 1600x1200');
  for (const f of ['src/device.cpp', 'tools/mock_device.js', 'docs/js/sim.js']) assert.ok(read(f).includes('still_resolution'), f);
  const app = read('docs/js/app.js');
  assert.ok(app.includes("pushCamera('still_resolution'"), 'the app can set the photo resolution');
  assert.ok(app.includes("'?still=0&fresh=1'"), 'the filter preview polls video frames, not photos');
  const help = D.help.find(h => h.topic === 'cam resolution');
  assert.match(help.usage, /cam resolution video/);
  assert.match(help.usage, /cam resolution photo/);
});

test('no web route hides a later one (ESPAsyncWebServer matches "/x" as a prefix of "/x/...", first added wins)', () => {
  const src = read('src/net.cpp');
  const routes = [...src.matchAll(/server\.on\(\s*"([^"]+)"\s*,\s*(HTTP_\w+)/g)].map(m => ({ path: m[1], method: m[2], at: m.index }));
  assert.ok(routes.length > 20, 'found the routes');
  const same = (a, b) => a === b || a === 'HTTP_ANY' || b === 'HTTP_ANY';
  const hides = (early, late) => early.endsWith('*') ? late.startsWith(early.slice(0, -1)) : late.startsWith(early + '/');
  for (let i = 0; i < routes.length; i++)
    for (let j = i + 1; j < routes.length; j++)
      if (same(routes[i].method, routes[j].method) && hides(routes[i].path, routes[j].path))
        assert.fail(`${routes[i].method} ${routes[i].path} is added before ${routes[j].path} and would answer it`);
});

test('rejoin the saved network: console, API, Bluetooth, the app and the Connect page', () => {
  assert.match(read('src/cli.cpp'), /is\(sub, "connect"\) && argc == 2[\s\S]{0,80}netRetry\(\)/, 'wifi connect on its own');
  assert.match(read('src/net.cpp'), /getBool\("retry", b\)[\s\S]{0,80}netRetry\(\)/, 'POST /api/wifi {"retry": true}');
  assert.match(read('src/ble.cpp'), /v == "retry"/, 'Bluetooth command retry');
  assert.ok(read('docs/js/setup.js').includes("write('cmd', 'retry')"), 'Connect page');
  assert.ok(read('docs/js/app.js').includes("{ retry: true }"), 'the app');
  assert.ok(read('docs/reference.html').includes('<code>retry</code>'), 'reference');
  for (const k of ['saved', 'retry_s', 'retry_paused']) {
    assert.ok(read('src/net.cpp').includes(`"${k}"`), 'firmware ' + k);
    for (const f of ['tools/mock_device.js', 'docs/js/sim.js']) assert.ok(read(f).includes(k + ':'), f + ' ' + k);
  }
});

test('a new access point password applies at once, from every place that sets it', () => {
  const net = read('src/net.cpp'), cli = read('src/cli.cpp'), ble = read('src/ble.cpp');
  // It restarts a running access point (it used to wait for the next start, so the old password stayed in use).
  assert.match(net, /bool netSetApPassword[\s\S]{0,300}if \(apOn\) apRestartAt =/);
  assert.match(net, /apRestartAt[\s\S]{0,200}WiFi\.softAP\(apSsid\.c_str\(\), settings\.apPass\.c_str\(\)\)/);
  assert.match(cli, /is\(argv\[2\], "password"\)[\s\S]{0,200}netSetApPassword\(argv\[3\]\)/, 'wifi ap password');
  assert.ok(!/settings\.apPass = argv/.test(cli), 'the console goes through netSetApPassword');
  assert.match(net, /getString\("ap_password", pass\)[\s\S]{0,200}netSetApPassword/, 'POST /api/wifi');
  assert.match(ble, /v == "ap password"/, 'Bluetooth command');
  assert.match(ble, /doApPass[\s\S]{0,300}netSetApPassword\(pass\)/);
  assert.ok(read('docs/js/setup.js').includes("write('cmd', 'ap password')"), 'Connect page');
  assert.ok(read('docs/js/app.js').includes('ap_password: pw'), 'the app');
  assert.ok(read('docs/reference.html').includes('<code>ap password</code>'), 'reference');
  // wifi status (USB only) shows what the running access point uses; announcements never carry it.
  assert.match(cli, /netApPasswordInUse\(\)/);
  assert.ok(!/announce\([^;]*apPass/.test(net + ble + cli), 'no password in announcements');
  // The saved network is tried less often while the access point is on.
  assert.match(net, /netRetrySeconds\(\) \* 1000/);
  assert.match(read('src/config.h'), /PB_WIFI_RETRY_AP_MS/);
});

test('the access point keeps the station side, so Bluetooth can start beside it', () => {
  // Bluetooth needs modem sleep, which only the station has: an AP-only radio crashed the camera
  // in coex_core_enable whenever Bluetooth started after the access point with no network saved.
  const net = read('src/net.cpp');
  assert.ok(!/WiFi\.mode\([^)]*\bWIFI_AP\)/.test(net), 'never WIFI_AP alone');
  assert.match(net, /void netPowerSave[\s\S]{0,120}WIFI_AP_STA/);
});

test('its own network only: switch without erasing the saved network, everywhere', () => {
  const net = read('src/net.cpp');
  assert.match(net, /void netUseApOnly\(\)/);
  assert.ok(!/void netUseApOnly\(\)[\s\S]{0,600}settingsClearWifi/.test(net), 'does not erase the saved network');
  assert.match(net, /if \(settings\.apOnly\) \{\s*if \(!apOn\) startAp\(\);\s*\} else if/, 'no retries while only on the access point');
  assert.match(net, /bool netRetry\(\) \{[\s\S]{0,120}leaveApOnly\(\)/, 'wifi connect goes back');
  assert.match(read('src/settings.cpp'), /"aponly"/, 'kept across restarts');
  assert.match(read('src/cli.cpp'), /is\(argv\[2\], "only"\)[\s\S]{0,40}netUseApOnly/);
  assert.match(read('src/ble.cpp'), /v == "ap only"/);
  assert.ok(net.includes('getBool("ap_only", b)'));
  assert.ok(read('docs/js/app.js').includes('{ ap_only: true }'), 'the app');
  assert.ok(read('docs/js/setup.js').includes("write('cmd', 'ap only')"), 'Connect page');
  for (const f of ['tools/mock_device.js', 'docs/js/sim.js']) assert.ok(read(f).includes('ap_only:'), f);
  assert.match(read('src/core/help.cpp'), /wifi ap only/);
});

test('the Flash page: vendored esptool-js and pako with licences, settings kept, linked from every page', () => {
  const html = read('docs/flash.html'), js = read('docs/js/flash.js');
  const map = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1]).imports;
  for (const url of Object.values(map)) assert.ok(existsSync(join(ROOT, 'docs', url)), 'import map target ' + url);
  for (const d of ['docs/vendor/esptool-js-0.7.1', 'docs/vendor/pako-2.1.0']) assert.ok(existsSync(join(ROOT, d, 'LICENSE')), d + ' LICENSE');
  assert.ok(!existsSync(join(ROOT, 'docs/vendor/esptool-js-0.7.1/bundle.js')), 'the minified bundle is not vendored');
  assert.match(js, /from '\.\.\/vendor\/esptool-js-0\.7\.1\/lib\/index\.js'/);
  // Keeping settings never writes NVS (0x9000-0xdfff): the full image is cut around it.
  assert.match(js, /const NVS = 0x9000, OTADATA = 0xe000, APP = 0x10000/);
  assert.match(js, /b\.slice\(0, NVS\), address: 0[\s\S]{0,120}address: OTADATA[\s\S]{0,80}b\.slice\(APP\), address: APP/);
  assert.match(js, /eraseAll: !keep/);
  assert.match(read('THIRD_PARTY_NOTICES.md'), /esptool-js[\s\S]*pako/);
  for (const f of readdirSync(join(ROOT, 'docs')).filter(f => f.endsWith('.html')))
    assert.match(read('docs/' + f), /flash\.html" class="ps_tab/, f + ' links the Flash page');
});

test('xelp settings reach the library and the firmware alike (xelp 0.4.5 checks the layout)', () => {
  const ini = read('platformio.ini');
  const esp32 = /\[esp32\]([\s\S]*?)\n\[/.exec(ini)[1];
  assert.match(esp32, /build_flags =[\s\S]*-DXELP_CONFIG_OVERRIDE/, 'a global build flag, so xelp.c sees include/xelp_ovr.h too');
  assert.match(esp32, /deftio\/xelp@0\.4\.5/);
  assert.match(read('src/cli.cpp'), /begin\(about, s\) == XELP_E_LAYOUT\) deviceLog/);
});

test('the mock serves every web file the firmware embeds', () => {
  const embedded = [...read('tools/embed_web.py').matchAll(/\("docs\/[^"]+", "([^"]+)"\)/g)].map(m => '/' + m[1]);
  assert.ok(embedded.includes('/js/term.js'));
  const mock = read('tools/mock_device.js');
  for (const p of embedded) assert.ok(mock.includes(`'${p}':`), 'mock_device.js does not serve ' + p);
});

test('web console heartbeat: the page sends ENQ, the camera answers ACK and keeps it out of the console', () => {
  const net = read('src/net.cpp'), app = read('docs/js/app.js');
  assert.match(net, /len == 1 && data\[0\] == 0x05\) c->text\("\\x06"\)/);
  assert.ok(app.includes("ws.send('\\x05')"), 'page sends ENQ');
  assert.ok(app.includes(".replace(/\\x06/g, '')"), 'page drops ACK from the output');
});

test("the README's command table says what the console's help says", () => {
  const readme = read('README.md');
  const rows = [...readme.matchAll(/^\| `([a-z]+)` \| (.+) \|$/gm)];
  assert.ok(rows.length >= 20, 'found the table');
  const top = D.help.filter(h => !h.topic.includes(' '));
  for (const h of top) {
    const row = rows.find(r => r[1] === h.topic);
    assert.ok(row, 'README lists ' + h.topic);
    assert.equal(row[2].replace(/`/g, ''), h.summary.replace(/`/g, ''), 'README row for ' + h.topic);
  }
});

// AGENTS.md: every change to the firmware or the web app ships under a new version (+0.0.1).
// Compares the working tree with the last commit that set VERSION; skipped outside git or in a
// shallow clone (CI checks out the full history for this).
test('a change to the firmware or the web app comes with a new version', (t) => {
  const { execFileSync } = require('node:child_process');
  const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let base;
  try {
    if (git('rev-parse', '--is-shallow-repository') === 'true') return t.skip('shallow clone');
    base = git('log', '-1', '--format=%H', '--', 'VERSION');
  } catch (e) { return t.skip('not a git checkout'); }
  if (!base) return t.skip('VERSION has no history');
  const code = ['src', 'web', 'include/xelp_ovr.h', 'lib', 'platformio.ini', 'partitions', 'docs/js', 'docs/site.js', 'docs/*.html'];
  const changed = git('diff', '--name-only', base, '--', ...code).split('\n').filter(Boolean);
  const before = git('show', base + ':VERSION');
  assert.ok(!changed.length || before !== VERSION,
    `VERSION is still ${VERSION}, as at ${base.slice(0, 7)}, but these changed since: ${changed.slice(0, 8).join(', ')}` +
    `${changed.length > 8 ? ' …' : ''}. Bump VERSION by 0.0.1 and run make version.`);
});

// The web pages are built and updated with bitwrench only (AGENTS.md): no hand DOM building or
// updating. addEventListener stays for what is not a page element: the event stream, Bluetooth,
// and page-level events (load, leave, resize).
test('the web code uses bitwrench for the page, not direct DOM calls', () => {
  const files = ['docs/js/app.js', 'docs/js/setup.js', 'docs/js/blecam.js', 'docs/js/blephoto.js', 'docs/js/multicam.js', 'docs/js/flash.js', 'docs/js/term.js', 'docs/js/sim.js', 'docs/js/docs.js', 'docs/site.js', 'tools/hub/hub.js'];
  const banned = /getElementById|querySelector|createElement|\.textContent\s*=|\.className\s*=|classList\.|appendChild|insertBefore|removeChild|\.style\.\w+\s*=|innerHTML|(?<!bw\.)\$\(['"]/;
  const okListen = /(es|dev|chars\.status|ph\.info|ph\.data|tx)\.addEventListener|addEventListener\('(DOMContentLoaded|beforeunload|resize)'/;
  for (const f of files) {
    read(f).split('\n').forEach((l, i) => {
      const code = l.replace(/\/\/.*$/, '');
      assert.ok(!banned.test(code), `${f}:${i + 1} builds or updates the page by hand: ${l.trim()}`);
      if (/addEventListener/.test(code)) assert.ok(okListen.test(code), `${f}:${i + 1} wires a page element by hand (put the handler in the TACO): ${l.trim()}`);
    });
  }
});
