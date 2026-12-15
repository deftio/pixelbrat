/* Pixelbrat docs page: renders the project README with quikdown.js.
 * The README stays the single source of truth: this page fetches the current one
 * from the main branch (or ../README.md when served from a checkout), fixes
 * repo-relative links and builds the contents list from the heading ids quikdown
 * adds, which match GitHub's, so README anchors work here too. */
document.addEventListener('DOMContentLoaded', function () {
  'use strict';
  var RAW = 'https://raw.githubusercontent.com/deftio/pixelbrat/main/README.md';
  var BLOB = 'https://github.com/deftio/pixelbrat/blob/main/';
  var doc = bw.el('doc');
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

  function get(url) { return fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); }); }

  (local ? get('../README.md').catch(function () { return get(RAW); }) : get(RAW)).then(function (md) {
    // The page has its own header and logo: drop the README's leading HTML block.
    var blocks = md.split(/\n\s*\n/);
    while (blocks.length && /^\s*</.test(blocks[0])) blocks.shift();
    md = blocks.join('\n\n');
    // quikdown escapes the Markdown's own HTML; bw.raw() marks its output as trusted markup.
    bw.mount(doc, bw.raw(quikdown(md, { inline_styles: false, heading_ids: true })));

    bw.$('#doc img[src]', function (img) {
      var s = img.getAttribute('src');
      bw.patch(img, { src: /^docs\//.test(s) ? s.slice(5) : s, loading: 'lazy' });
    });
    bw.$('#doc a[href]', function (a) {
      var h = a.getAttribute('href');
      if (/^(https?:|mailto:|#)/.test(h)) return;
      bw.patch(a, { href: /^docs\//.test(h) ? h.slice(5) : BLOB + h.replace(/^\.\//, '') });   // this site's pages, or the repo
    });

    if (bw.el('#doc h1')) bw.remove('#doc h1');   // the page head already says it
    bw.mount('#toc', bw.$('#doc h2[id]').map(function (h) {
      return { t: 'a', a: { href: '#' + h.id }, c: h.textContent };
    }));
    var at = location.hash && bw.el(location.hash.slice(1));
    if (at) at.scrollIntoView();
  }).catch(function (e) {
    bw.mount('#doc', { t: 'p', c: ['Could not load the README (' + e.message + '). Read it ',
      { t: 'a', a: { href: 'https://github.com/deftio/pixelbrat#readme' }, c: 'on GitHub' }, '.'] });
  });
});
