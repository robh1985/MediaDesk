// Book Manager: converts and edits eBooks, comics and manga on the MediaDesk server (bookmanager.js).
//   • Convert: books from Books, Files or this device, then Kindle Comic Converter's options for comics and
//     manga (device, right to left, spreads, cropping, pictures, size) or Calibre's for other books. Presets
//     keep favourite settings. Each book becomes a job; several comics can be merged into one book.
//   • Jobs: the queue and history, with progress, the log, and the results: download, Send to Kindle,
//     save to Books, save to Files.
//   • Edit details: title, authors, series, cover and more, written into the book itself.
//   • Page editor: reorder, delete, rotate and split a comic's pages, choose the cover, merge chapters into
//     a volume or split a volume up.
// KCC (https://github.com/ciromattia/kcc) and kcc-cloud (https://github.com/NilsLeo/kcc-cloud) are ISC licensed;
// KCC runs on the server as a tool and no code is copied from either.

import { h, clear, toast, toastError, confirmDialog, formatBytes, timeAgo, spinner, emptyState, errorState } from '../../ui.js';
import { appIcon, icon } from '../../icons.js';
import { openApp } from '../../wm.js';
import { api, I, loadCss, dialog, uploadFile, extOf, kindOf, pickFromBooks, pickFromFiles, pickFromDevice, librarySource, deliverForm, pickFolder } from './shared.js';
import { optionsForm, summary, defaultsFor } from './options.js';
import { detailsView } from './details.js';
import { pagesView } from './pages.js';

const COMIC_IN = new Set(['cbz', 'cbr', 'cb7', 'cbt', 'zip', 'rar', '7z', 'pdf', 'epub']);
const BOOK_IN = new Set(['epub', 'mobi', 'azw', 'azw3', 'prc', 'fb2', 'txt', 'rtf', 'docx', 'odt', 'lit', 'pdf', 'html', 'htm', 'kepub', 'pdb', 'lrf', 'snb', 'tcr', 'pml', 'rb', 'cbz', 'cbr', 'cb7', 'cbc', 'chm', 'djvu', 'md', 'textile']);
const STATUS = { queued: ['Waiting', ''], running: ['Working', 'info'], done: ['Done', 'ok'], failed: ['Failed', 'bad'], cancelled: ['Cancelled', 'muted'] };
const isPhone = () => matchMedia('(max-width: 760px)').matches;

class BookManager {
  constructor(win, opts) {
    this.win = win;
    this.st = null;
    this.items = [];       // books waiting to be converted
    this.kind = 'kcc';     // kcc | calibre
    this.opts = { kcc: defaultsFor('kcc'), calibre: defaultsFor('calibre') };
    this.jobs = [];
    this.view = 'convert';
    this.root = h('div', { class: 'bm' });
    win.body.append(this.root);
    loadCss();
    this.load(opts);
    win.on('reopen', (o) => this.open(o));
    win.on('close', () => clearTimeout(this.pollTimer));
    // Books dropped on the window are uploaded and added.
    this.root.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); this.root.classList.add('drop'); } });
    this.root.addEventListener('dragleave', (e) => { if (e.target === this.root) this.root.classList.remove('drop'); });
    this.root.addEventListener('drop', (e) => { this.root.classList.remove('drop'); if (!e.dataTransfer?.files?.length) return; e.preventDefault(); this.show('convert'); this.addUploads([...e.dataTransfer.files]); });
  }

  async load(opts) {
    clear(this.root, spinner());
    try {
      this.st = await api('status');
      const last = JSON.parse(localStorage.getItem('mediadesk.bookmanager.last') || 'null');
      if (last?.kcc) this.opts.kcc = { ...this.opts.kcc, ...last.kcc, title: '', author: '' };
      if (last?.calibre) this.opts.calibre = { ...this.opts.calibre, ...last.calibre, title: '', authors: '', series: '', seriesIndex: '' };
    } catch (err) { clear(this.root, errorState(err, () => this.load(opts))); return; }
    this.layout();
    this.open(opts);
    this.pollJobs();
  }
  rememberOpts() { try { localStorage.setItem('mediadesk.bookmanager.last', JSON.stringify(this.opts)); } catch { /* full */ } }

  // Opened from another app: a book from Books or Files, to convert, edit or page-edit.
  async open(opts = {}) {
    if (!this.st) return;
    let item = null;
    if (opts.bookId) {
      try {
        const lib = await (await import('./shared.js')).library(true);
        const b = lib.books.find((x) => x.id === opts.bookId);
        if (b) item = librarySource(b);
      } catch { /* shown below */ }
      if (!item) toast('That book isn’t in the library any more', { type: 'error' });
    } else if (opts.root != null && opts.path) {
      item = { source: { type: 'shared', root: opts.root, path: opts.path }, name: opts.name || opts.path.split('/').pop(), label: (opts.name || opts.path.split('/').pop()).replace(/(\.kepub)?\.[^.]+$/i, ''), author: '' };
    }
    if (item) {
      if (opts.mode === 'details') { this.show('details'); this.details?.setBook(item); return; }
      if (opts.mode === 'pages') { this.show('pages'); this.pages?.openBooks([item]); return; }
      this.addItems([item]);
      this.show('convert');
      return;
    }
    if (opts.view) this.show(opts.view);
  }

  layout() {
    const nav = h('nav', { class: 'bm-nav' });
    this.navBtns = {};
    for (const [id, label, ic] of [['convert', 'Convert', I.convert], ['jobs', 'Jobs', I.jobs], ['details', 'Edit details', I.details], ['pages', 'Page editor', I.pages]]) {
      const b = h('button', { class: 'bm-nav-btn', onclick: () => this.show(id) }, h('span', { html: ic }), h('span', { class: 'bm-nav-label' }, label), id === 'jobs' ? (this.jobBadge = h('span', { class: 'bm-nav-count' })) : null);
      this.navBtns[id] = b;
      nav.append(b);
    }
    nav.append(h('div', { class: 'bm-nav-space' }), h('button', { class: 'bm-nav-btn', title: 'Tools and settings', onclick: () => this.settingsDialog() }, h('span', { html: I.gear }), h('span', { class: 'bm-nav-label' }, 'Tools')));
    this.content = h('div', { class: 'bm-content' });
    this.views = {};
    clear(this.root, nav, this.content);
    this.show(this.view);
  }
  show(id) {
    this.view = id;
    for (const [k, b] of Object.entries(this.navBtns || {})) b.classList.toggle('active', k === id);
    if (!this.content) return;
    // Views keep what's in them while you look at another.
    if (!this.views[id]) {
      if (id === 'convert') this.views[id] = this.convertView();
      if (id === 'jobs') this.views[id] = this.jobsView();
      if (id === 'details') { this.details = detailsView(this); this.views[id] = this.details.el; }
      if (id === 'pages') { this.pages = pagesView(this); this.views[id] = this.pages.el; }
    }
    const changed = this.content.firstChild !== this.views[id];
    clear(this.content, this.views[id]);
    if (changed) this.content.scrollTop = 0;
    if (id === 'jobs') this.drawJobs();
  }

  // --- Convert ---------------------------------------------------------------------------------------
  toolNotice() {
    const t = this.st.tools;
    const notes = [];
    if (!t.kcc) notes.push(h('div', { class: 'notice bm-notice' }, h('b', {}, 'Kindle Comic Converter (KCC) isn’t installed on the server, '), 'so comics and manga can’t be converted yet. ', this.st.canChange ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); this.settingsDialog(); } }, 'How to add it') : 'Ask an admin to add it (Settings → Book Manager).'));
    if (t.kcc && t.kccTest && !t.kccTest.ok) notes.push(h('div', { class: 'notice bm-notice' }, h('b', {}, 'KCC is installed but its test conversion failed, '), 'so comic conversions will probably fail too. ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); this.settingsDialog(); } }, 'See why')));
    if (!t.calibre) notes.push(h('div', { class: 'notice bm-notice' }, h('b', {}, 'Calibre isn’t installed on the server, '), 'so other eBooks can’t be converted and AZW3/MOBI comics need KindleGen.'));
    if (this.st.mock) notes.push(h('div', { class: 'notice bm-notice' }, 'Demo mode: conversions pretend, and make a copy of the book.'));
    return notes;
  }
  convertView() {
    const el = h('div', { class: 'bm-view bm-convert' });
    this.itemsEl = h('div', { class: 'bm-items' });
    this.mergeRow = h('label', { class: 'check bm-merge' });
    this.kindEl = h('div', { class: 'bm-seg', role: 'tablist' });
    this.optsHost = h('div', {});
    this.presetsEl = h('div', { class: 'bm-presets' });
    this.deliverHost = h('div', {});
    const go = h('button', { class: 'btn btn-primary btn-lg', onclick: () => this.convert(go) }, h('span', { html: I.convert }), 'Convert');
    this.goBtn = go;
    el.append(
      h('div', { class: 'bm-head' }, h('h2', {}, 'Convert'), h('p', { class: 'muted small' }, 'Comics and manga are made ready for your e-reader by Kindle Comic Converter; other eBooks are converted by Calibre. Drop files here to add them.')),
      ...this.toolNotice(),
      h('section', { class: 'bm-card' },
        h('div', { class: 'bm-card-head' }, h('h3', {}, 'Books'), h('div', { class: 'bm-add' },
          h('button', { class: 'btn btn-sm', onclick: () => this.addFromBooks() }, h('span', { html: I.books }), 'From Books'),
          this.st.files ? h('button', { class: 'btn btn-sm', onclick: () => this.addFromFiles() }, h('span', { html: I.folder }), 'From Files') : null,
          h('button', { class: 'btn btn-sm', onclick: async () => this.addUploads(await pickFromDevice()) }, h('span', { html: I.upload }), 'From this device'))),
        this.itemsEl, this.mergeRow),
      h('section', { class: 'bm-card' }, h('div', { class: 'bm-card-head' }, h('h3', {}, 'Settings'), this.presetsEl), this.kindEl, this.optsHost),
      h('section', { class: 'bm-card' }, h('div', { class: 'bm-card-head' }, h('h3', {}, 'When it’s done')), this.deliverHost),
      h('div', { class: 'bm-go' }, go));
    this.drawItems();
    this.drawKind();
    this.deliver = deliverForm(this.st, { kindle: true });
    this.deliverHost.append(this.deliver.el);
    return el;
  }
  drawItems() {
    if (!this.itemsEl) return;
    clear(this.itemsEl, this.items.length ? this.items.map((it, i) => {
      const ext = it.dir ? 'folder' : extOf(it.name);
      const ok = this.kind === 'kcc' ? it.dir || COMIC_IN.has(ext) : !it.dir && BOOK_IN.has(ext);
      return h('div', { class: `bm-item ${ok ? '' : 'bad'}`, title: ok ? '' : this.kind === 'kcc' ? 'KCC can’t convert this kind of file' : 'Calibre can’t convert this kind of file' },
        h('span', { class: 'bm-fmt' }, ext.toUpperCase()),
        h('span', { class: 'bm-item-name' }, h('b', {}, it.label), h('span', { class: 'muted small' }, it.uploading != null ? `Uploading… ${Math.round(it.uploading * 100)}%` : [it.name, it.author, it.source?.type === 'library' ? 'in Books' : it.source?.type === 'shared' ? 'in Files' : 'uploaded'].filter(Boolean).join(' · '))),
        h('span', { class: 'bm-item-moves' },
          h('button', { class: 'btn btn-icon btn-ghost btn-sm', title: 'Earlier', html: I.left, style: { transform: 'rotate(90deg)' }, disabled: i === 0, onclick: () => { [this.items[i - 1], this.items[i]] = [this.items[i], this.items[i - 1]]; this.drawItems(); } }),
          h('button', { class: 'btn btn-icon btn-ghost btn-sm', title: 'Remove', html: I.x, onclick: () => { this.items.splice(i, 1); this.drawItems(); this.autoKind(); } })));
    }) : h('div', { class: 'bm-empty-drop' }, h('span', { html: I.upload }), h('span', {}, 'Add books from Books, Files or this device, or drop them here.')));
    if (this.items.length > 1 && this.kind === 'kcc') {
      if (!this.mergeBox) this.mergeBox = h('input', { type: 'checkbox' });
      clear(this.mergeRow, this.mergeBox, h('span', {}, 'Merge them into one book', h('span', { class: 'muted small' }, ' (in this order: chapters into a volume)')));
      this.mergeRow.hidden = false;
    } else this.mergeRow.hidden = true;
  }
  addItems(list) {
    for (const it of list) if (!this.items.some((x) => JSON.stringify(x.source) === JSON.stringify(it.source))) this.items.push(it);
    this.drawItems();
    this.autoKind();
  }
  // Comics go to KCC and other books to Calibre, unless someone picked.
  autoKind() {
    if (this.kindPicked || !this.items.length) return;
    const kinds = new Set(this.items.map((it) => kindOf(it.name, it.dir)));
    const want = kinds.has('comic') || (kinds.size === 1 && kinds.has('either') && this.items.some((it) => extOf(it.name) === 'cbz')) ? 'kcc' : kinds.has('book') ? 'calibre' : this.kind;
    if (want !== this.kind) { this.kind = want; this.drawKind(); this.drawItems(); }
  }
  async addFromBooks() {
    const picked = await pickFromBooks({ filter: (b) => COMIC_IN.has(extOf(b.path)) || BOOK_IN.has(extOf(b.path)) });
    this.addItems(picked.map(librarySource));
  }
  async addFromFiles() {
    const it = await pickFromFiles({ accept: (n) => COMIC_IN.has(extOf(n)) || BOOK_IN.has(extOf(n)) });
    if (it) this.addItems([it]);
  }
  async addUploads(files) {
    for (const f of files) {
      const it = { source: null, name: f.name, label: f.name.replace(/(\.kepub)?\.[^.]+$/i, ''), author: '', uploading: 0 };
      this.items.push(it);
      this.drawItems();
      this.autoKind();
      try {
        const r = await uploadFile(f, null, (p) => { it.uploading = p; this.drawItems(); });
        it.source = { type: 'upload', id: r.id };
        delete it.uploading;
      } catch (err) {
        this.items = this.items.filter((x) => x !== it);
        toastError(err, `${f.name} wasn’t uploaded`);
      }
      this.drawItems();
    }
  }
  drawKind() {
    if (!this.kindEl) return;
    clear(this.kindEl, [['kcc', 'Comics and manga (KCC)'], ['calibre', 'eBooks (Calibre)']].map(([k, l]) => h('button', { class: `bm-seg-btn ${this.kind === k ? 'active' : ''}`, onclick: () => { this.kindPicked = true; this.kind = k; this.drawKind(); this.drawItems(); } }, l)));
    this.form = optionsForm(this.kind, this.st, this.opts[this.kind], (o) => { this.opts[this.kind] = o; this.rememberOpts(); });
    clear(this.optsHost, this.form.el);
    this.drawPresets();
  }
  drawPresets() {
    const mine = (this.st.presets || []).filter((p) => p.kind === this.kind);
    const sel = h('select', { class: 'input input-sm', title: 'Presets' }, h('option', { value: '' }, mine.length ? 'Presets…' : 'No presets yet'), mine.map((p, i) => h('option', { value: String(i) }, p.name)));
    sel.onchange = () => { const p = mine[Number(sel.value)]; if (p) { this.form.set(p.options); toast(`Using “${p.name}”`, { type: 'success', timeout: 1500 }); } sel.value = ''; };
    const saveBtn = h('button', { class: 'btn btn-sm', onclick: () => this.savePreset() }, 'Save as preset');
    const delBtn = mine.length ? h('button', { class: 'btn btn-sm btn-ghost', title: 'Delete a preset', html: I.trash, onclick: () => this.deletePreset() }) : null;
    clear(this.presetsEl, sel, saveBtn, delBtn);
  }
  async savePreset() {
    const name = await dialog('Save these settings as a preset', (body, done) => {
      const input = h('input', { class: 'input', placeholder: 'For example Kindle manga', maxlength: 80 });
      body.append(h('p', { class: 'muted small' }, summary(this.kind, this.form.read(), this.st)), input,
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'), h('button', { class: 'btn btn-primary', onclick: () => done(input.value.trim() || null) }, 'Save')));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(input.value.trim() || null); });
      setTimeout(() => input.focus(), 30);
    });
    if (!name) return;
    const o = { ...this.form.read() };
    for (const k of ['title', 'author', 'authors', 'series', 'seriesIndex']) delete o[k];
    const list = (this.st.presets || []).filter((p) => !(p.kind === this.kind && p.name === name));
    list.push({ name, kind: this.kind, options: o });
    try { this.st.presets = (await api('presets', { method: 'POST', body: { presets: list } })).presets; this.drawPresets(); toast('Preset saved', { type: 'success', timeout: 1500 }); } catch (err) { toastError(err, 'Not saved'); }
  }
  async deletePreset() {
    const mine = (this.st.presets || []).filter((p) => p.kind === this.kind);
    const which = await dialog('Delete a preset', (body, done) => body.append(...mine.map((p) => h('button', { class: 'btn bm-wide-btn', onclick: () => done(p) }, h('span', { html: I.trash }), p.name))));
    if (!which) return;
    try { this.st.presets = (await api('presets', { method: 'POST', body: { presets: this.st.presets.filter((p) => p !== which) } })).presets; this.drawPresets(); } catch (err) { toastError(err, 'Not deleted'); }
  }
  async convert(btn) {
    if (!this.items.length) { toast('Add a book first', { type: 'error' }); return; }
    if (this.items.some((it) => it.uploading != null)) { toast('Wait for the uploads to finish', { type: 'error' }); return; }
    if (this.kind === 'kcc' && !this.st.tools.kcc) { toast('KCC isn’t installed on the server', { body: 'See Tools', type: 'error' }); return; }
    if (this.kind === 'calibre' && !this.st.tools.calibre) { toast('Calibre isn’t installed on the server', { type: 'error' }); return; }
    btn.disabled = true;
    try {
      const r = await api('jobs', { method: 'POST', body: { kind: this.kind, sources: this.items.map((it) => it.source), options: this.form.read(), merge: Boolean(this.mergeBox?.checked && !this.mergeRow.hidden), deliver: this.deliver.read() } });
      toast(r.jobs.length === 1 ? `Converting ${r.jobs[0].title}` : `${r.jobs.length} books queued`, { type: 'success', icon: appIcon.bookmanager, timeout: 2500 });
      this.items = [];
      if (this.mergeBox) this.mergeBox.checked = false;
      this.form.patch(this.kind === 'kcc' ? { title: '', author: '' } : { title: '', authors: '', series: '', seriesIndex: '' });
      this.drawItems();
      this.show('jobs');
      this.pollJobs(true);
    } catch (err) { toastError(err, 'Not converted'); } finally { btn.disabled = false; }
  }

  // --- Jobs ------------------------------------------------------------------------------------------
  jobsView() {
    this.filter = 'all';
    this.jobsList = h('div', { class: 'bm-jobs' });
    this.filterEl = h('div', { class: 'bm-seg bm-seg-sm' });
    return h('div', { class: 'bm-view' },
      h('div', { class: 'bm-head bm-head-row' }, h('h2', {}, 'Jobs'), this.filterEl, h('button', { class: 'btn btn-sm', onclick: () => this.clearFinished() }, 'Clear finished')),
      h('p', { class: 'muted small' }, `Results are kept for ${this.st.settings.keepDays || 7} days.`),
      this.jobsList);
  }
  async pollJobs(now = false) {
    clearTimeout(this.pollTimer);
    if (!this.root.isConnected && this.jobs.length) return;
    try {
      const prev = new Map(this.jobs.map((j) => [j.id, j.status]));
      const r = await api('jobs');
      this.jobs = r.jobs;
      for (const j of this.jobs) {
        const was = prev.get(j.id);
        if (was && was !== j.status && (j.status === 'done' || j.status === 'failed')) {
          toast(j.status === 'done' ? `${j.title} is ready` : `${j.title} failed`, { body: j.status === 'done' ? (j.delivered || []).join('. ') : j.error, type: j.status === 'done' ? 'success' : 'error', icon: appIcon.bookmanager, action: this.view !== 'jobs' ? { label: 'Jobs', onClick: () => this.show('jobs') } : null });
        }
      }
      this.drawJobs();
    } catch { /* try again shortly */ }
    const busy = this.jobs.some((j) => j.status === 'running' || j.status === 'queued');
    if (this.root.isConnected) this.pollTimer = setTimeout(() => this.pollJobs(), busy ? 1500 : 15000);
    void now;
  }
  drawJobs() {
    const active = this.jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;
    if (this.jobBadge) { this.jobBadge.textContent = active ? String(active) : ''; this.jobBadge.hidden = !active; }
    if (!this.jobsList || this.view !== 'jobs') return;
    const counts = { all: this.jobs.length, active, done: this.jobs.filter((j) => j.status === 'done').length, failed: this.jobs.filter((j) => j.status === 'failed' || j.status === 'cancelled').length };
    clear(this.filterEl, [['all', 'All'], ['active', 'Working'], ['done', 'Done'], ['failed', 'Failed']].map(([k, l]) => h('button', { class: `bm-seg-btn ${this.filter === k ? 'active' : ''}`, onclick: () => { this.filter = k; this.drawJobs(); } }, l, counts[k] ? h('span', { class: 'muted' }, ` ${counts[k]}`) : null)));
    const shown = this.jobs.filter((j) => this.filter === 'all' || (this.filter === 'active' ? ['running', 'queued'].includes(j.status) : this.filter === 'done' ? j.status === 'done' : ['failed', 'cancelled'].includes(j.status)));
    // Keep open logs and scroll position: redraw cards in place.
    clear(this.jobsList, shown.length ? shown.map((j) => this.jobCard(j)) : emptyState(this.jobs.length ? 'Nothing here' : 'No jobs yet', this.jobs.length ? '' : 'Convert a book, edit its details or its pages, and it appears here.'));
  }
  jobCard(j) {
    const [label, cls] = STATUS[j.status] || [j.status, ''];
    const kindLabel = { kcc: 'KCC', calibre: 'Calibre', meta: 'Details', pages: 'Pages' }[j.kind] || j.kind;
    const what = j.kind === 'kcc' ? summary('kcc', { profile: j.profile, format: j.format }, this.st) : j.kind === 'calibre' ? String(j.format).toUpperCase() : j.kind === 'pages' ? 'CBZ' : '';
    const outs = j.status === 'done' ? h('div', { class: 'bm-outs' }, j.outputs.map((o) => this.outputRow(j, o))) : null;
    return h('div', { class: `bm-job st-${j.status}` },
      h('div', { class: 'bm-job-top' },
        h('div', { class: 'bm-job-title' }, h('b', {}, j.title), h('span', { class: 'muted small' }, [kindLabel, what, j.inputs.length > 1 ? `${j.inputs.length} books` : '', j.mine ? '' : j.owner, timeAgo(j.created)].filter(Boolean).join(' · '))),
        h('span', { class: `badge ${cls ? `badge-${cls}` : ''}` }, label),
        h('div', { class: 'bm-job-actions' },
          ['queued', 'running'].includes(j.status) ? h('button', { class: 'btn btn-sm btn-ghost', title: 'Cancel', onclick: () => this.jobAct(j, 'cancel') }, h('span', { html: I.stop }), 'Cancel') : null,
          ['failed', 'cancelled'].includes(j.status) ? h('button', { class: 'btn btn-sm', onclick: () => this.jobAct(j, 'retry') }, h('span', { html: I.retry }), 'Try again') : null,
          h('button', { class: 'btn btn-sm btn-ghost btn-icon', title: 'Log', html: I.log, onclick: () => this.showLog(j) }),
          !['queued', 'running'].includes(j.status) ? h('button', { class: 'btn btn-sm btn-ghost btn-icon', title: 'Remove', html: I.trash, onclick: () => this.removeJob(j) }) : null)),
      ['queued', 'running'].includes(j.status) ? h('div', { class: 'bm-job-progress' }, h('div', { class: 'progress' }, h('div', { class: 'progress-fill', style: { width: `${Math.round((j.progress || 0) * 100)}%` } })), h('span', { class: 'muted small' }, j.stage || '')) : null,
      j.status === 'failed' ? h('div', { class: 'bm-job-error small' }, j.error) : null,
      (j.delivered || []).length ? h('div', { class: 'small muted bm-job-delivered' }, j.delivered.join(' · ')) : null,
      outs);
  }
  outputRow(j, o) {
    const url = `/portal/bookmanager/jobs/${j.id}/out/${o.n}`;
    const st = this.st;
    const acts = [
      h('a', { class: 'btn btn-sm', href: url, download: o.name }, h('span', { html: I.download }), 'Download'),
      st.kindle?.length ? h('button', { class: 'btn btn-sm', onclick: () => this.sendKindle(j, o) }, h('span', { html: I.kindle }), 'Send to Kindle') : null,
      st.canLibrary ? h('button', { class: 'btn btn-sm', onclick: () => this.toLibrary(j, o) }, h('span', { html: I.books }), 'Save to Books') : null,
      st.files ? h('button', { class: 'btn btn-sm', onclick: () => this.toFiles(j, o) }, h('span', { html: I.folder }), 'Save to Files') : null,
      j.canReplace && j.outputs.length === 1 ? h('button', { class: 'btn btn-sm', onclick: () => this.replace(j, o) }, 'Replace the original') : null,
    ];
    return h('div', { class: 'bm-out' }, h('span', { class: 'bm-fmt' }, extOf(o.name).toUpperCase()), h('span', { class: 'bm-out-name' }, o.name, h('span', { class: 'muted small' }, ` ${formatBytes(o.size)}`)), h('span', { class: 'bm-out-acts' }, acts));
  }
  async jobAct(j, act) {
    try { await api(`jobs/${j.id}/${act}`, { method: 'POST', body: {} }); this.pollJobs(true); } catch (err) { toastError(err); }
  }
  async removeJob(j) {
    try { await api(`jobs/${j.id}`, { method: 'DELETE' }); this.jobs = this.jobs.filter((x) => x !== j); this.drawJobs(); } catch (err) { toastError(err); }
  }
  async clearFinished() {
    const done = this.jobs.filter((j) => ['done', 'failed', 'cancelled'].includes(j.status) && j.mine);
    if (!done.length) return;
    const ok = await confirmDialog({ title: `Remove ${done.length} finished job${done.length === 1 ? '' : 's'}?`, message: 'Their files are deleted from the server. Books already saved to Books or Files stay there.', confirm: 'Remove', danger: true });
    if (!ok) return;
    for (const j of done) await api(`jobs/${j.id}`, { method: 'DELETE' }).catch(() => {});
    this.pollJobs(true);
  }
  async showLog(j) {
    await dialog(`Log: ${j.title}`, (body) => {
      const pre = h('pre', { class: 'bm-log' }, 'Loading…');
      body.append(pre);
      const load = async () => {
        try {
          const r = await api(`jobs/${j.id}`);
          const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 20;
          pre.textContent = r.log.length ? r.log.join('\n') : 'Nothing yet.';
          if (atEnd) pre.scrollTop = pre.scrollHeight;
          if (['queued', 'running'].includes(r.job.status) && pre.isConnected) setTimeout(load, 1500);
        } catch (err) { pre.textContent = err.message; }
      };
      load();
    }, { wide: true });
  }
  async sendKindle(j, o) {
    const devs = this.st.kindle;
    let to = devs.map((d) => d.email);
    if (devs.length > 1) {
      to = await dialog('Send to which Kindle?', (body, done) => {
        const boxes = devs.map((d) => ({ d, el: h('input', { type: 'checkbox', checked: devs.length === 1 }) }));
        body.append(...boxes.map((b) => h('label', { class: 'check bm-block' }, b.el, `${b.d.name || 'Kindle'}`, h('span', { class: 'muted small' }, ` ${b.d.email}`))),
          h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'), h('button', { class: 'btn btn-primary', onclick: () => done(boxes.filter((b) => b.el.checked).map((b) => b.d.email)) }, 'Send')));
      });
      if (!to?.length) return;
    }
    toast(`Sending ${o.name}…`, { timeout: 2000 });
    try { const r = await api(`jobs/${j.id}/out/${o.n}/kindle`, { method: 'POST', body: { to } }); toast('Sent to Kindle', { body: `${r.name} to ${r.to}${r.demo ? ' (demo: nothing was really sent)' : ''}`, type: 'success', icon: appIcon.bookmanager }); } catch (err) { toastError(err, 'Not sent'); }
  }
  async toLibrary(j, o) {
    const folder = await dialog('Save to Books', (body, done) => {
      const input = h('input', { class: 'input', placeholder: 'Folder in the library (blank for the top)', list: 'bm-lib-folders2' });
      const dl = h('datalist', { id: 'bm-lib-folders2' });
      import('./shared.js').then((m) => m.library()).then((l) => clear(dl, (l.folders || []).map((f) => h('option', { value: f })))).catch(() => {});
      body.append(h('p', { class: 'muted small' }, `${o.name} is copied into your books folder.`), input, dl,
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'), h('button', { class: 'btn btn-primary', onclick: () => done({ folder: input.value.trim() }) }, 'Save')));
    });
    if (!folder) return;
    try { const r = await api(`jobs/${j.id}/out/${o.n}/library`, { method: 'POST', body: folder }); toast('Saved to Books', { body: `${r.folder ? `${r.folder}/` : ''}${r.name}`, type: 'success', action: { label: 'Open Books', onClick: () => openApp('ebooks') } }); } catch (err) { toastError(err, 'Not saved'); }
  }
  async toFiles(j, o) {
    const f = await pickFolder(`Save ${o.name} in this folder`, o.name);
    if (!f) return;
    try { const r = await api(`jobs/${j.id}/out/${o.n}/files`, { method: 'POST', body: { root: f.root, path: f.path } }); toast('Saved', { body: `${r.name} in ${f.label}`, type: 'success' }); } catch (err) { toastError(err, 'Not saved'); }
  }
  async replace(j, o) {
    const ok = await confirmDialog({ title: 'Replace the book in Books?', message: `The library’s copy of ${j.inputs[0]?.label || 'this book'} is replaced by ${o.name}. The old file is kept on the server for 30 days, in case.`, confirm: 'Replace' });
    if (!ok) return;
    try { const r = await api(`jobs/${j.id}/out/${o.n}/replace`, { method: 'POST', body: {} }); toast('Replaced', { body: r.name, type: 'success' }); } catch (err) { toastError(err, 'Not replaced'); }
  }

  // --- Tools and settings ----------------------------------------------------------------------------
  async settingsDialog() {
    await dialog('Tools and settings', (body, done) => { renderToolsInto(body, this.st, (st) => { this.st = st; this.views = {}; this.layout(); }, done); }, { wide: true });
  }
}

// What's installed and how to add what isn't; settings for admins and parents. Used by the app and by Settings.
export function renderToolsInto(container, st, onChange, close) {
  const t = st.tools;
  const row = (ok, name, what, how) => h('div', { class: 'bm-tool' }, h('span', { class: `bm-tool-ok ${ok ? 'yes' : ''}`, html: ok ? I.check : I.x }), h('div', {}, h('b', {}, name), ` — ${what}`, !ok && how ? h('div', { class: 'muted small' }, how) : null));
  const s = st.settings;
  const parts = [
    h('h4', {}, 'On the server'),
    row(t.kcc, `Kindle Comic Converter${t.kccVersion ? ` ${t.kccVersion}` : ''}`, 'converts comics and manga (needed for Comics and manga).', h('span', {}, 'Windows: download the command-line ', h('b', {}, 'kcc_c2e'), ' .exe from ', h('a', { href: 'https://github.com/ciromattia/kcc/releases', target: '_blank', rel: 'noopener' }, 'KCC’s releases'), ' and put its full path below. Docker: the image includes it. Elsewhere: install KCC and put kcc-c2e on the PATH, or the path of kcc-c2e.py.')),
    t.kcc && t.kccTest ? (t.kccTest.ok ? row(true, 'KCC test conversion', 'a two-page test comic converted, so KCC works on this server.') : h('div', { class: 'bm-tool' }, h('span', { class: 'bm-tool-ok bad', html: I.x }), h('div', {}, h('b', {}, 'KCC test conversion failed'), ` — ${t.kccTest.error || 'see the log'}`,
      h('div', { class: 'muted small' }, 'KCC starts but can’t convert. Check that the .exe is KCC’s command-line one (kcc_c2e, not the KCC window app), and that 7-Zip is set up (Settings → Files).'),
      t.kccTest.log?.length ? h('details', {}, h('summary', { class: 'small' }, 'KCC’s output'), h('pre', { class: 'bm-log' }, t.kccTest.log.join('\n'))) : null))) : null,
    row(t.calibre, 'Calibre', 'converts other eBooks, makes AZW3/MOBI comics when KindleGen isn’t there, and writes book details.', 'Install Calibre on the server (Settings → Books has the details).'),
    row(t.sevenZip, '7-Zip', 'opens CBR, CB7 and CBT comics.', 'Settings → Files.'),
    row(t.kindlegen, 'KindleGen', 'lets KCC make MOBI/AZW3 itself (optional; Calibre is used otherwise).', 'Install Kindle Previewer 3 (it includes kindlegen.exe), or put kindlegen on the PATH, then set its path below.'),
    row(t.kfx, 'KFX Output plugin', 'makes KFX books for the newest Kindles (optional).', 'In Calibre: Preferences → Plugins → Get new plugins → KFX Output. It also needs Kindle Previewer 3.'),
  ];
  const kcc = h('input', { class: 'input', value: s.kccPath || '', placeholder: s.found?.kcc ? `Found: ${s.found.kcc}` : 'For example C:\\Tools\\kcc_c2e_9.4.exe', disabled: !st.canChange || st.mock, spellcheck: 'false' });
  const kg = h('input', { class: 'input', value: s.kindlegenPath || '', placeholder: s.found?.kindlegen ? `Found: ${s.found.kindlegen}` : 'Optional', disabled: !st.canChange || st.mock, spellcheck: 'false' });
  const conc = h('select', { class: 'input', disabled: !st.canChange }, [1, 2, 3, 4].map((n) => h('option', { value: n, selected: Number(s.concurrency) === n }, n === 1 ? 'One at a time' : `${n} at a time`)));
  const keep = h('input', { class: 'input', type: 'number', min: 1, max: 365, value: s.keepDays || 7, disabled: !st.canChange });
  const save = h('button', { class: 'btn btn-primary', disabled: !st.canChange }, h('span', { html: icon.check }), 'Save and check again');
  const recheck = h('button', { class: 'btn' }, 'Check again');
  save.onclick = async () => {
    save.disabled = true;
    try { const next = await api('settings', { method: 'POST', body: { ...(st.mock ? {} : { kccPath: kcc.value, kindlegenPath: kg.value }), concurrency: Number(conc.value), keepDays: Number(keep.value) } }); toast('Saved', { type: 'success', timeout: 1500 }); onChange?.(next); clear(container); renderToolsInto(container, next, onChange, close); } catch (err) { toastError(err, 'Not saved'); save.disabled = false; }
  };
  recheck.onclick = async () => {
    recheck.disabled = true;
    try { const next = await api('recheck', { method: 'POST', body: {} }); onChange?.(next); clear(container); renderToolsInto(container, next, onChange, close); } catch (err) { toastError(err); recheck.disabled = false; }
  };
  parts.push(h('h4', {}, 'Settings'),
    st.canChange ? null : h('p', { class: 'muted small' }, 'Only admins and parents can change these.'),
    h('label', { class: 'bm-field' }, h('span', { class: 'bm-field-label' }, 'KCC program (kcc_c2e .exe, kcc-c2e or kcc-c2e.py, or the folder it’s in)'), kcc),
    h('label', { class: 'bm-field' }, h('span', { class: 'bm-field-label' }, 'KindleGen'), kg),
    h('div', { class: 'bm-field-pair' }, h('label', { class: 'bm-field' }, h('span', { class: 'bm-field-label' }, 'Jobs'), conc), h('label', { class: 'bm-field' }, h('span', { class: 'bm-field-label' }, 'Keep results for (days)'), keep)),
    h('div', { class: 'btn-row' }, save, recheck),
    h('p', { class: 'muted small' }, 'Book Manager runs ', h('a', { href: 'https://github.com/ciromattia/kcc', target: '_blank', rel: 'noopener' }, 'Kindle Comic Converter'), ' (ISC licence), with the options of ', h('a', { href: 'https://github.com/NilsLeo/kcc-cloud', target: '_blank', rel: 'noopener' }, 'kcc-cloud'), ' (ISC licence).'));
  container.append(...parts.filter(Boolean));
  void close;
}

// Settings → Book Manager.
export async function renderBookManagerSettings(container, { section }) {
  loadCss();
  const box = h('div', {}, spinner());
  container.append(h('div', { class: 'pane-header' }, h('span', { class: 'settings-app-icon', html: appIcon.bookmanager }), h('h2', {}, 'Book Manager')), box);
  try {
    const st = await api('status');
    const inner = h('div', { class: 'bm-settings' });
    renderToolsInto(inner, st, null, null);
    clear(box, section('Tools', inner, h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => openApp('bookmanager') }, h('span', { html: icon.external }), 'Open Book Manager'))));
  } catch (err) { clear(box, errorState(err)); }
}

export const bookManagerApp = {
  id: 'bookmanager', name: 'Book Manager', icon: appIcon.bookmanager, size: [1120, 780], description: 'Convert and edit eBooks, comics and manga (Kindle Comic Converter and Calibre)',
  open(win, opts) { void isPhone; return new BookManager(win, opts); },
};
