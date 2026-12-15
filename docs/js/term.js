/* Pixelbrat terminal view: a console pane that behaves like a serial terminal, not a web page.
 *
 * - A whole number of rows of a monospace font: the pane is rows x line height tall, and the
 *   view always starts on a row boundary, so no half-cut lines at the top or bottom.
 * - Terminal scrolling: output keeps the last row in view (follow); the wheel, the trackpad and
 *   PageUp/PageDown move by whole rows; scrolling back stops the follow until you return to the
 *   bottom or send a command. No smooth scrolling, no rubber band.
 * - Scrollback in lines (not characters), dropped from the top.
 * - ESC[2K erases the line being typed (the camera sends it before an announcement, so the
 *   prompt moves below it); other escape sequences are dropped. Lines starting "# " are notes
 *   (what another app did) and show dimmed; note() adds one above the line being typed.
 *
 * Used by the web app's Terminal (docs/js/app.js, also served by the camera) and the Connect
 * page's Bluetooth console (docs/js/setup.js). Colours come from the page's CSS; this sets only
 * what makes it a terminal. UMD, so tests can require it in Node.
 *
 * A bitwrench component (TACO with o.handle), so it mounts, updates and unmounts like the rest:
 *   bw.mount(host, PixelbratTerm.view({ id: 'con', rows: 24 }))   // or { fit: 0.58, minRows: 10, maxRows: 40 }
 *   var t = bw.el('con').bw; t.write('text\n'); t.note('what happened'); t.clear(); t.follow(); t.text()
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PixelbratTerm = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

  // Pure: the scrollback as lines after writing s. The last entry is the line being typed (it
  // may be empty, after a newline). Carriage returns are dropped; the oldest lines go first.
  function append(lines, s, max) {
    var chunks = String(s).replace(/\r/g, '').split('\x1b[2K');
    for (var c = 0; c < chunks.length; c++) {
      if (c > 0) lines[lines.length - 1] = '';
      var parts = chunks[c].replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b/g, '').split('\n');
      lines[lines.length - 1] += parts[0];
      for (var i = 1; i < parts.length; i++) lines.push(parts[i]);
    }
    var drop = lines.length - max;
    if (drop > 0) lines.splice(0, drop);
    return drop > 0 ? drop : 0;
  }

  // Pure: how many whole rows fit in a height.
  function rowsFor(height, lineHeight, min, max) {
    var n = Math.floor(height / lineHeight);
    return Math.max(min, Math.min(max, n));
  }

  // Styles are data: the parts every terminal shares, injected once. Colours come from the page.
  var CSS = {
    '.pb_tv': { boxSizing: 'border-box', overflowY: 'scroll', overflowX: 'hidden', overscrollBehavior: 'contain',
      scrollBehavior: 'auto', scrollSnapType: 'y mandatory', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
    '.pb_tv > div': { scrollSnapAlign: 'start' },
    '.pb_tv > .pb_tv_note': { opacity: 0.62, fontStyle: 'italic' }
  };

  // The terminal as a bitwrench component: put PixelbratTerm.view({...}) in a TACO, then drive it
  // through its element's handle: bw.el(id).bw.write('text'), .note(), .clear(), .follow(), .text(),
  // .rows(), .pageKeys(event). Options: id, class, rows or fit/minRows/maxRows, lineHeight, fontSize,
  // pad, scrollback, onclick.
  function view(opt) {
    opt = opt || {};
    var bw = (typeof self !== 'undefined' ? self : this).bw;
    var LH = opt.lineHeight || 18, PAD = opt.pad === undefined ? 8 : opt.pad;
    var MAX = opt.scrollback || 2000;
    var lines = [''], rows = opt.rows || 24, following = true, wheelAcc = 0, el = null;
    bw.injectCSS(bw.css(CSS, { minify: true }), { id: 'pb_tv_css' });

    function isNote(text) { return text.slice(0, 2) === '# '; }
    function row(text) { return { t: 'div', a: { class: isNote(text) ? 'pb_tv_note' : '', style: 'min-height:' + LH + 'px' }, c: text }; }
    function fitRows() {
      if (!opt.fit) return rows;
      return rowsFor((typeof innerHeight === 'number' ? innerHeight : 800) * opt.fit, LH, opt.minRows || 8, opt.maxRows || 48);
    }
    function style() {
      return 'font-family:' + FONT + ';font-size:' + (opt.fontSize || 13) + 'px;line-height:' + LH + 'px;' +
        'padding-top:' + PAD + 'px;padding-bottom:' + PAD + 'px;scroll-padding-top:' + PAD + 'px;' +
        'height:' + (rows * LH + 2 * PAD) + 'px';
    }
    function atBottom() { return el.scrollHeight - el.clientHeight - el.scrollTop < LH / 2; }
    function toBottom() { el.scrollTop = el.scrollHeight; }
    function render() { bw.mount(el, lines.map(row)); if (following) toBottom(); }

    function write(s) {
      if (!s) { if (following) toBottom(); return; }
      var before = lines.length;
      var dropped = append(lines, s, MAX);
      // Update the DOM in step: drop rows from the top, refresh the line being typed, add the new.
      for (var k = 0; k < dropped && el.firstChild; k++) bw.remove(el.firstChild);
      var first = before - 1 - dropped;               // index of the line that was being typed
      if (first < 0) { render(); return; }
      var cur = el.children[first];
      if (cur) { bw.patch(cur, lines[first]); bw.toggleClass(cur, 'pb_tv_note', isNote(lines[first])); }
      for (var i = first + 1; i < lines.length; i++) bw.append(el, row(lines[i]));
      if (following) toBottom();
    }
    // Scroll by whole rows, the way a terminal does.
    function by(n) {
      el.scrollTop = Math.round(el.scrollTop / LH) * LH + n * LH;
      following = atBottom();
    }
    function follow() { following = true; toBottom(); }
    // A note above the line being typed (which may hold the prompt): "# " + text.
    function note(text) {
      var line = '# ' + String(text).replace(/[\r\n]+/g, ' ');
      lines.splice(lines.length - 1, 0, line);
      bw.append(el, row(line), { before: el.lastElementChild });
      if (lines.length > MAX) { lines.shift(); bw.remove(el.firstChild); }
      if (following) toBottom();
    }
    // A handle gets its element first; take it from there, so a handle works even before mounted.
    function H(fn) { return function (e) { el = e; return fn.apply(null, Array.prototype.slice.call(arguments, 1)); }; }
    function resize() { var b = atBottom(); rows = fitRows(); bw.patch(el, { style: style() }); if (b) toBottom(); }

    rows = fitRows();
    var a = {
      role: 'log', tabindex: '0', class: 'pb_tv' + (opt['class'] ? ' ' + opt['class'] : ''), style: style(),
      onwheel: function (e) {
        if (e.ctrlKey) return;                          // pinch zoom
        e.preventDefault();
        var dy = e.deltaMode === 1 ? e.deltaY * LH : e.deltaMode === 2 ? e.deltaY * rows * LH : e.deltaY;
        wheelAcc += dy;
        var n = wheelAcc > 0 ? Math.floor(wheelAcc / LH) : Math.ceil(wheelAcc / LH);
        if (n) { wheelAcc -= n * LH; by(n); }
      },
      onkeydown: function (e) {
        var n = { PageUp: -(rows - 1), PageDown: rows - 1, ArrowUp: -1, ArrowDown: 1 }[e.key];
        if (e.key === 'Home') { el.scrollTop = 0; following = atBottom(); e.preventDefault(); }
        else if (e.key === 'End') { follow(); e.preventDefault(); }
        else if (n) { by(n); e.preventDefault(); }
      },
      // A scrollbar drag: follow again once it reaches the bottom.
      onscroll: function () { following = atBottom(); }
    };
    if (opt.id) a.id = opt.id;
    if (opt.onclick) a.onclick = opt.onclick;
    if (opt.label) a['aria-label'] = opt.label;
    return {
      t: 'div', a: a, c: [row('')],
      o: {
        mounted: function (e) { el = e; if (opt.fit) addEventListener('resize', resize); },
        unmount: function () { if (opt.fit) removeEventListener('resize', resize); },
        handle: {
          write: H(write), note: H(note), follow: H(follow),
          clear: H(function () { lines = ['']; render(); }),
          text: H(function () { return lines.join('\n'); }),
          rows: H(function () { return rows; }),
          pageKeys: H(function (ev) {                   // for the command input: PageUp/PageDown scroll
            if (ev.key === 'PageUp' || ev.key === 'PageDown') { by(ev.key === 'PageUp' ? -(rows - 1) : rows - 1); ev.preventDefault(); return true; }
            return false;
          })
        }
      }
    };
  }

  return { view: view, append: append, rowsFor: rowsFor, FONT: FONT };
});
