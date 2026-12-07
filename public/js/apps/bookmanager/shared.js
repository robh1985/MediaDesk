// Book Manager: what its views share. Talking to the server, uploads, choosing books (from Books,
// Files or this device), a dialog, and the "when it's done" choices (Send to Kindle, Books, Files).

import { h, clear, toast, formatBytes } from '../../ui.js';
import { pickFile, filesEnabled } from '../../fileapi.js';
import { pageError } from '../../api.js';

const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const I = {
  convert: svg('<path d="M4 7h13M13 3l4 4-4 4"/><path d="M20 17H7M11 13l-4 4 4 4"/>'),
  jobs: svg('<path d="M8 6h13M8 12h13M8 18h13"/><path d="m3 6 1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2"/>'),
  details: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'),
  pages: svg('<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="9" rx="1"/><rect x="3" y="15" width="7" height="6" rx="1"/><rect x="14" y="15" width="7" height="6" rx="1"/>'),
  books: svg('<path d="M12 6c-2-1.4-5-2-8-1.3v13c3-.6 6-.1 8 1.3 2-1.4 5-1.9 8-1.3v-13C17 4 14 4.6 12 6z"/><path d="M12 6v13"/>'),
  folder: svg('<path d="M2.5 6.5A2 2 0 0 1 4.5 4.5h4.2l2 2h8.8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z"/>'),
  upload: svg('<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>'),
  download: svg('<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 18v1a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1"/>'),
  kindle: svg('<rect x="5" y="2.5" width="14" height="19" rx="2"/><path d="M8 6h8v9H8zM10 18.5h4"/>'),
  x: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  retry: svg('<path d="M4 12a8 8 0 1 0 2.3-5.7L4 8.5"/><path d="M4 4v4.5h4.5"/>'),
  stop: svg('<rect x="6" y="6" width="12" height="12" rx="2"/>'),
  log: svg('<path d="M6 2.5h8l5 5V21a.5.5 0 0 1-.5.5h-12A.5.5 0 0 1 6 21z"/><path d="M14 2.5V8h5M9 13h6M9 17h6"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  rotL: svg('<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 3v6h6"/>'),
  rotR: svg('<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/>'),
  split: svg('<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M12 3v18" stroke-dasharray="2 2"/>'),
  cover: svg('<path d="M12 2 15 8.5l7 .8-5.2 4.8 1.5 7L12 17.6 5.7 21l1.5-7L2 9.3l7-.8z"/>'),
  left: svg('<path d="M15 18l-6-6 6-6"/>'),
  right: svg('<path d="M9 18l6-6-6-6"/>'),
  undo: svg('<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>'),
  volume: svg('<path d="M4 4v16M20 4v16"/><path d="M8 12h8M13 9l3 3-3 3"/>'),
  check: svg('<path d="M5 12l5 5 9-10"/>'),
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
};

export async function api(route, { method = 'GET', body, params } = {}) {
  const qs = params ? `?${new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''))}` : '';
  const res = await fetch(`/portal/bookmanager/${route}${qs}`, { method, credentials: 'same-origin', headers: { 'X-MediaDesk': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json().catch(() => ({})) : null;
  if (!data && type.includes('html')) throw new Error(pageError(res));
  if (data?.code === 'stale-page') window.dispatchEvent(new Event('mediadesk:stale'));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

// Uploads a file (with progress) to the server's uploads; resolves to { id, name, size }.
export function uploadFile(file, url, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url || `/portal/bookmanager/upload?${new URLSearchParams({ name: file.name })}`);
    x.setRequestHeader('X-MediaDesk', '1');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => {
      let d = null;
      try { d = JSON.parse(x.responseText); } catch { /* not JSON */ }
      if (x.status >= 200 && x.status < 300 && d) resolve(d); else reject(new Error(d?.error || `Upload failed (HTTP ${x.status})`));
    };
    x.onerror = () => reject(new Error('The upload was interrupted'));
    x.send(file);
  });
}

export const extOf = (name) => { const n = String(name).toLowerCase(); return n.endsWith('.kepub.epub') ? 'kepub' : n.includes('.') ? n.split('.').pop() : ''; };
export const COMIC = new Set(['cbz', 'cbr', 'cb7', 'cbt', 'zip', 'rar', '7z']);
export const kindOf = (name, dir) => (dir || COMIC.has(extOf(name)) ? 'comic' : ['pdf', 'epub'].includes(extOf(name)) ? 'either' : 'book');

let cssLoaded = false;
export function loadCss() {
  if (cssLoaded) return;
  cssLoaded = true;
  document.head.append(h('link', { rel: 'stylesheet', href: new URL('../../../css/bookmanager.css', import.meta.url).href }));
}

// A dialog in the middle of the screen. Resolves with what done() was given (null when closed).
export function dialog(title, build, { wide = false, actions = null } = {}) {
  loadCss();
  return new Promise((resolve) => {
    let closed = false;
    const done = (v = null) => { if (closed) return; closed = true; overlay.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
    const body = h('div', { class: 'bm-dlg-body' });
    const box = h('div', { class: `dialog bm-dlg ${wide ? 'wide' : ''}`, role: 'dialog', 'aria-label': title },
      h('div', { class: 'bm-dlg-head' }, h('h3', {}, title), h('button', { class: 'btn btn-icon btn-ghost', 'aria-label': 'Close', html: I.x, onclick: () => done(null) })), body);
    const overlay = h('div', { class: 'dialog-overlay', onclick: (e) => { if (e.target === overlay) done(null); } }, box);
    document.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
    const r = build(body, done);
    if (actions) box.append(h('div', { class: 'dialog-actions' }, actions(done)));
    return r;
  });
}

// --- Choosing books ------------------------------------------------------------------------------

let libCache = null;
export async function library(refresh = false) {
  if (libCache && !refresh && Date.now() - libCache.at < 60e3) return libCache.lib;
  const res = await fetch(`/portal/ebooks/library${refresh ? '?refresh=1' : ''}`, { credentials: 'same-origin' });
  const lib = await res.json();
  if (!res.ok) throw new Error(lib.error || `HTTP ${res.status}`);
  libCache = { at: Date.now(), lib };
  return lib;
}
export const coverUrl = (b) => `/portal/ebooks/cover/${b.id}?v=${b.coverV || Math.floor(b.modified || 0)}`;
const fileName = (b) => b.path.split('/').pop();

// Books from the library, ticked in a list; filter decides which can be picked.
export async function pickFromBooks({ multi = true, filter = () => true, title = 'Add books from Books' } = {}) {
  let lib;
  try { lib = await library(); } catch (err) { toast('Books couldn’t be opened', { body: err.message, type: 'error' }); return []; }
  if (!lib.configured) { toast('Books has no folder yet', { body: 'Choose one in Settings → Books', type: 'error' }); return []; }
  const books = lib.books.filter((b) => b.format !== 'audio');
  const picked = new Set();
  return (await dialog(title, (body, done) => {
    const q = h('input', { class: 'input', type: 'search', placeholder: 'Search titles, authors, series…', autofocus: true });
    const list = h('div', { class: 'bm-pick-list' });
    const count = h('span', { class: 'muted small' });
    const add = h('button', { class: 'btn btn-primary', disabled: true, onclick: () => done(books.filter((b) => picked.has(b.id))) }, 'Add');
    const draw = () => {
      const t = q.value.trim().toLowerCase();
      const shown = books.filter((b) => !t || `${b.title} ${b.author} ${(b.series || []).map((s) => s.name).join(' ')} ${b.path}`.toLowerCase().includes(t)).slice(0, 400);
      clear(list, shown.length ? shown.map((b) => {
        const ok = filter(b);
        const box = h('input', { type: multi ? 'checkbox' : 'radio', name: 'bm-pick', checked: picked.has(b.id), disabled: !ok });
        box.onchange = () => { if (!multi) picked.clear(); if (box.checked) picked.add(b.id); else picked.delete(b.id); add.disabled = !picked.size; count.textContent = picked.size ? `${picked.size} chosen` : ''; if (!multi) draw(); };
        return h('label', { class: `bm-pick-row ${ok ? '' : 'off'}`, title: ok ? b.path : 'Book Manager can’t use this kind of book here' }, box,
          b.cover ? h('img', { src: coverUrl(b), alt: '', loading: 'lazy' }) : h('span', { class: 'bm-pick-nocover' }, extOf(b.path).toUpperCase()),
          h('span', { class: 'bm-pick-text' }, h('b', {}, b.title || fileName(b)), h('span', { class: 'muted small' }, [b.author, (b.series || [])[0] ? `${b.series[0].name}${b.series[0].seq ? ` #${b.series[0].seq}` : ''}` : '', extOf(b.path).toUpperCase(), formatBytes(b.size)].filter(Boolean).join(' · '))));
      }) : h('div', { class: 'muted small bm-pad' }, 'No books match.'));
    };
    q.oninput = draw;
    body.append(q, list, h('div', { class: 'dialog-actions' }, count, h('span', { style: { flex: 1 } }), h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'), add));
    draw();
    setTimeout(() => q.focus(), 30);
  }, { wide: true })) || [];
}
export const librarySource = (b) => ({ source: { type: 'library', id: b.id }, name: fileName(b), label: b.title || fileName(b), author: b.author || '', book: b });

export async function pickFromFiles({ title = 'Add a book from Files', accept = () => true } = {}) {
  if (!filesEnabled()) { toast('Files isn’t set up', { body: 'An admin can add shared folders in Settings → Files', type: 'error' }); return null; }
  const f = await pickFile({ title, accept: (e) => e.dir || accept(e.name) });
  if (!f) return null;
  return { source: { type: 'shared', root: f.root, path: f.path }, name: f.name, label: f.name.replace(/(\.kepub)?\.[^.]+$/i, ''), author: '' };
}
export async function pickFolder(title, name = 'Here') {
  if (!filesEnabled()) { toast('Files isn’t set up', { type: 'error' }); return null; }
  const f = await pickFile({ mode: 'save', title, name });
  if (!f) return null;
  return { root: f.root, path: f.dir || '', label: f.dir ? f.dir.split('/').pop() : 'the shared folder' };
}

// Files from this device: uploaded one by one, with progress shown on each.
export function pickFromDevice({ multiple = true, accept = '' } = {}) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', multiple, accept, style: { display: 'none' } });
    input.onchange = () => { resolve([...input.files]); input.remove(); };
    input.oncancel = () => { resolve([]); input.remove(); };
    document.body.append(input);
    input.click();
  });
}

// --- "When it's done" ----------------------------------------------------------------------------
// Returns { el, read() } where read() gives the server's deliver object.
export function deliverForm(st, { kindle = true, library: lib = true, files = true, replace = false, defaultFolder = '' } = {}) {
  const parts = [];
  const read = [];
  const devs = st.kindle || [];
  if (kindle && devs.length) {
    const boxes = devs.map((d) => ({ d, el: h('input', { type: 'checkbox' }) }));
    parts.push(h('div', { class: 'bm-deliver-row' }, h('span', { class: 'bm-deliver-label', html: I.kindle }),
      h('div', {}, h('div', {}, 'Send to Kindle'), h('div', { class: 'bm-chips' }, boxes.map((b) => h('label', { class: 'check', title: b.d.email }, b.el, b.d.name || b.d.email))))));
    read.push((o) => { const to = boxes.filter((b) => b.el.checked).map((b) => b.d.email); if (to.length) o.kindle = to; });
  }
  let replaceBox = null;
  if (replace && st.canChange) {
    replaceBox = h('input', { type: 'checkbox' });
    parts.push(h('label', { class: 'check bm-deliver-row' }, replaceBox, h('span', {}, h('b', {}, 'Replace the book in Books'), h('span', { class: 'muted small' }, ' (the old file is kept on the server for 30 days)'))));
    read.push((o) => { if (replaceBox.checked) o.replace = true; });
  }
  if (lib && st.canLibrary) {
    const box = h('input', { type: 'checkbox' });
    const folder = h('input', { class: 'input input-sm', placeholder: 'Folder in the library (optional)', value: defaultFolder, list: 'bm-lib-folders' });
    const dl = h('datalist', { id: 'bm-lib-folders' });
    library().then((l) => clear(dl, (l.folders || []).map((f) => h('option', { value: f })))).catch(() => {});
    parts.push(h('div', { class: 'bm-deliver-row' }, h('label', { class: 'check' }, box, 'Save to Books'), folder, dl));
    if (replaceBox) replaceBox.addEventListener('change', () => { if (replaceBox.checked) box.checked = false; });
    box.addEventListener('change', () => { if (box.checked && replaceBox) replaceBox.checked = false; });
    read.push((o) => { if (box.checked) o.library = { folder: folder.value.trim() }; });
  }
  if (files && st.files) {
    let dest = null;
    const box = h('input', { type: 'checkbox' });
    const where = h('button', { class: 'btn btn-sm', type: 'button' }, h('span', { html: I.folder }), 'Choose a folder…');
    const choose = async () => { const f = await pickFolder('Save the results in this folder', 'Book Manager'); if (f) { dest = f; where.lastChild.textContent = f.label; box.checked = true; } else if (!dest) box.checked = false; };
    where.onclick = choose;
    box.onchange = () => { if (box.checked && !dest) choose(); };
    parts.push(h('div', { class: 'bm-deliver-row' }, h('label', { class: 'check' }, box, 'Save to Files'), where));
    read.push((o) => { if (box.checked && dest) o.files = dest; });
  }
  const el = h('div', { class: 'bm-deliver' }, parts.length ? parts : h('p', { class: 'muted small' }, 'Results wait under Jobs, ready to download.'));
  return { el, read: () => { const o = {}; for (const f of read) f(o); return o; } };
}
