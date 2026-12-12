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

test('Bluetooth UUIDs agree: firmware, setup page, reference', () => {
  const ble = read('src/ble.cpp'), setup = read('docs/js/setup.js'), ref = read('docs/reference.html');
  const uuids = [...ble.matchAll(/#define \w+\s+"([0-9a-f-]{36})"/g)].map(m => m[1]);
  assert.equal(uuids.length, 9);
  const prov = uuids.filter(u => u.startsWith('b7e1'));
  for (const u of prov) assert.equal(u.slice(8), '-3c4d-4e8a-9f21-7069786c6272');
  assert.ok(setup.includes("'b7e1000' + n + '-3c4d-4e8a-9f21-7069786c6272'"));
  for (let n = 1; n <= 6; n++) assert.ok(prov.includes(`b7e1000${n}-3c4d-4e8a-9f21-7069786c6272`));
  for (const u of uuids.filter(u => u.startsWith('6e4'))) assert.ok(setup.includes(u), 'setup.js has ' + u);
  assert.ok(ref.includes('b7e10001-3c4d-4e8a-9f21-7069786c6272') && ref.includes('6e400001-b5a3-f393-e0a9-e50e24dcca9e'));
  // the commands the setup page writes are the ones the firmware accepts
  for (const c of ['connect', 'forget', 'scan']) { assert.ok(ble.includes(`v == "${c}"`)); assert.ok(setup.includes(`'${c}'`)); }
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

test('WiFi keeps modem sleep, which Bluetooth needs (found on a XIAO: setSleep(false) aborts the BT controller at boot)', () => {
  for (const f of ['src/net.cpp', 'src/main.cpp', 'src/stream.cpp', 'src/camera.cpp'])
    assert.ok(!/setSleep\(\s*(false|WIFI_PS_NONE)|esp_wifi_set_ps\(\s*WIFI_PS_NONE/.test(read(f).replace(/\/\/.*$/gm, '')), f);
});
