// Security checks on the firmware source, the website and the repository, with no hardware.
// The camera sees and stores pictures of people's homes, so these hold the promises in SECURITY.md:
// secrets never leave it, other web sites cannot drive it, the website runs only code we ship,
// and the code we ship is the code we checked. The API behaviour itself is tested against the
// mock in api.test.mjs, and on a real camera by tests/hw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const ROOT = new URL('../../', import.meta.url).pathname;
const read = f => fs.readFileSync(ROOT + f, 'utf8');
const list = (dir, ext) => fs.readdirSync(ROOT + dir).filter(f => f.endsWith(ext)).map(f => dir + '/' + f);
const firmware = [...list('src', '.cpp'), ...list('src/core', '.cpp')];
const SECRET = /settings\.(pass|authPass|apPass|tokenKey)\b/;

// Every line of the firmware that mentions a stored secret, with its file and neighbours.
function secretLines() {
  const out = [];
  for (const f of firmware) {
    const lines = read(f).split('\n');
    lines.forEach((l, i) => { if (SECRET.test(l)) out.push({ f, i, l, before: lines.slice(Math.max(0, i - 4), i).join('\n') }); });
  }
  return out;
}

test('secrets: no JSON, log, event or announcement carries a stored password', () => {
  for (const { f, i, l } of secretLines()) {
    const where = f + ':' + (i + 1) + ': ' + l.trim();
    // JSON (API, events, Bluetooth status) may say whether a password is set, never what it is.
    if (/\.kv\(/.test(l)) assert.match(l, /settings\.\w+\.length\(\) > 0/, where);
    assert.doesNotMatch(l, /\b(deviceLog|announce|cliAnnounce|devicePublish|sendJson|sendOk|sendError|notify|setValue)\(/, where);
  }
});

test('secrets: the WiFi and web passwords are never printed; the access point password only on USB', () => {
  for (const { f, i, l, before } of secretLines()) {
    const where = f + ':' + (i + 1) + ': ' + l.trim();
    const prints = /print(f|ln)?\(/.test(l) || /^\s*settings\.\w+\.c_str\(\)\);/.test(l);
    if (/settings\.(pass|authPass)\b/.test(l)) assert.ok(!prints || /\.length\(\)/.test(l), 'prints a password: ' + where);
    if (/settings\.apPass\b/.test(l) && prints) {
      // Two places: the boot banner on the serial port, and wifi status on the USB console.
      const usb = (f === 'src/main.cpp' && /Serial\.printf/.test(before + l)) || (f === 'src/cli.cpp' && /ORIGIN_USB/.test(before));
      assert.ok(usb, 'access point password outside USB: ' + where);
    }
  }
});

test('secrets: Bluetooth cannot read the password back', () => {
  const ble = read('src/ble.cpp');
  assert.match(ble, /#define CH_PASS\s+"[^"]+"\s+\/\/ write only/);
  assert.match(ble, /for \(const char\* uuid : \{CH_SSID, CH_PASS, CH_CMD\}\) \{\s*BLECharacteristic\* c = svc->createCharacteristic\(uuid, BLECharacteristic::PROPERTY_WRITE\);/);
  assert.doesNotMatch(ble, /createCharacteristic\(CH_PASS/, 'the password characteristic is only created write-only, in the loop above');
  // Every write to the setup service needs the setup window.
  assert.match(ble, /void onWrite\(BLECharacteristic\* c\) override \{\s*if \(!bleSetupOpen\(\)\) \{ refused = true;/);
});

test('secrets: passwords are compared in constant time', () => {
  for (const f of ['src/net.cpp', 'src/ble.cpp']) {
    for (const l of read(f).split('\n').filter(l => /authPass(\.c_str\(\))?\s*[!=]=|[!=]=\s*settings\.authPass|strn?cmp\([^)]*authPass|authPass\.(equals|compareTo)\(/.test(l)))
      assert.fail(f + ' compares a password directly: ' + l.trim());
    assert.match(read(f), /constEq\([^)]*authPass/, f);
  }
});

test('the stream token is keyed with the camera\'s own secret, so a leaked token does not reveal the password', () => {
  const net = read('src/net.cpp'), set = read('src/settings.cpp');
  assert.match(net, /String netStreamToken\(\) \{[\s\S]{0,500}mbedtls_md_hmac\([^;]*settings\.tokenKey/);
  assert.doesNotMatch(net, /mbedtls_sha256\([^;]*authPass/);
  assert.match(set, /esp_fill_random\(settings\.tokenKey/);
  assert.match(read('tools/mock_device.js'), /createHmac\('sha256', tokenKey\)/);
});

test('other web sites cannot drive the camera: Origin check, no framing, CORS off by default', () => {
  const net = read('src/net.cpp');
  assert.match(read('src/settings.h'), /bool cors = false;/);
  assert.match(net, /A browser on another site may not change anything/);
  assert.match(net, /"X-Frame-Options", "DENY"/);
  // Anything that can lock the owner out needs trust.
  assert.match(net, /onJson\("\/api\/wifi", HTTP_POST, \[\]\(AsyncWebServerRequest\* r, JsonReader& j\) \{\s*if \(!trustedReq\(r\)\)/);
  assert.match(net, /needsTrust = j\.has\("name"\) \|\| j\.has\("ap_fallback"\)/);
});

test('the website runs only code it ships: no third-party scripts, no eval', () => {
  for (const f of [...list('docs', '.html'), 'tools/hub/index.html']) {
    for (const m of read(f).matchAll(/<script[^>]*\ssrc="([^"]+)"/g))
      assert.ok(!/^(https?:)?\/\//.test(m[1]), f + ' loads a script from elsewhere: ' + m[1]);
    for (const m of read(f).matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"/g))
      assert.ok(!/^(https?:)?\/\//.test(m[1]), f + ' loads a stylesheet from elsewhere: ' + m[1]);
  }
  for (const f of [...list('docs/js', '.js'), 'docs/site.js', 'web/index.html', 'tools/hub/hub.js']) {
    const s = read(f);
    assert.doesNotMatch(s, /\beval\(|new Function\(|document\.write\(/, f);
    // Markup from strings only where it is our own README, rendered by quikdown.
    for (const l of s.split('\n').filter(l => /innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML/.test(l)))
      assert.ok(f === 'docs/js/docs.js' && /quikdown\(md/.test(l), f + ': ' + l.trim());
  }
});

test('GitHub Actions: pinned to commit SHAs, with least-privilege permissions', () => {
  for (const f of list('.github/workflows', '.yml')) {
    const s = read(f);
    assert.match(s, /^permissions:\s*\n\s+contents: read/m, f + ': default token read-only');
    for (const m of s.matchAll(/uses:\s*([^\s#]+)/g))
      assert.match(m[1], /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, f + ': ' + m[1] + ' is not pinned to a commit');
  }
  const dep = read('.github/dependabot.yml');
  assert.match(dep, /interval: "cron"\s*\n\s*cronjob: "0 6 1 \*\/2 \*"/, 'Dependabot at most every other month');
});

test('vendored code is exactly what was checked (VENDOR_SHA256SUMS.txt; make vendor-sums after a deliberate update)', () => {
  const sums = read('VENDOR_SHA256SUMS.txt').trim().split('\n').map(l => l.split(/\s+/));
  const listed = new Set(sums.map(s => s[1]));
  for (const [sum, f] of sums)
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(ROOT + f)).digest('hex'), sum, f + ' changed');
  const walk = d => fs.readdirSync(ROOT + d, { withFileTypes: true }).flatMap(e =>
    e.name.startsWith('.') ? [] : e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]);
  for (const f of [...walk('docs/vendor'), ...walk('lib/bitwrench'), ...walk('tests/js/vendor')])
    assert.ok(listed.has(f), f + ' is vendored but not in VENDOR_SHA256SUMS.txt');
  // Readable sources only: nothing minified that we cannot read, except our own projects' bundles.
  for (const f of walk('docs/vendor').filter(f => /\.(m?js)$/.test(f))) {
    const longest = Math.max(...read(f).split('\n').map(l => l.length));
    assert.ok(longest < 2000 || /\/(bitwrench|quikdown)\.umd\.min\.js$/.test(f), f + ' looks minified');
  }
});

test('post: needs a trusted console, and logs the address without its password or query', () => {
  const cli = read('src/cli.cpp'), post = read('src/post.cpp');
  const body = cli.slice(cli.indexOf('static void cmdPost('), cli.indexOf('\n}\n', cli.indexOf('static void cmdPost(')));
  assert.ok(body.indexOf('locked(c)') > 0 && body.indexOf('locked(c)') < body.indexOf('postStart('), 'post checks trust before it starts');
  // Every log and result line is built from `where` (urlForLog), never from the address itself.
  assert.ok(post.includes('urlForLog(jobUrl, where'));
  for (const m of post.matchAll(/finish\(([^;]*)\);/g)) assert.ok(!m[1].includes('jobUrl'), 'a result line uses the raw address: ' + m[1]);
  assert.ok(!/deviceLog\([^;]*jobUrl/.test(post));
  assert.ok(read('docs/api.html').includes('<li><code>post &lt;url&gt;</code>'), 'the API guide lists post as locked');
});
