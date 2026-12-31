/* Pixelbrat website: theme and styles. No build step: loaded in each page's
 * <head>, right after bitwrench.js.
 *
 *  1. Theme. bitwrench derives the palettes from two seeds; dark is the default
 *     (pages carry class="bw_theme_alt" on <html>) and a saved light choice is
 *     restored before first paint. The camera's web app (js/app.js) uses the same
 *     seeds and the same localStorage key, so the choice carries over.
 *  2. Styles, as data: one bw.css() rules object, injected once.
 *  3. Shared behaviour: the theme button and the active tab.
 *
 * Layout follows the other deftio project sites (bitwrench, firebrat): a thin dark
 * top bar with tabs, a compact gradient hero, then content in cards.
 */
(function () {
  'use strict';

  bw.loadStyles({
    primary: '#0891b2',
    secondary: '#c026d3',
    alternate: { primary: '#22d3ee', secondary: '#e879f9', background: '#0b1020', surface: '#121a2e' }
  });
  try { if (localStorage.getItem('pb-theme') === 'light') bw.setThemeMode('primary'); } catch (e) { /* private mode */ }

  // GitHub's page column: 1012px (Primer container-lg), side padding 16 / 24 / 32px as the window grows.
  var MAX = '1012px', PAD = 'var(--ps-pad)';
  var column = { maxWidth: MAX, margin: '0 auto', padding: '0 ' + PAD, boxSizing: 'border-box' };
  var mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  var dark = {
    '--ps-bg': '#0b1020', '--ps-surface': '#121a2e', '--ps-surface-2': '#18223a', '--ps-head': '#152038',
    '--ps-text': '#e6edf7', '--ps-muted': '#93a0b8', '--ps-border': 'rgba(255,255,255,.08)',
    '--ps-accent': '#22d3ee', '--ps-accent-2': '#e879f9', '--ps-accent-soft': 'rgba(34,211,238,.12)', '--ps-code': '#0a0f1d'
  };
  var light = {
    '--ps-bg': '#f4f6fa', '--ps-surface': '#ffffff', '--ps-surface-2': '#eef2f7', '--ps-head': '#f0f7fa',
    '--ps-text': '#121826', '--ps-muted': '#5b6478', '--ps-border': 'rgba(15,23,42,.10)',
    '--ps-accent': '#0e7490', '--ps-accent-2': '#a21caf', '--ps-accent-soft': 'rgba(8,145,178,.10)', '--ps-code': '#f1f4f9'
  };

  var RULES = {
    ':root': Object.assign({ '--ps-pad': '32px' }, light),
    '@media (max-width: 1011px)': { ':root': { '--ps-pad': '24px' } },
    '@media (max-width: 543px)': { ':root': { '--ps-pad': '16px' } },
    'html.bw_theme_alt': dark,
    body: { margin: 0, background: 'var(--ps-bg)', color: 'var(--ps-text)',
      font: '15px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', WebkitFontSmoothing: 'antialiased' },
    '::selection': { background: 'var(--ps-accent)', color: '#000' },
    'h1, h2, h3': { lineHeight: 1.2, letterSpacing: '-.01em' },
    'main a, footer a': { color: 'var(--ps-accent)' },
    ':focus-visible': { outline: '2px solid var(--ps-accent)', outlineOffset: '2px' },
    '.ps_muted': { color: 'var(--ps-muted)' },
    '.ps_small': { fontSize: '13px' },
    // Read by screen readers and search engines, not shown (the demo's heading).
    '.ps_sr': { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' },

    // ---- top bar ----
    '.ps_topnav': { position: 'sticky', top: 0, zIndex: 20, background: '#0a0e1a', borderBottom: '1px solid rgba(255,255,255,.07)' },
    '.ps_topnav_in': { ...column, height: '52px', display: 'flex', alignItems: 'center', gap: '18px' },
    '.ps_topnav a.ps_logo': { display: 'inline-flex', alignItems: 'center', gap: '8px', color: '#f1f5fb', textDecoration: 'none',
      fontWeight: 700, fontSize: '17px', letterSpacing: '-.01em', marginRight: '6px' },
    '.pb_ver': { fontSize: '12px', fontWeight: 500, color: '#8b96ad', fontFamily: mono },
    '.ps_tabs': { display: 'flex', gap: '2px', alignItems: 'center', overflowX: 'auto', scrollbarWidth: 'none' },
    '.ps_topnav a.ps_tab': { color: '#aeb8cc', textDecoration: 'none', padding: '6px 11px', borderRadius: '6px', fontSize: '14px', fontWeight: 500, whiteSpace: 'nowrap' },
    '.ps_topnav a.ps_tab:hover': { color: '#fff', background: 'rgba(255,255,255,.06)' },
    '.ps_topnav a.ps_tab.ps_active': { color: '#04111a', background: 'linear-gradient(120deg,#22d3ee,#a78bfa)' },
    '.ps_topnav_right': { marginLeft: 'auto', display: 'flex', gap: '8px', alignItems: 'center' },
    '.ps_icon_btn': { width: '32px', height: '32px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      borderRadius: '6px', border: '1px solid rgba(255,255,255,.14)', background: 'transparent', color: '#d7deea', cursor: 'pointer', textDecoration: 'none' },
    '.ps_icon_btn:hover': { background: 'rgba(255,255,255,.07)', color: '#fff' },

    // ---- hero ----
    '.ps_hero': { position: 'relative', overflow: 'hidden', color: '#fff',
      background: 'linear-gradient(120deg, #07152b 0%, #0b3b5c 38%, #155e75 62%, #6b21a8 100%)' },
    '.ps_hero::before': { content: '""', position: 'absolute', inset: 0, pointerEvents: 'none', opacity: 0.18,
      backgroundImage: 'linear-gradient(rgba(255,255,255,.35) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.35) 1px, transparent 1px)',
      backgroundSize: '22px 22px', maskImage: 'linear-gradient(90deg, transparent 0%, #000 70%)', WebkitMaskImage: 'linear-gradient(90deg, transparent 0%, #000 70%)' },
    '.ps_hero::after': { content: '""', position: 'absolute', inset: 0, pointerEvents: 'none',
      background: 'radial-gradient(40% 80% at 92% 10%, rgba(232,121,249,.35), transparent 70%)' },
    '.ps_hero_in': { ...column, position: 'relative', zIndex: 1, padding: '30px ' + PAD + ' 28px', display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr) 420px', gap: '32px', alignItems: 'center' },
    '.ps_hero_brand': { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '10px' },
    '.ps_hero_brand b': { fontSize: '42px', fontWeight: 800, letterSpacing: '-.025em' },
    '.ps_hero_brand .pb_ver': { color: 'rgba(255,255,255,.6)', alignSelf: 'flex-end', marginBottom: '10px' },
    '.ps_hero h1': { fontSize: '25px', fontWeight: 700, margin: '0 0 8px' },
    '.ps_hero p': { margin: '0 0 12px', maxWidth: '640px', color: 'rgba(255,255,255,.86)' },
    '.ps_pills': { display: 'flex', flexWrap: 'wrap', gap: '4px 0', listStyle: 'none', padding: 0, margin: '0 0 16px', fontSize: '13px', color: 'rgba(255,255,255,.8)' },
    '.ps_pills li + li::before': { content: '"·"', margin: '0 10px', opacity: 0.6 },
    '.ps_actions': { display: 'flex', gap: '10px', flexWrap: 'wrap' },
    '.ps_btn': { display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '8px 18px', borderRadius: '6px', fontWeight: 600,
      fontSize: '14px', textDecoration: 'none', border: '1px solid transparent', cursor: 'pointer', fontFamily: 'inherit', lineHeight: 1.4 },
    'a.ps_btn_light, button.ps_btn_light': { background: '#fff', color: '#0b3b5c' },
    'a.ps_btn_light:hover': { background: '#ecfeff' },
    'a.ps_btn_ghost': { color: '#fff', borderColor: 'rgba(255,255,255,.45)' },
    'a.ps_btn_ghost:hover': { background: 'rgba(255,255,255,.1)' },
    '.ps_btn_dark': { background: 'var(--ps-surface-2)', color: 'var(--ps-text)', borderColor: 'var(--ps-border)' },
    'main a.ps_btn_dark': { color: 'var(--ps-text)' },
    '.ps_btn_dark:hover': { borderColor: 'var(--ps-accent)' },
    '.ps_btn_primary': { background: 'var(--ps-accent)', color: '#04111a' },
    '.ps_btn:disabled': { opacity: 0.5, cursor: 'not-allowed' },
    '.ps_shot': { margin: 0, padding: '8px', borderRadius: '12px', background: 'rgba(5,8,16,.55)', border: '1px solid rgba(255,255,255,.14)' },
    '.ps_shot img': { width: '100%', height: 'auto', display: 'block', borderRadius: '7px' },
    '.ps_shot figcaption': { fontSize: '12px', color: 'rgba(255,255,255,.7)', textAlign: 'center', marginTop: '6px' },

    // ---- strip ----
    '.ps_strip': { background: 'var(--ps-surface)', borderBottom: '1px solid var(--ps-border)' },
    '.ps_strip_in': { ...column, minHeight: '50px', display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', padding: '8px ' + PAD },
    '.ps_strip_label': { fontSize: '12px', fontWeight: 700, letterSpacing: '.12em', textTransform: 'uppercase', color: 'var(--ps-muted)' },
    '.ps_strip code': { fontFamily: mono, fontSize: '13px', padding: '4px 10px', borderRadius: '5px', background: 'var(--ps-code)', border: '1px solid var(--ps-border)' },
    '.ps_strip_right': { marginLeft: 'auto', display: 'flex', gap: '8px' },

    // ---- content ----
    '.ps_main': { ...column, padding: '20px ' + PAD + ' 8px' },
    '.ps_narrow > *': { maxWidth: '820px' },
    '.ps_card': { background: 'var(--ps-surface)', border: '1px solid var(--ps-border)', borderRadius: '10px', margin: '0 0 18px', overflow: 'hidden' },
    '.ps_card_head': { background: 'var(--ps-head)', borderBottom: '1px solid var(--ps-border)', borderLeft: '4px solid var(--ps-accent)', padding: '10px 18px',
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' },
    '.ps_card_head h2': { fontSize: '17px', fontWeight: 650, margin: 0 },
    '.ps_card_body': { padding: '16px 18px' },
    '.ps_card_body > p:first-child': { marginTop: 0 },
    '.ps_card_body > :last-child': { marginBottom: 0 },
    '.ps_grid3': { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px' },
    '.ps_grid2': { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '18px' },
    '.ps_feature': { padding: '12px 14px', borderRadius: '8px', background: 'var(--ps-surface-2)', border: '1px solid var(--ps-border)' },
    '.ps_feature h3': { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '15px', margin: '0 0 4px' },
    '.ps_feature p': { margin: 0, color: 'var(--ps-muted)', fontSize: '14px' },
    '.ps_feature svg': { color: 'var(--ps-accent)', flex: 'none' },
    '.ps_main table': { width: '100%', borderCollapse: 'collapse', fontSize: '14px' },
    '.ps_main th, .ps_main td': { textAlign: 'left', padding: '7px 10px', borderBottom: '1px solid var(--ps-border)', verticalAlign: 'top' },
    '.ps_main th': { fontSize: '12px', textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--ps-muted)', fontWeight: 600 },
    '.ps_main pre': { overflow: 'auto', padding: '10px 14px', borderRadius: '6px', background: 'var(--ps-code)', border: '1px solid var(--ps-border)', fontSize: '13px', lineHeight: 1.5 },
    '.ps_main code': { fontFamily: mono, fontSize: '.92em' },
    '.ps_main :not(pre) > code': { background: 'var(--ps-code)', padding: '1px 5px', borderRadius: '4px', border: '1px solid var(--ps-border)' },
    '.ps_steps': { margin: 0, paddingLeft: '20px' },
    '.ps_steps > li': { margin: '0 0 10px' },
    '.ps_steps > li::marker': { color: 'var(--ps-accent)', fontWeight: 700 },
    '.ps_faq': { borderBottom: '1px solid var(--ps-border)', padding: '9px 0' },
    '.ps_faq:last-child': { borderBottom: 0 },
    '.ps_faq summary': { cursor: 'pointer', fontWeight: 600 },
    '.ps_faq p': { color: 'var(--ps-muted)', margin: '6px 0 2px' },
    '.ps_note': { padding: '10px 14px', borderRadius: '6px', background: 'var(--ps-accent-soft)', border: '1px solid var(--ps-border)', margin: '0 0 14px' },
    '.ps_tag': { display: 'inline-block', fontFamily: mono, fontSize: '12px', padding: '1px 7px', borderRadius: '4px', background: 'var(--ps-accent-soft)', color: 'var(--ps-accent)' },
    '.ps_method': { display: 'inline-block', minWidth: '52px', fontFamily: mono, fontSize: '12px', fontWeight: 700 },
    '.ps_m_GET': { color: '#22c55e' }, '.ps_m_POST': { color: '#f59e0b' }, '.ps_m_DELETE': { color: '#f87171' }, '.ps_m_WS': { color: '#a78bfa' },
    '.ps_diagram': { width: '100%', height: 'auto', display: 'block' },

    // ---- page heads ----
    '.ps_pagehead': { background: 'var(--ps-surface)', borderBottom: '1px solid var(--ps-border)' },
    '.ps_pagehead_in': { ...column, padding: '18px ' + PAD + ' 16px' },
    '.ps_pagehead h1': { fontSize: '24px', margin: '0 0 4px', fontWeight: 750 },
    '.ps_pagehead p': { margin: 0, color: 'var(--ps-muted)', maxWidth: '760px' },

    // ---- setup page ----
    '.ps_field': { display: 'block', margin: '10px 0' },
    '.ps_field span': { display: 'block', fontSize: '13px', color: 'var(--ps-muted)', marginBottom: '4px' },
    '.ps_input': { width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--ps-border)', background: 'var(--ps-bg)', color: 'var(--ps-text)', font: 'inherit' },
    '.ps_nets': { display: 'flex', flexDirection: 'column', gap: '4px', margin: '6px 0', maxHeight: '240px', overflow: 'auto' },
    '.ps_nets button': { display: 'flex', justifyContent: 'space-between', textAlign: 'left' },
    '.ps_status': { fontFamily: mono, fontSize: '13px', whiteSpace: 'pre-wrap', color: 'var(--ps-muted)' },
    // js/term.js sets the rest: whole rows of a monospace font, terminal scrolling
    '.ps_console': { background: '#05070d', color: '#d6f5ff', padding: '0 10px', borderRadius: '8px', margin: '0 0 8px', outline: 'none' },
    '.ps_console:focus-visible': { boxShadow: '0 0 0 2px #22d3ee' },
    '.ps_404': { padding: '48px ' + PAD },

    // ---- docs page (README rendered by quikdown) ----
    '.ps_docs': { display: 'grid', gridTemplateColumns: '210px minmax(0, 1fr)', gap: '28px', alignItems: 'start' },
    '.ps_toc': { position: 'sticky', top: '68px', fontSize: '13px', maxHeight: 'calc(100vh - 90px)', overflow: 'auto' },
    '.ps_toc > div': { display: 'flex', flexDirection: 'column', gap: '2px' },
    '.ps_toc_title': { fontSize: '11px', fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--ps-muted)', margin: '2px 0 6px' },
    '.ps_toc a': { color: 'var(--ps-muted)', textDecoration: 'none', padding: '3px 8px', borderLeft: '2px solid var(--ps-border)' },
    '.ps_toc a:hover': { color: 'var(--ps-text)', borderLeftColor: 'var(--ps-accent)' },
    '.ps_doc': { minWidth: 0, maxWidth: '860px', overflowWrap: 'anywhere' },
    '.ps_doc h1': { fontSize: '28px' },
    '.ps_doc h2': { fontSize: '21px', margin: '30px 0 10px', paddingBottom: '6px', borderBottom: '1px solid var(--ps-border)', scrollMarginTop: '64px' },
    '.ps_doc h3': { fontSize: '17px', margin: '22px 0 8px', scrollMarginTop: '64px' },
    '.ps_doc img': { maxWidth: '100%', height: 'auto', borderRadius: '8px' },
    '.ps_doc table': { display: 'block', overflowX: 'auto' },
    '.ps_doc pre': { whiteSpace: 'pre' },
    '.ps_doc blockquote': { margin: '10px 0', padding: '6px 14px', borderLeft: '3px solid var(--ps-accent)', color: 'var(--ps-muted)' },

    // ---- footer ----
    '.ps_footer': { borderTop: '1px solid var(--ps-border)', marginTop: '18px' },
    '.ps_footer_in': { ...column, padding: '16px ' + PAD + ' 22px', display: 'flex', gap: '10px 22px', flexWrap: 'wrap', alignItems: 'center', fontSize: '13px', color: 'var(--ps-muted)' },
    '.ps_footer_in img': { verticalAlign: 'middle' },
    '.ps_footer a': { color: 'var(--ps-muted)', textDecoration: 'none' },
    '.ps_footer a:hover': { color: 'var(--ps-text)' },
    '.ps_footer_links': { marginLeft: 'auto', display: 'flex', gap: '16px', flexWrap: 'wrap' },

    // Headings inside cards, wide figures and tables that scroll sideways on phones (api.html)
    '.ps_card_body h3': { fontSize: '16px', margin: '18px 0 8px' },
    '.ps_scroll': { overflowX: 'auto' },
    '.ps_scroll > .ps_diagram': { minWidth: '640px' },
    '.ps_scroll > table.ps_wide': { minWidth: '760px' },
    '.ps_grid2 > *': { minWidth: 0 },
    '@media (max-width: 920px)': {
      '.ps_hero_in': { gridTemplateColumns: '1fr', gap: '18px' },
      '.ps_grid3': { gridTemplateColumns: '1fr 1fr' },
      '.ps_grid2': { gridTemplateColumns: '1fr' },
      '.ps_docs': { gridTemplateColumns: 'minmax(0, 1fr)' },
      '.ps_toc': { position: 'static', maxHeight: 'none' }
    },
    '@media (max-width: 760px)': {
      '.ps_topnav_in': { gap: '4px 8px', padding: '6px ' + PAD + ' 4px', height: 'auto', flexWrap: 'wrap' },
      '.ps_tabs': { order: 3, width: '100%', justifyContent: 'space-between' },
      '.ps_topnav a.ps_tab': { padding: '6px 6px', fontSize: '13px' },
      '.ps_doc h2, .ps_doc h3': { scrollMarginTop: '92px' }
    },
    '[hidden]': { display: 'none !important' },   // over display rules on buttons and fields
    // Connection: the indicator in the top bar (every page) and the bar on the Connect page
    '.ps_dot': { display: 'inline-block', width: '9px', height: '9px', borderRadius: '50%', flex: 'none', background: '#64748b' },
    '.ps_dot_on': { background: '#4ade80', boxShadow: '0 0 0 3px rgba(74,222,128,.22)' },
    '.ps_dot_sim': { background: '#fbbf24' },
    '.ps_topnav a.ps_conn': { display: 'inline-flex', alignItems: 'center', gap: '7px', padding: '5px 10px', borderRadius: '999px', fontSize: '12.5px',
      color: '#c9d2e3', textDecoration: 'none', border: '1px solid rgba(255,255,255,.14)', whiteSpace: 'nowrap' },
    '.ps_topnav a.ps_conn:hover': { background: 'rgba(255,255,255,.08)' },
    '.ps_topnav a.ps_conn.ps_conn_on': { color: '#bbf7d0', borderColor: 'rgba(74,222,128,.45)' },
    '.ps_connbar': { background: 'var(--ps-surface)', border: '1px solid var(--ps-border)', borderRadius: '10px', padding: '14px 18px', margin: '0 0 18px' },
    '.ps_connbar_top': { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' },
    '.ps_connbar_top .ps_dot': { width: '12px', height: '12px' },
    '.ps_connbar_text': { flex: '1 1 260px', minWidth: 0 },
    '.ps_connbar h2': { fontSize: '18px', margin: 0 },
    '.ps_facts': { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px 18px', marginTop: '12px', fontSize: '14px' },
    // On a phone, short facts two to a row, so the connection bar stays short.
    '@media (max-width: 560px)': { '.ps_facts': { gridTemplateColumns: '1fr 1fr', gap: '6px 8px' }, '.ps_fact_wide': { gridColumn: '1 / -1' } },
    '.ps_facts:empty': { display: 'none' },
    '.ps_fact': { display: 'flex', flexDirection: 'column', gap: '2px', padding: '8px 10px', borderRadius: '6px', background: 'var(--ps-surface-2)', overflowWrap: 'anywhere' },
    '.ps_fact_k': { fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--ps-muted)', fontWeight: 600 },
    '.ps_connbar .ps_status:not(:empty)': { marginTop: '10px' },
    '.ps_progress': { height: '6px', borderRadius: '3px', background: 'var(--ps-surface-2)', overflow: 'hidden', margin: '12px 0 6px' },
    '.ps_progress_bar': { height: '100%', background: 'linear-gradient(90deg, var(--ps-accent), #a78bfa)', transition: 'width .15s' },
    '.ps_bleopt': { marginTop: '10px', fontSize: '13.5px', color: 'var(--ps-muted)' },
    '.ps_check': { cursor: 'pointer' },
    '.ps_check input': { marginRight: '6px', verticalAlign: '-2px' },
    '.ps_photo': { display: 'block', width: '100%', height: 'auto', marginTop: '10px', borderRadius: '8px', border: '1px solid var(--ps-border)' },
    // Several cameras on the Connect page: a card per camera, side by side
    '.ps_cam_bar': { alignItems: 'center' },
    '.ps_cam_at': { display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '14px', color: 'var(--ps-muted)' },
    '.ps_cam_sel': { width: 'auto', padding: '7px 8px' },
    '.ps_camgrid': { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 270px), 1fr))', gap: '14px', marginTop: '14px' },
    '.ps_camgrid:empty': { display: 'none' },
    '.ps_cam': { minWidth: 0, display: 'flex', flexDirection: 'column', padding: '12px 14px', borderRadius: '8px', background: 'var(--ps-surface-2)', border: '1px solid var(--ps-border)' },
    '.ps_cam_head': { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' },
    '.ps_cam_head .ps_dot': { width: '11px', height: '11px' },
    '.ps_cam_title': { minWidth: 0, overflowWrap: 'anywhere' },
    '.ps_cam .ps_cam_head h3': { fontSize: '15px', margin: 0 },
    '.ps_cam_facts': { display: 'grid', alignContent: 'start', flex: '1 0 auto', gap: '3px', margin: '0 0 10px', overflowWrap: 'anywhere' },   // photos line up across a row
    '.ps_cam_facts .ps_fact_k': { marginRight: '4px' },
    '.ps_cam .ps_actions': { gap: '8px' },
    '.ps_cam .ps_btn': { padding: '6px 12px', fontSize: '13.5px' },
    '.ps_cam .ps_progress': { margin: '10px 0 4px' },
    '.ps_cam_dl': { marginTop: '8px', alignSelf: 'flex-start' },
    '@media (max-width: 600px)': {
      '.ps_topnav .pb_ver': { display: 'none' },
      '.ps_topnav a.ps_conn': { padding: '5px 8px' },
      '.ps_grid3': { gridTemplateColumns: '1fr' },
      '.ps_hero_brand b': { fontSize: '34px' },
      '.ps_strip_right': { marginLeft: 0 }
    },
    // Seven tabs on a phone: tighter, so the last is not cut off
    '@media (max-width: 420px)': { '.ps_topnav a.ps_tab': { padding: '6px 4px', fontSize: '12.5px' } },
    '@media (prefers-reduced-motion: reduce)': { '*': { transition: 'none !important', animation: 'none !important' } }
  };

  // At-rules last, so media queries win over the base rules they adjust.
  var ordered = {};
  Object.keys(RULES).filter(function (k) { return k[0] !== '@'; })
    .concat(Object.keys(RULES).filter(function (k) { return k[0] === '@'; }))
    .forEach(function (k) { ordered[k] = RULES[k]; });
  bw.injectCSS(bw.css(ordered, { minify: true }), { id: 'ps_site_css' });

  // The top bar's connection indicator. Only the Connect page talks to a real camera, and only
  // while it is open (a Bluetooth link ends with the page); the demo runs a simulated one.
  window.psConn = function (state, text) {
    var a = bw.el('ps-conn');
    if (!a) return;
    bw.toggleClass(a, 'ps_conn_on', state === 'on');
    bw.patch(a, { title: state === 'on' ? text + '. Leaving the Connect page ends the Bluetooth link.'
      : state === 'sim' ? 'The demo runs a simulated camera in this page. Connect a real one on the Connect page.'
        : 'No camera connected to this page. Connect one over Bluetooth or WiFi.' });
    bw.patch(a.firstElementChild, { class: 'ps_dot ' + (state === 'on' ? 'ps_dot_on' : state === 'sim' ? 'ps_dot_sim' : 'ps_dot_off') });
    bw.patch(a.lastElementChild, text);
  };

  // The theme button. The pages carry it as markup (so the bar draws before scripts run); this
  // swaps in the same button as a TACO with its handler, the bitwrench way to wire an event.
  function themeButton() {
    return { t: 'button', a: { type: 'button', class: 'ps_icon_btn ps_theme', title: 'Light or dark', 'aria-label': 'Switch light or dark theme',
      onclick: function () {
        var dark = !bw.hasClass(document.documentElement, 'bw_theme_alt');
        bw.setThemeMode(dark ? 'alternate' : 'primary');
        try { localStorage.setItem('pb-theme', dark ? 'dark' : 'light'); } catch (e) { /* ignore */ }
      } }, c: { t: 'svg', a: { viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': 'true' }, c: [
        { t: 'circle', a: { cx: 12, cy: 12, r: 9, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 } },
        { t: 'path', a: { d: 'M12 3a9 9 0 0 1 0 18z', fill: 'currentColor' } }] } };
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (/demo\.html$/.test(location.pathname)) window.psConn('sim', 'Simulated camera');
    else window.psConn('off', 'Not connected');
    if (bw.el('.ps_theme')) bw.replace('.ps_theme', themeButton());
  });
})();
