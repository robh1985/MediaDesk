// Book Manager → Page editor: a comic's pages as thumbnails, to reorder (drag, or Earlier/Later), delete,
// rotate, split two-page spreads, insert blank pages, choose the cover, and cut into volumes. Several comics opened together
// are merged (chapters into a volume). The server unpacks the pages into a work folder; rotated and split
// pages are drawn here, in the browser, and sent back; then the server packs one CBZ per volume.

import { h, clear, toast, toastError, spinner, confirmDialog } from '../../ui.js';
import { appIcon } from '../../icons.js';
import { I, api, extOf, uploadFile, pickFromBooks, pickFromFiles, pickFromDevice, librarySource, dialog } from './shared.js';

const ARCHIVES = new Set(['cbz', 'zip', 'cbr', 'rar', 'cb7', '7z', 'cbt', 'tar']);
let seq = 0;

export function pagesView(app) {
  const st = app.st;
  let work = null;          // { id, books }
  let pages = [];           // [{ key, src, rot, half, vol }]  vol: a new volume starts here
  let sel = new Set();
  let anchor = null;
  let history = [];
  let manga = false;
  const imgs = new Map();   // src -> Promise<HTMLImageElement>
  const el = h('div', { class: 'bm-view bm-pages-view' });
  const body = h('div', {});
  el.append(h('div', { class: 'bm-head' }, h('h2', {}, 'Page editor'), h('p', { class: 'muted small' }, 'Reorder, delete, rotate and split a comic’s pages, insert blank pages, choose its cover, merge chapters into a volume or split a volume up. Open several comics to merge them.')), body);

  const pageUrl = (src) => `/portal/bookmanager/work/${work.id}/page?name=${encodeURIComponent(src)}`;
  function image(src) {
    if (!imgs.has(src)) imgs.set(src, new Promise((resolve, reject) => { const i = new Image(); i.decoding = 'async'; i.onload = () => resolve(i); i.onerror = () => reject(new Error('A page couldn’t be loaded')); i.src = pageUrl(src); }));
    return imgs.get(src);
  }
  // Draws a page as it will be saved: one half of it (for a split spread), then turned.
  function drawPage(img, p, canvas, maxW = Infinity, maxH = Infinity) {
    const sw = p.half ? Math.floor(img.naturalWidth / 2) : img.naturalWidth;
    const sh = img.naturalHeight;
    const sx = p.half === 'R' ? img.naturalWidth - sw : 0;
    const turned = p.rot % 180 !== 0;
    const ow = turned ? sh : sw;
    const oh = turned ? sw : sh;
    const scale = Math.min(1, maxW / ow, maxH / oh);
    canvas.width = Math.max(1, Math.round(ow * scale));
    canvas.height = Math.max(1, Math.round(oh * scale));
    const c = canvas.getContext('2d');
    c.save();
    c.translate(canvas.width / 2, canvas.height / 2);
    c.rotate((p.rot * Math.PI) / 180);
    const dw = sw * scale;
    const dh = sh * scale;
    c.drawImage(img, sx, 0, sw, sh, -dw / 2, -dh / 2, dw, dh);
    c.restore();
  }

  // --- Opening comics ----------------------------------------------------------------------------------
  function chooser() {
    const picks = [];
    const list = h('div', { class: 'bm-items' });
    const drawPicks = () => clear(list, picks.length ? picks.map((it, i) => h('div', { class: 'bm-item' }, h('span', { class: 'bm-fmt' }, it.dir ? 'FOLDER' : extOf(it.name).toUpperCase()), h('span', { class: 'bm-item-name' }, h('b', {}, it.label), h('span', { class: 'muted small' }, it.uploading != null ? `Uploading… ${Math.round(it.uploading * 100)}%` : it.name)),
      h('button', { class: 'btn btn-icon btn-ghost btn-sm', html: I.x, title: 'Remove', onclick: () => { picks.splice(i, 1); drawPicks(); } }))) : h('div', { class: 'bm-empty-drop' }, h('span', { html: I.pages }), h('span', {}, 'Choose a comic (CBZ, CBR, CB7, CBT). Choose more than one to merge them, in this order.')));
    const open = h('button', { class: 'btn btn-primary', onclick: () => openBooks(picks) }, 'Open');
    const mangaBox = h('input', { type: 'checkbox', checked: manga, onchange: (e) => { manga = e.target.checked; } });
    clear(body, h('section', { class: 'bm-card' },
      h('div', { class: 'bm-card-head' }, h('h3', {}, 'Comics'), h('div', { class: 'bm-add' },
        h('button', { class: 'btn btn-sm', onclick: async () => { const bs = await pickFromBooks({ title: 'Open in the page editor', filter: (b) => ARCHIVES.has(extOf(b.path)) }); picks.push(...bs.map(librarySource)); drawPicks(); } }, h('span', { html: I.books }), 'From Books'),
        st.files ? h('button', { class: 'btn btn-sm', onclick: async () => { const it = await pickFromFiles({ title: 'Open in the page editor', accept: (n) => ARCHIVES.has(extOf(n)) }); if (it) { picks.push(it); drawPicks(); } } }, h('span', { html: I.folder }), 'From Files') : null,
        h('button', { class: 'btn btn-sm', onclick: async () => {
          for (const f of await pickFromDevice({ accept: '.cbz,.cbr,.cb7,.cbt,.zip,.rar,.7z' })) {
            const it = { name: f.name, label: f.name.replace(/\.[^.]+$/, ''), uploading: 0 };
            picks.push(it); drawPicks();
            try { const r = await uploadFile(f, null, (p) => { it.uploading = p; drawPicks(); }); it.source = { type: 'upload', id: r.id }; delete it.uploading; } catch (err) { picks.splice(picks.indexOf(it), 1); toastError(err, 'Not uploaded'); }
            drawPicks();
          }
        } }, h('span', { html: I.upload }), 'From this device'))),
      list, h('label', { class: 'check bm-merge' }, mangaBox, 'Manga (right to left): spreads split right half first'),
      h('div', { class: 'btn-row' }, open)));
    drawPicks();
  }
  async function openBooks(list) {
    list = list.filter((x) => x.source);
    if (!list.length) { toast('Choose a comic first', { type: 'error' }); return; }
    if (work) await api(`work/${work.id}`, { method: 'DELETE' }).catch(() => {});
    clear(body, spinner(list.length > 1 ? `Unpacking ${list.length} comics…` : 'Unpacking the pages…'));
    try {
      work = await api('work', { method: 'POST', body: { sources: list.map((x) => x.source), manga } });
      work.items = list;
      imgs.clear();
      pages = [];
      work.books.forEach((b, k) => b.pages.forEach((src, i) => pages.push({ key: ++seq, src, rot: 0, half: null, vol: false, book: k, first: i === 0 })));
      sel = new Set();
      history = [];
      editor();
    } catch (err) { toastError(err, 'Couldn’t open it'); work = null; chooser(); }
  }

  // --- Editing -----------------------------------------------------------------------------------------
  const snapshot = () => { history.push(JSON.stringify(pages)); if (history.length > 100) history.shift(); };
  const selected = () => pages.filter((p) => sel.has(p.key));
  function act(fn, { keep = true } = {}) {
    if (!sel.size && keep) { toast('Choose pages first', { body: 'Click a page; Ctrl-click or Shift-click to choose more.', timeout: 2500 }); return; }
    snapshot();
    fn();
    drawGrid();
  }
  const rotate = (d) => act(() => { for (const p of selected()) p.rot = (p.rot + d + 360) % 360; });
  const remove = () => act(() => { pages = pages.filter((p) => !sel.has(p.key)); sel.clear(); });
  const split = () => act(() => {
    const next = [];
    for (const p of pages) {
      if (!sel.has(p.key) || p.half) { next.push(p); continue; }
      const a = { ...p, key: ++seq, half: manga ? 'R' : 'L' };
      const b = { ...p, key: ++seq, half: manga ? 'L' : 'R', vol: false };
      next.push(a, b);
    }
    pages = next;
    sel = new Set();
  });
  const unsplit = () => act(() => {
    // Two halves of the same page next to each other become the whole page again.
    const next = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      const q = pages[i + 1];
      if (p.half && q?.half && q.src === p.src && q.rot === p.rot && (sel.has(p.key) || sel.has(q.key))) { next.push({ ...p, half: null, key: ++seq }); i++; } else next.push(p);
    }
    pages = next;
    sel = new Set();
  });
  const move = (d) => act(() => {
    const idx = pages.map((p, i) => (sel.has(p.key) ? i : -1)).filter((i) => i >= 0);
    if (d < 0 && idx[0] === 0) return;
    if (d > 0 && idx[idx.length - 1] === pages.length - 1) return;
    for (const i of d < 0 ? idx : idx.reverse()) [pages[i], pages[i + d]] = [pages[i + d], pages[i]];
  });
  const makeCover = () => act(() => {
    const chosen = selected();
    pages = [...chosen, ...pages.filter((p) => !sel.has(p.key))];
    if (pages[0]) pages[0].vol = false;
  });
  // A white page after each chosen page (or at the end), the size of the page before it. The picture is
  // made here and sent to the work folder once per size, so it saves and previews like any other page.
  const blanks = new Map();   // "w×h" -> page name in the work folder
  async function blankPage(w, hgt) {
    const key = `${w}x${hgt}`;
    if (!blanks.has(key)) {
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = hgt;
      const c = canvas.getContext('2d');
      c.fillStyle = '#fff';
      c.fillRect(0, 0, w, hgt);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
      blanks.set(key, uploadFile(blob, `/portal/bookmanager/work/${work.id}/page?ext=png`).then((r) => r.name).catch((err) => { blanks.delete(key); throw err; }));
    }
    return blanks.get(key);
  }
  async function sizeOf(p) {
    if (!p) return [1536, 2048];
    try {
      const img = await image(p.src);
      const w = p.half ? Math.floor(img.naturalWidth / 2) : img.naturalWidth;
      const hgt = img.naturalHeight;
      return p.rot % 180 ? [hgt, w] : [w, hgt];
    } catch { return [1536, 2048]; }
  }
  async function insertBlank() {
    const after = sel.size ? pages.filter((p) => sel.has(p.key)) : [pages[pages.length - 1]].filter(Boolean);
    let made;
    try {
      made = await Promise.all((after.length ? after : [null]).map(async (p) => ({ after: p, src: await blankPage(...(await sizeOf(p || pages[0]))) })));
    } catch (err) { toastError(err, 'Couldn’t add a blank page'); return; }
    snapshot();
    const added = new Set();
    for (const m of made) {
      const q = { key: ++seq, src: m.src, rot: 0, half: null, vol: false, blank: true };
      const at = m.after ? pages.indexOf(m.after) + 1 : pages.length;
      pages.splice(at, 0, q);
      added.add(q.key);
    }
    sel = added;
    drawGrid();
  }
  const volume = () => act(() => { const p = selected()[0]; if (p && pages.indexOf(p) > 0) p.vol = !p.vol; });
  const undo = () => { const s = history.pop(); if (!s) return; pages = JSON.parse(s); sel = new Set(); drawGrid(); };
  // Dragged pages land before the page they're dropped on.
  function dropOn(target) {
    if (!dragging.size) return;
    snapshot();
    const moving = pages.filter((p) => dragging.has(p.key));
    const rest = pages.filter((p) => !dragging.has(p.key));
    let at = target ? rest.indexOf(target) : rest.length;
    if (at < 0) at = rest.length;
    rest.splice(at, 0, ...moving);
    pages = rest;
    dragging = new Set();
    drawGrid();
  }
  let dragging = new Set();

  let grid;
  let info;
  let observer;
  function editor() {
    grid = h('div', { class: 'bm-grid', tabindex: '0' });
    info = h('span', { class: 'muted small' });
    const tb = (label, ic, fn, extra = {}) => h('button', { class: 'btn btn-sm', title: label, onclick: fn, ...extra }, h('span', { html: ic }), h('span', { class: 'bm-tb-label' }, label));
    const mangaBox = h('input', { type: 'checkbox', checked: manga, onchange: (e) => { manga = e.target.checked; } });
    const bar = h('div', { class: 'bm-toolbar' },
      tb('Rotate left', I.rotL, () => rotate(-90)), tb('Rotate right', I.rotR, () => rotate(90)),
      tb('Split spread', I.split, split), tb('Join halves', I.split, unsplit, { class: 'btn btn-sm bm-tb-minor' }),
      tb('Earlier', I.left, () => move(-1)), tb('Later', I.right, () => move(1)),
      tb('Blank page', I.plus, insertBlank, { title: 'Insert a blank page after each chosen page (or at the end)' }),
      tb('Make cover', I.cover, makeCover), tb('New volume here', I.volume, volume),
      tb('Delete', I.trash, remove, { class: 'btn btn-sm btn-danger' }), tb('Undo', I.undo, undo),
      h('label', { class: 'check small' }, mangaBox, 'Manga'));
    observer?.disconnect();
    observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const c = e.target;
        observer.unobserve(c);
        const p = pages.find((x) => x.key === Number(c.dataset.key));
        if (p) image(p.src).then((img) => drawPage(img, p, c, 240, 340)).catch(() => c.classList.add('bad'));
      }
    }, { root: null, rootMargin: '400px' });
    grid.addEventListener('keydown', (e) => {
      if (e.target.closest('input')) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); sel = new Set(pages.map((p) => p.key)); drawGrid(); }
      if (e.key === '[') rotate(-90);
      if (e.key === ']') rotate(90);
      if (e.key === 'b' && !e.ctrlKey && !e.metaKey) insertBlank();
    });
    grid.addEventListener('dragover', (e) => { if (dragging.size) e.preventDefault(); });
    grid.addEventListener('drop', (e) => { if (e.target === grid) { e.preventDefault(); dropOn(null); } });
    const saveBtn = h('button', { class: 'btn btn-primary', onclick: () => saveDialog() }, h('span', { html: I.check }), 'Save…');
    const closeBtn = h('button', { class: 'btn', onclick: async () => {
      if (history.length && !(await confirmDialog({ title: 'Close without saving?', message: 'Your changes to the pages are lost.', confirm: 'Close', danger: true }))) return;
      await api(`work/${work.id}`, { method: 'DELETE' }).catch(() => {});
      work = null; chooser();
    } }, 'Close');
    clear(body, h('div', { class: 'bm-card bm-editor' },
      h('div', { class: 'bm-card-head' }, h('h3', {}, work.books.length > 1 ? `${work.books.length} comics merged` : work.books[0].label), info, h('span', { style: { flex: 1 } }), h('button', { class: 'btn btn-sm btn-ghost', onclick: () => { sel = new Set(pages.map((p) => p.key)); drawGrid(); } }, 'Select all'), closeBtn, saveBtn),
      bar, grid));
    drawGrid();
    grid.focus();
  }
  function drawGrid() {
    if (!grid) return;
    let vol = 1;
    const cells = [];
    pages.forEach((p, i) => {
      if (i > 0 && p.vol) vol++;
      if (i === 0 || p.vol) cells.push(h('div', { class: 'bm-vol-mark' }, `Volume ${vol}`));
      else if (p.first && work.books.length > 1) cells.push(h('div', { class: 'bm-vol-mark minor' }, work.books[p.book].label));
      const canvas = h('canvas', { class: 'bm-pg-canvas', dataset: { key: p.key }, width: 120, height: 170 });
      const box = h('input', { type: 'checkbox', class: 'bm-pg-check', checked: sel.has(p.key), title: 'Choose', onclick: (e) => { e.stopPropagation(); if (box.checked) sel.add(p.key); else sel.delete(p.key); anchor = p.key; drawSel(); } });
      const cell = h('div', { class: `bm-pg ${sel.has(p.key) ? 'sel' : ''}`, draggable: 'true', dataset: { key: p.key }, title: `Page ${i + 1}${p.blank ? ' (blank)' : ''}${p.half ? ` (${p.half === 'L' ? 'left' : 'right'} half)` : ''}${p.rot ? `, turned ${p.rot}°` : ''}` },
        canvas, box, h('span', { class: 'bm-pg-num' }, String(i + 1)), i === 0 ? h('span', { class: 'bm-pg-tag' }, 'Cover') : null, p.half ? h('span', { class: 'bm-pg-tag half' }, p.half === 'L' ? 'Left' : 'Right') : null, p.blank ? h('span', { class: 'bm-pg-tag half' }, 'Blank') : null);
      cell.onclick = (e) => {
        if (e.shiftKey && anchor != null) {
          const a = pages.findIndex((x) => x.key === anchor);
          const [lo, hi] = a < i ? [a, i] : [i, a];
          if (!(e.ctrlKey || e.metaKey)) sel = new Set();
          for (let k = lo; k <= hi; k++) sel.add(pages[k].key);
        } else if (e.ctrlKey || e.metaKey) { if (sel.has(p.key)) sel.delete(p.key); else sel.add(p.key); anchor = p.key; } else { sel = new Set([p.key]); anchor = p.key; }
        drawSel();
      };
      cell.ondblclick = () => preview(i);
      cell.ondragstart = (e) => { if (!sel.has(p.key)) { sel = new Set([p.key]); drawSel(); } dragging = new Set(sel); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'pages'); };
      cell.ondragover = (e) => { if (dragging.size) { e.preventDefault(); cell.classList.add('drop-before'); } };
      cell.ondragleave = () => cell.classList.remove('drop-before');
      cell.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); cell.classList.remove('drop-before'); dropOn(p); };
      cells.push(cell);
    });
    observer.disconnect();
    clear(grid, cells);
    for (const c of grid.querySelectorAll('canvas')) observer.observe(c);
    drawSel();
  }
  function drawSel() {
    for (const c of grid.querySelectorAll('.bm-pg')) { const on = sel.has(Number(c.dataset.key)); c.classList.toggle('sel', on); c.querySelector('.bm-pg-check').checked = on; }
    const vols = 1 + pages.filter((p, i) => i > 0 && p.vol).length;
    info.textContent = `${pages.length} page${pages.length === 1 ? '' : 's'}${vols > 1 ? ` in ${vols} volumes` : ''}${sel.size ? ` · ${sel.size} chosen` : ''}`;
  }
  // A page, big, with the next and previous.
  function preview(start) {
    let i = start;
    dialog('Page', (b, done) => {
      const canvas = h('canvas', { class: 'bm-preview' });
      const label = h('span', { class: 'muted small' });
      const go = (d) => { i = Math.max(0, Math.min(pages.length - 1, i + d)); show(); };
      const show = () => { const p = pages[i]; label.textContent = `Page ${i + 1} of ${pages.length}`; image(p.src).then((img) => drawPage(img, p, canvas, Math.min(1400, innerWidth - 80), innerHeight - 220)).catch(() => {}); };
      b.append(canvas, h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', html: I.left, onclick: () => go(-1) }), label, h('button', { class: 'btn', html: I.right, onclick: () => go(1) }), h('span', { style: { flex: 1 } }), h('button', { class: 'btn', onclick: () => done() }, 'Close')));
      b.closest('.dialog').addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') go(1); if (e.key === 'ArrowLeft') go(-1); });
      b.closest('.dialog').tabIndex = 0;
      setTimeout(() => b.closest('.dialog').focus(), 30);
      show();
    }, { wide: true });
  }

  // --- Saving ------------------------------------------------------------------------------------------
  async function saveDialog() {
    if (!pages.length) { toast('There are no pages left', { type: 'error' }); return; }
    const vols = [];
    pages.forEach((p, i) => { if (i === 0 || p.vol) vols.push([]); vols[vols.length - 1].push(p); });
    const baseName = work.books.length > 1 ? work.books[0].label.replace(/\s*(ch(apter)?|#)\s*\d+.*$/i, '') || work.books[0].label : work.books[0].label;
    const one = work.items.length === 1 && vols.length === 1;
    const fromLib = one && work.items[0].source.type === 'library';
    const r = await dialog('Save the pages', (b, done) => {
      const names = vols.map((v, k) => h('input', { class: 'input', value: vols.length > 1 ? `${baseName} Vol ${k + 1}` : baseName }));
      const title = h('input', { class: 'input', placeholder: 'Leave blank to keep' });
      const series = h('input', { class: 'input', placeholder: vols.length > 1 ? baseName : '' });
      const number = h('input', { class: 'input', inputmode: 'decimal', placeholder: vols.length > 1 ? '1 (then 2, 3…)' : '' });
      const mangaSel = h('select', { class: 'input' }, [['', 'Not set'], ['No', 'No'], ['Yes', 'Yes'], ['YesAndRightToLeft', 'Yes, read right to left']].map(([v, l]) => h('option', { value: v, selected: manga && v === 'YesAndRightToLeft' }, l)));
      const where = h('select', { class: 'input' },
        h('option', { value: 'jobs' }, 'Make the CBZ (download it from Jobs)'),
        st.canLibrary ? h('option', { value: 'library' }, 'Save to Books, as a new book') : null,
        fromLib && st.canChange ? h('option', { value: 'replace' }, 'Replace the book in Books') : null);
      const folder = h('input', { class: 'input', placeholder: 'Folder in the library (optional)' });
      const folderRow = h('label', { class: 'bm-field', hidden: true }, h('span', { class: 'bm-field-label' }, 'Folder'), folder);
      where.onchange = () => { folderRow.hidden = where.value !== 'library'; };
      b.append(
        h('h4', {}, vols.length > 1 ? `${vols.length} volumes` : 'Name'),
        ...names.map((n, k) => h('label', { class: 'bm-field' }, h('span', { class: 'bm-field-label' }, vols.length > 1 ? `Volume ${k + 1} (${vols[k].length} pages)` : `${vols[0].length} pages`), n)),
        h('h4', {}, 'Details (ComicInfo.xml)'),
        h('div', { class: 'bm-field-pair' }, h('label', { class: 'bm-field' }, h('span', { class: 'bm-field-label' }, 'Title'), title), h('label', { class: 'bm-field' }, h('span', { class: 'bm-field-label' }, 'Manga'), mangaSel)),
        h('div', { class: 'bm-field-pair' }, h('label', { class: 'bm-field' }, h('span', { class: 'bm-field-label' }, 'Series'), series), h('label', { class: 'bm-field' }, h('span', { class: 'bm-field-label' }, 'Number'), number)),
        h('h4', {}, 'Where'), where, folderRow,
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'), h('button', { class: 'btn btn-primary', onclick: () => done({
          names: names.map((n) => n.value.trim()), title: title.value.trim(), series: series.value.trim() || (vols.length > 1 ? baseName : ''), number: number.value.trim(), manga: mangaSel.value, where: where.value, folder: folder.value.trim(),
        }) }, 'Save')));
    }, { wide: false });
    if (!r) return;
    // Pages that were turned or split are drawn here and sent back as new pictures.
    const changed = pages.filter((p) => p.rot || p.half);
    const progress = toast('Saving the pages…', { timeout: 0 });
    try {
      const made = new Map();
      let n = 0;
      for (const p of changed) {
        const key = `${p.src}|${p.rot}|${p.half}`;
        if (!made.has(key)) {
          const img = await image(p.src);
          const canvas = document.createElement('canvas');
          drawPage(img, p, canvas);
          const png = extOf(p.src) === 'png';
          const blob = await new Promise((res) => canvas.toBlob(res, png ? 'image/png' : 'image/jpeg', 0.92));
          const up = await uploadFile(blob, `/portal/bookmanager/work/${work.id}/page?ext=${png ? 'png' : 'jpg'}`);
          made.set(key, up.name);
        }
        p.out = made.get(key);
        n++;
        progress?.setBody?.(`Changed pages: ${n} of ${changed.length}`);
      }
      const startNum = Number(r.number);
      const volumes = vols.map((v, k) => ({
        name: r.names[k] || `Volume ${k + 1}`,
        pages: v.map((p) => p.out || p.src),
        info: r.title || r.series || r.number || r.manga ? { title: r.title ? (vols.length > 1 ? `${r.title} ${k + 1}` : r.title) : '', series: r.series, seriesIndex: r.number ? String(Number.isFinite(startNum) ? startNum + k : r.number) : '', manga: r.manga } : null,
      }));
      const deliver = r.where === 'library' ? { library: { folder: r.folder } } : r.where === 'replace' ? { replace: true } : {};
      await api(`work/${work.id}/save`, { method: 'POST', body: { volumes, deliver } });
      progress?.dismiss?.();
      toast(volumes.length > 1 ? `Packing ${volumes.length} volumes` : `Packing ${volumes[0].name}`, { type: 'success', icon: appIcon.bookmanager, timeout: 2500 });
      history = [];
      app.show('jobs');
      app.pollJobs(true);
    } catch (err) { progress?.dismiss?.(); toastError(err, 'Not saved'); }
  }

  chooser();
  return { el, openBooks };
}
