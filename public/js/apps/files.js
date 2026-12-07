// Files: a file manager for the folders shared in Settings → Files.

import { shareDialog, keepOffline, NET_ICON, CLOUD_ICON } from '../netshares-ui.js';
import * as drive from './localdrive.js';
import { h, clear, formatBytes, formatDuration, debounce, toast, toastError, confirmDialog, contextMenu, spinner, emptyState, errorState, progressBar, isTouch } from '../ui.js';
import { icon, appIcon } from '../icons.js';
import { state, appPref, portal } from '../api.js';
import { openApp, getApp } from '../wm.js';
import { isArchiveName, canOpenAsArchive, addToArchive, quickAdd, quickExtract } from './archive.js';
import { fromFiles } from './music-engine.js';
import { setWallpaperFromFile } from '../desktop.js';
import { kindleDialog, backupDialog, filesTarget } from './ebooks/kindle.js';

const BOOKS_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6c-2-1.5-5-2-8-1.5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5v-13c-3-.5-6 0-8 1.5z"/><path d="M12 6v13"/><path d="M9 13l3 3 3-3M12 9v7" stroke-width="1.6"/></svg>';
const KINDLE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2.5" width="12" height="19" rx="2"/><path d="M9 7h6M9 10.5h6M9 14h4"/></svg>';
const BOOK_NAME = /\.(epub|pdf|cbz|cbr|cb7|cbt|mobi|azw3?|prc|fb2|txt|rtf|docx|odt|lit)$/i;

// --- API -----------------------------------------------------------------------

async function call(route, { method = 'GET', params, body } = {}) {
  const qs = params ? `?${new URLSearchParams(params)}` : '';
  const res = await fetch(`/portal/files/${route}${qs}`, {
    method, credentials: 'same-origin',
    headers: { 'X-MediaDesk': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (data.code === 'stale-page') window.dispatchEvent(new Event('mediadesk:stale'));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}
const fileUrl = (root, p, inline) => `/portal/files/download?${new URLSearchParams({ root, path: p, ...(inline ? { inline: 1 } : {}) })}`;
const UPLOAD_CHUNK = 8 * 1024 * 1024;
const UPLOAD_RETRIES = 6;
const join = (dir, name) => (dir ? `${dir}/${name}` : name);
const parentOf = (p) => p.split('/').slice(0, -1).join('/');
// Drives on this computer (localdrive.js) have ids like "L…" (shared folders have numbers).
const isLocal = (root) => typeof root === 'string';
const USB_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="9" width="10" height="13" rx="2"/><path d="M9 9V3h6v6M11 5.5v1M13 5.5v1"/></svg>';

// Shared between windows so you can copy in one folder and paste in another.
const clipboard = { mode: null, root: null, paths: [] };

const ICON_CUT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8 16 20 4M16 16 4 4"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
const ICON_RENAME = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/></svg>';
const ICON_PASTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6"/></svg>';

// --- File types ----------------------------------------------------------------

const KINDS = {
  video: ['mkv', 'mp4', 'm4v', 'avi', 'mov', 'wmv', 'webm', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'm2v', 'flv', 'vob', 'ogv', '3gp', '3g2', 'divx', 'xvid', 'asf', 'rm', 'rmvb', 'f4v', 'mxf', 'dv'],
  audio: ['mp3', 'flac', 'm4a', 'm4b', 'aac', 'ogg', 'oga', 'opus', 'wav', 'weba', 'wma', 'alac', 'ape', 'ac3', 'eac3', 'dts', 'mka', 'wv', 'tta', 'aiff', 'aif', 'amr', 'mp2'],
  image: ['jpg', 'jpeg', 'jfif', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif', 'tbn', 'tif', 'tiff', 'heic', 'heif', 'psd', 'tga', 'jxl'],
  word: ['doc', 'docx', 'docm', 'dot', 'dotx', 'odt', 'ott', 'rtf'],
  sheet: ['xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'ots', 'numbers'],
  slides: ['ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'odp', 'otp'],
  text: ['txt', 'nfo', 'srt', 'ass', 'ssa', 'sub', 'vtt', 'log', 'md', 'json', 'xml', 'yml', 'yaml', 'ini', 'conf', 'cfg', 'config', 'csv',
    'tsv', 'sh', 'bat', 'cmd', 'ps1', 'py', 'js', 'ts', 'css', 'html', 'htm', 'env', 'properties', 'toml', 'm3u', 'm3u8', 'cue', 'sfv', 'nzb'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'r00', 'r01', 'par2'],
  pdf: ['pdf'],
};
const extOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');
function kindOf(entry) {
  if (entry.dir) return 'folder';
  const ext = extOf(entry.name);
  if (/^r\d\d$/.test(ext) || /^part\d*$/.test(ext)) return 'archive';
  return Object.keys(KINDS).find((k) => KINDS[k].includes(ext)) || 'file';
}
const KIND_LABEL = { folder: 'Folder', video: 'Video', audio: 'Audio', image: 'Image', text: 'Text', archive: 'Archive', pdf: 'PDF', word: 'Document', sheet: 'Spreadsheet', slides: 'Presentation', file: 'File' };
const KIND_COLOR = { folder: '#f5b82e', video: '#8b5cf6', audio: '#ec4899', image: '#10b981', text: '#64748b', archive: '#f97316', pdf: '#ef4444', word: '#2b579a', sheet: '#217346', slides: '#d24726', file: '#94a3b8' };

function fileIcon(kind) {
  const c = KIND_COLOR[kind];
  if (kind === 'folder') {
    return `<svg viewBox="0 0 24 24"><path d="M2.5 6.5A2 2 0 0 1 4.5 4.5h4.2l2 2h8.8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="${c}"/><path d="M2.5 9h19v8.5a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="#fff" opacity=".22"/></svg>`;
  }
  const glyph = {
    video: '<path d="M10 11.5v5l4-2.5z" fill="#fff"/>',
    audio: '<path d="M11 16.5a1.5 1.5 0 1 1-1.5-1.5H11v-4.5l3-1v1.5l-2 .6v4.9z" fill="#fff"/>',
    image: '<path d="m7.5 17 3-3.5 2 2 1.5-1.5 2.5 3z" fill="#fff"/><circle cx="10" cy="11" r="1.2" fill="#fff"/>',
    text: '<path d="M8 11h8M8 13.5h8M8 16h5" stroke="#fff" stroke-width="1.3" stroke-linecap="round"/>',
    archive: '<path d="M12 9v1.5M12 11.5V13M12 14v1.5" stroke="#fff" stroke-width="1.6"/><rect x="10.8" y="15.5" width="2.4" height="2" rx=".5" fill="#fff"/>',
    pdf: '<text x="12" y="16.8" font-size="5" font-family="system-ui,sans-serif" font-weight="800" text-anchor="middle" fill="#fff">PDF</text>',
    word: '<text x="12" y="17.2" font-size="7.5" font-family="system-ui,sans-serif" font-weight="800" text-anchor="middle" fill="#fff">W</text>',
    sheet: '<text x="12" y="17.2" font-size="7.5" font-family="system-ui,sans-serif" font-weight="800" text-anchor="middle" fill="#fff">X</text>',
    slides: '<text x="12" y="17.2" font-size="7.5" font-family="system-ui,sans-serif" font-weight="800" text-anchor="middle" fill="#fff">P</text>',
    file: '',
  }[kind];
  return `<svg viewBox="0 0 24 24"><path d="M6 2.5h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-17a1 1 0 0 1 1-1z" fill="${c}"/><path d="M14 2.5v4a1 1 0 0 0 1 1h4" fill="#fff" opacity=".45"/>${glyph}</svg>`;
}

// --- App -----------------------------------------------------------------------

export const filesApp = {
  id: 'files', name: 'Files', icon: appIcon.files, size: [1080, 700], description: 'Manage files on the server',
  open(win, opts = {}) {
    const status = state.config.files;
    if (!status?.enabled) return clear(win.body, filesDisabled(status));
    new FileBrowser(win, opts);
  },
};

function filesDisabled(status) {
  const needsPassword = status?.reason === 'password';
  return h('div', { class: 'empty not-configured' },
    h('div', { class: 'big-icon', html: appIcon.files }),
    h('div', { class: 'empty-title' }, needsPassword ? 'Files needs a portal password' : 'No folders shared yet'),
    h('div', {}, needsPassword
      ? 'Files can change anything in the folders you share, so it only works when MediaDesk is protected by a password. On Windows, run install-windows.cmd again to set one; otherwise set PORTAL_PASSWORD.'
      : 'Choose which folders on the server MediaDesk may manage.'),
    needsPassword ? null : h('button', { class: 'btn btn-primary', onclick: () => openApp('settings', { tab: 'files' }) }, 'Choose folders'));
}

class FileBrowser {
  constructor(win, opts) {
    this.win = win;
    this.roots = [];
    // Folder names and tags edited in Settings show up straight away.
    const onFolders = () => { if (this.win.el.isConnected) this.loadRoots(); else removeEventListener('mediadesk:folders', onFolders); };
    addEventListener('mediadesk:folders', onFolders);
    // Tabs: each one a place (shared folder + path) with its own back / forward history.
    this.tabs = [{ root: 0, path: '', history: [], future: [] }];
    this.tabIdx = 0;
    this.entries = [];
    this.selected = new Set();
    this.anchor = null;
    this.sort = JSON.parse(localStorage.getItem('mediadesk.files.sort') || '{"key":"name","dir":1}');
    // The checkbox remembers your choice in this browser; Settings → Files sets the starting point.
    const savedHidden = localStorage.getItem('mediadesk.files.hidden');
    this.showHidden = savedHidden === null ? Boolean(appPref('files', 'showHidden')) : savedHidden === '1';
    this.drives = [];
    this.build();
    drive.savedDrives().then((d) => { this.drives = d; }).then(() => this.loadRoots()).then(() => {
      if (!this.roots.length && !this.drives.length) { clear(this.list, emptyState('No shared folders', 'Choose folders in Settings → Files, or connect a USB drive on this computer.')); return; }
      // The tabs open last time (unless Files was asked to show a particular folder).
      const saved = opts.root === undefined ? this.savedTabs() : null;
      if (saved?.length) {
        this.tabs = saved.map((t) => ({ root: t.root, path: t.path, history: [], future: [] }));
        this.tabIdx = Math.min(Math.max(0, Number(localStorage.getItem('mediadesk.files.tab')) || 0), this.tabs.length - 1);
        this.drawTabs();
        this.go(this.root, this.path, false);
      } else this.go(this.roots[opts.root] ? opts.root : this.roots.length ? 0 : this.drives[0]?.id, opts.path ?? '', false);
    }).catch((err) => { console.error(err); clear(this.list, errorState(err, () => this.refresh())); });
    // Asked to show a folder while open: in a new tab, unless this one is already there.
    win.on('reopen', (o) => {
      if (o?.root === undefined) return;
      const at = this.tabs.findIndex((t) => t.root === o.root && t.path === (o.path || ''));
      if (at >= 0) this.switchTab(at); else this.newTab(o.root, o.path || '');
    });
  }

  // ---- Tabs ----
  get tab() { return this.tabs[this.tabIdx]; }
  get root() { return this.tab.root; }
  set root(v) { this.tab.root = v; }
  get path() { return this.tab.path; }
  set path(v) { this.tab.path = v; }
  get history() { return this.tab.history; }
  set history(v) { this.tab.history = v; }
  get future() { return this.tab.future; }
  set future(v) { this.tab.future = v; }
  savedTabs() {
    try {
      const t = JSON.parse(localStorage.getItem('mediadesk.files.tabs') || 'null');
      return Array.isArray(t) ? t.filter((x) => this.roots[x?.root] && typeof x.path === 'string').slice(0, 12) : null;
    } catch { return null; }
  }
  saveTabs() {
    try {
      localStorage.setItem('mediadesk.files.tabs', JSON.stringify(this.tabs.map((t) => ({ root: t.root, path: t.path }))));
      localStorage.setItem('mediadesk.files.tab', String(this.tabIdx));
    } catch { /* full */ }
  }
  tabLabel(t) {
    const r = this.roots[t.root];
    return t.path ? t.path.split('/').pop() : r?.name || 'Folder';
  }
  drawTabs() {
    const many = this.tabs.length > 1;
    clear(this.tabBar, this.tabs.map((t, i) => {
      const r = this.roots[t.root];
      const el = h('div', { class: `fm-tab ${i === this.tabIdx ? 'active' : ''}`, role: 'tab', 'aria-selected': String(i === this.tabIdx), title: `${r?.name || ''}${t.path ? ` › ${t.path.split('/').join(' › ')}` : ''}`, dataset: { tab: i },
        onclick: () => this.switchTab(i), onauxclick: (e) => { if (e.button === 1 && many) { e.preventDefault(); this.closeTab(i); } } },
      h('span', { class: 'fm-tab-icon', html: (r?.local ? USB_ICON : r?.network ? (r.network.cloud ? CLOUD_ICON : NET_ICON) : fileIcon('folder')).replace('<svg ', '<svg width="15" height="15" ') }),
      h('span', { class: 'fm-tab-name' }, this.tabLabel(t)),
      many ? h('button', { class: 'fm-tab-close', title: 'Close tab', 'aria-label': 'Close tab', onclick: (e) => { e.stopPropagation(); this.closeTab(i); } }, '×') : null);
      // Drop files on a tab to move (or copy) them there.
      this.dropTarget(el, () => ({ root: t.root, path: t.path }));
      return el;
    }), h('button', { class: 'fm-tab-new', title: 'New tab', 'aria-label': 'New tab', onclick: () => this.newTab(this.root, this.path) }, '+'));
    // Keep the current tab in sight (scrolling only the tab strip itself).
    const at = this.tabBar.querySelector('.fm-tab.active');
    if (at) {
      const bar = this.tabBar;
      if (at.offsetLeft < bar.scrollLeft) bar.scrollLeft = at.offsetLeft - 8;
      else if (at.offsetLeft + at.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = at.offsetLeft + at.offsetWidth - bar.clientWidth + 40;
    }
  }
  newTab(root, path = '') {
    if (!this.roots[root]) return;
    this.tabs.splice(this.tabIdx + 1, 0, { root, path, history: [], future: [] });
    this.switchTab(this.tabIdx + 1);
  }
  switchTab(i) {
    if (!this.tabs[i]) return;
    this.tabIdx = i;
    this.entries = [];
    this.selected.clear();
    this.filter.value = '';
    this.drawTabs();
    this.saveTabs();
    this.refresh();
  }
  closeTab(i) {
    if (this.tabs.length < 2) return;
    this.tabs.splice(i, 1);
    if (this.tabIdx > i || this.tabIdx >= this.tabs.length) this.tabIdx = Math.max(0, this.tabIdx - 1);
    this.switchTab(this.tabIdx);
  }

  // ---- Layout ----
  build() {
    const b = (title, ic, onclick, extra = {}) => h('button', { class: 'btn btn-icon btn-sm', title, 'aria-label': title, html: ic, onclick, ...extra });
    this.backBtn = b('Back', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 5l-7 7 7 7"/></svg>', () => this.back());
    this.fwdBtn = b('Forward', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 5l7 7-7 7"/></svg>', () => this.forward());
    this.upBtn = b('Up one level', icon.arrowUp, () => this.up());
    this.crumbs = h('div', { class: 'fm-crumbs' });
    this.filter = h('input', { class: 'input fm-filter', type: 'search', placeholder: 'Filter this folder…' });
    this.filter.addEventListener('input', debounce(() => this.render(), 120));

    const act = (label, ic, onclick, cls = '') => h('button', { class: `btn btn-sm ${cls}`, title: label, onclick }, h('span', { html: ic }), h('span', { class: 'fm-btn-label' }, label));
    this.uploadInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { this.upload([...this.uploadInput.files]); this.uploadInput.value = ''; } });
    this.pasteBtn = act('Paste', ICON_PASTE, () => this.paste());
    this.selActions = [
      act('Cut', ICON_CUT, () => this.toClipboard('move')),
      act('Copy', ICON_COPY, () => this.toClipboard('copy')),
      act('Rename', ICON_RENAME, () => this.rename()),
      act('Download', icon.download, () => this.download()),
      act('Delete', icon.trash, () => this.remove(), 'btn-danger'),
    ];
    this.hiddenToggle = h('input', { type: 'checkbox', checked: this.showHidden, onchange: () => {
      this.showHidden = this.hiddenToggle.checked;
      try { localStorage.setItem('mediadesk.files.hidden', this.showHidden ? '1' : '0'); } catch { /* ignore */ }
      this.refresh();
    } });

    this.sidebar = h('nav', { class: 'app-sidebar fm-sidebar' });
    this.list = h('div', { class: 'fm-list', tabindex: 0 });
    this.statusBar = h('div', { class: 'fm-status small muted' });
    this.uploads = h('div', { class: 'fm-uploads', hidden: true });
    this.dropHint = h('div', { class: 'fm-drop' }, h('span', { html: icon.download }), 'Drop to upload here');

    this.tabBar = h('div', { class: 'fm-tabs', role: 'tablist' });
    const main = h('div', { class: 'fm-main' },
      this.tabBar,
      h('div', { class: 'fm-toolbar' }, this.backBtn, this.fwdBtn, this.upBtn, this.crumbs,
        b('Refresh', icon.refresh, () => this.refresh()), this.filter),
      h('div', { class: 'fm-actions' },
        act('New folder', icon.folder, () => this.newFolder()),
        act('Upload', icon.arrowUp, () => this.uploadInput.click()), this.uploadInput,
        act('Back up books', BOOKS_ICON, () => this.backupBooks()),
        h('span', { class: 'fm-sep' }), ...this.selActions, this.pasteBtn,
        h('div', { class: 'spacer' }),
        h('label', { class: 'check small' }, this.hiddenToggle, ' Hidden files')),
      this.list, this.statusBar, this.uploads, this.dropHint);
    this.win.body.append(h('div', { class: 'app-layout fm' }, this.sidebar, main));

    this.list.addEventListener('keydown', (e) => this.onKey(e));
    this.list.addEventListener('click', (e) => { if (e.target === this.list || e.target.classList.contains('fm-rows')) this.select([]); });
    this.list.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.fm-row')) return;
      e.preventDefault();
      this.select([]);
      contextMenu(e.clientX, e.clientY, [
        { label: 'New folder', icon: icon.folder, action: () => this.newFolder() },
        { label: 'Select all', icon: icon.check, disabled: !this.entries.length, action: () => this.select(this.visible().map((x) => x.name)) },
        { label: 'Upload files…', icon: icon.arrowUp, action: () => this.uploadInput.click() },
        { label: 'Back up books from this device…', icon: BOOKS_ICON, action: () => this.backupBooks() },
        { label: clipboard.paths.length ? `Paste ${clipboard.paths.length} item${clipboard.paths.length > 1 ? 's' : ''}` : 'Paste', icon: ICON_PASTE, disabled: !clipboard.paths.length, action: () => this.paste() },
        '-', { label: 'Refresh', icon: icon.refresh, action: () => this.refresh() },
      ]);
    });

    // Drag files in from the computer to upload them.
    let depth = 0;
    main.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files')) { depth++; main.classList.add('dragging-files'); } });
    main.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; main.classList.remove('dragging-files'); } });
    main.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    main.addEventListener('drop', (e) => {
      depth = 0; main.classList.remove('dragging-files');
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      this.upload([...e.dataTransfer.files]);
    });
  }

  async loadRoots() {
    try { this.roots = await call('roots'); } catch (err) { this.roots = []; if (!this.drives.length) toastError(err); }
    this.attachDrives();
    this.drawRoots();
    if (this.tabBar) this.drawTabs();
  }

  // Shared folders: alias (or folder name), the full path when there's an alias, tags, free space.
  drawRoots() {
    const tags = state.config?.files?.tags || [];
    const byId = Object.fromEntries(tags.map((t) => [t.id, t]));
    const used = new Set(this.roots.flatMap((r) => r.tags || []));
    const shownTags = tags.filter((t) => used.has(t.id));
    if (this.tagFilter && !used.has(this.tagFilter)) this.tagFilter = null;
    const roots = this.roots.filter((r) => !this.tagFilter || (r.tags || []).includes(this.tagFilter));
    const admin = window.mediadeskSession?.user?.role === 'admin' && !state.config?.mock;
    clear(this.sidebar,
      h('div', { class: 'fm-side-title' }, 'Shared folders',
        admin ? h('span', { class: 'fm-side-adds' },
          h('button', { class: 'fm-side-add', title: 'Connect cloud storage (Google Drive, OneDrive, iCloud Drive, Dropbox…)', 'aria-label': 'Connect cloud storage', html: CLOUD_ICON + '<b>+</b>', onclick: () => this.connectShare('cloud') }),
          h('button', { class: 'fm-side-add', title: 'Connect a network share', 'aria-label': 'Connect a network share', html: NET_ICON + '<b>+</b>', onclick: () => this.connectShare() })) : null),
      shownTags.length ? h('div', { class: 'fm-tag-filter' },
        h('button', { class: `tag-chip ${this.tagFilter ? '' : 'on'}`, onclick: () => { this.tagFilter = null; this.drawRoots(); } }, 'All'),
        shownTags.map((t) => h('button', { class: `tag-chip ${this.tagFilter === t.id ? 'on' : ''}`, style: { '--tag': t.color }, onclick: () => { this.tagFilter = this.tagFilter === t.id ? null : t.id; this.drawRoots(); } }, h('span', { class: 'tag-dot' }), t.name))) : null,
      roots.map((r) => {
        const pct = r.total ? ((r.total - r.free) / r.total) * 100 : 0;
        const btn = h('button', { class: `nav-item fm-root ${r.id === this.root ? 'active' : ''} ${r.offline ? 'offline' : ''}`, dataset: { root: r.id }, title: r.offline || (r.network ? r.network.label : r.path), onclick: (e) => (e.ctrlKey || e.metaKey ? this.newTab(r.id, '') : this.go(r.id, '')),
          onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); this.newTab(r.id, ''); } },
          oncontextmenu: (e) => { e.preventDefault(); contextMenu(e.clientX, e.clientY, [
            { label: 'Open', icon: icon.folder, action: () => this.go(r.id, '') },
            { label: 'Open in new tab', icon: icon.plus, action: () => this.newTab(r.id, '') },
            ...(r.network && admin ? ['-', { label: r.network.cloud ? 'Cloud storage settings…' : 'Network share settings…', icon: r.network.cloud ? CLOUD_ICON : NET_ICON, action: () => openApp('settings', { tab: 'files' }) }] : []),
          ]); } },
          h('span', { class: 'nav-icon', html: r.offline ? icon.alert : r.network ? (r.network.cloud ? CLOUD_ICON : NET_ICON) : r.ok ? fileIcon('folder') : icon.alert }),
          h('span', { class: 'fm-root-text' }, h('span', { class: 'fm-root-name' }, r.name),
            r.network ? h('span', { class: 'fm-root-path' }, r.offline ? 'Not connected' : r.network.label) : r.alias ? h('span', { class: 'fm-root-path' }, r.path) : null,
            (r.tags || []).length ? h('span', { class: 'fm-root-tags' }, r.tags.map((id) => byId[id] && h('span', { class: 'tag-chip mini', style: { '--tag': byId[id].color } }, h('span', { class: 'tag-dot' }), byId[id].name))) : null,
            r.total ? h('span', { class: 'fm-root-free' }, progressBar(pct, pct > 90 ? 'bad' : pct > 75 ? 'warn' : ''), `${formatBytes(r.free)} free`) : null));
        this.dropTarget(btn, () => ({ root: r.id, path: '' }));
        return btn;
      }),
      // USB drives (and folders) on the computer you're using.
      h('div', { class: 'fm-side-title fm-side-local' }, 'This computer'),
      this.drives.map((d) => {
        const btn = h('button', { class: `nav-item fm-root fm-drive ${d.id === this.root ? 'active' : ''}`, dataset: { root: d.id }, title: d.readOnly ? `${d.name} (read-only)` : d.name,
          onclick: (e) => (e.ctrlKey || e.metaKey ? this.newTab(d.id, '') : this.go(d.id, '')),
          onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); this.newTab(d.id, ''); } },
          oncontextmenu: (e) => { e.preventDefault(); contextMenu(e.clientX, e.clientY, [
            { label: 'Open', icon: icon.folder, action: () => this.go(d.id, '') },
            { label: 'Open in new tab', icon: icon.plus, action: () => this.newTab(d.id, '') },
            '-', { label: 'Disconnect', icon: icon.x, action: () => this.disconnectDrive(d) },
          ]); } },
        h('span', { class: 'nav-icon', html: USB_ICON }),
        h('span', { class: 'fm-root-text' }, h('span', { class: 'fm-root-name' }, d.name), h('span', { class: 'fm-root-path' }, d.readOnly ? 'On this computer · read-only' : 'On this computer')),
        h('span', { class: 'fm-drive-x', role: 'button', title: 'Disconnect', 'aria-label': `Disconnect ${d.name}`, html: icon.x, onclick: (e) => { e.stopPropagation(); this.disconnectDrive(d); } }));
        if (!d.readOnly) this.dropTarget(btn, () => ({ root: d.id, path: '' }));
        return btn;
      }),
      drive.canConnect() ? h('button', { class: 'nav-item small fm-connect-drive', onclick: () => this.connectDrive() }, h('span', { class: 'nav-icon', html: USB_ICON }), 'Connect a USB drive…')
        : drive.canPickFolder() ? h('button', { class: 'nav-item small fm-connect-drive', title: 'This browser can only read files on your computer (Chrome or Edge can also copy onto a USB drive).', onclick: () => this.connectDrive(true) }, h('span', { class: 'nav-icon', html: USB_ICON }), 'Open a USB drive (read-only)…') : null,
      h('div', { class: 'spacer' }),
      h('button', { class: 'nav-item small', onclick: () => openApp('settings', { tab: 'files' }) }, h('span', { class: 'nav-icon', html: icon.sliders }), 'Manage folders'));
  }

  // ---- Drives on this computer ----
  async connectDrive(readOnly = false) {
    let d;
    try { d = readOnly ? await drive.pickFolderReadOnly() : await drive.connectDrive(); } catch (err) { toastError(err, 'The drive couldn’t be opened'); return; }
    if (!d) return;
    if (!this.drives.some((x) => x.id === d.id)) this.drives.push(d);
    this.attachDrives();
    this.drawRoots();
    const at = this.tabs.findIndex((t) => t.root === d.id);
    if (at >= 0) this.switchTab(at); else this.newTab(d.id, '');
    toast(`${d.name} connected`, { body: d.readOnly ? 'Read-only: copy files from it to the server.' : 'Copy files to and from it like any folder: drag them, or Copy and Paste.', icon: appIcon.files, timeout: 3500 });
  }
  async disconnectDrive(d) {
    await drive.forgetDrive(d.id);
    this.drives = this.drives.filter((x) => x.id !== d.id);
    delete this.roots[d.id];
    // Its tabs close (keeping at least one).
    for (let i = this.tabs.length - 1; i >= 0; i--) if (this.tabs[i].root === d.id && this.tabs.length > 1) this.tabs.splice(i, 1);
    if (this.tabs.length === 1 && this.tabs[0].root === d.id) Object.assign(this.tabs[0], { root: this.roots.length ? 0 : this.drives[0]?.id, path: '', history: [], future: [] });
    this.tabIdx = Math.min(this.tabIdx, this.tabs.length - 1);
    this.drawRoots();
    this.switchTab(this.tabIdx);
    toast(`${d.name} disconnected`, { body: 'You can unplug it once anything copying to it has finished.', icon: appIcon.files, timeout: 3000 });
  }
  get local() { return isLocal(this.root) ? this.roots[this.root] : null; }

  // Admins: connect a network share or cloud storage right here (it joins the shared folders).
  async connectShare(kind = '') {
    let platform = '', cloud = null;
    try { ({ platform = '', cloud = null } = await fetch('/portal/netshares', { credentials: 'same-origin', headers: { 'X-MediaDesk': '1' } }).then((r) => r.json())); } catch { /* fine */ }
    const share = await shareDialog(null, { platform, cloud, kind });
    if (!share) return;
    try { state.config = await portal.config(); } catch { /* later */ }
    await this.loadRoots();
    const at = this.roots.findIndex((r) => r.network?.id === share.id);
    if (at >= 0) this.newTab(at, '');
  }

  // ---- Navigation ----
  async go(root, path, record = true) {
    if (!this.roots[root]) return clear(this.list, emptyState('Folder unavailable'));
    if (record && (root !== this.root || path !== this.path)) { this.history.push([this.root, this.path]); this.future = []; }
    this.root = root;
    this.path = path;
    this.filter.value = '';
    this.selected.clear();
    this.drawTabs();
    this.saveTabs();
    await this.refresh();
    this.list.focus({ preventScroll: true });
  }
  back() { const prev = this.history.pop(); if (prev) { this.future.push([this.root, this.path]); this.go(prev[0], prev[1], false); } }
  forward() { const next = this.future.pop(); if (next) { this.history.push([this.root, this.path]); this.go(next[0], next[1], false); } }
  up() { if (this.path) this.go(this.root, parentOf(this.path)); }

  async refresh() {
    const root = this.roots[this.root];
    this.sidebar.querySelectorAll('.fm-root').forEach((el) => el.classList.toggle('active', String(el.dataset.root) === String(this.root)));
    this.win.setTitle(this.path ? `Files — ${this.path.split('/').pop()}` : `Files — ${root?.name || ''}`);
    this.renderCrumbs();
    if (!this.entries.length) clear(this.list, spinner());
    try {
      let data;
      if (this.local) {
        // A remembered drive: the browser asks again (once) before MediaDesk can open it.
        if (await drive.permission(this.local) !== 'granted') {
          const d = this.local;
          this.entries = [];
          clear(this.list, h('div', { class: 'empty' }, h('div', { class: 'big-icon fm-usb-big', html: USB_ICON }), h('div', { class: 'empty-title' }, `Open ${d.name} again?`),
            h('div', {}, 'Your browser asks before MediaDesk can use a drive on this computer again. Plug it in if it isn’t, then allow it.'),
            h('div', { class: 'btn-row' }, h('button', { class: 'btn btn-primary', onclick: async () => { if (await drive.permission(d, true) === 'granted') this.refresh(); else toast('Not allowed', { body: 'Choose the drive again with “Connect a USB drive…”.', type: 'error' }); } }, 'Allow'),
              h('button', { class: 'btn', onclick: () => this.disconnectDrive(d) }, 'Disconnect'))));
          this.updateStatus();
          return;
        }
        data = { entries: await drive.list(this.local, this.path, this.showHidden) };
      } else data = await call('list', { params: { root: this.root, path: this.path, hidden: this.showHidden ? 1 : 0 } });
      this.entries = data.entries;
      const names = new Set(this.entries.map((e) => e.name));
      this.selected = new Set([...this.selected].filter((n) => names.has(n)));
      this.render();
    } catch (err) {
      this.entries = [];
      clear(this.list, errorState(err, () => this.refresh()));
      this.updateStatus();
    }
  }

  renderCrumbs() {
    const root = this.roots[this.root];
    const parts = this.path ? this.path.split('/') : [];
    const crumb = (label, p) => {
      const el = h('button', { class: 'fm-crumb', onclick: () => this.go(this.root, p) }, label);
      this.dropTarget(el, () => ({ root: this.root, path: p }));
      return el;
    };
    clear(this.crumbs, crumb(root?.name || '…', ''), parts.map((name, i) => [h('span', { class: 'fm-crumb-sep' }, '›'), crumb(name, parts.slice(0, i + 1).join('/'))]));
    this.crumbs.scrollLeft = this.crumbs.scrollWidth;
    this.backBtn.disabled = !this.history.length;
    this.fwdBtn.disabled = !this.future.length;
    this.upBtn.disabled = !this.path;
  }

  // ---- Listing ----
  visible() {
    const q = this.filter.value.trim().toLowerCase();
    const { key, dir } = this.sort;
    const val = (e) => key === 'size' ? (e.size ?? -1) : key === 'modified' ? (e.modified ?? 0) : key === 'type' ? KIND_LABEL[kindOf(e)] + extOf(e.name) : e.name.toLowerCase();
    return this.entries
      .filter((e) => !q || e.name.toLowerCase().includes(q))
      .sort((a, b) => (b.dir - a.dir) || (val(a) < val(b) ? -dir : val(a) > val(b) ? dir : a.name.localeCompare(b.name, undefined, { numeric: true })));
  }

  render() {
    const items = this.visible();
    const head = (key, label) => h('button', { class: `fm-th ${this.sort.key === key ? 'sorted' : ''}`, onclick: () => {
      this.sort = { key, dir: this.sort.key === key ? -this.sort.dir : 1 };
      try { localStorage.setItem('mediadesk.files.sort', JSON.stringify(this.sort)); } catch { /* ignore */ }
      this.render();
    } }, label, this.sort.key === key ? (this.sort.dir > 0 ? ' ↑' : ' ↓') : '');
    const rows = h('div', { class: 'fm-rows' });
    this.allCheck = h('input', { type: 'checkbox', class: 'fm-check', 'aria-label': 'Select all', title: 'Select all' });
    this.allCheck.addEventListener('change', () => this.select(this.allCheck.checked ? items.map((x) => x.name) : []));
    clear(this.list, h('div', { class: 'fm-row fm-head' }, h('span', { class: 'fm-check-cell' }, this.allCheck), h('span', { class: 'fm-head-icon' }),
      head('name', 'Name'), head('modified', 'Modified'), head('type', 'Type'), head('size', 'Size')), rows);
    if (!items.length) rows.append(emptyState(this.entries.length ? 'Nothing matches the filter' : 'This folder is empty', this.entries.length ? '' : 'Drag files here to upload them.'));

    // Large folders render in chunks as you scroll.
    let shown = 0;
    const sentinel = h('div', { class: 'sentinel' });
    rows.append(sentinel);
    const more = () => {
      const chunk = items.slice(shown, shown + 300);
      shown += chunk.length;
      sentinel.before(...chunk.map((e) => this.row(e)));
      if (shown >= items.length) { this.observer?.disconnect(); sentinel.remove(); }
    };
    this.observer?.disconnect();
    this.observer = new IntersectionObserver((en) => { if (en[0].isIntersecting) more(); }, { root: this.list, rootMargin: '400px' });
    more();
    if (shown < items.length) this.observer.observe(sentinel);
    this.select([...this.selected]);
  }

  row(e) {
    const kind = kindOf(e);
    const check = h('input', { type: 'checkbox', class: 'fm-check', 'aria-label': `Select ${e.name}`, checked: this.selected.has(e.name) });
    check.addEventListener('click', (ev) => ev.stopPropagation());
    check.addEventListener('change', () => this.toggle(e.name));
    // HTML drag and drop doesn't work with touch; touch users move files with cut and paste.
    const el = h('div', { class: `fm-row ${this.selected.has(e.name) ? 'selected' : ''} ${this.isCut(e.name) ? 'cut' : ''}`, draggable: isTouch() ? 'false' : 'true', dataset: { name: e.name } },
      h('span', { class: 'fm-check-cell' }, check),
      h('span', { class: 'fm-icon', html: fileIcon(kind) }),
      h('span', { class: 'fm-name', title: e.name }, e.name, e.link ? h('span', { class: 'fm-link', title: 'Link' }, ' ↗') : null),
      h('span', { class: 'fm-date' }, e.modified ? new Date(e.modified).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—'),
      h('span', { class: 'fm-type' }, e.dir ? 'Folder' : `${KIND_LABEL[kind]}${extOf(e.name) ? ` (.${extOf(e.name)})` : ''}`),
      h('span', { class: 'fm-size' }, e.dir ? '' : e.size == null ? '—' : formatBytes(e.size)));
    el.addEventListener('click', (ev) => {
      if (ev.detail > 1) return;
      // Touch: a tap opens, unless you're already selecting, in which case it adds or removes the item.
      if (isTouch() && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) return this.selected.size ? this.toggle(e.name) : this.open(e);
      this.clickSelect(e.name, ev);
    });
    el.addEventListener('dblclick', () => this.open(e));
    if (e.dir) el.addEventListener('auxclick', (ev) => { if (ev.button === 1) { ev.preventDefault(); this.newTab(this.root, join(this.path, e.name)); } });
    el.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      if (!this.selected.has(e.name)) this.select([e.name]);
      this.rowMenu(ev, e);
    });
    el.addEventListener('dragstart', (ev) => {
      if (!this.selected.has(e.name)) this.select([e.name]);
      ev.dataTransfer.setData('application/x-mediadesk-files', JSON.stringify({ root: this.root, paths: this.selectedPaths() }));
      ev.dataTransfer.effectAllowed = 'copyMove';
    });
    if (e.dir) this.dropTarget(el, () => ({ root: this.root, path: join(this.path, e.name) }));
    return el;
  }

  // Accept items dragged from this list (move; hold Ctrl to copy).
  dropTarget(el, dest) {
    el.addEventListener('dragover', (ev) => {
      if (!ev.dataTransfer.types.includes('application/x-mediadesk-files')) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = ev.ctrlKey || ev.altKey || (!ev.shiftKey && dest().root !== this.root && (isLocal(dest().root) || isLocal(this.root))) ? 'copy' : 'move';
      el.classList.add('drop-over');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-over'));
    el.addEventListener('drop', (ev) => {
      el.classList.remove('drop-over');
      const raw = ev.dataTransfer.getData('application/x-mediadesk-files');
      if (!raw) return;
      ev.preventDefault();
      ev.stopPropagation();
      const src = JSON.parse(raw);
      const d = dest();
      if (src.paths.includes(d.path) && src.root === d.root) return;
      // Within a place, dragging moves; between this computer and the server (or two drives), it
      // copies, as file managers do between drives. Ctrl / Alt copies, Shift moves.
      const crossing = isLocal(src.root) || isLocal(d.root) ? src.root !== d.root : false;
      this.transfer(ev.shiftKey ? 'move' : ev.ctrlKey || ev.altKey || crossing ? 'copy' : 'move', src.root, src.paths, d.root, d.path);
    });
  }

  updateStatus() {
    const n = this.entries.length;
    const sel = this.entries.filter((e) => this.selected.has(e.name));
    const bytes = sel.reduce((a, e) => a + (e.size || 0), 0);
    const root = this.roots[this.root];
    clear(this.statusBar,
      h('span', {}, `${n} item${n === 1 ? '' : 's'}`),
      sel.length ? h('span', {}, ` · ${sel.length} selected${bytes ? ` (${formatBytes(bytes)})` : ''}`) : null,
      clipboard.paths.length ? h('span', { class: 'fm-clip' }, ` · ${clipboard.paths.length} item${clipboard.paths.length > 1 ? 's' : ''} ${clipboard.mode === 'move' ? 'cut' : 'copied'}`) : null,
      h('span', { class: 'spacer' }),
      root?.free != null ? h('span', {}, `${formatBytes(root.free)} free`) : null);
    const one = sel.length === 1;
    this.selActions.forEach((btn, i) => { btn.disabled = !sel.length || (i === 2 && !one); });
    this.pasteBtn.disabled = !clipboard.paths.length;
  }

  // ---- Selection ----
  select(names) {
    this.selected = new Set(names);
    this.list.querySelectorAll('.fm-row[data-name]').forEach((r) => {
      const on = this.selected.has(r.dataset.name);
      r.classList.toggle('selected', on);
      const c = r.querySelector('.fm-check');
      if (c) c.checked = on;
    });
    if (this.allCheck) {
      const total = this.visible().length;
      this.allCheck.checked = total > 0 && this.selected.size >= total;
      this.allCheck.indeterminate = this.selected.size > 0 && this.selected.size < total;
    }
    this.list.classList.toggle('selecting', this.selected.size > 0);
    this.updateStatus();
  }
  toggle(name) {
    const next = new Set(this.selected);
    next.has(name) ? next.delete(name) : next.add(name);
    this.anchor = name;
    this.select([...next]);
  }
  clickSelect(name, ev) {
    const items = this.visible().map((e) => e.name);
    if (ev.shiftKey && this.anchor && items.includes(this.anchor)) {
      const [a, b] = [items.indexOf(this.anchor), items.indexOf(name)].sort((x, y) => x - y);
      return this.select(items.slice(a, b + 1));
    }
    this.anchor = name;
    if (ev.ctrlKey || ev.metaKey) {
      const next = new Set(this.selected);
      next.has(name) ? next.delete(name) : next.add(name);
      return this.select([...next]);
    }
    this.select([name]);
  }
  selectedPaths() { return [...this.selected].map((n) => join(this.path, n)); }
  selectedEntries() { return this.entries.filter((e) => this.selected.has(e.name)); }
  isCut(name) { return clipboard.mode === 'move' && clipboard.root === this.root && clipboard.paths.includes(join(this.path, name)); }

  onKey(e) {
    if (e.target !== this.list) return;
    const mod = e.ctrlKey || e.metaKey;
    const items = this.visible();
    const idx = items.findIndex((x) => x.name === this.anchor);
    const move = (to) => {
      const t = items[Math.max(0, Math.min(items.length - 1, to))];
      if (!t) return;
      this.anchor = t.name;
      this.select([t.name]);
      this.list.querySelector(`.fm-row[data-name="${CSS.escape(t.name)}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    if (e.key === 'ArrowDown') { e.preventDefault(); move(idx + 1); }
    else if (e.key === 'ArrowUp' && !e.altKey) { e.preventDefault(); move(idx - 1); }
    else if (e.key === 'Enter') { const one = this.selectedEntries(); if (one.length === 1) this.open(one[0]); }
    else if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowUp')) { e.preventDefault(); this.up(); }
    else if (e.key === 'Delete') this.remove();
    else if (e.key === 'F2') this.rename();
    else if (e.key === 'Escape') this.select([]);
    else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); this.select(items.map((x) => x.name)); }
    else if (mod && e.key.toLowerCase() === 'c') this.toClipboard('copy');
    else if (mod && e.key.toLowerCase() === 'x') this.toClipboard('move');
    else if (mod && e.key.toLowerCase() === 'v') this.paste();
  }

  rowMenu(ev, e) {
    const many = this.selected.size > 1;
    if (this.local) {
      // On a drive on this computer: what works without the server.
      const ro = this.local.readOnly;
      return contextMenu(ev.clientX, ev.clientY, [
        { label: e.dir ? 'Open' : 'Open in Preview', icon: e.dir ? icon.folder : icon.eye, disabled: many, action: () => this.open(e) },
        e.dir ? { label: 'Open in new tab', icon: icon.plus, disabled: many, action: () => this.newTab(this.root, join(this.path, e.name)) } : null,
        !e.dir ? { label: 'Save a copy', icon: icon.download, action: () => this.download() } : null,
        '-',
        ro ? null : { label: 'Cut', icon: ICON_CUT, action: () => this.toClipboard('move') },
        { label: 'Copy', icon: ICON_COPY, action: () => this.toClipboard('copy') },
        !ro && e.dir && clipboard.paths.length ? { label: 'Paste into folder', icon: ICON_PASTE, action: () => this.paste(join(this.path, e.name)) } : null,
        ro ? null : { label: 'Rename', icon: ICON_RENAME, disabled: many, action: () => this.rename() },
        ro ? null : '-',
        ro ? null : { label: many ? `Delete ${this.selected.size} items` : 'Delete', icon: icon.trash, action: () => this.remove() },
      ].filter(Boolean));
    }
    contextMenu(ev.clientX, ev.clientY, [
      { label: e.dir ? 'Open' : kindOf(e) === 'text' ? 'Open in Notes' : 'Open in Preview', icon: e.dir ? icon.folder : icon.eye, disabled: many, action: () => this.open(e) },
      e.dir ? { label: 'Open in new tab', icon: icon.plus, disabled: many, action: () => this.newTab(this.root, join(this.path, e.name)) } : null,
      !e.dir ? { label: 'Download', icon: icon.download, action: () => this.download() } : null,
      !e.dir && /\.(log|lo_|txt)$/i.test(e.name) ? { label: 'Open in Log Viewer', icon: appIcon.logs, disabled: many, action: () => openApp('logs', { root: this.root, path: join(this.path, e.name), key: `${this.root}:${join(this.path, e.name)}` }) } : null,
      !e.dir && BOOK_NAME.test(e.name) ? { label: 'Read in Books', icon: appIcon.ebooks, disabled: many, action: () => openApp('ebooks', { root: this.root, path: join(this.path, e.name), name: e.name }) } : null,
      !e.dir && BOOK_NAME.test(e.name) ? { label: 'Send to Kindle…', icon: KINDLE_ICON, disabled: many, action: () => this.sendToKindle(e) } : null,
      !e.dir && getApp('bookmanager') && /\.(epub|pdf|cbz|cbr|cb7|cbt|zip|rar|7z|mobi|azw3?|prc|fb2|txt|rtf|docx|odt|lit|html?)$/i.test(e.name) ? { label: 'Convert in Book Manager', icon: appIcon.bookmanager, disabled: many, action: () => openApp('bookmanager', { root: this.root, path: join(this.path, e.name), name: e.name }) } : null,
      !e.dir && getApp('bookmanager') && /\.(cbz|cbr|cb7|cbt)$/i.test(e.name) ? { label: 'Edit pages in Book Manager', icon: appIcon.bookmanager, disabled: many, action: () => openApp('bookmanager', { root: this.root, path: join(this.path, e.name), name: e.name, mode: 'pages' }) } : null,
      !e.dir && kindOf(e) !== 'text' ? { label: 'Open in Notes', icon: appIcon.notes, disabled: many, action: () => openApp('notes', { root: this.root, path: join(this.path, e.name) }) } : null,
      ...this.archiveItems(e, many),
      ...this.offlineItems(),
      !e.dir && /\.(png|jpe?g|gif|webp|bmp|svg|avif|ora)$/i.test(e.name) ? { label: 'Edit in Paint Pro', icon: appIcon.paintpro, disabled: many, action: () => openApp('paintpro', { root: this.root, path: join(this.path, e.name) }) } : null,
      !e.dir && /\.(png|jpe?g|gif|webp|bmp)$/i.test(e.name) ? { label: 'Edit in Paint', icon: appIcon.paint, disabled: many, action: () => openApp('paint', { root: this.root, path: join(this.path, e.name) }) } : null,
      kindOf(e) === 'image' && extOf(e.name) !== 'ico' && extOf(e.name) !== 'tbn' ? { label: 'Set as desktop wallpaper', icon: icon.image, disabled: many, action: () => this.setWallpaper(e) } : null,
      ...(this.selectedAudio().length ? ['-',
        { label: 'Play in Music', icon: icon.play, action: () => this.toMusic(true) },
        { label: 'Add to Music playlist', icon: icon.plus, action: () => this.toMusic(false) }] : []),
      '-',
      { label: 'Cut', icon: ICON_CUT, action: () => this.toClipboard('move') },
      { label: 'Copy', icon: ICON_COPY, action: () => this.toClipboard('copy') },
      e.dir && clipboard.paths.length ? { label: 'Paste into folder', icon: ICON_PASTE, action: () => this.paste(join(this.path, e.name)) } : null,
      { label: 'Rename', icon: ICON_RENAME, disabled: many, action: () => this.rename() },
      '-',
      { label: many ? `Delete ${this.selected.size} items` : 'Delete', icon: icon.trash, action: () => this.remove() },
    ].filter(Boolean));
  }

  // Cloud storage (admins): keep chosen files and folders as an offline copy, synced both ways.
  offlineItems() {
    const r = this.roots[this.root];
    if (!r?.network?.cloud || r.network.isOfflineCopy || window.mediadeskSession?.user?.role !== 'admin') return [];
    const oc = r.network.offlineCopy;
    if (oc?.mode === 'all') return ['-', { label: 'Kept offline (everything)', icon: CLOUD_ICON, disabled: true }];
    const rels = this.selectedEntries().map((x) => join(this.path, x.name) + (x.dir ? '/' : ''));
    const kept = new Set(oc?.paths || []);
    const inKept = (p) => kept.has(p) || [...kept].some((k) => k.endsWith('/') && p.startsWith(k));
    const on = rels.filter((p) => kept.has(p));
    const run = async (body, msg) => {
      try { await keepOffline(r.network.id, body); toast(msg, { type: 'success', body: body.add ? `In Files as “${r.name} (offline)”, synced both ways.` : 'The copies already made stay in the offline folder.' }); } catch (err) { toastError(err); }
      try { state.config = await portal.config(); } catch { /* later */ }
      await this.loadRoots();
    };
    return ['-',
      rels.some((p) => !inKept(p)) ? { label: 'Keep offline', icon: CLOUD_ICON, action: () => run({ add: rels.filter((p) => !inKept(p)) }, rels.length > 1 ? `Keeping ${rels.length} items offline` : 'Keeping it offline') } : null,
      on.length ? { label: 'Stop keeping offline', icon: CLOUD_ICON, action: () => run({ remove: on }, 'No longer kept offline') } : null,
      !on.length && rels.every(inKept) ? { label: 'Kept offline (in a folder kept offline)', icon: CLOUD_ICON, disabled: true } : null,
    ].filter(Boolean);
  }

  // 7-Zip commands, when 7-Zip is installed on the server (see the Archive Expander).
  archiveItems(e, many) {
    if (!state.config.archive?.available) return [];
    const sel = this.selectedEntries();
    const names = sel.map((x) => x.name);
    const isDir = Object.fromEntries(sel.map((x) => [x.name, x.dir]));
    const arcs = sel.length && sel.every((x) => !x.dir && isArchiveName(x.name));
    const base = sel.length === 1 ? (e.dir ? e.name : e.name.replace(/\.[^.]+$/, '')) : (this.path.split('/').pop() || 'Archive');
    const done = () => this.refresh();
    return ['-',
      !e.dir && canOpenAsArchive(e.name) ? { label: 'Open in Archive Expander', icon: appIcon.archive, disabled: many, action: () => openApp('archive', { root: this.root, path: join(this.path, e.name) }) } : null,
      arcs ? { label: 'Extract Here', icon: appIcon.archive, action: async () => { for (const n of names) await quickExtract(this.root, join(this.path, n), false); done(); } } : null,
      arcs ? { label: many ? 'Extract each to its own folder' : `Extract to “${e.name.replace(/\.(tar\.)?[^.]+$/, '')}/”`, icon: appIcon.archive, action: async () => { for (const n of names) await quickExtract(this.root, join(this.path, n), true); done(); } } : null,
      { label: 'Add to archive…', icon: appIcon.archive, action: async () => { if (await addToArchive(this.root, this.path, names, isDir)) done(); } },
      { label: `Add to “${base}.zip”`, icon: appIcon.archive, action: async () => { if (await quickAdd(this.root, this.path, names, 'zip')) done(); } },
    ].filter(Boolean);
  }

  async setWallpaper(e) {
    try {
      await setWallpaperFromFile(this.root, join(this.path, e.name));
      toast('Wallpaper changed', { body: e.name, type: 'success', icon: appIcon.files, timeout: 2500 });
    } catch (err) { toastError(err, 'Could not set the wallpaper'); }
  }

  selectedAudio() {
    return fromFiles(this.root, this.path, this.selectedEntries());
  }
  toMusic(play) {
    const tracks = this.selectedAudio();
    if (tracks.length) openApp('music', { tracks, play });
  }

  // ---- Actions ----
  open(e) {
    if (e.dir) return this.go(this.root, join(this.path, e.name));
    if (this.local) return this.openLocal(e);
    // Log files open in the Log Viewer (Notes is still in the right-click menu).
    if (/\.(log|lo_)$/i.test(e.name)) return openApp('logs', { root: this.root, path: join(this.path, e.name), key: `${this.root}:${join(this.path, e.name)}` });
    // OpenRaster pictures (layered) open in Paint Pro.
    if (/\.ora$/i.test(e.name)) return openApp('paintpro', { root: this.root, path: join(this.path, e.name) });
    // Archives open in the Archive Expander, like double-clicking them with 7-Zip installed.
    if (isArchiveName(e.name) && state.config.archive?.available) return openApp('archive', { root: this.root, path: join(this.path, e.name) });
    this.preview(e);
  }

  // A file on a drive on this computer: Preview shows it from here (the server never sees it).
  async openLocal(e) {
    try {
      const file = await drive.getFile(this.local, join(this.path, e.name));
      openApp('preview', { key: `${this.root}:${join(this.path, e.name)}`, file, name: e.name, from: this.local.name });
    } catch (err) { toastError(err, 'Couldn’t open it'); }
  }

  async newFolder() {
    const name = await promptName('New folder', 'Folder name', 'New folder');
    if (!name) return;
    try {
      if (this.local) { await drive.mkdir(this.local, this.path, name); await this.refresh(); this.select([name]); return; }
      await call('mkdir', { method: 'POST', body: { root: this.root, path: this.path, name } });
      await this.refresh();
      this.select([name]);
    } catch (err) { toastError(err, 'Could not create folder'); }
  }

  async rename() {
    const [e] = this.selectedEntries();
    if (!e || this.selected.size !== 1) return;
    const name = await promptName('Rename', 'New name', e.name, true);
    if (!name || name === e.name) return;
    try {
      if (this.local) await drive.rename(this.local, join(this.path, e.name), name);
      else await call('rename', { method: 'POST', body: { root: this.root, path: join(this.path, e.name), name } });
      await this.refresh();
      this.select([name]);
    } catch (err) { toastError(err, 'Could not rename'); }
  }

  async remove() {
    const sel = this.selectedEntries();
    if (!sel.length) return;
    const folders = sel.filter((e) => e.dir).length;
    const what = sel.length === 1 ? `“${sel[0].name}”` : `${sel.length} items`;
    const ok = await confirmDialog({
      title: `Delete ${what}?`, danger: true, confirm: 'Delete permanently',
      message: `This can’t be undone — files are deleted from ${this.local ? this.local.name : 'the server'}, not moved to a recycle bin.${folders ? ' Folders are deleted with everything inside them.' : ''}`,
    });
    if (!ok) return;
    try {
      if (this.local) await drive.remove(this.local, this.selectedPaths());
      else await call('delete', { method: 'POST', body: { root: this.root, paths: this.selectedPaths() } });
      toast(`Deleted ${what}`, { icon: appIcon.files });
      this.selected.clear();
      this.refresh();
      this.loadRootsQuiet();
    } catch (err) { toastError(err, 'Could not delete'); this.refresh(); }
  }

  toClipboard(mode) {
    if (!this.selected.size) return;
    Object.assign(clipboard, { mode, root: this.root, paths: this.selectedPaths() });
    toast(`${clipboard.paths.length} item${clipboard.paths.length > 1 ? 's' : ''} ${mode === 'move' ? 'cut' : 'copied'}`, { body: 'Go to another folder and choose Paste.', icon: appIcon.files, timeout: 2500 });
    this.render();
  }

  async paste(destPath = this.path) {
    if (!clipboard.paths.length) return;
    const { mode, root, paths } = clipboard;
    const ok = await this.transfer(mode, root, paths, this.root, destPath);
    if (ok && mode === 'move') Object.assign(clipboard, { mode: null, root: null, paths: [] });
    this.updateStatus();
  }

  async transfer(mode, root, paths, destRoot, destPath) {
    if (isLocal(root) || isLocal(destRoot)) return this.transferLocal(mode, root, paths, destRoot, destPath);
    const label = `${mode === 'move' ? 'Moving' : 'Copying'} ${paths.length} item${paths.length > 1 ? 's' : ''}`;
    const busy = h('div', { class: 'fm-busy' }, h('div', { class: 'spinner sm' }), `${label}…`);
    this.uploads.hidden = false;
    this.uploads.append(busy);
    try {
      await call(mode, { method: 'POST', body: { root, paths, destRoot, destPath } });
      toast(`${mode === 'move' ? 'Moved' : 'Copied'} ${paths.length} item${paths.length > 1 ? 's' : ''}`, { icon: appIcon.files, type: 'success', timeout: 3000 });
      return true;
    } catch (err) {
      toastError(err, `${mode === 'move' ? 'Move' : 'Copy'} failed`);
      return false;
    } finally {
      busy.remove();
      if (!this.uploads.children.length) this.uploads.hidden = true;
      this.refresh();
      this.loadRootsQuiet();
    }
  }

  // Progress for copying to or from a drive on this computer (in the uploads panel).
  job(title) {
    const bar = progressBar(0);
    const label = h('span', { class: 'small muted fm-upload-status' }, 'Starting…');
    const item = h('div', { class: 'fm-upload' }, h('span', { class: 'fm-icon', html: USB_ICON }), h('div', { class: 'grow' }, h('div', { class: 'fm-upload-name' }, title), bar, label));
    this.uploads.hidden = false;
    this.uploads.append(item);
    let name = '', n = 0, of = 1;
    return {
      step: (nm, i, total) => { name = nm; n = i; of = total; label.textContent = `${nm} (${i + 1} of ${total})`; bar.firstChild.style.width = `${(i / total) * 100}%`; },
      bytes: (done, size) => { label.textContent = `${name} (${n + 1} of ${of}) · ${formatBytes(done)}${size ? ` of ${formatBytes(size)}` : ''}`; bar.firstChild.style.width = `${((n + (size ? done / size : 0)) / of) * 100}%`; },
      done: () => { item.remove(); if (!this.uploads.children.length) this.uploads.hidden = true; },
    };
  }

  // Copying or moving to, from or between drives on this computer.
  async transferLocal(mode, root, paths, destRoot, destPath) {
    const src = this.roots[root], dest = this.roots[destRoot];
    if (!src || !dest) { toastError(new Error('That drive isn’t connected any more')); return false; }
    if (isLocal(destRoot) && dest.readOnly) { toastError(new Error('That drive was opened read-only')); return false; }
    if (mode === 'move' && isLocal(root) && src.readOnly) mode = 'copy';
    for (const d of [src, dest]) if (d.local && await drive.permission(d, true) !== 'granted') { toastError(new Error(`${d.name} needs your permission again: open it in the sidebar and allow it`)); return false; }
    const where = (r) => (isLocal(r) ? this.roots[r].name : 'the server');
    const job = this.job(`${mode === 'move' ? 'Moving' : 'Copying'} ${paths.length} item${paths.length > 1 ? 's' : ''} to ${where(destRoot)}`);
    const release = await keepAwake();
    let ok = true;
    try {
      if (isLocal(root) && isLocal(destRoot)) {
        // Drive to drive (or within one).
        for (const [i, p] of paths.entries()) {
          job.step(p.split('/').pop(), i, paths.length);
          if (root === destRoot && parentOf(p) === destPath) continue;
          await drive.copyWithin(src, p, dest, destPath, null, (f) => job.bytes(0, f.size));
          if (mode === 'move') await drive.remove(src, [p]);
        }
      } else if (isLocal(root)) {
        // Drive to the server: folders made, files uploaded (resumable, as any upload).
        const items = [];
        for (const p of paths) items.push(...await drive.walk(src, p));
        const files = items.filter((x) => x.file);
        let i = 0;
        for (const it of items) {
          if (it.dir) {
            try { await call('mkdir', { method: 'POST', body: { root: destRoot, path: join(destPath, parentOf(it.dir)), name: it.dir.split('/').pop() } }); } catch (err) { if (err.status !== 409) throw err; }
            continue;
          }
          job.step(it.file.name, i++, files.length);
          await this.uploadOne(it.file, destRoot, join(destPath, it.rel), false, { onProgress: (f) => job.bytes(f * it.file.size, it.file.size) });
        }
        if (mode === 'move') await drive.remove(src, paths);
      } else {
        // The server to a drive: each file downloaded straight onto it.
        const files = [];
        const gather = async (p, rel) => {
          const parent = await call('list', { params: { root, path: parentOf(p), hidden: 1 } });
          const e = parent.entries.find((x) => x.name === p.split('/').pop());
          if (!e) return;
          if (!e.dir) { files.push({ path: p, rel, size: e.size }); return; }
          const here = rel ? `${rel}/${e.name}` : e.name;
          files.push({ dir: here });
          const sub = await call('list', { params: { root, path: p, hidden: 1 } });
          for (const c of sub.entries) await gather(join(p, c.name), here);
        };
        for (const p of paths) await gather(p, '');
        const total = files.filter((f) => !f.dir).length;
        const existing = new Set((await drive.list(dest, destPath, true)).map((e) => e.name));
        const clash = paths.map((p) => p.split('/').pop()).filter((n) => existing.has(n));
        if (clash.length && !await confirmDialog({ title: `Replace ${clash.length === 1 ? `“${clash[0]}”` : `${clash.length} items`} on ${dest.name}?`, message: 'Files with the same names are already there.', confirm: 'Replace', danger: true })) { ok = false; return false; }
        let i = 0;
        for (const f of files) {
          if (f.dir) { await drive.mkdir(dest, join(destPath, parentOf(f.dir)), f.dir.split('/').pop()).catch((err) => { if (err.status !== 409) throw err; }); continue; }
          const name = f.path.split('/').pop();
          job.step(name, i++, total);
          const res = await fetch(fileUrl(root, f.path), { credentials: 'same-origin' });
          if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
          await drive.writeFile(dest, join(destPath, f.rel), name, res, { size: f.size, onProgress: job.bytes });
        }
        if (mode === 'move') await call('delete', { method: 'POST', body: { root, paths } });
      }
      toast(`${mode === 'move' ? 'Moved' : 'Copied'} ${paths.length} item${paths.length > 1 ? 's' : ''} to ${where(destRoot)}`, { icon: appIcon.files, type: 'success', timeout: 3000 });
      return true;
    } catch (err) {
      toastError(err, `${mode === 'move' ? 'Move' : 'Copy'} failed`);
      ok = false;
      return false;
    } finally {
      release();
      job.done();
      void ok;
      this.refresh();
      this.loadRootsQuiet();
    }
  }

  download() {
    const files = this.selectedEntries().filter((e) => !e.dir);
    if (!files.length) return toast('Select one or more files to download (folders can’t be downloaded).', { type: 'error' });
    const local = this.local, path = this.path;
    files.forEach((e, i) => setTimeout(async () => {
      let href = fileUrl(this.root, join(path, e.name));
      if (local) { try { href = URL.createObjectURL(await drive.getFile(local, join(path, e.name))); setTimeout(() => URL.revokeObjectURL(href), 60e3); } catch (err) { toastError(err); return; } }
      const a = h('a', { href, download: e.name });
      document.body.append(a); a.click(); a.remove();
    }, i * 400));
  }

  loadRootsQuiet() {
    call('roots').then((r) => { this.roots = r; this.attachDrives(); this.updateStatus(); }).catch(() => {});
  }
  // Drives on this computer sit alongside the shared folders (by their "L…" ids).
  attachDrives() { for (const d of this.drives) this.roots[d.id] = d; }

  // ---- Kindle ----
  // A book file sent to the Kindle app (downloaded for it, or emailed by Send to Kindle).
  async sendToKindle(e) {
    let status;
    try {
      const res = await fetch('/portal/ebooks/kindle/status', { credentials: 'same-origin' });
      status = await res.json();
      if (!res.ok) throw new Error(status.error || `HTTP ${res.status}`);
    } catch (err) { toastError(err, 'Send to Kindle isn’t available'); return; }
    const ext = e.name.split('.').pop().toLowerCase();
    const format = { azw: 'mobi', prc: 'mobi' }[ext] || ext;
    kindleDialog({ lib: status }, { shared: { root: this.root, path: join(this.path, e.name) }, title: e.name.replace(/\.[^.]+$/, ''), format });
  }
  // Books on this device (a Kindle Fire, say) copied into this folder, skipping ones already here.
  backupBooks() {
    if (this.local) { toast('Choose a folder on the server first', { body: 'Books are backed up into a shared folder on the MediaDesk server.' }); return; }
    const root = this.root;
    const base = this.path;
    const r = this.roots[root];
    const abs = `${(r?.path || '').replace(/[\\/]+$/, '')}/${base}`.replace(/\\/g, '/').replace(/\/+$/, '');
    const books = (state.config?.ebooks?.folder || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const inLibrary = Boolean(books) && (abs === books || abs.startsWith(`${books}/`));
    backupDialog({}, filesTarget({
      folderName: base ? base.split('/').pop() : r?.alias || r?.name || 'this folder',
      inLibrary,
      list: async (sub) => (await call('list', { params: { root, path: join(base, sub), hidden: 1 } })).entries.filter((x) => !x.dir),
      mkdir: async (name) => { try { await call('mkdir', { method: 'POST', body: { root, path: base, name } }); } catch (err) { if (err.status !== 409) throw err; } },
      upload: async (file, sub, onProgress) => { await this.uploadOne(file, root, join(base, sub), false, { onProgress, throwErrors: true }); return {}; },
      refresh: () => { if (root === this.root && base === this.path) this.refresh(); this.loadRootsQuiet(); },
    }));
  }

  // ---- Upload ----
  async upload(fileList) {
    if (!fileList.length) return;
    if (this.local) {
      // Files dropped from the computer onto a drive: written straight to it.
      const d = this.local, path = this.path;
      const job = this.job(`Copying ${fileList.length} file${fileList.length > 1 ? 's' : ''} to ${d.name}`);
      try {
        for (const [i, f] of fileList.entries()) { job.step(f.name, i, fileList.length); await drive.writeFile(d, path, f.name, f, { onProgress: job.bytes }); }
      } catch (err) { toastError(err, 'Copy failed'); } finally { job.done(); }
      if (this.local === d && this.path === path) this.refresh();
      return;
    }
    const root = this.root, path = this.path;
    this.uploads.hidden = false;
    const release = await keepAwake();
    try {
      for (const file of fileList) {
        await this.uploadOne(file, root, path, false);
      }
    } finally { release(); }
    if (!this.uploads.querySelector('.fm-upload')) this.uploads.hidden = true;
    if (root === this.root && path === this.path) this.refresh();
    this.loadRootsQuiet();
  }

  // Sends the file in pieces. A piece that fails (Wi-Fi drop, server restart, phone asleep) is
  // retried with increasing waits before the upload gives up, and nothing has to start over.
  async uploadOne(file, root, path, overwrite, opts = {}) {
    const bar = progressBar(0);
    const label = h('span', { class: 'small muted fm-upload-status' }, 'Starting…');
    let cancelled = false;
    let xhr = null;
    let id = null;
    const cancelBtn = h('button', { class: 'btn btn-icon btn-sm', title: 'Cancel upload', html: icon.x, onclick: () => { cancelled = true; xhr?.abort(); } });
    const item = h('div', { class: 'fm-upload' }, h('span', { class: 'fm-icon', html: fileIcon(kindOf({ name: file.name })) }),
      h('div', { class: 'grow' }, h('div', { class: 'fm-upload-name' }, file.name), bar, label), cancelBtn);
    this.uploads.append(item);
    const setBar = (pct) => { bar.firstChild.style.width = `${pct}%`; };

    try {
      try {
        ({ id } = await call('upload/start', { method: 'POST', body: { root, path, name: file.name, size: file.size, overwrite } }));
      } catch (err) {
        if (err.status === 409 && !overwrite && opts.throwErrors) { item.remove(); throw new Error('A different file with this name is already there'); }
        if (err.status === 409 && !overwrite) {
          item.remove();
          const ok = await confirmDialog({ title: `Replace “${file.name}”?`, message: 'A file with this name already exists in this folder.', confirm: 'Replace', danger: true });
          if (ok) await this.uploadOne(file, root, path, true);
          return;
        }
        throw err;
      }

      // Speed is averaged over the last few seconds for a steady time-left estimate.
      const samples = [[performance.now(), 0]];
      const showProgress = (sent) => {
        const now = performance.now();
        samples.push([now, sent]);
        while (samples.length > 2 && now - samples[0][0] > 8000) samples.shift();
        const [t0, b0] = samples[0];
        const rate = now > t0 ? ((sent - b0) / (now - t0)) * 1000 : 0;
        setBar(file.size ? (sent / file.size) * 100 : 100);
        opts.onProgress?.(file.size ? sent / file.size : 1);
        const left = rate > 0 ? ` · ${formatDuration((file.size - sent) / rate)} left` : '';
        label.textContent = `${formatBytes(sent)} of ${formatBytes(file.size)}${rate > 0 ? ` · ${formatBytes(rate)}/s` : ''}${left}`;
      };

      let offset = 0;
      let failures = 0;
      let chunkSize = UPLOAD_CHUNK;
      while (offset < file.size) {
        if (cancelled) throw Object.assign(new Error('cancelled'), { cancelled: true });
        const piece = file.slice(offset, offset + chunkSize);
        try {
          const r = await new Promise((resolve, reject) => {
            xhr = new XMLHttpRequest();
            xhr.open('POST', `/portal/files/upload/chunk?${new URLSearchParams({ root, id, offset })}`);
            xhr.setRequestHeader('X-MediaDesk', '1');
            xhr.upload.onprogress = (e) => showProgress(offset + e.loaded);
            xhr.onload = () => {
              let data = {};
              try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
              if (xhr.status >= 400) reject(Object.assign(new Error(data.error || `HTTP ${xhr.status}`), { status: xhr.status, data }));
              else resolve(data);
            };
            xhr.onerror = () => reject(Object.assign(new Error('Connection lost'), { status: 0 }));
            xhr.onabort = () => reject(Object.assign(new Error('cancelled'), { cancelled: true }));
            xhr.send(piece);
          });
          offset = r.received;
          failures = 0;
          showProgress(offset);
        } catch (err) {
          if (err.cancelled || cancelled) throw Object.assign(new Error('cancelled'), { cancelled: true });
          // The server says where it got to; carry on from there.
          if (err.status === 409 && typeof err.data?.received === 'number') { offset = err.data.received; continue; }
          // A reverse proxy in front of MediaDesk may cap request size (nginx defaults to 1 MB): use smaller pieces.
          if (err.status === 413 && chunkSize > 256 * 1024) { chunkSize = Math.max(256 * 1024, Math.floor(chunkSize / 4)); continue; }
          // Retry network problems and server hiccups; anything else (full disk, expired upload) is final.
          const retryable = err.status === 0 || (err.status >= 500 && err.status !== 507);
          if (!retryable || ++failures > UPLOAD_RETRIES) throw err;
          const wait = Math.min(30, 2 ** failures);
          for (let s = wait; s > 0 && !cancelled; s--) {
            label.textContent = `Connection problem — retrying in ${s}s (attempt ${failures} of ${UPLOAD_RETRIES})`;
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      }

      label.textContent = 'Finishing…';
      setBar(100);
      await call('upload/finish', { method: 'POST', body: { root, id } });
      item.remove();
    } catch (err) {
      item.remove();
      if (id) call('upload/cancel', { method: 'POST', body: { root, id } }).catch(() => {});
      if (opts.throwErrors) throw err.cancelled ? new Error('Cancelled') : err;
      if (err.cancelled) toast(`Upload cancelled: ${file.name}`);
      else toastError(err, `Upload failed: ${file.name}`);
    }
  }

  // ---- Preview ----
  // Text opens in Notes; everything else in Preview.
  preview(e) {
    const p = join(this.path, e.name);
    if (kindOf(e) === 'text') openApp('notes', { root: this.root, path: p });
    else if (/\.(epub|cbz|cbr|cb7|cbt|mobi|azw3?|prc|fb2)$/i.test(e.name)) openApp('ebooks', { root: this.root, path: p, name: e.name });
    else openApp('preview', { key: `${this.root}:${p}`, root: this.root, path: p, size: e.size, modified: e.modified });
  }
}

// While uploading: ask the browser to keep the screen on (phones suspend pages when the screen
// locks) and warn before the tab is closed. Returns a function that undoes both.
let activeUploads = 0;
let wakeLock = null;
const warnBeforeLeaving = (e) => { e.preventDefault(); e.returnValue = ''; };
async function keepAwake() {
  if (activeUploads++ === 0) {
    addEventListener('beforeunload', warnBeforeLeaving);
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--activeUploads === 0) {
      removeEventListener('beforeunload', warnBeforeLeaving);
      wakeLock?.release().catch(() => {});
      wakeLock = null;
    }
  };
}
// A wake lock is dropped when the page is hidden; take it again when it's visible.
document.addEventListener('visibilitychange', async () => {
  if (activeUploads && !document.hidden && (!wakeLock || wakeLock.released)) {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
  }
});

function promptName(title, label, value, selectStem = false) {
  return new Promise((resolve) => {
    const input = h('input', { class: 'input', value, spellcheck: 'false' });
    const done = (v) => { overlay.remove(); resolve(v); };
    const overlay = h('div', { class: 'dialog-overlay', onclick: (ev) => { if (ev.target === overlay) done(null); } },
      h('form', { class: 'dialog', onsubmit: (ev) => { ev.preventDefault(); done(input.value.trim() || null); } },
        h('h3', {}, title),
        h('label', { class: 'field', style: { margin: '14px 0 0' } }, h('span', {}, label), input),
        h('div', { class: 'dialog-actions' },
          h('button', { class: 'btn', type: 'button', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn btn-primary', type: 'submit' }, 'OK'))));
    overlay.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') done(null); });
    document.body.append(overlay);
    input.focus();
    const dot = value.lastIndexOf('.');
    input.setSelectionRange(0, selectStem && dot > 0 ? dot : value.length);
  });
}
