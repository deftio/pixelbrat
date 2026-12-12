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
 *   var t = PixelbratTerm.create(el, { rows: 24 })   // or { fit: 0.58, minRows: 10, maxRows: 40 }
 *   t.write('text\n'); t.note('what happened'); t.clear(); t.follow(); t.text(); t.rows()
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

  function create(el, opt) {
    opt = opt || {};
    var LH = opt.lineHeight || 18, PAD = opt.pad === undefined ? 8 : opt.pad;
    var MAX = opt.scrollback || 2000;
    var lines = [''], rows = opt.rows || 24, following = true, wheelAcc = 0;
    var doc = el.ownerDocument;

    el.setAttribute('role', 'log');
    el.setAttribute('tabindex', '0');
    var st = el.style;
    st.fontFamily = FONT;
    st.fontSize = (opt.fontSize || 13) + 'px';
    st.lineHeight = LH + 'px';
    st.boxSizing = 'border-box';
    st.paddingTop = st.paddingBottom = PAD + 'px';
    st.scrollPaddingTop = PAD + 'px';
    st.overflowY = 'scroll';
    st.overflowX = 'hidden';
    st.overscrollBehavior = 'contain';
    st.scrollBehavior = 'auto';
    st.scrollSnapType = 'y mandatory';
    st.whiteSpace = 'pre-wrap';
    st.overflowWrap = 'anywhere';

    function size() {
      if (opt.fit) {
        var vh = (doc.defaultView && doc.defaultView.innerHeight) || 800;
        rows = rowsFor(vh * opt.fit, LH, opt.minRows || 8, opt.maxRows || 48);
      }
      st.height = (rows * LH + 2 * PAD) + 'px';
    }

    function style(d, text) {
      var note = text.slice(0, 2) === '# ';
      d.style.opacity = note ? '0.62' : '';
      d.style.fontStyle = note ? 'italic' : '';
    }

    function row(text) {
      var d = doc.createElement('div');
      d.style.scrollSnapAlign = 'start';
      d.style.minHeight = LH + 'px';
      d.textContent = text;
      style(d, text);
      return d;
    }

    function atBottom() { return el.scrollHeight - el.clientHeight - el.scrollTop < LH / 2; }
    function toBottom() { el.scrollTop = el.scrollHeight; }

    function render() {
      el.textContent = '';
      for (var i = 0; i < lines.length; i++) el.appendChild(row(lines[i]));
      if (following) toBottom();
    }

    function write(s) {
      if (!s) { if (following) toBottom(); return; }
      var before = lines.length;
      var dropped = append(lines, s, MAX);
      // Update the DOM in step: drop rows from the top, refresh the line being typed, add the new.
      for (var k = 0; k < dropped && el.firstChild; k++) el.removeChild(el.firstChild);
      var first = before - 1 - dropped;               // index of the line that was being typed
      if (first < 0) { render(); return; }
      var cur = el.childNodes[first];
      if (cur) { cur.textContent = lines[first]; style(cur, lines[first]); }
      for (var i = first + 1; i < lines.length; i++) el.appendChild(row(lines[i]));
      if (following) toBottom();
    }

    // Scroll by whole rows, the way a terminal does.
    function by(n) {
      el.scrollTop = Math.round(el.scrollTop / LH) * LH + n * LH;
      following = atBottom();
    }

    el.addEventListener('wheel', function (e) {
      if (e.ctrlKey) return;                          // pinch zoom
      e.preventDefault();
      var dy = e.deltaMode === 1 ? e.deltaY * LH : e.deltaMode === 2 ? e.deltaY * rows * LH : e.deltaY;
      wheelAcc += dy;
      var n = wheelAcc > 0 ? Math.floor(wheelAcc / LH) : Math.ceil(wheelAcc / LH);
      if (n) { wheelAcc -= n * LH; by(n); }
    }, { passive: false });
    el.addEventListener('keydown', function (e) {
      var n = { PageUp: -(rows - 1), PageDown: rows - 1, ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (e.key === 'Home') { el.scrollTop = 0; following = atBottom(); e.preventDefault(); }
      else if (e.key === 'End') { follow(); e.preventDefault(); }
      else if (n) { by(n); e.preventDefault(); }
    });
    // A scrollbar drag: follow again once it reaches the bottom.
    el.addEventListener('scroll', function () { following = atBottom(); });

    function follow() { following = true; toBottom(); }
    // A note above the line being typed (which may hold the prompt): "# " + text.
    function note(text) {
      var line = '# ' + String(text).replace(/[\r\n]+/g, ' ');
      lines.splice(lines.length - 1, 0, line);
      el.insertBefore(row(line), el.lastChild);
      if (lines.length > MAX) { lines.shift(); el.removeChild(el.firstChild); }
      if (following) toBottom();
    }
    function clear() { lines = ['']; render(); }

    size();
    if (opt.fit && doc.defaultView) doc.defaultView.addEventListener('resize', function () { var b = atBottom(); size(); if (b) toBottom(); });
    render();

    return {
      write: write, clear: clear, follow: follow, note: note,
      text: function () { return lines.join('\n'); },
      rows: function () { return rows; },
      pageKeys: function (e) {                       // for the command input: PageUp/PageDown scroll
        if (e.key === 'PageUp' || e.key === 'PageDown') { by(e.key === 'PageUp' ? -(rows - 1) : rows - 1); e.preventDefault(); return true; }
        return false;
      }
    };
  }

  return { create: create, append: append, rowsFor: rowsFor, FONT: FONT };
});
