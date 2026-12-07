// Changing books in the Books app: a book's details, cover and chapters, finding its details
// online (Match: Google Books, Open Library, Audible), the audio tools, collections, and changing
// several books at once. Book details are changed by admins and parents; collections by anyone.

import { h, clear, toast, toastError, confirmDialog } from '../../ui.js';
import { api, post, fmtTime, parseTime, plural, coverUrl } from './library.js';
import { madeCover } from './sources.js';

const PROVIDERS = [['google', 'Google Books'], ['openlibrary', 'Open Library'], ['audible', 'Audible']];
const FIELD_LABEL = { title: 'Title', subtitle: 'Subtitle', authors: 'Authors', narrators: 'Narrators', series: 'Series', description: 'Description', genres: 'Genres', tags: 'Tags', publisher: 'Publisher', year: 'Year', language: 'Language', isbn: 'ISBN', asin: 'ASIN' };
const show = (k, v) => (v == null || v === '' ? '' : Array.isArray(v) ? (k === 'series' ? v.map((s) => `${s.name}${s.seq ? ` #${s.seq}` : ''}`).join(', ') : v.join(', ')) : String(v));

// A dialog: title, body, buttons. Returns { close, box, done (a promise) }.
export function sheet(title, body, { wide = false, onClose = null } = {}) {
  let resolve;
  const done = new Promise((r) => { resolve = r; });
  const close = (v) => { overlay.remove(); document.removeEventListener('keydown', onKey, true); onClose?.(); resolve(v); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
  const box = h('div', { class: `dialog bk-dlg ${wide ? 'wide' : ''}`, role: 'dialog', 'aria-label': title },
    h('div', { class: 'ebk-kdlg-head' }, h('h3', {}, title), h('button', { class: 'btn btn-icon btn-ghost', 'aria-label': 'Close', onclick: () => close(null) }, '✕')), body);
  const overlay = h('div', { class: 'dialog-overlay', onclick: (e) => { if (e.target === overlay) close(null); } }, box);
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);
  setTimeout(() => box.querySelector('input:not([type=checkbox]), textarea, select')?.focus(), 30);
  return { close, box, done };
}
// A few text boxes; resolves to their values (null if closed).
export function textDialog(title, fields, okLabel = 'Save') {
  const inputs = fields.map((f) => (f.multiline ? h('textarea', { class: 'input', rows: 4, placeholder: f.placeholder || '' }, f.value || '') : h('input', { class: 'input', value: f.value || '', placeholder: f.placeholder || '' })));
  const form = h('form', { class: 'bk-form', onsubmit: (e) => { e.preventDefault(); d.close(Object.fromEntries(fields.map((f, i) => [f.key, inputs[i].value]))); } },
    fields.map((f, i) => h('label', { class: 'bk-field' }, h('span', {}, f.label), inputs[i])),
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', type: 'button', onclick: () => d.close(null) }, 'Cancel'), h('button', { class: 'btn btn-primary', type: 'submit' }, okLabel)));
  const d = sheet(title, form);
  return d.done;
}

// --- One book: Details, Cover, Match, Chapters, Tools ---------------------------------------------
export function editDialog(shelf, book, tab = 'details') {
  const tabs = [['details', 'Details'], ['cover', 'Cover'], ['match', 'Match'], ...(book.audio ? [['chapters', 'Chapters'], ['tools', 'Tools']] : [])];
  const bar = h('div', { class: 'ebk-seg bk-tabs' });
  const pane = h('div', { class: 'bk-pane' });
  let changed = false;
  const d = sheet(`Edit “${book.title}”`, h('div', {}, bar, pane), { wide: true, onClose: () => { if (changed) shelf.reload().then(() => shelf.draw()); } });
  const mark = (b) => { changed = true; if (b) Object.assign(book, b); };
  const open = (t) => {
    clear(bar, tabs.map(([k, l]) => h('button', { class: k === t ? 'on' : '', onclick: () => open(k) }, l)));
    const fn = { details: detailsTab, cover: coverTab, match: matchTab, chapters: chaptersTab, tools: toolsTab }[t];
    clear(pane, fn(book, { mark, close: d.close, open, shelf }));
  };
  open(tab);
  return d.done;
}

function detailsTab(book, { mark, close, shelf }) {
  const f = {};
  const field = (key, label, el, hint = '') => { f[key] = el; return h('label', { class: `bk-field f-${key}` }, h('span', {}, label), el, hint ? h('small', { class: 'muted' }, hint) : null); };
  const text = (v) => h('input', { class: 'input', value: v || '' });
  const genres = [...new Set(shelf.books.flatMap((b) => b.genres || []))].sort();
  const tags = [...new Set(shelf.books.flatMap((b) => b.tags || []))].sort();
  const seriesRows = h('div', { class: 'bk-series-rows' });
  const addSeries = (s = { name: '', seq: '' }) => {
    const row = h('div', { class: 'bk-series-row' }, h('input', { class: 'input s-name', value: s.name, placeholder: 'Series name', list: 'bk-series-names' }), h('input', { class: 'input s-seq', value: s.seq, placeholder: '#' }),
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', 'aria-label': 'Remove', onclick: () => row.remove() }, '✕'));
    seriesRows.append(row);
  };
  (book.series?.length ? book.series : [{ name: '', seq: '' }]).forEach(addSeries);
  const seriesNames = [...new Set(shelf.books.flatMap((b) => (b.series || []).map((s) => s.name)))].sort();
  const desc = h('textarea', { class: 'input', rows: 7 }, book.description || '');
  const status = h('span', { class: 'muted small' });
  const save = async () => {
    const body = {
      title: f.title.value, subtitle: f.subtitle.value, authors: f.authors.value, narrators: f.narrators.value,
      series: [...seriesRows.querySelectorAll('.bk-series-row')].map((r) => ({ name: r.querySelector('.s-name').value, seq: r.querySelector('.s-seq').value })),
      description: desc.value, genres: f.genres.value, tags: f.tags.value, publisher: f.publisher.value, year: f.year.value, language: f.language.value, isbn: f.isbn.value, asin: f.asin.value,
    };
    try { const r = await post(`book/${book.id}`, body); mark(r.book); toast('Saved', { type: 'success', timeout: 1500 }); close(); } catch (err) { status.textContent = err.message; }
  };
  return h('form', { class: 'bk-form two', onsubmit: (e) => { e.preventDefault(); save(); } },
    h('datalist', { id: 'bk-genres' }, genres.map((g) => h('option', { value: g }))), h('datalist', { id: 'bk-series-names' }, seriesNames.map((g) => h('option', { value: g }))),
    field('title', 'Title', text(book.title)), field('subtitle', 'Subtitle', text(book.subtitle)),
    field('authors', 'Authors', text((book.authors || []).join(', ')), 'Separate names with commas'),
    field('narrators', 'Narrators', text((book.narrators || []).join(', ')), book.audio ? 'Separate names with commas' : 'For audiobooks'),
    h('div', { class: 'bk-field wide' }, h('span', {}, 'Series'), seriesRows, h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => addSeries() }, '+ Another series')),
    h('label', { class: 'bk-field wide' }, h('span', {}, 'Description'), desc),
    field('genres', 'Genres', h('input', { class: 'input', value: (book.genres || []).join(', '), list: 'bk-genres' }), 'Separate with commas'),
    field('tags', 'Tags', text((book.tags || []).join(', ')), tags.length ? `In use: ${tags.slice(0, 8).join(', ')}` : 'Your own labels, separated by commas'),
    field('publisher', 'Publisher', text(book.publisher)), field('year', 'Year published', text(book.year)),
    field('language', 'Language', text(book.language)), field('isbn', 'ISBN', text(book.isbn)), field('asin', 'ASIN (Audible / Amazon)', text(book.asin)),
    h('div', { class: 'dialog-actions wide' }, status,
      h('button', { class: 'btn btn-ghost', type: 'button', onclick: async () => { if (!await confirmDialog({ title: 'Undo your changes?', message: 'The details go back to what’s read from the book’s files and folders.', confirm: 'Undo changes' })) return; try { const r = await post(`book/${book.id}`, { reset: true }); mark(r.book); close(); } catch (err) { toastError(err); } } }, 'Undo my changes'),
      h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save')));
}

function coverTab(book, { mark, open }) {
  const preview = h('div', { class: 'bk-coverprev' });
  const drawPrev = () => clear(preview, book.cover ? h('img', { src: `${coverUrl(book)}&t=${Date.now()}`, alt: '' }) : madeCover(book.title, book.author, false));
  drawPrev();
  const status = h('div', { class: 'muted small' });
  const send = async (body, headers) => {
    status.textContent = 'Saving…';
    try { const r = await api(`book/${book.id}/cover`, { method: 'POST', body, headers }); mark(r.book); drawPrev(); status.textContent = 'Saved.'; } catch (err) { status.textContent = err.message; }
  };
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: () => { const fl = file.files[0]; if (fl) send(fl, { 'Content-Type': fl.type || 'application/octet-stream' }); } });
  const urlIn = h('input', { class: 'input', placeholder: 'https://… address of a picture' });
  const found = h('div', { class: 'bk-covergrid' });
  const search = async () => {
    clear(found, h('div', { class: 'ebk-loading-inline' }, h('div', { class: 'spinner' }), 'Looking for covers…'));
    const q = new URLSearchParams({ title: book.title, author: book.authors?.[0] || '' });
    const lists = await Promise.all(PROVIDERS.map(([p]) => api(`match?provider=${p}&${q}`).then((r) => r.results).catch(() => [])));
    const covers = [...new Set(lists.flat().map((r) => r.cover).filter((c) => c && !c.startsWith('demo:')))];
    clear(found, covers.length ? covers.map((c) => h('button', { class: 'bk-covpick', title: 'Use this cover', onclick: () => send(JSON.stringify({ url: c }), { 'Content-Type': 'application/json' }) }, h('img', { src: c, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy' }))) : h('p', { class: 'muted' }, 'No covers found. Try Match with a different title.'));
  };
  return h('div', { class: 'bk-covertab' }, preview,
    h('div', { class: 'bk-coveropts' },
      h('div', { class: 'btn-row' }, file, h('button', { class: 'btn', onclick: () => file.click() }, 'Upload a picture…'),
        h('button', { class: 'btn', onclick: search }, 'Find covers online'),
        h('button', { class: 'btn btn-ghost', onclick: async () => { try { const r = await api(`book/${book.id}/cover`, { method: 'DELETE' }); mark(r.book); drawPrev(); status.textContent = 'Back to the cover from the book.'; } catch (err) { status.textContent = err.message; } } }, 'Use the book’s own cover')),
      h('form', { class: 'bk-urlrow', onsubmit: (e) => { e.preventDefault(); if (urlIn.value.trim()) send(JSON.stringify({ url: urlIn.value.trim() }), { 'Content-Type': 'application/json' }); } }, urlIn, h('button', { class: 'btn', type: 'submit' }, 'Use')),
      status, found, h('p', { class: 'muted small' }, 'Or use ', h('a', { href: '#', class: 'bk-link', onclick: (e) => { e.preventDefault(); open('match'); } }, 'Match'), ' to take the cover with the rest of the details.')));
}

function matchTab(book, { mark, close }) {
  const provider = h('select', { class: 'input' }, PROVIDERS.map(([k, l]) => h('option', { value: k, selected: k === (book.audio ? 'audible' : 'google') }, l)));
  const title = h('input', { class: 'input', value: book.title, placeholder: 'Title' });
  const author = h('input', { class: 'input', value: book.authors?.[0] || '', placeholder: 'Author' });
  const code = h('input', { class: 'input', value: book.audio && book.asin ? book.asin : book.isbn || '', placeholder: 'ISBN or ASIN (optional)' });
  const results = h('div', { class: 'bk-results' });
  const search = async () => {
    clear(results, h('div', { class: 'ebk-loading-inline' }, h('div', { class: 'spinner' }), 'Searching…'));
    const c = code.value.trim();
    const q = new URLSearchParams({ provider: provider.value, title: title.value, author: author.value, ...(c ? (/^B0|^[A-Z0-9]{10}$/i.test(c) && provider.value === 'audible' ? { asin: c } : { isbn: c }) : {}) });
    try {
      const { results: list } = await api(`match?${q}`);
      clear(results, list.length ? list.map((r) => h('button', { class: 'bk-result', onclick: () => compare(r) },
        h('div', { class: 'bk-result-cover' }, r.cover && !r.cover.startsWith('demo:') ? h('img', { src: r.cover, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy' }) : madeCover(r.title, r.authors?.[0], false)),
        h('div', { class: 'bk-result-info' }, h('b', {}, r.title), r.subtitle ? h('span', {}, r.subtitle) : null,
          h('span', { class: 'muted small' }, [r.authors?.join(', '), r.narrators?.length ? `narrated by ${r.narrators.join(', ')}` : '', r.year, r.series?.[0] ? `${r.series[0].name}${r.series[0].seq ? ` #${r.series[0].seq}` : ''}` : '', r.duration ? fmtTime(r.duration, { long: true }) : '', r.publisher].filter(Boolean).join(' · '))))) : h('p', { class: 'muted' }, 'Nothing found. Try a shorter title, or just the author.'));
    } catch (err) { clear(results, h('p', { class: 'notice' }, err.message)); }
  };
  // Choose which details to take from a result.
  const compare = (r) => {
    const boxes = {};
    const rows = Object.keys(FIELD_LABEL).filter((k) => show(k, r[k])).map((k) => {
      const same = show(k, r[k]) === show(k, book[k]);
      boxes[k] = h('input', { type: 'checkbox', checked: !same && (k !== 'title' || !book.title) ? true : !same });
      return h('tr', { class: same ? 'same' : '' }, h('td', {}, h('label', {}, boxes[k], ' ', FIELD_LABEL[k])), h('td', { class: 'muted' }, show(k, book[k]).slice(0, 300) || '—'), h('td', {}, show(k, r[k]).slice(0, 300)));
    });
    const coverBox = h('input', { type: 'checkbox', checked: Boolean(r.cover) });
    const chapBox = r.provider === 'audible' && book.audio && r.asin ? h('input', { type: 'checkbox' }) : null;
    const status = h('span', { class: 'muted small' });
    clear(results,
      h('div', { class: 'bk-compare' },
        h('div', { class: 'bk-compare-head' }, r.cover && !r.cover.startsWith('demo:') ? h('img', { src: r.cover, alt: '', referrerpolicy: 'no-referrer' }) : null, h('div', {}, h('b', {}, r.title), h('div', { class: 'muted small' }, 'Tick the details to use. Unticked ones stay as they are.'))),
        h('table', { class: 'bk-ctable' }, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Now'), h('th', {}, 'From the match'))), h('tbody', {}, rows)),
        r.cover ? h('label', { class: 'bk-check-row' }, coverBox, ' Use this cover') : null,
        chapBox ? h('label', { class: 'bk-check-row' }, chapBox, ' Use Audible’s chapters', r.duration && book.audio?.duration ? h('span', { class: 'muted small' }, ` (theirs ${fmtTime(r.duration, { long: true })}, this recording ${fmtTime(book.audio.duration, { long: true })})`) : null) : null,
        h('div', { class: 'dialog-actions' }, status, h('button', { class: 'btn', onclick: search }, 'Back to results'),
          h('button', { class: 'btn btn-primary', onclick: async () => {
            status.textContent = 'Saving…';
            try {
              const res = await post(`book/${book.id}/match`, { result: r, fields: Object.keys(boxes).filter((k) => boxes[k].checked), cover: coverBox.checked, chapters: Boolean(chapBox?.checked) });
              mark(res.book);
              if (res.note) toast('Saved, with a note', { body: res.note, timeout: 10000 }); else toast('Details saved', { type: 'success', timeout: 1500 });
              close();
            } catch (err) { status.textContent = err.message; }
          } }, 'Use these details'))));
  };
  setTimeout(search, 50);
  return h('div', { class: 'bk-match' },
    h('form', { class: 'bk-matchform', onsubmit: (e) => { e.preventDefault(); search(); } }, provider, title, author, code, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Search')),
    results);
}

function chaptersTab(book, { mark }) {
  const wrap = h('div', { class: 'bk-chapedit' }, h('div', { class: 'ebk-loading-inline' }, h('div', { class: 'spinner' })));
  api(`audio/${book.audio.id}`).then((data) => {
    let list = data.chapters.map((c) => ({ ...c }));
    const rows = h('div', { class: 'bk-chaprows' });
    const draw = () => clear(rows, list.map((c, i) => {
      const t = h('input', { class: 'input c-title', value: c.title });
      const s = h('input', { class: 'input c-start', value: fmtTime(c.start), 'aria-label': 'Starts at' });
      t.addEventListener('input', () => { c.title = t.value; });
      s.addEventListener('change', () => { const v = parseTime(s.value); if (v != null) c.start = v; s.value = fmtTime(c.start); });
      return h('div', { class: 'bk-chaprow-edit' }, h('span', { class: 'muted' }, String(i + 1)), t, s,
        h('button', { class: 'btn btn-sm btn-ghost', 'aria-label': 'Remove', onclick: () => { list.splice(i, 1); draw(); } }, '✕'));
    }));
    draw();
    const status = h('span', { class: 'muted small' });
    const save = async (chapters) => {
      try {
        if (chapters) {
          chapters.sort((a, b) => a.start - b.start);
          chapters.forEach((c, i) => { c.end = chapters[i + 1]?.start || data.duration; });
        }
        const r = await post(`book/${book.id}`, { chapters });
        mark(r.book);
        status.textContent = chapters ? 'Chapters saved.' : 'Back to the files’ own chapters.';
        if (!chapters) { const d2 = await api(`audio/${book.audio.id}`); list = d2.chapters.map((c) => ({ ...c })); draw(); }
      } catch (err) { status.textContent = err.message; }
    };
    clear(wrap,
      h('p', { class: 'muted small' }, `${plural(list.length, 'chapter')} · ${fmtTime(data.duration)} in all.${data.chaptersEdited ? ' These chapters were changed in MediaDesk.' : ''} Times are where each chapter starts (h:mm:ss).`),
      rows,
      h('div', { class: 'dialog-actions' }, status,
        h('button', { class: 'btn btn-ghost', onclick: () => { const last = list[list.length - 1]; list.push({ title: `Chapter ${list.length + 1}`, start: last ? Math.min(data.duration - 1, last.start + 60) : 0 }); draw(); } }, '+ Add a chapter'),
        data.chaptersEdited ? h('button', { class: 'btn btn-ghost', onclick: () => save(null) }, 'Use the files’ chapters') : null,
        book.asin ? h('button', { class: 'btn', onclick: async () => { status.textContent = 'Asking Audible…'; try { const r = await post(`book/${book.id}/match`, { result: { provider: 'audible', asin: book.asin }, fields: [], cover: false, chapters: true }); mark(r.book); status.textContent = r.note || 'Audible’s chapters are in.'; const d2 = await api(`audio/${book.audio.id}`); list = d2.chapters.map((c) => ({ ...c })); draw(); } catch (err) { status.textContent = err.message; } } }, 'Get chapters from Audible') : null,
        h('button', { class: 'btn btn-primary', onclick: () => save(list) }, 'Save chapters')));
  }).catch((err) => clear(wrap, h('p', { class: 'notice' }, err.message)));
  return wrap;
}

function toolsTab(book, { mark }) {
  const out = h('div', { class: 'bk-job' });
  const run = async (tool, body) => {
    try {
      const { job } = await post(`book/${book.id}/tools/${tool}`, body);
      const bar = h('div', { class: 'ebk-progress' }, h('i'));
      const msg = h('span', { class: 'small' }, 'Working… (this can take a while for a long book)');
      clear(out, msg, bar);
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500));
        const { job: j } = await api(`jobs/${job}`);
        bar.firstChild.style.width = `${Math.round((j.progress || 0) * 100)}%`;
        if (j.finished) { clear(out, h('p', { class: j.error ? 'notice' : 'small' }, j.error ? j.error : `Done: ${j.result}`)); mark(); break; }
      }
    } catch (err) { clear(out, h('p', { class: 'notice' }, err.message)); }
  };
  const bitrate = h('select', { class: 'input' }, ['64k', '96k', '128k'].map((b) => h('option', { value: b, selected: b === '96k' }, `${b.replace('k', '')} kbps`)));
  const several = (book.audio?.tracks || 1) > 1;
  return h('div', { class: 'bk-tools-tab' },
    h('section', {}, h('h4', {}, 'Make one M4B'),
      h('p', { class: 'muted small' }, several ? `Joins the ${book.audio.tracks} files into one M4B audiobook with chapters, the cover and the details, beside them. The old files move into a “Tracks (before M4B)” folder (nothing is deleted).` : 'This audiobook is a single file already. Making an M4B from it adds chapters, the cover and the details in a form every audiobook app reads.'),
      h('div', { class: 'btn-row' }, h('label', { class: 'small' }, 'Quality (if it has to be re-encoded) ', bitrate), h('button', { class: 'btn', onclick: () => run('m4b', { bitrate: bitrate.value }) }, 'Make M4B'))),
    h('section', {}, h('h4', {}, 'Write details into the files'),
      h('p', { class: 'muted small' }, 'Saves the title, authors, narrators, series, description, cover (and chapters, for a single file) into the audio files themselves, so other apps see them too. Each file is copied, then replaced once the copy is written.'),
      h('button', { class: 'btn', onclick: () => run('tags', {}) }, 'Write details')),
    out, h('p', { class: 'muted small' }, 'Both need ffmpeg on the MediaDesk server.'));
}

// --- Collections --------------------------------------------------------------------------------
// Add books to a collection (or a new one). Resolves to the collection, or null.
export async function collectionPicker(shelf, ids, { createOnly = false } = {}) {
  const lib = shelf.lib;
  const list = h('div', { class: 'bk-collist' });
  const name = h('input', { class: 'input', placeholder: 'New collection name' });
  const d = sheet(createOnly ? 'New collection' : `Add ${plural(ids.length, 'book')} to a collection`, h('div', {},
    createOnly ? null : list,
    h('form', { class: 'bk-urlrow', onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim()) return;
      try { const r = await post('collections', { name: name.value, books: ids }); lib.collections = r.collections; toast(`Made “${r.collection.name}”`, { type: 'success', timeout: 1600 }); d.close(r.collection); } catch (err) { toastError(err); }
    } }, name, h('button', { class: 'btn btn-primary', type: 'submit' }, createOnly ? 'Make it' : 'Make and add'))));
  if (!createOnly) {
    clear(list, (lib.collections || []).length ? lib.collections.map((c) => h('button', { class: 'bk-colrow', onclick: async () => {
      try { const r = await post(`collections/${c.id}`, { add: ids }); lib.collections = r.collections; toast(`Added to “${c.name}”`, { type: 'success', timeout: 1600 }); d.close(c); } catch (err) { toastError(err); }
    } }, h('b', {}, c.name), h('span', { class: 'muted small' }, `${plural(c.books.length, 'book')}${ids.every((id) => c.books.includes(id)) ? ' · already there' : ''}`))) : h('p', { class: 'muted small' }, 'No collections yet: make the first one.'));
  }
  return d.done;
}

// --- Several books at once ---------------------------------------------------------------------
export function batchEditDialog(shelf, books) {
  const inp = (ph) => h('input', { class: 'input', placeholder: ph });
  const f = { authors: inp('Leave empty to keep each book’s own'), narrators: inp('Leave empty to keep'), series: inp('Series name'), publisher: inp('Leave empty to keep'), language: inp('Leave empty to keep'), genres: inp('Added to each book, separated by commas'), tags: inp('Added to each book, separated by commas'), removeTags: inp('Taken off each book') };
  const status = h('span', { class: 'muted small' });
  const row = (label, el) => h('label', { class: 'bk-field' }, h('span', {}, label), el);
  const d = sheet(`Change ${plural(books.length, 'book')}`, h('form', { class: 'bk-form two', onsubmit: async (e) => {
    e.preventDefault();
    const set = {};
    for (const k of ['authors', 'narrators', 'publisher', 'language']) if (f[k].value.trim()) set[k] = f[k].value;
    const add = {};
    if (f.genres.value.trim()) add.genres = f.genres.value;
    if (f.tags.value.trim()) add.tags = f.tags.value;
    if (f.series.value.trim()) add.series = [{ name: f.series.value.trim(), seq: '' }];
    const remove = f.removeTags.value.trim() ? { tags: f.removeTags.value.split(',').map((x) => x.trim()).filter(Boolean) } : null;
    try { await post('books/edit', { ids: books.map((b) => b.id), set, add, remove }); toast(`Changed ${plural(books.length, 'book')}`, { type: 'success', timeout: 1600 }); d.close(true); await shelf.reload(); shelf.draw(); } catch (err) { status.textContent = err.message; }
  } }, row('Authors', f.authors), row('Narrators', f.narrators), row('Series', f.series), row('Publisher', f.publisher), row('Language', f.language), row('Add genres', f.genres), row('Add tags', f.tags), row('Remove tags', f.removeTags),
    h('div', { class: 'dialog-actions wide' }, status, h('button', { class: 'btn', type: 'button', onclick: () => d.close(null) }, 'Cancel'), h('button', { class: 'btn btn-primary', type: 'submit' }, 'Change them'))), { wide: true });
  return d.done;
}

export function quickMatchDialog(shelf, books) {
  const provider = h('select', { class: 'input' }, [['', 'Audible for audiobooks, Google Books for the rest'], ...PROVIDERS].map(([k, l]) => h('option', { value: k }, l)));
  const overwrite = h('input', { type: 'checkbox' });
  const out = h('div', { class: 'bk-job' });
  let jobId = null;
  const d = sheet(`Quick match ${plural(books.length, 'book')}`, h('div', {},
    h('p', { class: 'muted small' }, 'Looks each book up by its title and author and uses the best match. Only details a book is missing are filled in (and a cover if it has none), unless you tick the box.'),
    h('label', { class: 'bk-field' }, h('span', {}, 'Look them up on'), provider),
    h('label', { class: 'bk-check-row' }, overwrite, ' Replace details books already have (titles stay)'),
    out,
    h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onclick: () => d.close(null) }, 'Close'),
      h('button', { class: 'btn btn-primary', onclick: async (e) => {
        e.target.disabled = true;
        try {
          const { job } = await post('quick-match', { ids: books.map((b) => b.id), provider: provider.value || undefined, overwrite: overwrite.checked });
          jobId = job;
          const bar = h('div', { class: 'ebk-progress' }, h('i'));
          const msg = h('span', { class: 'small' });
          clear(out, msg, bar);
          for (;;) {
            await new Promise((r) => setTimeout(r, 1200));
            const { job: j } = await api(`jobs/${job}`);
            bar.firstChild.style.width = `${Math.round((j.done / Math.max(1, j.total)) * 100)}%`;
            msg.textContent = j.finished ? `Done: ${j.matched} matched${j.missed.length ? `, ${j.missed.length} not found` : ''}${j.failed.length ? `, ${j.failed.length} failed` : ''}.` : `${j.done} of ${j.total}${j.current ? `: ${j.current}` : ''}`;
            if (j.finished) {
              if (j.missed.length) out.append(h('p', { class: 'muted small' }, `Not found: ${j.missed.slice(0, 20).join(', ')}${j.missed.length > 20 ? '…' : ''}`));
              if (j.failed.length) out.append(h('p', { class: 'muted small' }, j.failed[j.failed.length - 1]));
              await shelf.reload();
              shelf.draw();
              break;
            }
          }
        } catch (err) { clear(out, h('p', { class: 'notice' }, err.message)); e.target.disabled = false; }
      } }, 'Start'))), { onClose: () => { if (jobId) { /* keeps running on the server */ } } });
  return d.done;
}

// An author's picture and biography.
export function authorDialog(shelf, name, author) {
  const bio = h('textarea', { class: 'input', rows: 8 }, author?.bio || '');
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const status = h('span', { class: 'muted small' });
  file.addEventListener('change', async () => {
    const fl = file.files[0];
    if (!fl) return;
    try { await api(`author/photo?${new URLSearchParams({ name })}`, { method: 'POST', body: fl, headers: { 'Content-Type': fl.type || 'application/octet-stream' } }); status.textContent = 'Picture saved.'; await shelf.reload(); } catch (err) { status.textContent = err.message; }
  });
  const d = sheet(`Author: ${name}`, h('div', { class: 'bk-form' },
    h('label', { class: 'bk-field' }, h('span', {}, 'Biography'), bio),
    h('div', { class: 'dialog-actions' }, status, file,
      h('button', { class: 'btn btn-ghost', onclick: async () => { status.textContent = 'Looking them up again…'; try { await api(`author?${new URLSearchParams({ name, refresh: '1' })}`); await shelf.reload(); d.close(true); shelf.draw(); } catch (err) { status.textContent = err.message; } } }, 'Look up again'),
      h('button', { class: 'btn', onclick: () => file.click() }, 'Upload a picture…'),
      h('button', { class: 'btn btn-primary', onclick: async () => { try { await post('author', { name, bio: bio.value }); d.close(true); shelf.draw(); } catch (err) { status.textContent = err.message; } } }, 'Save'))));
  return d.done;
}
