// Things that live in more than one place, kept in step (AGENTS.md, "Keep in step").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const read = f => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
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

test('Bluetooth UUIDs agree: firmware, Connect page, reference', () => {
  const ble = read('src/ble.cpp'), setup = read('docs/js/setup.js'), ref = read('docs/reference.html');
  const uuids = [...ble.matchAll(/#define \w+\s+"([0-9a-f-]{36})"/g)].map(m => m[1]);
  assert.equal(uuids.length, 13);
  const ours = uuids.filter(u => u.startsWith('b7e1'));
  assert.equal(ours.length, 10);
  // setup.js builds ours as 'b7e1000' + n + the shared tail, n = 1..9, a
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
  for (const c of ['snap', 'resend ', 'auth ']) assert.ok(setup.includes(`'${c}`), 'setup.js sends ' + c);
});

test('the version is the same everywhere, and the changelog has a section for it', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(D.version, VERSION);
  assert.ok(read('docs/js/app.js').includes(`var VERSION = '${VERSION}'`));
  assert.ok(read('README.md').includes(`**Version ${VERSION}**`));
  assert.ok(read('README.md').includes(`badge/version-${VERSION}-`));
  assert.ok(read('.github/ISSUE_TEMPLATE/bug_report.yml').includes(`"Pixelbrat ${VERSION} `));
  assert.match(read('CHANGELOG.md'), new RegExp(`^## v${VERSION.replace(/\./g, '\\.')} `, 'm'));
});

test('llms.txt is identical in the repository root and on the website', () => {
  assert.equal(read('llms.txt'), read('docs/llms.txt'));
  assert.ok(read('llms.txt').includes(`- Version ${VERSION},`));
});

test('the bitwrench version is the same in every vendored copy and in `version`', () => {
  const v = read('lib/bitwrench/bitwrench_embedded.h').match(/BITWRENCH_EMBEDDED_VERSION "([^"]+)"/)[1];
  assert.ok(read('docs/vendor/bitwrench.umd.min.js').startsWith(`/*! bitwrench v${v} `));
  assert.ok(read('tests/js/vendor/bitwrench-verify.mjs').includes(`bitwrench-verify v${v}`));
  assert.match(read('src/cli.cpp'), new RegExp(`"${v.replace(/\./g, '\\.')}"\\);`), 'cmdVersion prints the vendored version');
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
  assert.ok(!/<script>[^<]/.test(page), 'no inline script (the page has a CSP)');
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
  const ble = read('src/ble.cpp'), setup = read('docs/js/setup.js'), ref = read('docs/reference.html');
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
