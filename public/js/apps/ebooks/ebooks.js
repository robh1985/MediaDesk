// eBook Reader: a bookshelf of the EPUB books, PDFs and comic books in the Books folder (and any
// opened from Files or this computer), read as a flipbook in the style of AnyFlip: the book lies
// open on the screen and its pages turn like paper. There are thumbnails of every page, the
// contents, search, bookmarks, zoom, auto-flip, the page-turn sound, one or two pages at a time,
// full screen, and for EPUB books the text size, typeface and page colour. Where each book is up
// to is kept on the MediaDesk server, so it opens at the same page on any device.

import { h, clear, toast, toastError } from '../../ui.js';
import { appIcon } from '../../icons.js';
import { openApp } from '../../wm.js';
import { pickFile, fileUrl, filesEnabled } from '../../fileapi.js';
import { Flipbook } from './flipbook.js';
import { bookFor, formatOf, viewOf, ACCEPT, markText } from './sources.js';
import { kindleDialog, backupDialog } from './kindle.js';
import { baseOf, uploadUrl, loadLibrary, destinations, setMine, post } from './library.js';
import { Shelf } from './shelf.js';
import { AudioPlayer } from './player.js';
import { buildScroll } from './scroll.js';

// Android's file picker greys out files it has no type for (.azw3, .mobi…): there, show them all.
const PICK_ACCEPT = /Android/i.test(navigator.userAgent) ? undefined : ACCEPT;

let cssAdded = false;
function addCss() {
  if (cssAdded) return;
  cssAdded = true;
  document.head.append(h('link', { rel: 'stylesheet', href: new URL('../../../css/ebooks.css', import.meta.url).href }));
}

const svg = (d, fill = false) => `<svg viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const I = {
  back: svg('<path d="m15 18-6-6 6-6"/>'),
  next: svg('<path d="m9 18 6-6-6-6"/>'),
  toc: svg('<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>'),
  thumbs: svg('<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="9" rx="1"/><rect x="3" y="15" width="7" height="6" rx="1"/><rect x="14" y="15" width="7" height="6" rx="1"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  bookmark: svg('<path d="M6 3h12v18l-6-4-6 4z"/>'),
  bookmarkOn: svg('<path d="M6 3h12v18l-6-4-6 4z" fill="currentColor"/>'),
  zoomIn: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6M11 8v6"/>'),
  zoomOut: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6"/>'),
  play: svg('<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>'),
  pause: svg('<rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/>'),
  sound: svg('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>'),
  mute: svg('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m17 9 5 6M22 9l-5 6"/>'),
  single: svg('<rect x="7" y="3" width="10" height="18" rx="1.5"/>'),
  double: svg('<path d="M12 5c-2.5-1.5-6-2-9-1v15c3-1 6.5-.5 9 1 2.5-1.5 6-2 9-1V4c-3-1-6.5-.5-9 1zM12 5v15"/>'),
  text: svg('<path d="M4 19 9 5l5 14M6 14h6M15 19l3.5-9 3.5 9M16.2 16h4.6"/>'),
  full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  download: svg('<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  library: svg('<path d="M4 4h4v16H4zM10 4h4v16h-4zM16.5 4.5l3.8 1-3.9 15-3.8-1z"/>'),
  open: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  refresh: svg('<path d="M20 11a8 8 0 0 0-14.9-3.9L4 9M4 4v5h5M4 13a8 8 0 0 0 14.9 3.9L20 15M20 20v-5h-5"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8 2 2 0 1 1-2.8 2.8 1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2 2 2 0 1 1-2.8-2.8 1.7 1.7 0 0 0-1.2-2.9 2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.2-2.9 2 2 0 1 1 2.8-2.8 1.7 1.7 0 0 0 2.9-1.2 2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.2 2 2 0 1 1 2.8 2.8 1.7 1.7 0 0 0 1.2 2.9 2 2 0 1 1 0 4 1.7 1.7 0 0 0-1.2 1.2z"/>'),
};

const PREFS_KEY = 'mediadesk.ebooks';
const DEFAULT_PREFS = { font: 'serif', size: 17, leading: 1.55, paper: 'white', backdrop: 'dark', sound: true, mode: 'auto', autoSeconds: 6, justify: true, fit: 'auto' };
const loadPrefs = () => { try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; } catch { return { ...DEFAULT_PREFS }; } };
const savePrefs = (p) => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* private mode */ } };

const api = async (path, opts = {}) => {
  const res = await fetch(`/portal/ebooks/${path}`, { credentials: 'same-origin', ...opts, headers: { 'X-MediaDesk': '1', ...(opts.body && !(opts.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
};
const KIND = (f) => (f === 'pdf' ? 'pdf' : ['cbz', 'cbr', 'cb7', 'cbt'].includes(f) ? 'comic' : 'book');
const NEED_TEXT = { '7-Zip': 'This comic book is opened by 7-Zip on the MediaDesk server, which isn’t installed (see Settings → Files).', Calibre: 'This kind of book is converted by Calibre on the MediaDesk server, which isn’t installed. Install Calibre there (or set EBOOK_CONVERT_PATH) to read it.' };

// Send a file to the server, with progress.
function upload(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url);
    x.withCredentials = true;
    x.setRequestHeader('X-MediaDesk', '1');
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.responseType = url.includes('/convert') ? 'arraybuffer' : 'json';
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) resolve(x.response);
      else {
        let msg = `HTTP ${x.status}`;
        try { msg = (x.responseType === 'json' ? x.response : JSON.parse(new TextDecoder().decode(x.response)))?.error || msg; } catch { /* keep the status */ }
        reject(new Error(msg));
      }
    };
    x.onerror = () => reject(new Error('The upload didn’t get through'));
    x.send(file);
  });
}
// A small question with buttons; resolves to the chosen button's value (null if closed).
function ask(title, text, buttons) {
  return new Promise((resolve) => {
    const done = (v) => { overlay.remove(); resolve(v); };
    const overlay = h('div', { class: 'dialog-overlay', onclick: (e) => { if (e.target === overlay) done(null); } },
      h('div', { class: 'dialog ebk-ask' }, h('h3', {}, title), h('p', { class: 'muted' }, text),
        h('div', { class: 'dialog-actions' }, buttons.map((b) => h('button', { class: `btn ${b.primary ? 'btn-primary' : ''}`, onclick: () => done(b.value) }, b.label)))));
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') done(null); });
    document.body.append(overlay);
    overlay.querySelector('.btn-primary')?.focus();
  });
}
const isBookName = (name) => Boolean(formatOf(name));

export const ebooksApp = {
  id: 'ebooks', name: 'Books', icon: appIcon.ebooks, size: [1260, 840], description: 'Your eBooks and audiobooks: read, listen, and keep your place',
  open(win, opts = {}) { addCss(); new EbookReader(win, opts); },
};

class EbookReader {
  constructor(win, opts) {
    this.win = win;
    this.prefs = loadPrefs();
    this.main = h('div', { class: 'ebk-main' });
    this.playerHost = h('div', { class: 'bkp', hidden: true });
    this.root = h('div', { class: 'ebk' }, this.main, this.playerHost);
    clear(win.body, this.root);
    this.shelf = new Shelf(this);
    this.player = new AudioPlayer(this, this.playerHost);
    win.body.classList.add('ebk-window');
    this.filter = 'all';
    this.sort = 'title';
    this.q = '';
    win.on('close', () => { this.closeBook(); this.player.destroy(); });
    win.on('reopen', (o) => { if (o && (o.id || o.path)) this.openFrom(o); });
    if (opts.id || opts.path) this.openFrom(opts); else this.showLibrary();
  }

  // --- Library ------------------------------------------------------------------------------

  // The library (Home, Library, Series… and each book's page): see shelf.js.
  async showLibrary(reload = false) {
    this.closeBook();
    this.win.setTitle('Books');
    await this.shelf.show(reload);
  }
  // A book's page, from the player or elsewhere.
  async openBook(id) {
    if (this.book || !this.main.contains(this.shelf.frame)) await this.showLibrary();
    this.shelf.go({ name: 'book', id });
  }
  // Listen to an audiobook (the player bar stays while you browse and read).
  listen(b, opts = {}) { if (b?.audio) this.player.play(b, opts); }
  fromKey(key) { return fromKey(key); }
  progressChanged() { if (!this.book && this.main.contains(this.shelf.frame)) this.shelf.draw(); }

  empty(emoji, text, extra = null) { return h('div', { class: 'ebk-empty' }, h('div', { class: 'ebk-empty-emoji' }, emoji), h('p', {}, text), extra); }

  // PDFs have no cover inside them: draw the first page once and keep it on the server.
  async makePdfCovers(list) {
    for (const b of list.slice(0, 12)) {
      if (!this.root.querySelector('.ebk-lib')) return;
      try {
        const book = bookFor({ url: `/portal/ebooks/${baseOf(b)}file/${b.id}`, format: 'pdf' });
        await book.load();
        const blob = await book.thumbBlob(360);
        try { book.destroy(); } catch { /* fine */ }
        if (!blob) continue;
        await api(`${baseOf(b)}cover/${b.id}`, { method: 'POST', body: blob, headers: { 'Content-Type': blob.type } });
        const slot = this.root.querySelector(`.ebk-book-cover[data-id="${b.id}"] .ebk-madecover`);
        slot?.replaceWith(h('img', { class: 'ebk-coverimg', src: URL.createObjectURL(blob), alt: '' }));
        b.cover = true;
      } catch { /* leave the made-up cover */ }
    }
  }

  // Kindle: back up this device's books, or send books to the Kindle app.
  kindleMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    this.popMenu(Math.min(r.left, innerWidth - 280), r.bottom + 6, [
      ['📥', 'Back up books from this device…', () => backupDialog(this)],
      ['📲', 'Send a book to Kindle…', () => this.setPick(true)],
    ]);
  }
  async toggleMine(b) {
    try {
      await setMine(api, this.lib, b, !b.mine);
      toast(b.mine ? 'Added to Mine' : 'Removed from Mine', { body: b.title, timeout: 1600 });
      if (!this.book) this.shelf.draw();
      if (this.mineBtn) this.mineBtn.classList.toggle('on', b.mine);
    } catch (err) { toastError(err); }
  }
  setPick(on) {
    this.pickKindle = on;
    if (!this.book) { if (on) this.shelf.go({ name: 'library' }); else this.shelf.draw(); }
  }
  // A book's menu (right-click, or press and hold on a touch screen).
  bookMenu(b, x, y) {
    this.popMenu(Math.min(x, innerWidth - 250), Math.min(y, innerHeight - 160), [
      ['📖', 'Read', () => this.openFrom({ id: b.id })],
      [b.mine ? '💔' : '♥', b.mine ? 'Remove from Mine' : 'Add to Mine', () => this.toggleMine(b)],
      ['📲', 'Send to Kindle…', () => kindleDialog(this, b)],
      ['⤓', 'Download', () => { const a = h('a', { href: `/portal/ebooks/${baseOf(b)}file/${b.id}`, download: b.path.split('/').pop() }); document.body.append(a); a.click(); a.remove(); }],
    ]);
  }
  popMenu(left, top, items) {
    document.querySelector('.ebk-menu')?.remove();
    const close = () => { menu.remove(); document.removeEventListener('pointerdown', away, true); };
    const away = (e) => { if (!menu.contains(e.target)) close(); };
    const menu = h('div', { class: 'ebk-menu', style: { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` } },
      items.map(([emoji, label, fn]) => h('button', { onclick: () => { close(); fn(); } }, h('span', { class: 'ebk-menu-emoji' }, emoji), label)));
    document.body.append(menu);
    setTimeout(() => document.addEventListener('pointerdown', away, true));
  }

  openMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    document.querySelector('.ebk-menu')?.remove();
    const close = () => { menu.remove(); document.removeEventListener('pointerdown', away, true); };
    const away = (e) => { if (!menu.contains(e.target)) close(); };
    const menu = h('div', { class: 'ebk-menu', style: { left: `${Math.min(r.left, innerWidth - 250)}px`, top: `${r.bottom + 6}px` } },
      filesEnabled() ? h('button', { onclick: async () => {
        close();
        const f = await pickFile({ title: 'Open a book', accept: (e) => isBookName(e.name) });
        if (f) this.openFrom({ root: f.root, path: f.path, name: f.name });
      } }, h('span', { html: I.open }), 'From Files…') : null,
      h('button', { onclick: () => {
        close();
        const input = h('input', { type: 'file', accept: PICK_ACCEPT, onchange: () => { const file = input.files[0]; if (file) this.openFrom({ file }); } });
        input.click();
      } }, h('span', { html: I.download }), 'From this computer…'),
      this.lib?.configured ? h('button', { disabled: !this.lib.writable, title: this.lib.writable ? '' : 'MediaDesk can’t write to the books folder', onclick: () => {
        close();
        const input = h('input', { type: 'file', accept: PICK_ACCEPT, multiple: true, onchange: () => this.addBooks([...input.files].filter((f) => formatOf(f.name))) });
        input.click();
      } }, h('span', { html: I.plus }), 'Add books to the library…') : null);
    document.body.append(menu);
    setTimeout(() => document.addEventListener('pointerdown', away, true));
  }

  // --- Opening a book -------------------------------------------------------------------------

  async openFrom(o) {
    const lib = this.lib || await loadLibrary(api).catch(() => null);
    this.lib = lib;
    const tools = lib?.tools || {};
    let src;
    if (o.id) {
      const b = lib?.books.find((x) => x.id === o.id);
      if (!b) { toast('That book isn’t in the library any more', { type: 'error' }); this.showLibrary(); return; }
      if (b.drm) { toast('This book has DRM', { type: 'error', body: 'It was bought from Amazon, so only the Kindle app can open it. It’s kept safe in your library.' }); return; }
      if (!b.view) { toast('This book can’t be opened yet', { type: 'error', body: NEED_TEXT[b.need] || '' }); return; }
      src = { key: b.id, base: baseOf(b), url: `/portal/ebooks/${baseOf(b)}file/${b.id}${b.as ? `?as=${b.as}` : ''}`, download: `/portal/ebooks/${baseOf(b)}file/${b.id}`, format: b.format, view: b.view, title: b.title, author: b.author, name: b.path.split('/').pop() };
    } else if (o.file) {
      return this.openLocal(o.file);
    } else {
      const name = o.name || o.path.split('/').pop();
      const format = formatOf(name);
      if (!format) { toast('That isn’t a kind of book Books opens', { type: 'error' }); return; }
      const v = viewOf(format, tools);
      if (!v.view) { toast('This book can’t be opened yet', { type: 'error', body: NEED_TEXT[v.need] || '' }); return; }
      const url = v.as ? `/portal/ebooks/shared?${new URLSearchParams({ root: o.root, path: o.path, as: v.as })}` : fileUrl(o.root, o.path, true);
      src = { key: `f:${o.root}:${o.path}`, url, download: fileUrl(o.root, o.path), format, view: v.view, title: name.replace(/\.[^.]+$/, ''), name };
    }
    this.read(src);
  }

  // A book from this device: read here (offering to add it to the library), or, for formats the
  // server has to convert, added to the library first or converted just for now.
  async openLocal(file) {
    const lib = this.lib;
    const format = formatOf(file.name);
    if (!format) { toast('That isn’t a kind of book Books opens', { type: 'error', body: 'EPUB, PDF, Kindle (MOBI, AZW, AZW3), FB2, text and comic books (CBZ, CBR, CB7, CBT) open here; Word, RTF, ODT and LIT need Calibre on the server.' }); return; }
    const v = viewOf(format, lib?.tools || {});
    if (!v.view) { toast('This book can’t be opened yet', { type: 'error', body: NEED_TEXT[v.need] || '' }); return; }
    const canKeep = Boolean(lib?.configured && lib.writable);
    const base = { key: `l:${file.name}:${file.size}`, format, view: v.view, title: file.name.replace(/\.[^.]+$/, ''), name: file.name, file };
    if (v.as) {
      const choice = canKeep ? await ask(`Open “${base.title}”`, 'The MediaDesk server opens this kind of book. Add it to your library to keep it there and read it on any device, or just read it now.', [
        { label: 'Cancel', value: null }, { label: 'Just read it', value: 'read' }, { label: 'Add to library and read', value: 'add', primary: true }]) : 'read';
      if (!choice) return;
      if (choice === 'add') {
        const added = await this.addBooks([file], { open: true });
        if (added) return;
      }
      const t = toast(`Getting ${base.title} ready…`, { timeout: 0 });
      try {
        const data = await upload(`/portal/ebooks/convert?${new URLSearchParams({ name: file.name, as: v.as })}`, file);
        t?.dismiss?.();
        this.read({ ...base, data, local: true });
      } catch (err) { t?.dismiss?.(); toastError(err, 'This book couldn’t be opened'); }
      return;
    }
    this.read({ ...base, data: await file.arrayBuffer(), local: true });
  }

  // Add books to the library (uploaded into the books folder).
  async addBooks(files, { open = false, folder = null } = {}) {
    const lib = this.lib;
    if (!lib?.configured) { toast('Choose a books folder first', { body: 'In Settings → Books', type: 'error', action: { label: 'Settings', onClick: () => openApp('settings', { tab: 'ebooks' }) } }); return null; }
    let last = null;
    for (const file of files) {
      const format = formatOf(file.name);
      if (!format) { toast(`${file.name} isn’t a book the library takes`, { type: 'error' }); continue; }
      const dest = folder ?? this.folderFor(format);
      const t = toast(`Adding ${file.name}…`, { timeout: 0 });
      try {
        const r = await upload(uploadUrl(dest, file.name), file, (p) => t?.setBody?.(`${Math.round(p * 100)}%`));
        t?.dismiss?.();
        last = r.book;
        toast(r.existed ? `${file.name} is already in your library` : `Added ${r.book?.title || file.name} to your library`, { type: 'success', timeout: 2500 });
      } catch (err) { t?.dismiss?.(); toastError(err, `Couldn’t add ${file.name}`); }
    }
    this.lib = await loadLibrary(api, true).catch(() => this.lib);
    if (open && last) { this.openFrom({ id: last.id }); return last; }
    if (!this.book) this.showLibrary();
    return last;
  }
  // Comics go in a "Comics" folder if there is one.
  folderFor(format) {
    if (KIND(format) !== 'comic') return '';
    return (this.lib?.folders || []).find((f) => /^comics?$/i.test(f.split('/').pop())) || '';
  }

  // Reading a book from this device: offer to keep it in the library.
  offerToKeep() {
    const lib = this.lib;
    const src = this.src;
    if (!src?.local || !src.file) return null;
    if (!lib?.configured) return null;
    if (!lib.writable) return null;
    const want = this.folderFor(src.format);
    const sel = h('select', { class: 'input ebk-keep-folder', 'aria-label': 'Folder' }, destinations(lib).map(([v, l]) => h('option', { value: v, selected: v === want }, l)));
    const msg = h('span', {}, 'This book is only on this device. Add it to your library to read it anywhere and keep your place.');
    const btn = h('button', { class: 'btn btn-primary btn-sm', onclick: async () => {
      btn.disabled = true;
      sel.disabled = true;
      try {
        const r = await upload(uploadUrl(sel.value, src.file.name), src.file, (p) => { msg.textContent = `Adding to your library… ${Math.round(p * 100)}%`; });
        const book = r.book;
        // Carry the reading place over to the library copy.
        if (book) {
          const old = src.key;
          const kept = '';
          Object.assign(src, { key: book.id, base: kept, url: `/portal/ebooks/${kept}file/${book.id}${book.as ? `?as=${book.as}` : ''}`, download: `/portal/ebooks/${kept}file/${book.id}`, local: false, file: null });
          this.saveState();
          api('state', { method: 'POST', body: JSON.stringify({ key: old, forget: true }) }).catch(() => {});
          this.lib = await loadLibrary(api, true).catch(() => this.lib);
          this.addDownload();
        }
        bar.classList.add('done');
        clear(bar, h('span', {}, r.existed ? '✓ It was already in your library — your place is kept there.' : '✓ Added to your library. Your place is kept on the server.'));
        setTimeout(() => bar.remove(), 4000);
      } catch (err) {
        btn.disabled = false;
        sel.disabled = false;
        msg.textContent = `Couldn’t add it: ${err.message}`;
      }
    } }, 'Add to library');
    const bar = h('div', { class: 'ebk-keep' }, h('span', { class: 'ebk-keep-icon', html: I.download }), msg, sel, btn,
      h('button', { class: 'ebk-tbtn small', 'aria-label': 'Not now', html: I.close, onclick: () => bar.remove() }));
    return bar;
  }
  addDownload() {
    const tools = this.reader?.querySelector('.ebk-tools');
    if (!tools || tools.querySelector('[aria-label=Download]') || !this.src.download) return;
    tools.append(h('a', { class: 'ebk-tbtn', title: 'Download', 'aria-label': 'Download', href: this.src.download, download: this.src.name || '', html: I.download }));
  }

  async read(src) {
    this.closeBook();
    this.src = src;
    this.win.setTitle(src.title);
    const bar = h('div', { class: 'ebk-loadbar' }, h('i'));
    const loading = h('div', { class: 'ebk-loading' }, h('div', { class: 'ebk-loading-book', html: appIcon.ebooks }), h('div', {}, `Opening ${src.title}…`), bar);
    this.reader = h('div', { class: `ebk-reader backdrop-${this.prefs.backdrop} paper-${this.prefs.paper}` }, loading);
    clear(this.main, this.reader);
    const book = bookFor(src);
    book.fit = this.prefs.fit || 'auto';
    this.book = book;
    let state = null;
    try {
      const [, s] = await Promise.all([book.load((p) => { bar.firstChild.style.width = `${Math.round(p * 100)}%`; }), api(`${src.base || ''}state`).catch(() => null)]);
      state = s?.books?.[src.key] || null;
    } catch (err) {
      if (this.book !== book) return;
      clear(this.reader, this.empty('😕', `This book couldn’t be opened: ${err.message}`, h('button', { class: 'btn', onclick: () => this.showLibrary() }, 'Back to the library')));
      return;
    }
    if (this.book !== book) return;
    this.state = state || { bookmarks: [] };
    this.state.bookmarks ||= [];
    this.buildReader();
    // Reading time for Stats: counted while the book is open, on screen, and pages are turning.
    this.lastActive = Date.now();
    this.readSecs = 0;
    clearInterval(this.readTimer);
    this.readTimer = setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - this.lastActive < 3 * 60e3) this.readSecs += 15;
      if (this.readSecs >= 60) this.reportReading();
    }, 15e3);
  }

  buildReader() {
    this.scrollCleanup?.();
    clearInterval(this.auto);
    this.auto = null;
    if (this.fb) { this.fb.destroy(); this.fb = null; this.laidOut = false; }
    if (this.keys) { window.removeEventListener('keydown', this.keys); this.keys = null; }
    if (this.prefs.layout === 'scroll') { buildScroll(this); return; }
    const book = this.book;
    const src = this.src;
    this.win.setTitle(`${book.title}${book.author ? ` — ${book.author}` : ''}`);
    // Top: back to the library, the title, where you are.
    this.whereEl = h('span', { class: 'ebk-where' });
    const top = h('div', { class: 'ebk-top' },
      h('button', { class: 'ebk-tbtn', title: 'Library', 'aria-label': 'Back to the library', html: I.library, onclick: () => this.showLibrary() }),
      h('div', { class: 'ebk-top-title' }, h('b', {}, book.title), book.author ? h('span', {}, book.author) : null),
      this.whereEl);
    // Links in a book are followed by the reader (tap), never by the browser.
    this.stage = h('div', { class: 'ebk-stage', onclick: (e) => { if (e.target.closest('a')) e.preventDefault(); else if (this.reading && !e.target.closest('.fb-book')) this.readingTap(e.clientX); } });
    const arrowL = h('button', { class: 'ebk-arrow left', 'aria-label': 'Previous page', html: I.back, onclick: () => this.fb?.prev() });
    const arrowR = h('button', { class: 'ebk-arrow right', 'aria-label': 'Next page', html: I.next, onclick: () => this.fb?.next() });
    this.arrows = [arrowL, arrowR];
    // Bottom: the page slider and the tools.
    this.slider = h('input', { type: 'range', class: 'ebk-slider', min: 0, max: 1, value: 0, 'aria-label': 'Page' });
    this.sliderTip = h('div', { class: 'ebk-slider-tip', hidden: true });
    this.slider.addEventListener('input', () => { this.sliderTip.hidden = false; this.sliderTip.textContent = this.pageText(Number(this.slider.value)); this.sliderTip.style.left = `${(this.slider.value / Math.max(1, this.slider.max)) * 100}%`; });
    this.slider.addEventListener('change', () => { this.sliderTip.hidden = true; this.fb?.go(Number(this.slider.value)); });
    const tool = (icon, label, fn, cls = '') => h('button', { class: `ebk-tbtn ${cls}`, title: label, 'aria-label': label, html: icon, onclick: fn });
    this.bmBtn = tool(I.bookmark, 'Bookmark this page', () => this.toggleBookmark(), 'ebk-bm');
    this.playBtn = tool(I.play, 'Turn pages automatically', () => this.toggleAuto());
    this.soundBtn = tool(this.prefs.sound ? I.sound : I.mute, 'Page-turn sound', () => { this.prefs.sound = !this.prefs.sound; savePrefs(this.prefs); this.fb.o.sound = this.prefs.sound; this.soundBtn.innerHTML = this.prefs.sound ? I.sound : I.mute; });
    this.modeBtn = tool(I.double, 'One page or two', () => this.cycleMode());
    const tools = h('div', { class: 'ebk-tools' },
      tool(I.toc, 'Contents', () => this.panel('toc')),
      tool(I.thumbs, 'Thumbnails', () => this.thumbs()),
      tool(I.search, 'Search', () => this.panel('search')),
      this.bmBtn,
      tool(svg('<path d="M6 3h12v18l-6-4-6 4z"/><path d="M9 8h6M9 12h4"/>'), 'Bookmarks', () => this.panel('bookmarks')),
      h('span', { class: 'ebk-tsep' }),
      tool(I.zoomOut, 'Zoom out', () => this.fb.setZoom(this.fb.zoom / 1.4)),
      tool(I.zoomIn, 'Zoom in', () => this.fb.setZoom(this.fb.zoom * 1.4)),
      h('span', { class: 'ebk-tsep' }),
      this.playBtn, this.soundBtn, this.modeBtn,
      book.reflows ? tool(I.text, 'Text and page', (e) => this.textSettings(e.currentTarget)) : tool(I.settings, 'Background', (e) => this.textSettings(e.currentTarget)),
      tool(I.full, 'Full screen', () => this.fullscreen()),
      this.lib?.books?.some((x) => x.id === src.key) ? (this.mineBtn = h('button', { class: `ebk-tbtn ebk-minebtn ${this.lib.books.find((x) => x.id === src.key).mine ? 'on' : ''}`, title: 'Mine: books you like, close at hand', 'aria-label': 'Add to Mine', onclick: () => this.toggleMine(this.lib.books.find((x) => x.id === src.key)) }, '♥')) : null,
      this.lib?.books?.some((x) => x.id === src.key) ? h('button', { class: 'ebk-tbtn ebk-kbtn', title: 'Send to Kindle', 'aria-label': 'Send to Kindle', onclick: () => kindleDialog(this, this.lib.books.find((x) => x.id === src.key)) }, '📲') : null,
      src.download ? h('a', { class: 'ebk-tbtn', title: 'Download', 'aria-label': 'Download', href: src.download, download: src.name || '', html: I.download }) : null);
    const bottom = h('div', { class: 'ebk-bottom' }, h('div', { class: 'ebk-slider-wrap' }, this.slider, this.sliderTip), tools);
    this.side = h('div', { class: 'ebk-side', hidden: true });
    this.strip = h('div', { class: 'ebk-strip', hidden: true });
    clear(this.reader, top, this.offerToKeep(), h('div', { class: 'ebk-mid' }, this.side, h('div', { class: 'ebk-stagewrap' }, this.stage, arrowL, arrowR), ), this.strip, bottom);
    this.reader.className = `ebk-reader backdrop-${this.prefs.backdrop} paper-${this.prefs.paper}${this.reading ? ' reading' : ''}`;

    // The flipbook. EPUB pages are laid out for the page size it settles on.
    let pending = null;
    const startPage = () => {
      const s = this.state;
      if (book.reflows && s.anchor) { const p = book.pageOfAnchor(s.anchor); if (p != null) return p; }
      return Math.min(s.page || 0, (book.count || 1) - 1);
    };
    const onResize = (size) => {
      this.size = size;
      if (!book.reflows) return;
      if (!this.fb) { pending = size; return; }
      const anchor = this.laidOut ? book.anchorOf(this.fb.page) : null;
      const count = book.paginate(size, this.prefs);
      const page = anchor ? book.pageOfAnchor(anchor) ?? 0 : startPage();
      this.laidOut = true;
      this.fb.reset(count, page);
      this.afterLayout();
    };
    this.fb = new Flipbook(this.stage, {
      count: book.reflows ? 1 : book.count,
      aspect: book.reflows ? 0.68 : book.aspect,
      mode: this.prefs.mode,
      sound: this.prefs.sound,
      hardCovers: book.hardCovers && (book.reflows || book.count > 2),
      renderPage: (i, size) => (book.reflows && !this.laidOut ? null : book.renderPage(i, size)),
      onResize,
      onChange: (page) => this.changed(page),
      onZoom: (z) => { this.reader.classList.toggle('zoomed', z > 1); if (book.setZoom) { book.setZoom(z); clearTimeout(this.zoomT); this.zoomT = setTimeout(() => this.fb.refreshPages(), 250); } },
      onTap: (page, e) => this.tap(e),
      onPlainTap: (e) => (this.reading ? this.readingTap(e.clientX) : false),
      tight: Boolean(this.reading),
    });
    if (book.reflows) onResize(pending || this.size);
    else { this.fb.reset(book.count, startPage()); this.afterLayout(); }
    this.keys = (e) => this.key(e);
    window.addEventListener('keydown', this.keys);
    this.reader.tabIndex = -1;
    this.reader.focus({ preventScroll: true });
  }

  afterLayout() {
    this.slider.max = String(Math.max(0, this.book.count - 1));
    this.updateMode();
    this.changed(this.fb.page);
    if (this.sideKind) this.panel(this.sideKind, true);
  }

  pageText(i) {
    const fb = this.fb;
    const book = this.book;
    const total = book.count;
    if (!fb?.isDouble) return `${book.pageLabel(i)} / ${total}`;
    const [l, r] = fb.pagesAt(fb.spreadOf(i));
    const labels = [l, r].filter((x) => x != null).map((x) => book.pageLabel(x));
    return `${labels.join('–')} / ${total}`;
  }

  changed(page) {
    if (!this.book || !this.fb) return;
    this.lastActive = Date.now();
    this.whereEl.textContent = this.pageText(page);
    this.slider.value = String(page);
    const [l, r] = this.fb.pagesAt(this.fb.spread);
    this.arrows[0].disabled = !this.fb.canGo(-1);
    this.arrows[1].disabled = !this.fb.canGo(1);
    const marked = this.state.bookmarks.some((b) => b.page === page || b.page === l || b.page === r);
    this.bmBtn.innerHTML = marked ? I.bookmarkOn : I.bookmark;
    this.bmBtn.classList.toggle('on', marked);
    this.strip.querySelectorAll('.ebk-thumb').forEach((t) => t.classList.toggle('on', [l, r].includes(Number(t.dataset.page))));
    if (!this.laidOut && this.book.reflows) return;
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => this.saveState(), 800);
  }

  saveState(extra = {}) {
    if (!this.src || !this.book || !this.fb) return;
    const book = this.book;
    const page = this.fb.page;
    const last = Math.max(1, book.count - 1);
    const body = { key: this.src.key, page, pages: book.count, progress: Math.min(1, page / last), title: book.title, author: book.author, format: book.format, ...(book.reflows ? { anchor: book.anchorOf(page) } : {}), finished: page >= last - 1, bookmarks: this.state.bookmarks, ...extra };
    Object.assign(this.state, body);
    api(`${this.src.base || ''}state`, { method: 'POST', body: JSON.stringify(body) }).catch(() => {});
  }

  // A tap on a page: links inside EPUB books.
  tap(e) {
    const a = e.target.closest?.('a[data-href], a[href^="http"]');
    if (a?.dataset.href === undefined && a) { window.open(a.href, '_blank', 'noopener'); return; }
    if (a && this.book.reflows) {
      e.preventDefault();
      const p = this.book.pageOfHref(a.dataset.href);
      if (p != null) this.fb.go(p);
    }
  }

  key(e) {
    if (!this.fb || !this.reader?.isConnected) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) { e.preventDefault(); this.fb.next(); } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) { e.preventDefault(); this.fb.prev(); } else if (e.key === 'Home') this.fb.go(0);
    else if (e.key === 'End') this.fb.go(this.book.count - 1);
    else if (e.key === '+' || e.key === '=') this.fb.setZoom(this.fb.zoom * 1.4);
    else if (e.key === '-') this.fb.setZoom(this.fb.zoom / 1.4);
    else if (e.key === 'Escape') {
      if (this.fb.zoom > 1) this.fb.setZoom(1);
      else if (this.reading) this.setReading(false);
      else if (!this.side.hidden || !this.strip.hidden) { this.closePanel(); this.strip.hidden = true; } else return;
      e.preventDefault();
    }
  }

  // --- Tools ---------------------------------------------------------------------------------

  cycleMode() {
    const order = ['auto', 'double', 'single'];
    this.prefs.mode = order[(order.indexOf(this.prefs.mode) + 1) % order.length];
    savePrefs(this.prefs);
    this.fb.setMode(this.prefs.mode);
    toast(this.prefs.mode === 'auto' ? 'One or two pages, to fit the window' : this.prefs.mode === 'double' ? 'Two pages side by side' : 'One page at a time', { timeout: 1800 });
    this.updateMode();
  }
  updateMode() {
    this.modeBtn.innerHTML = this.fb.isDouble ? I.double : I.single;
    this.modeBtn.title = `${this.prefs.mode === 'auto' ? 'Automatic' : this.prefs.mode === 'double' ? 'Two pages' : 'One page'} — change`;
  }

  toggleAuto() {
    if (this.auto) { clearInterval(this.auto); this.auto = null; this.playBtn.innerHTML = I.play; this.playBtn.classList.remove('on'); return; }
    this.playBtn.innerHTML = I.pause;
    this.playBtn.classList.add('on');
    this.auto = setInterval(() => { if (this.fb?.canGo(1)) this.fb.next(); else this.toggleAuto(); }, (this.prefs.autoSeconds || 6) * 1000);
  }

  // Full screen is a reading mode, like the Kindle app's: only the book, as large as the screen
  // allows. A tap in the middle shows or hides the controls, a tap near the left or right edge
  // turns the page. Escape, the button again, or leaving the browser's full screen ends it.
  fullscreen() { this.setReading(!this.reading); }
  setReading(on) {
    on = Boolean(on && this.reader);
    if (on === Boolean(this.reading)) return;
    this.reading = on;
    document.querySelector('.ebk-pop')?.remove();
    this.reader?.classList.toggle('reading', on);
    this.reader?.classList.remove('controls');
    this.reader?.querySelectorAll('[aria-label="Full screen"]').forEach((b) => b.classList.toggle('on', on));
    if (on) {
      if (!document.fullscreenElement) this.reader.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
      if (!this.fsWatch) {
        this.fsWatch = () => { if (!document.fullscreenElement && this.fsWasOn) this.setReading(false); this.fsWasOn = Boolean(document.fullscreenElement); };
        document.addEventListener('fullscreenchange', this.fsWatch);
      }
      navigator.wakeLock?.request('screen').then((l) => { this.wakeLock = l; }).catch(() => {});
      const seen = Number(localStorage.getItem('mediadesk.books.readingHint') || 0);
      if (seen < 3) { localStorage.setItem('mediadesk.books.readingHint', String(seen + 1)); toast('Reading mode', { body: 'Tap the middle for the controls, or the left and right edges to turn pages.', timeout: 3500 }); }
    } else {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      this.wakeLock?.release().catch(() => {});
      this.wakeLock = null;
    }
    if (this.fb) { this.fb.o.tight = on; requestAnimationFrame(() => this.fb?.resize(true)); }
  }
  // A plain tap in reading mode: the outer thirds turn the page, the middle shows the controls.
  readingTap(x) {
    if (!this.reading) return false;
    const r = this.stage?.getBoundingClientRect() || this.reader.getBoundingClientRect();
    const f = (x - r.left) / Math.max(1, r.width);
    const showing = this.reader.classList.contains('controls');
    if (showing || (f >= 0.3 && f <= 0.7) || !this.fb) { this.reader.classList.toggle('controls', !showing); return true; }
    if (f < 0.3) this.fb.prev(); else this.fb.next();
    return true;
  }

  toggleBookmark() {
    const fb = this.fb;
    const [l, r] = fb.pagesAt(fb.spread);
    const here = this.state.bookmarks.filter((b) => b.page === l || b.page === r || b.page === fb.page);
    if (here.length) {
      this.state.bookmarks = this.state.bookmarks.filter((b) => !here.includes(b));
      toast('Bookmark removed', { timeout: 1500 });
    } else {
      const page = r ?? l ?? fb.page;
      const ch = this.book.chapterOf?.(page);
      const label = ch != null ? `${this.book.chapters[ch].title || 'Chapter'} · page ${this.book.pageLabel(page)}` : `Page ${this.book.pageLabel(page)}`;
      this.state.bookmarks.push({ page, anchor: this.book.reflows ? this.book.anchorOf(page) : undefined, label, at: Date.now() });
      toast('Page bookmarked', { type: 'success', timeout: 1500 });
    }
    this.changed(fb.page);
    this.saveState();
    if (this.sideKind === 'bookmarks') this.panel('bookmarks', true);
  }

  // A side panel: contents, bookmarks or search.
  panel(kind, keep = false) {
    if (!keep && this.sideKind === kind && !this.side.hidden) { this.closePanel(); return; }
    this.sideKind = kind;
    this.side.hidden = false;
    this.reader.classList.add('side-open');
    const book = this.book;
    const title = { toc: 'Contents', bookmarks: 'Bookmarks', search: 'Search' }[kind];
    const body = h('div', { class: 'ebk-side-body' });
    clear(this.side, h('div', { class: 'ebk-side-head' }, h('b', {}, title), h('button', { class: 'ebk-tbtn', 'aria-label': 'Close', html: I.close, onclick: () => this.closePanel() })), body);
    const go = (p) => { this.fb.go(p); if (innerWidth < 760) this.closePanel(); };
    if (kind === 'toc') {
      const list = book.toc?.length ? book.toc : [];
      clear(body, list.length ? list.map((t) => h('button', { class: 'ebk-tocitem', style: { paddingLeft: `${12 + (t.level || 0) * 16}px` }, onclick: () => go(t.page) }, h('span', {}, t.label), h('i', {}, book.pageLabel(t.page))))
        : h('p', { class: 'muted small ebk-side-empty' }, 'This book has no contents list. Thumbnails show every page.'));
    } else if (kind === 'bookmarks') {
      const marks = [...this.state.bookmarks].map((b) => ({ ...b, page: book.reflows && b.anchor ? book.pageOfAnchor(b.anchor) ?? b.page : b.page })).sort((a, b) => a.page - b.page);
      clear(body, marks.length ? marks.map((b) => h('div', { class: 'ebk-bmitem' },
        h('button', { class: 'ebk-tocitem', onclick: () => go(b.page) }, h('span', {}, b.label || `Page ${book.pageLabel(b.page)}`), h('i', {}, book.pageLabel(b.page))),
        h('button', { class: 'ebk-tbtn small', 'aria-label': 'Remove bookmark', html: I.close, onclick: () => { this.state.bookmarks = this.state.bookmarks.filter((x) => x.at !== b.at); this.saveState(); this.changed(this.fb.page); this.panel('bookmarks', true); } })))
        : h('p', { class: 'muted small ebk-side-empty' }, 'No bookmarks yet. The bookmark button marks the page you’re on.'));
    } else {
      const input = h('input', { class: 'input', type: 'search', placeholder: book.format === 'cbz' ? 'Comics can’t be searched' : 'Search this book', value: this.searchQ || '', disabled: book.format === 'cbz' });
      const results = h('div', { class: 'ebk-results' });
      const run = async () => {
        const q = input.value.trim();
        this.searchQ = q;
        if (q.length < 2) { clear(results); if (book.highlight) { book.highlight = ''; this.fb.refreshPages(); } return; }
        clear(results, h('p', { class: 'muted small ebk-side-empty' }, 'Searching…'));
        const hits = await book.search(q, (p) => { results.firstChild && (results.firstChild.textContent = `Searching… ${Math.round(p * 100)}%`); });
        if (this.searchQ !== q) return;
        if (book.reflows) { book.highlight = q; this.fb.refreshPages(); }
        clear(results, h('p', { class: 'muted small ebk-side-empty' }, hits.length ? `${hits.length}${hits.length >= 300 ? '+' : ''} found` : 'Not found'),
          hits.map((r) => { const snip = h('span', {}, r.snippet); markText(snip, q); return h('button', { class: 'ebk-hit-item', onclick: () => go(r.page) }, h('i', {}, `${r.chapter ? `${r.chapter} · ` : ''}${book.pageLabel(r.page)}`), snip); }));
      };
      let t = null;
      input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 350); });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(t); run(); } });
      clear(body, input, results);
      if (this.searchQ) run();
      setTimeout(() => input.focus(), 50);
    }
  }
  closePanel() {
    this.side.hidden = true;
    this.sideKind = null;
    this.reader.classList.remove('side-open');
    if (this.book?.highlight) { this.book.highlight = ''; this.fb.refreshPages(); }
  }

  // Thumbnails of every page, along the bottom; the pages draw as they come into view.
  thumbs() {
    if (!this.strip.hidden) { this.strip.hidden = true; return; }
    const book = this.book;
    const fb = this.fb;
    const tw = 84;
    const th = Math.round(tw / (fb.W / fb.H));
    this.strip.hidden = false;
    this.strip.style.setProperty('--th', `${th}px`);
    const io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const el = en.target;
        io.unobserve(el);
        const i = Number(el.dataset.page);
        const inner = book.renderPage(i, { width: fb.W, height: fb.H, double: false });
        if (!inner) continue;
        const box = h('div', { class: 'ebk-thumb-page', style: { width: `${fb.W}px`, height: `${fb.H}px`, transform: `scale(${tw / fb.W})` } }, inner);
        el.querySelector('.ebk-thumb-img').append(box);
      }
    }, { root: this.strip, rootMargin: '0px 300px' });
    const items = [];
    for (let i = 0; i < book.count; i++) {
      const el = h('button', { class: 'ebk-thumb', dataset: { page: i }, onclick: () => fb.go(i) },
        h('div', { class: 'ebk-thumb-img', style: { width: `${tw}px`, height: `${th}px` } }), h('span', {}, book.pageLabel(i)));
      items.push(el);
      io.observe(el);
    }
    clear(this.strip, h('div', { class: 'ebk-strip-row' }, items));
    this.changed(fb.page);
    this.strip.querySelector('.ebk-thumb.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }

  // Text size, typeface, line spacing and page colour (EPUB); the background behind the book.
  textSettings(anchor) {
    document.querySelector('.ebk-pop')?.remove();
    const p = this.prefs;
    const book = this.book;
    const apply = (patch, relayout = true) => {
      Object.assign(p, patch);
      savePrefs(p);
      this.reader.className = `ebk-reader backdrop-${p.backdrop} paper-${p.paper}${this.restyleScroll ? ' ebk-scrollmode' : ''}${['side-open', 'reading', 'controls'].filter((c) => this.reader.classList.contains(c)).map((c) => ` ${c}`).join('')}`;
      if (relayout && this.restyleScroll) this.restyleScroll();
      else if (relayout && book.reflows && this.size && this.fb) {
        const anchorPos = book.anchorOf(this.fb.page);
        const count = book.paginate(this.size, p);
        this.fb.reset(count, book.pageOfAnchor(anchorPos) ?? 0);
        this.afterLayout();
      }
      draw();
    };
    const seg = (items, cur, fn) => h('div', { class: 'ebk-seg small' }, items.map(([v, l]) => h('button', { class: cur === v ? 'on' : '', onclick: () => fn(v) }, l)));
    const pop = h('div', { class: 'ebk-pop' });
    const setLayout = (v) => {
      if ((p.layout || 'flip') === v) return;
      if (this.fb) this.saveState();
      else this.scrollCleanup?.();
      Object.assign(p, { layout: v });
      savePrefs(p);
      pop.remove();
      this.buildReader();
    };
    // Page fit (PDFs and comics, whose pages can each be a different size).
    const setFit = (v) => { book.fit = v; apply({ fit: v }, false); if (this.fb) this.fb.refreshPages(); else this.restyleScroll?.(); };
    const fitRows = () => {
      const cur = p.fit || 'auto';
      if (!this.fb) {
        const v = cur === 'width' ? 'width' : 'page';
        return [h('div', { class: 'ebk-pop-row' }, h('span', {}, 'Page fit'), seg([['page', 'Whole page'], ['width', 'Fit width']], v, setFit)),
          h('p', { class: 'ebk-pop-note' }, v === 'width' ? 'Each page fills the width; scroll to see all of a tall page.' : 'Each page fits the screen’s height, so you see all of it at once.')];
      }
      return [h('div', { class: 'ebk-pop-row' }, h('span', {}, 'Page fit'), seg([['auto', 'Auto'], ['page', 'Whole'], ['width', 'Width'], ['height', 'Height']], cur, setFit)),
        h('p', { class: 'ebk-pop-note' }, { auto: 'Each page fills the page when its shape is close, and shows whole when it isn’t. Never stretched.', page: 'Every page shows whole, with a margin if its shape differs.', width: 'Pages fill the width; a taller page is trimmed top and bottom.', height: 'Pages fill the height; a wider page is trimmed at the sides.' }[cur])];
    };
    const draw = () => clear(pop,
      h('div', { class: 'ebk-pop-row' }, h('span', {}, 'Layout'), seg([['flip', 'Pages'], ['scroll', 'Scrolling']], p.layout || 'flip', setLayout)),
      book.reflows ? [
        h('div', { class: 'ebk-pop-row' }, h('span', {}, 'Text size'), h('div', { class: 'ebk-size' },
          h('button', { onclick: () => apply({ size: Math.max(12, p.size - 1) }) }, 'A−'), h('b', {}, `${p.size}`), h('button', { onclick: () => apply({ size: Math.min(32, p.size + 1) }) }, 'A+'))),
        h('div', { class: 'ebk-pop-row' }, h('span', {}, 'Typeface'), seg([['serif', 'Serif'], ['sans', 'Sans'], ['readable', 'Readable']], p.font, (v) => apply({ font: v }))),
        h('div', { class: 'ebk-pop-row' }, h('span', {}, 'Spacing'), seg([[1.35, 'Tight'], [1.55, 'Normal'], [1.8, 'Loose']], p.leading, (v) => apply({ leading: v }))),
        h('div', { class: 'ebk-pop-row' }, h('span', {}, 'Page'), seg([['white', 'White'], ['sepia', 'Sepia'], ['night', 'Night']], p.paper, (v) => apply({ paper: v }, false))),
      ] : null,
      !book.reflows ? fitRows() : null,
      h('div', { class: 'ebk-pop-row' }, h('span', {}, 'Background'), seg([['dark', 'Dark'], ['wood', 'Wood'], ['light', 'Light']], p.backdrop, (v) => apply({ backdrop: v }, false))),
      this.fb ? h('div', { class: 'ebk-pop-row' }, h('span', {}, 'Auto-flip'), seg([[3, '3s'], [6, '6s'], [10, '10s']], p.autoSeconds, (v) => { apply({ autoSeconds: v }, false); if (this.auto) { this.toggleAuto(); this.toggleAuto(); } })) : null);
    draw();
    const r = anchor.getBoundingClientRect();
    Object.assign(pop.style, { left: `${Math.max(8, Math.min(r.left + r.width / 2 - 150, innerWidth - 310))}px`, bottom: `${innerHeight - r.top + 10}px` });
    document.body.append(pop);
    const away = (e) => { if (!pop.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) { pop.remove(); document.removeEventListener('pointerdown', away, true); } };
    setTimeout(() => document.addEventListener('pointerdown', away, true));
  }

  reportReading() {
    const id = this.src?.key;
    if (this.readSecs > 0 && /^[0-9a-f]{16}$/.test(id || '')) post('session', { id, kind: 'read', seconds: this.readSecs }).catch(() => {});
    this.readSecs = 0;
  }
  closeBook() {
    this.setReading(false);
    clearInterval(this.readTimer);
    this.reportReading();
    if (this.fb) { this.saveState(); this.fb.destroy(); }
    this.scrollCleanup?.();
    try { this.book?.destroy?.(); } catch { /* already closed */ }
    clearInterval(this.auto);
    this.auto = null;
    if (this.keys) window.removeEventListener('keydown', this.keys);
    this.fb = null;
    this.book = null;
    this.laidOut = false;
    this.sideKind = null;
    this.searchQ = '';
    document.querySelector('.ebk-pop')?.remove();
  }
}

function fromKey(key) {
  const m = /^f:([^:]+):(.*)$/.exec(key);
  return m ? { root: m[1], path: m[2] } : null;
}

export { isBookName };
