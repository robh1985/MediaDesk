// The reader's scrolling layout: instead of a flipbook, the whole book in one long column you
// scroll through (chapters one after another for EPUB and other text books; pages one under
// another for PDFs and comics, drawn as they come into view). Text size, typeface, spacing and
// page colour are the same settings as the flipbook's. Where you're up to is saved the same way
// (chapter and how far into it), so you can switch between the two and keep your place.

import { h, clear } from '../../ui.js';

const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const I = {
  library: svg('<path d="M4 4h4v16H4zM10 4h4v16h-4zM16.5 4.5l3.8 1-3.9 15-3.8-1z"/>'),
  toc: svg('<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>'),
  text: svg('<path d="M4 19 9 5l5 14M6 14h6M15 19l3.5-9 3.5 9M16.2 16h4.6"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>'),
  full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  download: svg('<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
};

export function buildScroll(app) {
  const book = app.book;
  const src = app.src;
  const p = app.prefs;
  app.win.setTitle(`${book.title}${book.author ? ` — ${book.author}` : ''}`);
  const where = h('span', { class: 'ebk-where' });
  const top = h('div', { class: 'ebk-top' },
    h('button', { class: 'ebk-tbtn', title: 'Library', 'aria-label': 'Back to the library', html: I.library, onclick: () => app.showLibrary() }),
    h('div', { class: 'ebk-top-title' }, h('b', {}, book.title), book.author ? h('span', {}, book.author) : null), where);
  const col = h('div', { class: 'ebk-scrollcol' });
  const scroller = h('div', { class: 'ebk-scroll', tabindex: '-1' }, col);
  const slider = h('input', { type: 'range', class: 'ebk-slider', min: 0, max: 1000, value: 0, 'aria-label': 'Where in the book' });
  const tool = (icon, label, fn) => h('button', { class: 'ebk-tbtn', title: label, 'aria-label': label, html: icon, onclick: fn });
  const inLib = app.lib?.books?.find((x) => x.id === src.key);
  const toc = h('div', { class: 'ebk-side', hidden: true });
  const tools = h('div', { class: 'ebk-tools' },
    book.toc?.length || book.tocEntries?.length ? tool(I.toc, 'Contents', () => { toc.hidden = !toc.hidden; app.reader.classList.toggle('side-open', !toc.hidden); }) : null,
    tool(book.reflows ? I.text : I.settings, 'Text and page', (e) => app.textSettings(e.currentTarget)),
    tool(I.full, 'Full screen', () => app.fullscreen()),
    inLib ? h('button', { class: `ebk-tbtn ebk-minebtn ${inLib.mine ? 'on' : ''}`, title: 'Mine', 'aria-label': 'Add to Mine', onclick: () => app.toggleMine(inLib) }, '♥') : null,
    src.download ? h('a', { class: 'ebk-tbtn', title: 'Download', 'aria-label': 'Download', href: src.download, download: src.name || '', html: I.download }) : null);
  const bottom = h('div', { class: 'ebk-bottom' }, h('div', { class: 'ebk-slider-wrap' }, slider), tools);
  clear(app.reader, top, app.offerToKeep(), h('div', { class: 'ebk-mid' }, toc, h('div', { class: 'ebk-stagewrap' }, scroller)), bottom);
  app.reader.className = `ebk-reader ebk-scrollmode backdrop-${p.backdrop} paper-${p.paper}${app.reading ? ' reading' : ''}`;

  const sections = [];
  let observer = null;
  let resizer = null;
  // Each page keeps its own shape; "Whole page" also keeps it no taller than the screen.
  const sizePage = (s) => {
    const a = Number(s.dataset.aspect) || 0.7;
    s.style.aspectRatio = String(a);
    s.style.maxWidth = p.fit === 'width' ? '' : `calc(var(--sh, 80vh) * ${a})`;
  };
  const style = () => {
    col.className = `ebk-scrollcol ebk-flow ebk-flow-s ebk-font-${p.font || 'serif'}`;
    Object.assign(col.style, { fontSize: `${p.size || 17}px`, lineHeight: String(p.leading || 1.55), textAlign: p.justify === false ? 'left' : 'justify' });
  };
  if (book.reflows) {
    style();
    if (book.coverUrl) col.append(h('div', { class: 'ebk-scroll-cover' }, h('img', { src: book.coverUrl, alt: '' })));
    book.chapters.forEach((c, i) => { const s = h('section', { class: 'ebk-scroll-ch', dataset: { ch: String(i) } }, c.node.cloneNode(true)); sections.push(s); col.append(s); });
  } else {
    col.className = 'ebk-scrollcol pages';
    const count = book.count || 0;
    observer = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting || en.target.dataset.done) continue;
        en.target.dataset.done = '1';
        const i = Number(en.target.dataset.page);
        const w = en.target.clientWidth;
        const el = book.renderPage(i, { width: w, height: w / (book.aspect || 0.7), natural: true, onAspect: (a) => { if (a > 0) { en.target.dataset.aspect = String(a); sizePage(en.target); } } });
        if (el) en.target.append(el);
      }
    }, { root: scroller, rootMargin: '600px 0px' });
    resizer = new ResizeObserver(() => col.style.setProperty('--sh', `${Math.max(200, scroller.clientHeight - 24)}px`));
    resizer.observe(scroller);
    for (let i = 0; i < count; i++) {
      const s = h('div', { class: 'ebk-scroll-page', dataset: { page: String(i), aspect: String(book.aspects?.get(i) || book.aspect || 0.7) } });
      sizePage(s);
      sections.push(s);
      col.append(s);
      observer.observe(s);
    }
  }
  // The contents: press a chapter to go there.
  const entries = book.reflows ? (book.tocEntries || []) : (book.toc || []);
  const closeToc = () => { toc.hidden = true; app.reader.classList.remove('side-open'); };
  clear(toc, h('div', { class: 'ebk-side-head' }, h('b', {}, 'Contents'), h('button', { class: 'ebk-tbtn', 'aria-label': 'Close', html: I.close, onclick: closeToc })),
    h('div', { class: 'ebk-side-body' }, entries.length ? entries.map((t) => h('button', { class: 'ebk-tocitem', style: { paddingLeft: `${12 + (t.level || 0) * 16}px` }, onclick: () => { goHref(t.href, t.page); if (innerWidth < 760) closeToc(); } }, h('span', {}, t.label || 'Chapter')))
      : h('p', { class: 'muted small ebk-side-empty' }, 'This book has no contents list.')));

  // Where you are: chapter (or page) and how far into it.
  const position = () => {
    const y = scroller.scrollTop + 8;
    let i = sections.findIndex((s) => s.offsetTop + s.offsetHeight > y);
    if (i < 0) i = sections.length - 1;
    const s = sections[i];
    const frac = s ? Math.max(0, Math.min(1, (y - s.offsetTop) / Math.max(1, s.offsetHeight))) : 0;
    const total = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
    return { i, frac, progress: Math.min(1, scroller.scrollTop / total) };
  };
  const goTo = (i, frac = 0) => { const s = sections[i]; if (s) scroller.scrollTop = s.offsetTop + frac * s.offsetHeight - 4; };
  const goHref = (href, page) => {
    if (!book.reflows) { if (page != null) goTo(page); return; }
    if (!href) return;
    const target = col.querySelector(`[data-anchor="${CSS.escape(href)}"]`);
    if (target) { scroller.scrollTop = target.getBoundingClientRect().top - col.getBoundingClientRect().top - 8; return; }
    const ci = book.chapters.findIndex((c) => c.href === href.split('#')[0]);
    if (ci >= 0) goTo(ci);
  };
  // Reading mode: a tap shows or hides the controls.
  scroller.addEventListener('click', (e) => { if (app.reading && !e.target.closest('a')) app.reader.classList.toggle('controls'); });
  col.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();
    if (a.dataset.href !== undefined) goHref(a.dataset.href);
    else if (/^https?:/.test(a.href)) window.open(a.href, '_blank', 'noopener');
  });
  let saveT = null;
  const save = () => {
    const pos = position();
    const anchor = book.reflows ? `${pos.i}:${pos.frac.toFixed(4)}` : undefined;
    const page = book.reflows ? (book.chapterStart?.[pos.i] ?? 0) : pos.i;
    const body = { key: src.key, page, pages: book.count || sections.length, progress: pos.progress, title: book.title, author: book.author, format: book.format, ...(anchor ? { anchor } : {}), finished: pos.progress >= 0.995, bookmarks: app.state.bookmarks };
    Object.assign(app.state, body);
    fetch(`/portal/ebooks/${src.base || ''}state`, { method: 'POST', credentials: 'same-origin', headers: { 'X-MediaDesk': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
  };
  scroller.addEventListener('scroll', () => {
    const pos = position();
    slider.value = String(Math.round(pos.progress * 1000));
    where.textContent = `${Math.round(pos.progress * 100)}%`;
    app.lastActive = Date.now();
    clearTimeout(saveT);
    saveT = setTimeout(save, 700);
  }, { passive: true });
  slider.addEventListener('input', () => { scroller.scrollTop = (Number(slider.value) / 1000) * (scroller.scrollHeight - scroller.clientHeight); });
  // Start where the book was left (in either layout).
  requestAnimationFrame(() => {
    const st = app.state || {};
    const a = String(st.anchor || '').split(':').map(Number);
    if (book.reflows && Number.isFinite(a[0]) && sections[a[0]]) goTo(a[0], a[1] || 0);
    else if (!book.reflows && st.page) goTo(Math.min(st.page, sections.length - 1));
    else if (st.progress) scroller.scrollTop = st.progress * (scroller.scrollHeight - scroller.clientHeight);
    where.textContent = `${Math.round(position().progress * 100)}%`;
    scroller.focus({ preventScroll: true });
  });
  // Text settings change: same place, new look.
  app.restyleScroll = () => { const pos = position(); if (book.reflows) style(); else sections.forEach(sizePage); goTo(pos.i, pos.frac); };
  app.scrollCleanup = () => { clearTimeout(saveT); save(); observer?.disconnect(); resizer?.disconnect(); app.restyleScroll = null; app.scrollCleanup = null; };
}
