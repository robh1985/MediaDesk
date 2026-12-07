// The Books app's audiobook player: a bar along the bottom of the window that keeps playing while
// you browse the library or read, and opens into a full player with the cover, chapters and
// bookmarks. A book made of several files plays as one, with chapters across them. Where you're
// up to is saved on the server (so a book carries on from the same second on any device), and the
// phone's lock screen, headphones and media keys control it.

import { h, clear, toast, toastError } from '../../ui.js';
import { madeCover } from './sources.js';
import { api, post, fmtTime, coverUrl, seriesLabel } from './library.js';

const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const I = {
  play: svg('<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>'),
  pause: svg('<rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/>'),
  back: svg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>'),
  fwd: svg('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'),
  prev: svg('<path d="M6 5v14M18 6l-9 6 9 6z"/>'),
  next: svg('<path d="M18 5v14M6 6l9 6-9 6z"/>'),
  list: svg('<path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>'),
  moon: svg('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'),
  mark: svg('<path d="M6 3h12v18l-6-4-6 4z"/>'),
  vol: svg('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6"/>'),
  mute: svg('<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m17 9 5 6M22 9l-5 6"/>'),
  up: svg('<path d="m6 15 6-6 6 6"/>'),
  down: svg('<path d="m6 9 6 6 6-6"/>'),
  close: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  trash: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>'),
};
const PREFS = 'mediadesk.books.player';
const prefs = () => { try { return { rate: 1, volume: 1, jump: 30, ...JSON.parse(localStorage.getItem(PREFS) || '{}') }; } catch { return { rate: 1, volume: 1, jump: 30 }; } };
const savePrefs = (p) => { try { localStorage.setItem(PREFS, JSON.stringify(p)); } catch { /* private mode */ } };
const RATES = [0.5, 0.75, 0.9, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2, 2.25, 2.5, 3];
const SLEEP = [5, 10, 15, 20, 30, 45, 60, 90, 120];

export class AudioPlayer {
  // app: the Books window (for the library, opening book pages, and redrawing after progress).
  constructor(app, host) {
    this.app = app;
    this.host = host;
    this.p = prefs();
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.volume = this.p.volume;
    this.book = null;
    this.data = null;
    this.track = 0;
    this.listened = 0; // seconds of listening not yet reported (for stats)
    this.lastTick = 0;
    this.sleepAt = null;
    this.sleepChapter = false;
    const a = this.audio;
    a.addEventListener('timeupdate', () => this.onTime());
    a.addEventListener('play', () => { this.lastTick = performance.now(); this.draw(); this.media(); });
    a.addEventListener('pause', () => { this.tickListen(); this.save(); this.report(); this.draw(); this.media(); });
    a.addEventListener('ended', () => this.onEnded());
    a.addEventListener('loadedmetadata', () => this.onMeta());
    a.addEventListener('ratechange', () => this.draw());
    a.addEventListener('error', () => this.onError());
    this.saveTimer = setInterval(() => { if (!a.paused) { this.save(); this.report(); } }, 15e3);
    this.onKey = (e) => {
      if (!this.book || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      if (!this.app.root.contains(document.activeElement) && document.activeElement !== document.body) return;
      if (e.code === 'Space' && !this.app.book) { e.preventDefault(); this.toggle(); }
    };
    document.addEventListener('keydown', this.onKey);
  }

  get duration() { return this.data?.duration || 0; }
  get time() { return this.data ? (this.data.tracks[this.track]?.start || 0) + (this.audio.currentTime || 0) : 0; }
  chapterAt(t = this.time) {
    const ch = this.data?.chapters || [];
    let i = ch.findIndex((c) => t >= c.start && t < c.end);
    if (i < 0) i = t >= (ch[ch.length - 1]?.start || 0) ? ch.length - 1 : 0;
    return { i, c: ch[i] || null };
  }

  // Start (or carry on with) a book. at: seconds into the book; null means where it was left.
  async play(book, { at = null, autoplay = true } = {}) {
    if (!book?.audio) return;
    if (this.book?.audio.id === book.audio.id && this.data) {
      if (at != null) this.seek(at);
      if (autoplay) this.audio.play().catch(() => {});
      this.expand(false);
      return;
    }
    this.stop(false);
    this.book = book;
    this.loading = true;
    this.draw();
    try {
      this.data = await api(`audio/${book.audio.id}`);
    } catch (err) { this.loading = false; this.book = null; this.draw(); toastError(err, 'This audiobook couldn’t be opened'); return; }
    this.loading = false;
    if (this.book !== book) return;
    const state = this.app.lib?.reading?.[`a:${book.audio.id}`];
    let start = at != null ? at : state?.finished ? 0 : state?.time || 0;
    if (start >= this.duration - 2 && this.duration) start = 0;
    this.bookmarks = state?.bookmarks || [];
    this.load(start, autoplay);
    this.draw();
  }
  // Point the audio element at the track holding second t of the book.
  load(t, autoplay = this.audio && !this.audio.paused) {
    const tracks = this.data.tracks;
    let n = tracks.findIndex((x, i) => t >= x.start && (i === tracks.length - 1 || t < tracks[i + 1].start));
    if (n < 0) n = 0;
    const offset = Math.max(0, t - (tracks[n]?.start || 0));
    if (n !== this.track || !this.audio.src) {
      this.track = n;
      const tr = tracks[n];
      const needCopy = !tr.direct || (tr.maybe && !this.audio.canPlayType(tr.mime));
      this.audio.src = `/portal/ebooks/audio/${this.data.id}/${n}${needCopy ? '?as=m4a' : ''}`;
      this.audio.playbackRate = this.p.rate;
      this.pendingSeek = offset;
      this.pendingPlay = autoplay;
      if (needCopy) toast('Getting this track ready…', { body: 'The server is making a copy this browser can play. This happens once.', timeout: 4000 });
    } else {
      this.audio.currentTime = offset;
      if (autoplay) this.audio.play().catch(() => {});
    }
  }
  onMeta() {
    const tr = this.data?.tracks[this.track];
    // Servers without ffprobe don't know how long the files are: learn it here and tell the server.
    if (tr && !tr.duration && Number.isFinite(this.audio.duration)) {
      tr.duration = this.audio.duration;
      let s = 0;
      for (const x of this.data.tracks) { x.start = s; s += x.duration || 0; }
      this.data.duration = s;
      if (this.data.noProbe) post(`audio/${this.data.id}/durations`, { durations: this.data.tracks.map((x) => x.duration || 0) }).catch(() => {});
      if (!this.data.chapters?.length || this.data.chapters.every((c) => !c.end)) this.data.chapters = this.data.tracks.map((x, i) => ({ id: i, title: x.name, start: x.start, end: x.start + (x.duration || 0) }));
    }
    this.audio.playbackRate = this.p.rate;
    if (this.pendingSeek != null) { try { this.audio.currentTime = this.pendingSeek; } catch { /* not seekable yet */ } this.pendingSeek = null; }
    if (this.pendingPlay) { this.pendingPlay = false; this.audio.play().catch(() => this.draw()); }
    this.draw();
  }
  onError() {
    if (!this.book || !this.audio.src) return;
    const tr = this.data?.tracks[this.track];
    // A file the browser turned down: ask the server for a copy it can play (once).
    if (tr && !this.audio.src.includes('as=m4a') && this.data.canConvert) {
      tr.direct = false;
      const t = this.time;
      this.audio.removeAttribute('src');
      this.load(t, true);
      return;
    }
    toast('This audiobook couldn’t be played', { type: 'error', body: this.data?.canConvert ? 'The file may be damaged.' : 'This browser can’t play this kind of audio file, and ffmpeg isn’t installed on the server to convert it.' });
    this.draw();
  }
  onEnded() {
    const tracks = this.data?.tracks || [];
    if (this.track < tracks.length - 1) { this.load(tracks[this.track + 1].start, true); return; }
    this.save({ finished: true });
    this.draw();
    toast('Finished', { body: this.book?.title, type: 'success' });
    this.app.progressChanged?.();
  }
  onTime() {
    this.tickListen();
    // Sleep timer: at a time, or at the end of the chapter it was set in.
    if (this.sleepAt && Date.now() >= this.sleepAt) { this.audio.pause(); this.sleepAt = null; this.sleepChapter = false; toast('Sleep timer: paused', { timeout: 3000 }); }
    if (this.sleepChapter) {
      const { c } = this.chapterAt();
      if (this.sleepChapterIdx == null) this.sleepChapterIdx = this.chapterAt().i;
      if (c && this.chapterAt().i !== this.sleepChapterIdx) { this.audio.pause(); this.sleepChapter = false; this.sleepChapterIdx = null; toast('Sleep timer: end of chapter', { timeout: 3000 }); }
    }
    const now = performance.now();
    if (now - (this.lastDraw || 0) > 250) { this.lastDraw = now; this.drawTime(); }
    if (now - (this.lastPos || 0) > 5000) { this.lastPos = now; this.position(); }
  }
  // Time actually spent listening (wall-clock), for the stats.
  tickListen() {
    const now = performance.now();
    if (!this.audio.paused && this.lastTick) this.listened += Math.min(5, (now - this.lastTick) / 1000);
    this.lastTick = this.audio.paused ? 0 : now;
  }
  report() {
    const s = Math.round(this.listened);
    if (!this.book || s < 5) return;
    this.listened -= s;
    post('session', { id: this.book.audio.id, kind: 'listen', seconds: s }).catch(() => {});
  }
  save(extra = {}) {
    if (!this.book || !this.data) return;
    const time = this.time;
    const body = { key: `a:${this.book.audio.id}`, time, duration: this.duration, progress: this.duration ? Math.min(1, time / this.duration) : 0, title: this.book.title, author: this.book.author, format: 'audio', bookmarks: this.bookmarks || [], ...extra };
    if (extra.finished) body.progress = 1;
    const r = this.app.lib?.reading;
    if (r) r[body.key] = { ...(r[body.key] || {}), ...body, at: Date.now() };
    post('state', body).catch(() => {});
  }

  toggle() { if (!this.book) return; if (this.audio.paused) this.audio.play().catch((err) => toastError(err, 'Couldn’t play')); else this.audio.pause(); }
  seek(t) {
    if (!this.data) return;
    t = Math.max(0, Math.min(this.duration - 0.5, t));
    this.load(t, !this.audio.paused);
    this.drawTime();
    this.save();
  }
  skip(d) { this.seek(this.time + d); }
  chapter(d) {
    const { i, c } = this.chapterAt();
    const ch = this.data?.chapters || [];
    // "Previous" goes to the start of this chapter first, unless it only just started.
    if (d < 0 && c && this.time - c.start > 3) return this.seek(c.start);
    const to = ch[Math.max(0, Math.min(ch.length - 1, i + d))];
    if (to) this.seek(to.start);
  }
  setRate(r) { this.p.rate = r; savePrefs(this.p); this.audio.playbackRate = r; this.draw(); }
  setVolume(v) { this.p.volume = v; savePrefs(this.p); this.audio.volume = v; this.audio.muted = v === 0; }
  sleep(min) {
    this.sleepChapter = min === 'chapter';
    this.sleepChapterIdx = this.sleepChapter ? this.chapterAt().i : null;
    this.sleepAt = typeof min === 'number' ? Date.now() + min * 60e3 : null;
    this.draw();
    if (min) toast(min === 'chapter' ? 'Sleep timer: at the end of this chapter' : `Sleep timer: ${min} minutes`, { timeout: 2000 });
  }
  addBookmark() {
    const t = this.time;
    const { c } = this.chapterAt(t);
    this.bookmarks = [...(this.bookmarks || []), { page: 0, time: t, label: `${c?.title ? `${c.title} · ` : ''}${fmtTime(t)}`, at: Date.now() }].sort((a, b) => a.time - b.time);
    this.save();
    toast('Bookmark added', { body: fmtTime(t), timeout: 1500 });
    this.draw();
  }
  removeBookmark(b) { this.bookmarks = this.bookmarks.filter((x) => x !== b); this.save(); this.draw(); }

  stop(redraw = true) {
    if (this.book) { this.tickListen(); this.save(); this.report(); }
    this.audio.pause();
    this.audio.removeAttribute('src');
    try { this.audio.load(); } catch { /* fine */ }
    this.book = null;
    this.data = null;
    this.track = 0;
    this.sleepAt = null;
    this.sleepChapter = false;
    this.expanded = false;
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
    if (redraw) this.draw();
  }
  destroy() { this.stop(false); clearInterval(this.saveTimer); document.removeEventListener('keydown', this.onKey); }

  // --- The lock screen, headphones and media keys ---------------------------------------------
  media() {
    if (!('mediaSession' in navigator) || !this.book) return;
    const ms = navigator.mediaSession;
    const b = this.book;
    try {
      ms.metadata = new MediaMetadata({ title: this.chapterAt().c?.title || b.title, artist: b.author || '', album: b.title, artwork: b.cover ? [{ src: new URL(coverUrl(b), location.href).href, sizes: '512x512' }] : [] });
      ms.playbackState = this.audio.paused ? 'paused' : 'playing';
      const set = (k, fn) => { try { ms.setActionHandler(k, fn); } catch { /* not supported */ } };
      set('play', () => this.audio.play());
      set('pause', () => this.audio.pause());
      set('seekbackward', (e) => this.skip(-(e.seekOffset || this.p.jump)));
      set('seekforward', (e) => this.skip(e.seekOffset || this.p.jump));
      set('previoustrack', () => this.chapter(-1));
      set('nexttrack', () => this.chapter(1));
      set('seekto', (e) => this.seek(e.seekTime));
      set('stop', () => this.stop());
    } catch { /* fine */ }
    this.position();
  }
  position() {
    if (!('mediaSession' in navigator) || !this.duration) return;
    try { navigator.mediaSession.setPositionState({ duration: this.duration, playbackRate: this.audio.playbackRate || 1, position: Math.min(this.duration, this.time) }); } catch { /* fine */ }
  }

  // --- Drawing ----------------------------------------------------------------------------------
  expand(on = !this.expanded) { this.expanded = on; this.draw(); }
  cover(cls = '') {
    const b = this.book;
    if (!b) return null;
    return b.cover ? h('img', { class: `bkp-cover ${cls}`, src: coverUrl(b), alt: '', onerror: (e) => e.target.replaceWith(madeCover(b.title, b.author, false)) }) : h('div', { class: `bkp-cover ${cls}` }, madeCover(b.title, b.author, false));
  }
  btn(icon, label, fn, cls = '') { return h('button', { class: `bkp-btn ${cls}`, title: label, 'aria-label': label, html: icon, onclick: (e) => { e.stopPropagation(); fn(e); } }); }
  draw() {
    if (!this.book) { clear(this.host); this.host.hidden = true; this.app.root.classList.remove('bk-playing'); return; }
    this.host.hidden = false;
    this.app.root.classList.add('bk-playing');
    const b = this.book;
    const playing = !this.audio.paused;
    this.timeEl = h('span', { class: 'bkp-time' });
    this.leftEl = h('span', { class: 'bkp-time right' });
    this.chapterEl = h('span', { class: 'bkp-chapter' });
    this.seekEl = h('input', { type: 'range', class: 'bkp-seek', min: 0, max: 1000, value: 0, 'aria-label': 'Where in the chapter' });
    this.seekEl.addEventListener('input', () => { this.dragging = true; const { c } = this.chapterAt(); const span = c ? c.end - c.start : this.duration; this.timeEl.textContent = fmtTime((Number(this.seekEl.value) / 1000) * span); });
    this.seekEl.addEventListener('change', () => { this.dragging = false; const { c } = this.chapterAt(); const start = c ? c.start : 0; const span = c ? c.end - c.start : this.duration; this.seek(start + (Number(this.seekEl.value) / 1000) * span); });
    this.totalEl = h('div', { class: 'bkp-total' }, h('i'));
    const rateBtn = h('button', { class: 'bkp-btn bkp-rate', title: 'Speed', 'aria-label': 'Speed', onclick: (e) => { e.stopPropagation(); this.rateMenu(e.currentTarget); } }, `${this.p.rate}×`);
    const sleepBtn = this.btn(I.moon, this.sleepAt || this.sleepChapter ? 'Sleep timer (on)' : 'Sleep timer', (e) => this.sleepMenu(e.currentTarget), this.sleepAt || this.sleepChapter ? 'on' : '');
    if (this.sleepAt || this.sleepChapter) this.sleepEl = h('span', { class: 'bkp-sleep' });
    const main = h('div', { class: 'bkp-main' },
      this.btn(I.prev, 'Previous chapter', () => this.chapter(-1), 'bkp-small'),
      this.btn(I.back, `Back ${this.p.jump} seconds`, () => this.skip(-this.p.jump)),
      h('button', { class: `bkp-play ${this.loading ? 'loading' : ''}`, 'aria-label': playing ? 'Pause' : 'Play', html: playing ? I.pause : I.play, onclick: (e) => { e.stopPropagation(); this.toggle(); } }),
      this.btn(I.fwd, `Forward ${this.p.jump} seconds`, () => this.skip(this.p.jump)),
      this.btn(I.next, 'Next chapter', () => this.chapter(1), 'bkp-small'));
    const extras = h('div', { class: 'bkp-extras' }, rateBtn, sleepBtn, this.sleepEl || null,
      this.btn(I.mark, 'Add a bookmark', () => this.addBookmark()),
      this.btn(I.list, 'Chapters and bookmarks', () => this.expand(true)),
      this.volumeEl(),
      this.btn(this.expanded ? I.down : I.up, this.expanded ? 'Smaller player' : 'Bigger player', () => this.expand()),
      this.btn(I.close, 'Close the player', () => this.stop()));
    const info = h('button', { class: 'bkp-info', title: 'Open this book', onclick: () => this.app.openBook?.(b.id) },
      this.cover(), h('span', { class: 'bkp-titles' }, h('b', {}, b.title), this.chapterEl));
    const bar = h('div', { class: 'bkp-bar' }, info, h('div', { class: 'bkp-center' }, main, h('div', { class: 'bkp-seekrow' }, this.timeEl, this.seekEl, this.leftEl), this.totalEl), extras);
    clear(this.host, this.expanded ? this.full() : null, bar);
    this.host.classList.toggle('expanded', Boolean(this.expanded));
    this.drawTime();
  }
  volumeEl() {
    const v = h('input', { type: 'range', class: 'bkp-vol', min: 0, max: 1, step: 0.05, value: this.audio.muted ? 0 : this.audio.volume, 'aria-label': 'Volume', oninput: (e) => this.setVolume(Number(e.target.value)) });
    return h('span', { class: 'bkp-volwrap' }, this.btn(this.audio.muted || !this.audio.volume ? I.mute : I.vol, 'Mute', () => { this.audio.muted = !this.audio.muted; this.draw(); }), v);
  }
  drawTime() {
    if (!this.book || !this.timeEl) return;
    const t = this.time;
    const { i, c } = this.chapterAt(t);
    const ch = this.data?.chapters || [];
    const start = c ? c.start : 0;
    const span = c ? Math.max(1, c.end - c.start) : Math.max(1, this.duration);
    if (!this.dragging) {
      this.timeEl.textContent = fmtTime(t - start);
      this.seekEl.value = String(Math.round(((t - start) / span) * 1000));
    }
    const rate = this.audio.playbackRate || 1;
    this.leftEl.textContent = `-${fmtTime((span - (t - start)) / rate)}`;
    this.chapterEl.textContent = this.loading ? 'Opening…' : `${c?.title || ''}${ch.length > 1 ? ` · ${i + 1} of ${ch.length}` : ''}`;
    this.totalEl.firstChild.style.width = `${this.duration ? (t / this.duration) * 100 : 0}%`;
    this.totalEl.title = `${fmtTime(t)} of ${fmtTime(this.duration)} · ${fmtTime((this.duration - t) / rate, { long: true })} left`;
    if (this.sleepEl) this.sleepEl.textContent = this.sleepChapter ? 'end of chapter' : this.sleepAt ? fmtTime((this.sleepAt - Date.now()) / 1000) : '';
    if (this.fullList && i !== this.fullCurrent) { this.fullCurrent = i; for (const [n, el] of this.fullList.entries()) el.classList.toggle('on', n === i); }
  }
  // The big player: cover, details, chapters and bookmarks.
  full() {
    const b = this.book;
    const { i } = this.chapterAt();
    this.fullCurrent = i;
    this.fullList = (this.data?.chapters || []).map((c, n) => h('button', { class: `bkp-chap ${n === i ? 'on' : ''}`, onclick: () => { this.seek(c.start); if (this.audio.paused) this.audio.play().catch(() => {}); } },
      h('span', {}, c.title), h('span', { class: 'muted' }, fmtTime(c.end - c.start))));
    const marks = (this.bookmarks || []).map((m) => h('div', { class: 'bkp-mark' },
      h('button', { class: 'bkp-mark-go', onclick: () => this.seek(m.time) }, h('b', {}, fmtTime(m.time)), h('span', {}, m.label || '')),
      this.btn(I.trash, 'Remove this bookmark', () => this.removeBookmark(m), 'bkp-small')));
    const jump = h('select', { class: 'input bkp-jump', 'aria-label': 'Skip by', onchange: (e) => { this.p.jump = Number(e.target.value); savePrefs(this.p); this.draw(); } }, [10, 15, 30, 45, 60].map((s) => h('option', { value: s, selected: s === this.p.jump }, `Skip ${s} s`)));
    const el = h('div', { class: 'bkp-full' },
      h('div', { class: 'bkp-full-art' }, this.cover('big'), h('h2', {}, b.title), b.author ? h('div', { class: 'muted' }, b.author) : null,
        b.narrators?.length ? h('div', { class: 'muted small' }, `Narrated by ${b.narrators.join(', ')}`) : null, b.series?.[0] ? h('div', { class: 'muted small' }, seriesLabel(b.series[0])) : null,
        h('div', { class: 'bkp-full-opts' }, jump)),
      h('div', { class: 'bkp-full-lists' },
        h('h3', {}, `Chapters (${this.fullList.length})`), h('div', { class: 'bkp-chaps' }, this.fullList),
        h('h3', {}, `Bookmarks (${marks.length})`), marks.length ? h('div', { class: 'bkp-marks' }, marks) : h('p', { class: 'muted small' }, 'Tap the bookmark button to remember a moment.')));
    requestAnimationFrame(() => el.querySelector('.bkp-chap.on')?.scrollIntoView({ block: 'center' }));
    return el;
  }
  popup(anchor, items, title) {
    document.querySelector('.ebk-menu')?.remove();
    const r = anchor.getBoundingClientRect();
    const close = () => { menu.remove(); document.removeEventListener('pointerdown', away, true); };
    const away = (e) => { if (!menu.contains(e.target)) close(); };
    const menu = h('div', { class: 'ebk-menu bkp-menu' }, title ? h('div', { class: 'bkp-menu-title' }, title) : null,
      items.map(([label, fn, on]) => h('button', { class: on ? 'on' : '', onclick: () => { close(); fn(); } }, label)));
    document.body.append(menu);
    const mh = menu.offsetHeight;
    menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, r.top - mh - 6)}px`;
    setTimeout(() => document.addEventListener('pointerdown', away, true));
  }
  rateMenu(anchor) { this.popup(anchor, RATES.map((r) => [`${r}×`, () => this.setRate(r), r === this.p.rate]), 'Speed'); }
  sleepMenu(anchor) {
    this.popup(anchor, [
      ...(this.sleepAt || this.sleepChapter ? [['Turn off', () => this.sleep(null)]] : []),
      ['End of this chapter', () => this.sleep('chapter'), this.sleepChapter],
      ...SLEEP.map((m) => [m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`, () => this.sleep(m)]),
    ], 'Sleep timer');
  }
}
