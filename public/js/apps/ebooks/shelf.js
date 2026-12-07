// The Books app's library: a menu down the side (Home, Library, Series, Collections, Authors,
// Narrators, Stats) and the page for each. Home has shelves (Continue listening and reading,
// Continue series, Recently added, Discover, Read again); Library is every book on wooden shelves,
// in a grid or a list, with filters, sorting and Select for changing many books at once.

import { h, clear, toast, toastError, confirmDialog } from '../../ui.js';
import { openApp } from '../../wm.js';
import { filesEnabled } from '../../fileapi.js';
import { madeCover } from './sources.js';
import { kindleDialog } from './kindle.js';
import { api, post, KIND, progressOf, fmtTime, seriesLabel, plural, coverUrl, loadLibrary, setMine } from './library.js';
import { bookPage } from './bookpage.js';
import { statsPage } from './stats.js';
import { batchEditDialog, quickMatchDialog, collectionPicker, textDialog } from './edit.js';

const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const NAV_ICONS = {
  home: svg('<path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/>'),
  library: svg('<path d="M4 4h4v16H4zM10 4h4v16h-4zM16.5 4.5l3.8 1-3.9 15-3.8-1z"/>'),
  series: svg('<rect x="3" y="6" width="6" height="14" rx="1"/><rect x="9" y="4" width="6" height="16" rx="1"/><rect x="15" y="7" width="6" height="13" rx="1"/>'),
  collections: svg('<path d="M4 7h16v13H4z"/><path d="M7 4h10M9 11h6"/>'),
  authors: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>'),
  narrators: svg('<path d="M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
  stats: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  play: svg('<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>'),
  read: svg('<path d="M12 5c-2.5-1.5-6-2-9-1v15c3-1 6.5-.5 9 1 2.5-1.5 6-2 9-1V4c-3-1-6.5-.5-9 1zM12 5v15"/>'),
  headphones: svg('<path d="M3 14v-2a9 9 0 0 1 18 0v2"/><path d="M3 14h4v7H4a1 1 0 0 1-1-1zM21 14h-4v7h3a1 1 0 0 0 1-1z"/>'),
  check: svg('<path d="m5 12 5 5 9-10"/>'),
};
const FORMAT_LABEL = { epub: 'EPUB', pdf: 'PDF', cbz: 'Comic', cbr: 'Comic', cb7: 'Comic', cbt: 'Comic', mobi: 'Kindle', azw3: 'Kindle', fb2: 'FB2', txt: 'Text', rtf: 'RTF', docx: 'Word', odt: 'ODT', lit: 'LIT', audio: 'Audio' };
const VIEW_KEY = 'mediadesk.books.view';
const loadView = () => { try { return { layout: 'shelf', sort: 'title', filter: 'all', ...JSON.parse(localStorage.getItem(VIEW_KEY) || '{}') }; } catch { return { layout: 'shelf', sort: 'title', filter: 'all' }; } };
const saveView = (v) => { try { localStorage.setItem(VIEW_KEY, JSON.stringify({ layout: v.layout, sort: v.sort, filter: v.filter })); } catch { /* fine */ } };
const norm = (s) => String(s || '').toLowerCase();
const sortName = (n) => { const p = String(n).trim().split(/\s+/); return p.length > 1 ? `${p[p.length - 1]} ${p.slice(0, -1).join(' ')}` : n; };
const seqNum = (s) => (s === '' || s == null ? 1e9 : Number(s));
const ago = (t) => { const d = (Date.now() - t) / 1000; if (d < 3600) return `${Math.max(1, Math.round(d / 60))} min ago`; if (d < 86400) return `${Math.round(d / 3600)} h ago`; if (d < 86400 * 14) return `${Math.round(d / 86400)} days ago`; return new Date(t).toLocaleDateString(); };
// The same "random" picks all day, so Discover doesn't jump about.
function dailyShuffle(list) {
  const seed = Number(new Date().toISOString().slice(0, 10).replace(/-/g, ''));
  const key = (s) => { let x = seed; for (const ch of s) x = (x * 31 + ch.charCodeAt(0)) >>> 0; return x; };
  return [...list].sort((a, b) => key(a.id) - key(b.id));
}

// The whole library, drawn into the Books window. `app` is the window (EbookReader).
export class Shelf {
  constructor(app) {
    this.app = app;
    this.v = loadView();
    this.route = { name: 'home' };
    this.history = [];
    this.selected = new Set();
    this.selecting = false;
  }
  get lib() { return this.app.lib; }
  get reading() { return this.lib?.reading || {}; }
  get books() { return this.lib?.books || []; }
  byId(id) { return this.books.find((b) => b.id === id || b.audio?.id === id); }

  go(route, { push = true } = {}) {
    if (push && this.route && JSON.stringify(this.route) !== JSON.stringify(route)) this.history.push(this.route);
    if (this.history.length > 50) this.history.shift();
    this.route = route;
    if (route.name !== 'library') this.setSelecting(false, false);
    this.draw();
  }
  back() { const r = this.history.pop(); this.go(r || { name: 'home' }, { push: false }); }

  // The frame: menu down the side, a top bar with search and tools, and the page.
  async show(reload = false) {
    const app = this.app;
    if (!this.frame) {
      this.searchEl = h('input', { class: 'input bk-search', type: 'search', placeholder: 'Search books, authors, series…', 'aria-label': 'Search the library' });
      this.searchEl.addEventListener('input', () => { clearTimeout(this.searchT); this.searchT = setTimeout(() => { const q = this.searchEl.value.trim(); if (q) this.go({ name: 'search', q }, { push: this.route.name !== 'search' }); else if (this.route.name === 'search') this.back(); }, 180); });
      this.nav = h('nav', { class: 'bk-nav', 'aria-label': 'Library' });
      this.head = h('div', { class: 'bk-head' });
      this.body = h('div', { class: 'bk-body' });
      this.selBar = h('div', { class: 'bk-selbar', hidden: true });
      this.frame = h('div', { class: 'bk-lib ebk-lib' }, this.nav, h('div', { class: 'bk-main' }, this.head, this.body, this.selBar));
      this.dropTarget(this.frame);
    }
    clear(app.main, this.frame);
    app.win.setTitle('Books');
    if (!this.lib || reload) {
      clear(this.body, h('div', { class: 'ebk-loading-inline' }, h('div', { class: 'spinner' }), 'Opening the library…'));
      try { app.lib = await loadLibrary(api, reload === 'refresh'); } catch (err) { clear(this.body, app.empty('😕', `The library couldn’t be opened: ${err.message}`)); return; }
    }
    this.drawHead();
    this.draw();
    // Audiobooks are read in the background the first time: look again until that's done.
    clearTimeout(this.scanT);
    if (this.lib.scanning) this.scanT = setTimeout(() => { if (app.main.contains(this.frame)) this.show(true); }, 2500);
  }
  async reload(force = false) { this.app.lib = await loadLibrary(api, force).catch(() => this.app.lib); if (this.app.main.contains(this.frame)) { this.drawHead(); this.draw(); } }

  drawHead() {
    const app = this.app;
    const lib = this.lib;
    this.drawNav();
    clear(this.head,
      h('button', { class: 'btn btn-icon bk-backbtn', title: 'Back', 'aria-label': 'Back', hidden: !this.history.length, onclick: () => this.back(), html: svg('<path d="m15 18-6-6 6-6"/>') }),
      this.searchEl,
      h('div', { class: 'bk-tools' },
        h('button', { class: 'btn', onclick: (e) => app.openMenu(e.currentTarget) }, 'Open / add'),
        lib?.configured ? h('button', { class: 'btn', onclick: (e) => app.kindleMenu(e.currentTarget) }, '📲 Kindle') : null,
        h('button', { class: 'btn btn-icon', title: 'Look for new books', 'aria-label': 'Look for new books', html: svg('<path d="M20 11a8 8 0 0 0-14.9-3.9L4 9M4 4v5h5M4 13a8 8 0 0 0 14.9 3.9L20 15M20 20v-5h-5"/>'), onclick: () => this.show('refresh') }),
        h('button', { class: 'btn btn-icon', title: 'Settings', 'aria-label': 'Settings', html: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>'), onclick: () => openApp('settings', { tab: 'ebooks' }) })));
  }
  drawNav() {
    const counts = this.counts();
    const item = (name, label, n) => h('button', { class: `bk-navbtn ${this.route.name === name || this.route.name === name.replace(/s$/, '') ? 'on' : ''}`, dataset: { nav: name }, onclick: () => { this.history = []; this.searchEl.value = ''; this.go({ name }, { push: false }); } },
      h('span', { class: 'bk-navicon', html: NAV_ICONS[name] }), h('span', { class: 'bk-navlabel' }, label), n != null ? h('span', { class: 'bk-navcount' }, String(n)) : null);
    clear(this.nav,
      item('home', 'Home'), item('library', 'Library', counts.books), item('series', 'Series', counts.series), item('collections', 'Collections', counts.collections),
      item('authors', 'Authors', counts.authors), counts.narrators ? item('narrators', 'Narrators', counts.narrators) : null, item('stats', 'Stats'));
  }
  counts() {
    const s = new Set();
    const a = new Set();
    const n = new Set();
    for (const b of this.books) { for (const x of b.series || []) s.add(norm(x.name)); for (const x of b.authors || []) a.add(norm(x)); for (const x of b.narrators || []) n.add(norm(x)); }
    return { books: this.books.length, series: s.size, authors: a.size, narrators: n.size, collections: (this.lib?.collections || []).length };
  }

  draw() {
    if (!this.lib) return;
    const r = this.route;
    this.drawNav();
    for (const b of this.nav.querySelectorAll('.bk-navbtn')) {
      const nav = b.dataset.nav;
      b.classList.toggle('on', nav === r.name || (r.name === 'serie' && nav === 'series') || (r.name === 'collection' && nav === 'collections') || (r.name === 'author' && nav === 'authors') || (r.name === 'narrator' && nav === 'narrators'));
    }
    const back = this.head.querySelector('.bk-backbtn');
    if (back) back.hidden = !this.history.length;
    this.body.scrollTop = 0;
    this.app.win.setTitle(r.name === 'book' ? this.byId(r.id)?.title || 'Books' : 'Books');
    const lib = this.lib;
    if (!lib.configured) {
      clear(this.body, this.app.empty('📚', 'Choose the folder with your books in Settings → Books. EPUB books, PDFs, comics and audiobooks in it show up here.',
        h('div', { class: 'btn-row' }, h('button', { class: 'btn btn-primary', onclick: () => openApp('settings', { tab: 'ebooks' }) }, 'Choose a books folder'))));
      return;
    }
    const notices = [lib.mock ? h('div', { class: 'notice ebk-notice' }, 'Demo mode: these are small books (and tone-only audiobooks) MediaDesk makes itself.') : null, lib.error ? h('div', { class: 'notice' }, lib.error) : null,
      this.app.pickKindle ? h('div', { class: 'notice ebk-notice ebk-pick' }, '📲 Tap a book to send it to Kindle. ', h('button', { class: 'btn btn-sm', onclick: () => { this.app.setPick(false); this.draw(); } }, 'Done')) : null];
    const page = {
      home: () => this.home(), library: () => this.libraryPage(), series: () => this.seriesList(), serie: () => this.seriesOne(r.key),
      collections: () => this.collections(), collection: () => this.collectionOne(r.id), authors: () => this.people('authors'), author: () => this.person('authors', r.key),
      narrators: () => this.people('narrators'), narrator: () => this.person('narrators', r.key), stats: () => statsPage(this), book: () => bookPage(this, r.id), search: () => this.search(r.q),
      genre: () => this.filtered(`Genre: ${r.key}`, (b) => b.genres?.some((g) => norm(g) === norm(r.key))), tag: () => this.filtered(`Tag: ${r.key}`, (b) => b.tags?.some((g) => norm(g) === norm(r.key))),
    }[r.name] || (() => this.home());
    const content = page();
    if (content instanceof Promise) {
      clear(this.body, ...notices, h('div', { class: 'ebk-loading-inline' }, h('div', { class: 'spinner' })));
      content.then((el) => { if (this.route === r) clear(this.body, ...notices, el); }).catch((err) => clear(this.body, this.app.empty('😕', err.message)));
    } else clear(this.body, ...notices, content);
    this.drawSelBar();
    this.app.makePdfCovers?.(this.books.filter((b) => b.format === 'pdf' && !b.cover));
  }

  // --- Cards ----------------------------------------------------------------------------------
  coverEl(b) {
    if (b.cover) return h('img', { class: 'ebk-coverimg', src: coverUrl(b), alt: '', loading: 'lazy', draggable: 'false', onerror: (e) => e.target.replaceWith(madeCover(b.title, b.author, false)) });
    return madeCover(b.title, b.author, false);
  }
  badges(b, pr) {
    return [
      b.format === 'audio' ? h('span', { class: 'ebk-badge audio bk-badgeicon', title: 'Audiobook', html: NAV_ICONS.headphones }) : h('span', { class: `ebk-badge ${KIND(b.format)} f-${b.format}` }, FORMAT_LABEL[b.format] || b.format.toUpperCase()),
      b.audio && b.format !== 'audio' ? h('span', { class: 'ebk-badge audio bk-badge2 bk-badgeicon', title: 'There’s an audiobook too', html: NAV_ICONS.headphones }) : null,
      b.mine ? h('span', { class: 'ebk-mine', title: 'On your Mine list' }, '♥') : null,
      pr.pct > 0 && !pr.finished ? h('div', { class: 'ebk-book-progress' }, h('i', { style: { width: `${Math.round(pr.pct * 100)}%` } })) : null,
      pr.finished ? h('span', { class: 'ebk-done', title: 'Finished' }, '✓') : null,
    ];
  }
  // Press on a book: its page. The round button on the cover starts it straight away.
  card(b, { seq = null, cls = '' } = {}) {
    const pr = progressOf(b, this.reading);
    const sel = this.selecting;
    const quick = b.format === 'audio' || (b.audio && pr.listenFirst) ? ['Listen', NAV_ICONS.play, () => this.app.listen(b)] : b.view ? ['Read', NAV_ICONS.read, () => this.app.openFrom({ id: b.id })] : null;
    const el = h('div', { class: `ebk-book bk-card ${cls} ${sel && this.selected.has(b.id) ? 'selected' : ''}`, role: 'button', tabindex: '0', title: `${b.title}${b.author ? ` — ${b.author}` : ''}`,
      onclick: (e) => {
        if (e.target.closest('.bk-quick')) return;
        if (this.selecting || e.shiftKey || e.ctrlKey || e.metaKey) return this.toggleSelect(b, el);
        if (this.app.pickKindle) return kindleDialog(this.app, b);
        this.go({ name: 'book', id: b.id });
      },
      onkeydown: (e) => { if (e.key === 'Enter') el.click(); },
      oncontextmenu: (e) => { e.preventDefault(); this.bookMenu(b, e.clientX, e.clientY); } },
      h('div', { class: 'ebk-book-cover', dataset: { id: b.id } }, this.coverEl(b), ...this.badges(b, pr),
        seq != null ? h('span', { class: 'bk-seq' }, `#${seq}`) : null,
        sel ? h('span', { class: 'bk-check', html: NAV_ICONS.check }) : null,
        quick && !sel ? h('button', { class: 'bk-quick', title: quick[0], 'aria-label': `${quick[0]}: ${b.title}`, html: quick[1], onclick: (e) => { e.stopPropagation(); quick[2](); } }) : null),
      h('div', { class: 'ebk-book-label' }, h('b', {}, b.title), b.author ? h('span', {}, b.author) : null));
    return el;
  }
  // A row of the list view.
  row(b) {
    const pr = progressOf(b, this.reading);
    const el = h('div', { class: `bk-row ${this.selecting && this.selected.has(b.id) ? 'selected' : ''}`, role: 'button', tabindex: '0', onclick: () => (this.selecting ? this.toggleSelect(b, el) : this.go({ name: 'book', id: b.id })), oncontextmenu: (e) => { e.preventDefault(); this.bookMenu(b, e.clientX, e.clientY); } },
      h('div', { class: 'bk-row-cover' }, this.coverEl(b)),
      h('div', { class: 'bk-row-main' }, h('b', {}, b.title), h('span', { class: 'muted small' }, [b.author, b.series?.[0] ? seriesLabel(b.series[0]) : ''].filter(Boolean).join(' · '))),
      h('span', { class: 'bk-row-kind small muted' }, b.format === 'audio' ? `🎧 ${b.audio?.duration ? fmtTime(b.audio.duration, { long: true }) : 'Audiobook'}` : `${FORMAT_LABEL[b.format] || b.format}${b.audio ? ' + 🎧' : ''}`),
      h('span', { class: 'bk-row-prog small muted' }, pr.finished ? '✓ Finished' : pr.pct ? `${Math.round(pr.pct * 100)}%` : ''));
    return el;
  }
  grid(list, { seqOf = null, layout = this.v.layout } = {}) {
    if (!list.length) return h('div', { class: 'ebk-shelf-empty bk-empty' }, 'No books here.');
    if (layout === 'list') return h('div', { class: 'bk-list' }, list.map((b) => this.row(b)));
    return h('div', { class: layout === 'grid' ? 'bk-grid' : 'ebk-shelf' }, list.map((b) => this.card(b, { seq: seqOf ? seqOf(b) : null })));
  }
  shelfRow(title, list, { more = null, wide = false } = {}) {
    if (!list.length) return null;
    return h('section', { class: 'bk-shelfrow' },
      h('div', { class: 'bk-shelfrow-head' }, h('h3', {}, title), more ? h('button', { class: 'btn btn-sm btn-ghost', onclick: more }, 'See all') : null),
      h('div', { class: `bk-strip ${wide ? 'wide' : ''}` }, list));
  }
  // A "carry on" card: cover, title, progress and how long ago.
  contCard(b, kind) {
    const pr = progressOf(b, this.reading);
    const st = kind === 'listen' ? pr.listen : pr.read;
    const pct = kind === 'listen' ? pr.listenPct : pr.readPct;
    const left = kind === 'listen' && st?.duration ? `${fmtTime(st.duration - (st.time || 0), { long: true })} left` : `${Math.round(pct * 100)}%`;
    return h('div', { class: 'ebk-cont-item bk-cont', role: 'button', tabindex: '0', onclick: (e) => { if (!e.target.closest('.bk-quick')) this.go({ name: 'book', id: b.id }); } },
      h('div', { class: 'ebk-cont-cover' }, this.coverEl(b), h('button', { class: 'bk-quick', title: kind === 'listen' ? 'Listen' : 'Read', html: kind === 'listen' ? NAV_ICONS.play : NAV_ICONS.read, onclick: (e) => { e.stopPropagation(); if (kind === 'listen') this.app.listen(b); else this.app.openFrom({ id: b.id }); } })),
      h('div', { class: 'ebk-cont-info' }, h('b', {}, b.title), h('span', { class: 'muted small' }, b.author || ''),
        h('div', { class: 'ebk-progress' }, h('i', { style: { width: `${Math.round(pct * 100)}%` } })),
        h('span', { class: 'muted small' }, `${kind === 'listen' ? '🎧 ' : ''}${left} · ${ago(st?.at || 0)}`)));
  }

  // --- Home -----------------------------------------------------------------------------------
  home() {
    const books = this.books;
    const R = this.reading;
    const out = [];
    const listening = books.filter((b) => b.audio).map((b) => ({ b, s: R[`a:${b.audio.id}`] })).filter(({ s }) => s && !s.finished && (s.time || 0) > 5).sort((a, b) => (b.s.at || 0) - (a.s.at || 0)).slice(0, 12);
    const readingNow = books.filter((b) => b.format !== 'audio').map((b) => ({ b, s: R[b.id] })).filter(({ s }) => s && !s.finished && s.progress > 0 && s.progress < 0.985).sort((a, b) => (b.s.at || 0) - (a.s.at || 0)).slice(0, 12);
    out.push(this.shelfRow('Continue listening', listening.map(({ b }) => this.contCard(b, 'listen')), { wide: true }));
    out.push(this.shelfRow('Continue reading', readingNow.map(({ b }) => this.contCard(b, 'read')), { wide: true }));
    // Books opened from Files.
    const fromFiles = Object.entries(R).filter(([k, s]) => k.startsWith('f:') && s.progress > 0 && s.progress < 0.985 && !s.finished && filesEnabled()).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 6);
    if (fromFiles.length) {
      out.push(this.shelfRow('From Files', fromFiles.map(([key, s]) => h('div', { class: 'ebk-cont-item bk-cont', role: 'button', onclick: () => this.app.openFrom(this.app.fromKey(key)) },
        h('div', { class: 'ebk-cont-cover' }, madeCover(s.title, s.author, false)),
        h('div', { class: 'ebk-cont-info' }, h('b', {}, s.title || 'Book'), h('div', { class: 'ebk-progress' }, h('i', { style: { width: `${Math.round(s.progress * 100)}%` } })), h('span', { class: 'muted small' }, `${Math.round(s.progress * 100)}% · ${ago(s.at)}`)))), { wide: true }));
    }
    // Continue series: the next book of each series where an earlier one is finished.
    const next = [];
    for (const [, list] of this.seriesMap()) {
      const sorted = list.slice().sort((a, b) => seqNum(a.seq) - seqNum(b.seq));
      const lastDone = sorted.map((x) => progressOf(x.b, R).finished).lastIndexOf(true);
      const n = sorted.slice(lastDone + 1).find((x) => !progressOf(x.b, R).started);
      if (lastDone >= 0 && n) next.push(n);
    }
    out.push(this.shelfRow('Continue series', next.slice(0, 16).map((x) => this.card(x.b, { seq: x.seq || null, cls: 'bk-small' }))));
    const recent = books.slice().sort((a, b) => (b.added || 0) - (a.added || 0)).slice(0, 16);
    out.push(this.shelfRow('Recently added', recent.map((b) => this.card(b, { cls: 'bk-small' })), { more: () => { this.v.sort = 'added'; this.go({ name: 'library' }); } }));
    const mine = books.filter((b) => b.mine).slice(0, 16);
    out.push(this.shelfRow('♥ Mine', mine.map((b) => this.card(b, { cls: 'bk-small' })), { more: () => { this.v.filter = 'mine'; this.go({ name: 'library' }); } }));
    const fresh = dailyShuffle(books.filter((b) => !progressOf(b, R).started)).slice(0, 16);
    out.push(this.shelfRow('Discover', fresh.map((b) => this.card(b, { cls: 'bk-small' }))));
    const again = books.filter((b) => progressOf(b, R).finished).sort((a, b) => progressOf(a, R).at - progressOf(b, R).at).slice(0, 16);
    out.push(this.shelfRow('Read or listen again', again.map((b) => this.card(b, { cls: 'bk-small' }))));
    const recentSeries = [...this.seriesMap()].map(([name, list]) => ({ name, list, at: Math.max(...list.map((x) => x.b.added || 0)) })).sort((a, b) => b.at - a.at).slice(0, 10);
    out.push(this.shelfRow('Recent series', recentSeries.map((s) => this.seriesCard(s.name, s.list))));
    if (!books.length) out.push(this.app.empty('📚', 'There are no books in the books folder yet. Add EPUB books, PDFs, comics or audiobooks to it, or use Open / add.'));
    return h('div', { class: 'bk-home' }, out);
  }

  // --- Library --------------------------------------------------------------------------------
  libraryPage() {
    const v = this.v;
    const wrap = h('div', { class: 'bk-libpage' });
    const filters = [['all', 'All'], ['mine', '♥ Mine'], ['book', 'eBooks'], ['audio', 'Audiobooks'], ['pdf', 'PDFs'], ['comic', 'Comics']];
    const seg = h('div', { class: 'ebk-seg' }, filters.filter(([id]) => id !== 'audio' || this.books.some((b) => b.audio)).map(([id, label]) => h('button', { class: v.filter === id ? 'on' : '', onclick: () => { v.filter = id; saveView(v); this.draw(); } }, label)));
    const genres = [...new Set(this.books.flatMap((b) => b.genres || []))].sort();
    const tags = [...new Set(this.books.flatMap((b) => b.tags || []))].sort();
    const more = h('select', { class: 'input bk-more', 'aria-label': 'More filters', onchange: (e) => { v.more = e.target.value; this.draw(); } },
      h('option', { value: '' }, 'Any progress or genre'),
      h('optgroup', { label: 'Progress' }, [['new', 'Not started'], ['started', 'In progress'], ['finished', 'Finished']].map(([k, l]) => h('option', { value: `p:${k}`, selected: v.more === `p:${k}` }, l))),
      genres.length ? h('optgroup', { label: 'Genre' }, genres.map((g) => h('option', { value: `g:${g}`, selected: v.more === `g:${g}` }, g))) : null,
      tags.length ? h('optgroup', { label: 'Tag' }, tags.map((g) => h('option', { value: `t:${g}`, selected: v.more === `t:${g}` }, g))) : null);
    const sort = h('select', { class: 'input ebk-sort', 'aria-label': 'Sort', onchange: (e) => { v.sort = e.target.value; saveView(v); this.draw(); } },
      [['title', 'Title'], ['author', 'Author'], ['added', 'Recently added'], ['recent', 'Recently read or listened'], ['year', 'Published'], ['length', 'Length'], ['size', 'File size']].map(([k, l]) => h('option', { value: k, selected: v.sort === k }, l)));
    const layouts = h('div', { class: 'ebk-seg bk-layouts' }, [['shelf', 'Shelf'], ['grid', 'Grid'], ['list', 'List']].map(([k, l]) => h('button', { class: v.layout === k ? 'on' : '', onclick: () => { v.layout = k; saveView(v); this.draw(); } }, l)));
    const selBtn = h('button', { class: `btn ${this.selecting ? 'btn-primary' : ''}`, onclick: () => this.setSelecting(!this.selecting) }, this.selecting ? 'Done' : 'Select');
    const list = this.filteredBooks();
    clear(wrap, h('div', { class: 'bk-libbar' }, seg, more, sort, layouts, selBtn, h('span', { class: 'muted small' }, plural(list.length, 'book'))), this.grid(list));
    return wrap;
  }
  filteredBooks() {
    const v = this.v;
    const R = this.reading;
    let list = this.books.filter((b) => {
      if (v.filter === 'mine' && !b.mine) return false;
      if (v.filter === 'audio' && !b.audio) return false;
      if (['book', 'pdf', 'comic'].includes(v.filter) && KIND(b.format) !== v.filter) return false;
      if (v.more) {
        const [k, val] = [v.more.slice(0, 1), v.more.slice(2)];
        if (k === 'g' && !b.genres?.includes(val)) return false;
        if (k === 't' && !b.tags?.includes(val)) return false;
        if (k === 'p') { const pr = progressOf(b, R); if (val === 'new' && pr.started) return false; if (val === 'started' && (!pr.started || pr.finished)) return false; if (val === 'finished' && !pr.finished) return false; }
      }
      return true;
    });
    const t = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
    const sorts = {
      title: t,
      author: (a, b) => sortName(a.authors?.[0] || '~').localeCompare(sortName(b.authors?.[0] || '~')) || (a.series?.[0]?.name || '').localeCompare(b.series?.[0]?.name || '') || seqNum(a.series?.[0]?.seq) - seqNum(b.series?.[0]?.seq) || t(a, b),
      added: (a, b) => (b.added || 0) - (a.added || 0),
      recent: (a, b) => progressOf(b, R).at - progressOf(a, R).at || t(a, b),
      year: (a, b) => (Number(b.year) || 0) - (Number(a.year) || 0) || t(a, b),
      length: (a, b) => (b.audio?.duration || b.pages * 90 || 0) - (a.audio?.duration || a.pages * 90 || 0),
      size: (a, b) => b.size - a.size,
    };
    return list.sort(sorts[v.sort] || t);
  }
  filtered(title, test) {
    const list = this.books.filter(test).sort((a, b) => a.title.localeCompare(b.title));
    return h('div', {}, h('h2', { class: 'bk-pagetitle' }, title, h('span', { class: 'muted small' }, ` ${plural(list.length, 'book')}`)), this.grid(list));
  }

  // --- Series ---------------------------------------------------------------------------------
  seriesMap() {
    const m = new Map();
    for (const b of this.books) for (const s of b.series || []) {
      const key = norm(s.name);
      if (!m.has(key)) m.set(key, []);
      m.get(key).push({ b, seq: s.seq, name: s.name });
    }
    return m;
  }
  stack(list) {
    const covers = list.slice(0, 3);
    return h('div', { class: `bk-stack n${covers.length}` }, covers.map((x, i) => h('div', { class: 'bk-stack-item', style: { '--i': i } }, this.coverEl(x.b || x))));
  }
  seriesCard(key, list) {
    const sorted = list.slice().sort((a, b) => seqNum(a.seq) - seqNum(b.seq));
    const done = sorted.filter((x) => progressOf(x.b, this.reading).finished).length;
    return h('button', { class: 'bk-scard', onclick: () => this.go({ name: 'serie', key }) },
      this.stack(sorted), h('b', {}, sorted[0].name), h('span', { class: 'muted small' }, `${plural(sorted.length, 'book')}${done ? ` · ${done} finished` : ''}`));
  }
  seriesList() {
    const all = [...this.seriesMap()].sort((a, b) => a[1][0].name.localeCompare(b[1][0].name));
    if (!all.length) return this.app.empty('📚', 'No series yet. Series come from inside books (EPUB and Calibre details, audiobook tags), from folders named Author / Series / “1 - Title”, or from Edit and Match on a book’s page.');
    return h('div', {}, h('h2', { class: 'bk-pagetitle' }, 'Series'), h('div', { class: 'bk-sgrid' }, all.map(([key, list]) => this.seriesCard(key, list))));
  }
  seriesOne(key) {
    const list = (this.seriesMap().get(key) || []).slice().sort((a, b) => seqNum(a.seq) - seqNum(b.seq) || a.b.title.localeCompare(b.b.title));
    if (!list.length) return this.app.empty('📚', 'That series has no books any more.');
    const authors = [...new Set(list.flatMap((x) => x.b.authors || []))];
    const done = list.filter((x) => progressOf(x.b, this.reading).finished).length;
    const nextUp = list.find((x) => !progressOf(x.b, this.reading).finished);
    return h('div', {},
      h('div', { class: 'bk-pagehead' }, this.stack(list),
        h('div', {}, h('h2', { class: 'bk-pagetitle' }, list[0].name), h('div', { class: 'muted' }, authors.map((a, i) => [i ? ', ' : '', this.personLink('authors', a)])),
          h('div', { class: 'muted small' }, `${plural(list.length, 'book')} · ${done} finished`),
          nextUp ? h('div', { class: 'btn-row' }, h('button', { class: 'btn btn-primary', onclick: () => this.go({ name: 'book', id: nextUp.b.id }) }, `Next: ${nextUp.seq ? `#${nextUp.seq} ` : ''}${nextUp.b.title}`)) : null)),
      this.grid(list.map((x) => x.b), { seqOf: (b) => list.find((x) => x.b === b)?.seq || null }));
  }

  // --- Authors and narrators ------------------------------------------------------------------
  peopleMap(field) {
    const m = new Map();
    for (const b of this.books) for (const p of b[field] || []) {
      const key = norm(p);
      if (!m.has(key)) m.set(key, { name: p, books: [] });
      m.get(key).books.push(b);
    }
    return m;
  }
  avatar(name, field) {
    const pic = field === 'authors' && this.lib.authorPics?.[norm(name)];
    const initials = name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
    let hue = 0;
    for (const ch of name) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
    return h('div', { class: 'bk-avatar', style: { '--h': hue } }, pic ? h('img', { src: `/portal/ebooks/author/photo?${new URLSearchParams({ name, v: pic })}`, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }) : null, h('span', {}, initials));
  }
  personLink(field, name) { return h('a', { href: '#', class: 'bk-link', onclick: (e) => { e.preventDefault(); this.go({ name: field === 'authors' ? 'author' : 'narrator', key: norm(name) }); } }, name); }
  people(field) {
    const all = [...this.peopleMap(field).values()].sort((a, b) => sortName(a.name).localeCompare(sortName(b.name)));
    if (!all.length) return this.app.empty('🧑', field === 'authors' ? 'No authors yet.' : 'No narrators yet. They come from audiobook tags, folders named “Title {Narrator}”, or Edit and Match.');
    return h('div', {}, h('h2', { class: 'bk-pagetitle' }, field === 'authors' ? 'Authors' : 'Narrators'),
      h('div', { class: 'bk-pgrid' }, all.map((p) => h('button', { class: 'bk-pcard', onclick: () => this.go({ name: field === 'authors' ? 'author' : 'narrator', key: norm(p.name) }) },
        this.avatar(p.name, field), h('b', {}, p.name), h('span', { class: 'muted small' }, plural(p.books.length, 'book'))))));
  }
  async person(field, key) {
    const p = this.peopleMap(field).get(key);
    if (!p) return this.app.empty('🧑', 'No books by them any more.');
    const books = p.books.slice().sort((a, b) => (a.series?.[0]?.name || '~').localeCompare(b.series?.[0]?.name || '~') || seqNum(a.series?.[0]?.seq) - seqNum(b.series?.[0]?.seq) || a.title.localeCompare(b.title));
    const bio = h('div', { class: 'bk-bio muted' });
    const av = this.avatar(p.name, field);
    const series = [...this.seriesMap()].filter(([, list]) => list.some((x) => x.b[field]?.some((n) => norm(n) === key)));
    const el = h('div', {},
      h('div', { class: 'bk-pagehead' }, av, h('div', { class: 'bk-pagehead-text' }, h('h2', { class: 'bk-pagetitle' }, p.name), h('div', { class: 'muted small' }, `${plural(books.length, 'book')}${series.length ? ` · ${plural(series.length, 'series', 'series')}` : ''}`), bio)),
      series.length ? this.shelfRow('Series', series.map(([k, list]) => this.seriesCard(k, list))) : null,
      h('h3', { class: 'bk-subtitle' }, 'Books'), this.grid(books));
    if (field === 'authors') {
      // The picture and biography are looked up the first time (Audible, then Open Library).
      api(`author?${new URLSearchParams({ name: p.name })}`).then(({ author }) => {
        if (!author) return;
        if (author.bio) clear(bio, ...author.bio.split(/\n{2,}/).slice(0, 4).map((t) => h('p', {}, t)), author.source ? h('p', { class: 'small' }, `From ${author.source}`) : null);
        if (author.photo) {
          this.lib.authorPics ||= {};
          this.lib.authorPics[key] = author.photoV;
          av.replaceWith(this.avatar(p.name, field));
        }
        if (this.lib.canChange) bio.append(h('button', { class: 'btn btn-sm btn-ghost', onclick: () => import('./edit.js').then((m) => m.authorDialog(this, p.name, author)) }, 'Edit author'));
      }).catch((err) => { bio.textContent = ''; if (this.lib.canChange) bio.append(h('span', { class: 'small' }, `Couldn’t look this author up (${err.message}). `), h('button', { class: 'btn btn-sm btn-ghost', onclick: () => import('./edit.js').then((m) => m.authorDialog(this, p.name, null)) }, 'Edit author')); });
    }
    return el;
  }

  // --- Collections ----------------------------------------------------------------------------
  collections() {
    const all = this.lib.collections || [];
    const add = h('button', { class: 'btn btn-primary', onclick: async () => { const c = await collectionPicker(this, [], { createOnly: true }); if (c) this.go({ name: 'collection', id: c.id }); } }, '+ New collection');
    return h('div', {}, h('div', { class: 'bk-pagebar' }, h('h2', { class: 'bk-pagetitle' }, 'Collections'), add),
      all.length ? h('div', { class: 'bk-sgrid' }, all.map((c) => {
        const books = c.books.map((id) => this.byId(id)).filter(Boolean);
        return h('button', { class: 'bk-scard', onclick: () => this.go({ name: 'collection', id: c.id }) }, books.length ? this.stack(books) : h('div', { class: 'bk-stack empty' }, '📚'), h('b', {}, c.name), h('span', { class: 'muted small' }, `${plural(books.length, 'book')}${c.ownerName ? ` · ${c.ownerName}` : ''}`));
      })) : this.app.empty('🗂️', 'Collections are lists of books you put together, like “Summer holiday” or “Bedtime stories”. Everyone can see them. Make one here, or with “Add to collection” on a book.'));
  }
  collectionOne(id) {
    const c = (this.lib.collections || []).find((x) => x.id === id);
    if (!c) return this.app.empty('🗂️', 'That collection has been deleted.');
    const books = c.books.map((x) => this.byId(x)).filter(Boolean);
    const save = async (body) => { try { const r = await post(`collections/${c.id}`, body); this.lib.collections = r.collections; this.draw(); } catch (err) { toastError(err); } };
    const editing = this.editingCollection === c.id;
    const list = editing ? h('div', { class: 'bk-list' }, books.map((b, i) => h('div', { class: 'bk-row' }, h('div', { class: 'bk-row-cover' }, this.coverEl(b)), h('div', { class: 'bk-row-main' }, h('b', {}, b.title), h('span', { class: 'muted small' }, b.author || '')),
      h('button', { class: 'btn btn-sm', disabled: i === 0, onclick: () => { const ids = books.map((x) => x.id); [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; save({ books: ids }); } }, '↑'),
      h('button', { class: 'btn btn-sm', disabled: i === books.length - 1, onclick: () => { const ids = books.map((x) => x.id); [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]]; save({ books: ids }); } }, '↓'),
      h('button', { class: 'btn btn-sm', onclick: () => save({ remove: [b.id] }) }, 'Remove')))) : this.grid(books, { layout: this.v.layout === 'list' ? 'list' : 'grid' });
    return h('div', {},
      h('div', { class: 'bk-pagehead' }, books.length ? this.stack(books) : null,
        h('div', { class: 'bk-pagehead-text' }, h('h2', { class: 'bk-pagetitle' }, c.name), c.description ? h('p', { class: 'muted' }, c.description) : null,
          h('div', { class: 'muted small' }, `${plural(books.length, 'book')}${c.ownerName ? ` · made by ${c.ownerName}` : ''}`),
          h('div', { class: 'btn-row' },
            books.some((b) => b.audio) ? h('button', { class: 'btn btn-primary', onclick: () => this.app.listen(books.find((b) => b.audio && !progressOf(b, this.reading).finished) || books.find((b) => b.audio)) }, '▶ Listen') : null,
            h('button', { class: 'btn', onclick: () => { this.editingCollection = editing ? null : c.id; this.draw(); } }, editing ? 'Done' : 'Change order'),
            h('button', { class: 'btn', onclick: async () => { const v = await textDialog('Rename the collection', [{ key: 'name', label: 'Name', value: c.name }, { key: 'description', label: 'Description (optional)', value: c.description || '', multiline: true }]); if (v) save(v); } }, 'Rename'),
            h('button', { class: 'btn btn-danger', onclick: async () => { if (!await confirmDialog({ title: `Delete “${c.name}”?`, message: 'The collection goes, and its books stay in the library.', confirm: 'Delete', danger: true })) return; try { const r = await api(`collections/${c.id}`, { method: 'DELETE' }); this.lib.collections = r.collections; this.go({ name: 'collections' }, { push: false }); } catch (err) { toastError(err); } } }, 'Delete')))),
      list);
  }

  // --- Search -----------------------------------------------------------------------------------
  search(q) {
    const words = norm(q).split(/\s+/).filter(Boolean);
    const hit = (text) => { const t = norm(text); return words.every((w) => t.includes(w)); };
    const books = this.books.filter((b) => hit(`${b.title} ${b.subtitle} ${b.authors.join(' ')} ${b.narrators.join(' ')} ${(b.series || []).map((s) => s.name).join(' ')} ${b.path} ${(b.genres || []).join(' ')} ${(b.tags || []).join(' ')} ${b.isbn} ${b.asin}`));
    const series = [...this.seriesMap()].filter(([, list]) => hit(list[0].name));
    const authors = [...this.peopleMap('authors').values()].filter((p) => hit(p.name));
    const narrators = [...this.peopleMap('narrators').values()].filter((p) => hit(p.name));
    const genres = [...new Set(this.books.flatMap((b) => b.genres || []))].filter(hit);
    const tags = [...new Set(this.books.flatMap((b) => b.tags || []))].filter(hit);
    const chips = (list, name) => list.map((g) => h('button', { class: 'bk-chip', onclick: () => this.go({ name, key: g }) }, g));
    const peopleRow = (list, field) => h('div', { class: 'bk-pgrid small' }, list.slice(0, 12).map((p) => h('button', { class: 'bk-pcard', onclick: () => this.go({ name: field === 'authors' ? 'author' : 'narrator', key: norm(p.name) }) }, this.avatar(p.name, field), h('b', {}, p.name), h('span', { class: 'muted small' }, plural(p.books.length, 'book')))));
    if (!books.length && !series.length && !authors.length && !narrators.length && !genres.length && !tags.length) return this.app.empty('🔍', `Nothing in the library matches “${q}”.`);
    return h('div', {},
      books.length ? [h('h3', { class: 'bk-subtitle' }, `Books (${books.length})`), this.grid(books.slice(0, 120))] : null,
      series.length ? this.shelfRow('Series', series.map(([k, list]) => this.seriesCard(k, list))) : null,
      authors.length ? [h('h3', { class: 'bk-subtitle' }, 'Authors'), peopleRow(authors, 'authors')] : null,
      narrators.length ? [h('h3', { class: 'bk-subtitle' }, 'Narrators'), peopleRow(narrators, 'narrators')] : null,
      genres.length || tags.length ? [h('h3', { class: 'bk-subtitle' }, 'Genres and tags'), h('div', { class: 'bk-chips' }, chips(genres, 'genre'), chips(tags, 'tag'))] : null);
  }

  // --- Select: change many books at once ----------------------------------------------------------
  setSelecting(on, redraw = true) {
    this.selecting = on;
    if (!on) this.selected.clear();
    if (redraw) this.draw(); else this.drawSelBar();
  }
  toggleSelect(b, el) {
    if (!this.selecting) this.selecting = true;
    if (this.selected.has(b.id)) this.selected.delete(b.id); else this.selected.add(b.id);
    if (el && this.route.name === 'library' && el.querySelector('.bk-check')) el.classList.toggle('selected', this.selected.has(b.id));
    else this.draw();
    this.drawSelBar();
  }
  drawSelBar() {
    const n = this.selected.size;
    this.selBar.hidden = !this.selecting;
    if (!this.selecting) return;
    const ids = [...this.selected];
    const books = ids.map((id) => this.byId(id)).filter(Boolean);
    const can = this.lib.canChange;
    const act = (label, fn, disabled = false) => h('button', { class: 'btn btn-sm', disabled: disabled || !n, onclick: fn }, label);
    clear(this.selBar,
      h('b', {}, n ? `${n} selected` : 'Tap books to select them'),
      h('button', { class: 'btn btn-sm btn-ghost', onclick: () => { for (const b of this.filteredBooks()) this.selected.add(b.id); this.draw(); } }, 'Select all'),
      act('✓ Finished', () => this.setFinished(ids, true)), act('Not finished', () => this.setFinished(ids, false)),
      act('♥ Mine', () => this.addMine(books)),
      act('Add to collection…', async () => { await collectionPicker(this, ids); }),
      can ? act('Edit…', () => batchEditDialog(this, books)) : null,
      can ? act('Quick match…', () => quickMatchDialog(this, books)) : null,
      act('📲 Send to Kindle', () => { const readable = books.filter((b) => b.format !== 'audio'); if (!readable.length) toast('Audiobooks can’t be sent to Kindle', { type: 'error' }); for (const b of readable.slice(0, 1)) kindleDialog(this.app, b); if (readable.length > 1) toast('Send to Kindle opens one book at a time', { body: 'Send this one, then the next.' }); }),
      h('button', { class: 'btn btn-sm btn-primary', onclick: () => this.setSelecting(false) }, 'Done'));
  }
  async setFinished(ids, on, { reset = false } = {}) {
    try {
      const r = await post('finished', { ids, on, reset });
      this.lib.reading = r.reading;
      toast(on ? `Marked ${plural(ids.length, 'book')} as finished` : `Marked ${plural(ids.length, 'book')} as not finished`, { type: 'success', timeout: 1800 });
      this.draw();
    } catch (err) { toastError(err); }
  }
  async addMine(books) {
    for (const b of books) if (!b.mine) await setMine(api, this.lib, b, true).catch(() => {});
    toast(`Added ${plural(books.length, 'book')} to Mine`, { type: 'success', timeout: 1600 });
    this.draw();
  }

  // A book's right-click menu.
  bookMenu(b, x, y) {
    const pr = progressOf(b, this.reading);
    this.app.popMenu(Math.min(x, innerWidth - 250), Math.min(y, innerHeight - 300), [
      ['ℹ️', 'Open its page', () => this.go({ name: 'book', id: b.id })],
      b.view ? ['📖', 'Read', () => this.app.openFrom({ id: b.id })] : null,
      b.audio ? ['🎧', 'Listen', () => this.app.listen(b)] : null,
      [pr.finished ? '↺' : '✓', pr.finished ? 'Mark as not finished' : 'Mark as finished', () => this.setFinished([b.id], !pr.finished)],
      [b.mine ? '💔' : '♥', b.mine ? 'Remove from Mine' : 'Add to Mine', () => this.app.toggleMine(b)],
      ['🗂️', 'Add to collection…', () => collectionPicker(this, [b.id])],
      b.format !== 'audio' ? ['📲', 'Send to Kindle…', () => kindleDialog(this.app, b)] : null,
      ['☑️', 'Select', () => { this.go({ name: 'library' }); this.toggleSelect(b); }],
    ].filter(Boolean));
  }

  // Drop books (or audiobook files) onto the library to add them.
  dropTarget(el) {
    let depth = 0;
    el.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { depth++; el.classList.add('dropping'); } });
    el.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; el.classList.remove('dropping'); } });
    el.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
    el.addEventListener('drop', (e) => {
      depth = 0;
      el.classList.remove('dropping');
      const files = [...(e.dataTransfer?.files || [])];
      if (!files.length) return;
      e.preventDefault();
      if (this.lib?.configured && this.lib.writable) this.app.addBooks(files);
      else this.app.openLocal(files[0]);
    });
  }
}
