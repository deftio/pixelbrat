// The terminal view's line handling (docs/js/term.js), in Node. The scrolling is checked in a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const T = createRequire(import.meta.url)('../../docs/js/term.js');

test('output becomes lines; a partial line keeps growing, as on a serial terminal', () => {
  const lines = [''];
  T.append(lines, 'pixelbrat> ', 100);
  T.append(lines, 'status\r\n  camera OV3660\n', 100);
  T.append(lines, 'pixel', 100);
  T.append(lines, 'brat> ', 100);
  assert.deepEqual(lines, ['pixelbrat> status', '  camera OV3660', 'pixelbrat> ']);
});

test('the scrollback drops whole lines from the top', () => {
  const lines = [''];
  const dropped = T.append(lines, Array.from({ length: 10 }, (_, i) => 'line ' + i).join('\n'), 4);
  assert.equal(dropped, 6);
  assert.deepEqual(lines, ['line 6', 'line 7', 'line 8', 'line 9']);
});

test('the pane is a whole number of rows, within limits', () => {
  assert.equal(T.rowsFor(500, 18, 8, 48), 27);   // 486 px used, never a part row
  assert.equal(T.rowsFor(60, 18, 8, 48), 8);
  assert.equal(T.rowsFor(5000, 18, 8, 48), 48);
});

test('ESC[2K replaces the prompt line with an announcement, and other escapes are dropped', () => {
  const lines = [''];
  T.append(lines, 'pixelbrat> ', 100);
  T.append(lines, '\x1b[2K\r# web (192.168.4.2): cam quality 80\r\npixelbrat> ', 100);
  T.append(lines, '\x1b[1;32mok\x1b[0m\n', 100);
  assert.deepEqual(lines, ['# web (192.168.4.2): cam quality 80', 'pixelbrat> ok', '']);
});
