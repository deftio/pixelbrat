/* Pixelbrat docs page: renders the project README with quikdown.js.
 * The README stays the single source of truth: this page fetches the current one
 * from the main branch (or ../README.md when served from a checkout), fixes
 * repo-relative links and builds the contents list from the heading ids quikdown
 * adds, which match GitHub's, so README anchors work here too. */
document.addEventListener('DOMContentLoaded', function () {
  'use strict';
  var RAW = 'https://raw.githubusercontent.com/deftio/pixelbrat/main/README.md';
  var BLOB = 'https://github.com/deftio/pixelbrat/blob/main/';
  var doc = document.getElementById('doc');
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

  function get(url) { return fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); }); }

  (local ? get('../README.md').catch(function () { return get(RAW); }) : get(RAW)).then(function (md) {
    // The page has its own header and logo: drop the README's leading HTML block.
    var blocks = md.split(/\n\s*\n/);
    while (blocks.length && /^\s*</.test(blocks[0])) blocks.shift();
    md = blocks.join('\n\n');
    doc.innerHTML = quikdown(md, { inline_styles: false, heading_ids: true });

    doc.querySelectorAll('img[src]').forEach(function (img) {
      var s = img.getAttribute('src');
      if (/^docs\//.test(s)) img.setAttribute('src', s.slice(5));
      img.setAttribute('loading', 'lazy');
    });
    doc.querySelectorAll('a[href]').forEach(function (a) {
      var h = a.getAttribute('href');
      if (/^(https?:|mailto:|#)/.test(h)) return;
      if (/^docs\//.test(h)) { a.setAttribute('href', h.slice(5)); return; }   // pages of this site
      a.setAttribute('href', BLOB + h.replace(/^\.\//, ''));
    });

    var h1 = doc.querySelector('h1');
    if (h1) h1.remove();   // the page head already says it
    bw.mount('#toc', Array.prototype.map.call(doc.querySelectorAll('h2[id]'), function (h) {
      return { t: 'a', a: { href: '#' + h.id }, c: h.textContent };
    }));
    if (location.hash) { var el = document.getElementById(location.hash.slice(1)); if (el) el.scrollIntoView(); }
  }).catch(function (e) {
    doc.textContent = '';
    bw.mount('#doc', { t: 'p', c: ['Could not load the README (' + e.message + '). Read it ',
      { t: 'a', a: { href: 'https://github.com/deftio/pixelbrat#readme' }, c: 'on GitHub' }, '.'] });
  });
});
