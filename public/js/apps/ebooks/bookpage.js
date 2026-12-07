// A book's own page in the Books app: the cover, everything known about it, where you're up to
// (reading and listening), and what you can do with it: read, listen, mark it finished, add it to
// Mine or a collection, send it to Kindle, download it, and (for admins and parents) edit its
// details, find them online with Match, change its chapters and use the audio tools.

import { h, clear, formatBytes } from '../../ui.js';
import { kindleDialog } from './kindle.js';
import { openApp, getApp } from '../../wm.js';
import { api, progressOf, fmtTime, seriesLabel, plural, coverUrl } from './library.js';
import { madeCover } from './sources.js';
import { editDialog, collectionPicker } from './edit.js';
import { NAV_ICONS } from './shelf.js';

const FORMAT_NAME = { epub: 'EPUB', pdf: 'PDF', cbz: 'Comic book (CBZ)', cbr: 'Comic book (CBR)', cb7: 'Comic book (CB7)', cbt: 'Comic book (CBT)', mobi: 'Kindle (MOBI / AZW)', azw3: 'Kindle (AZW3)', fb2: 'FictionBook', txt: 'Plain text', rtf: 'RTF', docx: 'Word', odt: 'OpenDocument', lit: 'Microsoft Reader (LIT)', audio: 'Audiobook' };

export async function bookPage(shelf, id) {
  const app = shelf.app;
  const b = shelf.byId(id);
  if (!b) return app.empty('📚', 'That book isn’t in the library any more.');
  let info;
  try { info = await api(`book/${b.id}`); } catch (err) { return app.empty('😕', `This book’s details couldn’t be opened: ${err.message}`); }
  const full = { ...b, ...info.book, mine: b.mine };
  Object.assign(b, info.book, { mine: b.mine });
  const pr = progressOf(full, shelf.reading);
  const can = info.canChange;
  const link = (field, name) => shelf.personLink(field, name);
  const chips = (list, name) => (list || []).map((g) => h('button', { class: 'bk-chip', onclick: () => shelf.go({ name, key: g }) }, g));

  // Buttons: listen and read first, then the rest.
  const listenLabel = pr.listen?.time > 5 && !pr.listen?.finished ? `Continue listening (${fmtTime(pr.listen.time)})` : 'Listen';
  const readLabel = pr.readPct > 0 && !pr.read?.finished ? `Continue reading (${Math.round(pr.readPct * 100)}%)` : 'Read';
  const main = [
    full.audio ? h('button', { class: 'btn btn-primary bk-big', onclick: () => app.listen(full) }, h('span', { html: NAV_ICONS.play }), listenLabel) : null,
    full.view ? h('button', { class: `btn ${full.audio ? '' : 'btn-primary'} bk-big`, onclick: () => app.openFrom({ id: full.id }) }, h('span', { html: NAV_ICONS.read }), readLabel) : null,
    !full.view && full.format !== 'audio' ? h('span', { class: 'muted small' }, full.drm ? 'This book has DRM, so only the Kindle app can open it.' : full.need ? `Needs ${full.need} on the server to open.` : '') : null,
  ];
  const more = [
    h('button', { class: 'btn', onclick: () => shelf.setFinished([full.id], !pr.finished).then(() => shelf.draw()) }, pr.finished ? '↺ Not finished' : '✓ Mark finished'),
    h('button', { class: `btn ${full.mine ? 'on' : ''}`, onclick: async () => { await app.toggleMine(full); b.mine = full.mine; shelf.draw(); } }, full.mine ? '♥ In Mine' : '♡ Add to Mine'),
    h('button', { class: 'btn', onclick: async () => { await collectionPicker(shelf, [full.id]); shelf.draw(); } }, '🗂️ Add to collection'),
    full.format !== 'audio' ? h('button', { class: 'btn', onclick: () => kindleDialog(app, full) }, '📲 Send to Kindle') : null,
    full.format !== 'audio' ? h('a', { class: 'btn', href: `/portal/ebooks/file/${full.id}`, download: full.path.split('/').pop() }, '⤓ Download') : null,
    can ? h('button', { class: 'btn', onclick: () => editDialog(shelf, full, 'details') }, '✎ Edit') : null,
    can ? h('button', { class: 'btn', onclick: () => editDialog(shelf, full, 'match') }, '🔍 Match') : null,
    full.format !== 'audio' && getApp('bookmanager') ? h('button', { class: 'btn', title: 'Convert this book in Book Manager', onclick: () => openApp('bookmanager', { bookId: full.id }) }, '⇄ Convert') : null,
    full.format !== 'audio' && getApp('bookmanager') && ['cbz', 'cbr', 'cb7', 'cbt'].includes(full.format) ? h('button', { class: 'btn', title: 'Reorder, rotate and split pages in Book Manager', onclick: () => openApp('bookmanager', { bookId: full.id, mode: 'pages' }) }, '▦ Edit pages') : null,
    pr.started || pr.finished ? h('button', { class: 'btn btn-ghost', onclick: async () => { await shelf.setFinished([full.id], false, { reset: true }); shelf.draw(); } }, 'Start again') : null,
  ];

  // Details table.
  const rows = [
    ['Series', full.series?.length ? full.series.map((s, i) => [i ? ', ' : '', h('a', { href: '#', class: 'bk-link', onclick: (e) => { e.preventDefault(); shelf.go({ name: 'serie', key: s.name.toLowerCase() }); } }, seriesLabel(s))]) : null],
    ['Published', [full.year, full.publisher].filter(Boolean).join(' · ') || null],
    ['Genres', full.genres?.length ? h('span', { class: 'bk-chips' }, chips(full.genres, 'genre')) : null],
    ['Tags', full.tags?.length ? h('span', { class: 'bk-chips' }, chips(full.tags, 'tag')) : null],
    ['Language', full.language || null],
    ['Length', full.audio?.duration ? `${fmtTime(full.audio.duration, { long: true })}${full.audio.chapters ? ` · ${plural(full.audio.chapters, 'chapter')}` : ''}` : full.pages ? plural(full.pages, 'page') : null],
    ['Format', [full.format !== 'audio' ? FORMAT_NAME[full.format] || full.format : null, full.audio ? `Audiobook (${plural(full.audio.tracks, 'file')}${full.audio.codec ? `, ${String(full.audio.codec).toUpperCase()}` : ''})` : null].filter(Boolean).join(' + ')],
    ['Size', formatBytes(full.size)],
    ['ISBN', full.isbn || null], ['ASIN', full.asin || null],
    ['Added', full.added ? new Date(full.added).toLocaleDateString() : null],
  ].filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length));

  // Where you're up to.
  const progress = [];
  if (full.format !== 'audio' && pr.read) progress.push(h('div', { class: 'bk-prog' }, h('span', {}, pr.read.finished ? '📖 Finished reading' : `📖 Read ${Math.round(pr.readPct * 100)}%`), h('div', { class: 'ebk-progress' }, h('i', { style: { width: `${Math.round(pr.readPct * 100)}%` } }))));
  if (full.audio && pr.listen) progress.push(h('div', { class: 'bk-prog' }, h('span', {}, pr.listen.finished ? '🎧 Finished listening' : `🎧 ${fmtTime(pr.listen.time || 0)} of ${fmtTime(pr.listen.duration || full.audio.duration || 0)}`), h('div', { class: 'ebk-progress' }, h('i', { style: { width: `${Math.round(pr.listenPct * 100)}%` } }))));

  // Description, folded after a few lines.
  const paras = String(full.description || '').split(/\n{2,}/).filter(Boolean);
  const desc = paras.length ? h('div', { class: 'bk-desc folded' }, paras.map((p) => h('p', {}, p))) : null;
  const descMore = desc && (full.description.length > 600 || paras.length > 3) ? h('button', { class: 'btn btn-sm btn-ghost', onclick: (e) => { desc.classList.toggle('folded'); e.target.textContent = desc.classList.contains('folded') ? 'More' : 'Less'; } }, 'More') : null;
  if (desc && !descMore) desc.classList.remove('folded');

  // Chapters (audiobooks): press one to play from there.
  const chapters = h('div', { class: 'bk-chapters' });
  if (full.audio) {
    api(`audio/${full.audio.id}`).then((d) => {
      if (!d.chapters?.length) return;
      clear(chapters, h('h3', { class: 'bk-subtitle' }, `Chapters (${d.chapters.length})`, can ? h('button', { class: 'btn btn-sm btn-ghost', onclick: () => editDialog(shelf, full, 'chapters') }, 'Change') : null),
        h('div', { class: 'bk-chaplist' }, d.chapters.map((c, i) => h('button', { class: 'bk-chaprow', onclick: () => app.listen(full, { at: c.start }) }, h('span', { class: 'muted' }, String(i + 1)), h('span', {}, c.title), h('span', { class: 'muted' }, fmtTime(c.start)), h('span', { class: 'muted' }, fmtTime(c.end - c.start))))));
    }).catch(() => {});
  }

  // More in the series, and more by the author.
  const s0 = full.series?.[0];
  const inSeries = s0 ? (shelf.seriesMap().get(s0.name.toLowerCase()) || []).filter((x) => x.b.id !== full.id).sort((a, x) => (Number(a.seq) || 1e9) - (Number(x.seq) || 1e9)) : [];
  const byAuthor = full.authors?.[0] ? shelf.books.filter((x) => x.id !== full.id && x.authors?.includes(full.authors[0]) && !inSeries.some((y) => y.b.id === x.id)).slice(0, 16) : [];

  const cover = full.cover ? h('img', { class: 'bk-bigcover', src: coverUrl(full), alt: '', onerror: (e) => e.target.replaceWith(madeCover(full.title, full.author)) }) : h('div', { class: 'bk-bigcover' }, madeCover(full.title, full.author));
  return h('div', { class: 'bk-bookpage' },
    h('div', { class: 'bk-bookhead' },
      h('div', { class: 'bk-bookcover', onclick: can ? () => editDialog(shelf, full, 'cover') : null, title: can ? 'Change the cover' : '' }, cover, pr.finished ? h('span', { class: 'ebk-done big' }, '✓') : null),
      h('div', { class: 'bk-bookinfo' },
        h('h1', { class: 'bk-booktitle' }, full.title), full.subtitle ? h('div', { class: 'bk-booksub' }, full.subtitle) : null,
        full.authors?.length ? h('div', { class: 'bk-byline' }, 'by ', full.authors.map((a, i) => [i ? ', ' : '', link('authors', a)])) : null,
        full.narrators?.length ? h('div', { class: 'bk-byline muted' }, 'Narrated by ', full.narrators.map((a, i) => [i ? ', ' : '', link('narrators', a)])) : null,
        progress.length ? h('div', { class: 'bk-progs' }, progress) : null,
        h('div', { class: 'btn-row bk-actions' }, main),
        h('div', { class: 'btn-row bk-actions2' }, more),
        h('dl', { class: 'bk-facts' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])))),
    desc ? h('section', {}, h('h3', { class: 'bk-subtitle' }, 'About this book'), desc, descMore) : can ? h('p', { class: 'muted small' }, 'No description yet. ', h('a', { href: '#', class: 'bk-link', onclick: (e) => { e.preventDefault(); editDialog(shelf, full, 'match'); } }, 'Find one with Match'), '.') : null,
    chapters,
    inSeries.length ? shelf.shelfRow(`More in ${s0.name}`, inSeries.map((x) => shelf.card(x.b, { seq: x.seq || null, cls: 'bk-small' }))) : null,
    byAuthor.length ? shelf.shelfRow(`More by ${full.authors[0]}`, byAuthor.map((x) => shelf.card(x, { cls: 'bk-small' }))) : null,
    h('details', { class: 'bk-files' }, h('summary', {}, `Files (${info.files.length})`),
      h('div', { class: 'bk-filelist' }, info.files.map((f) => h('div', { class: 'bk-filerow' }, h('span', {}, f.path), h('span', { class: 'muted' }, [f.duration ? fmtTime(f.duration) : '', f.size ? formatBytes(f.size) : ''].filter(Boolean).join(' · ')))))));
}

// After an edit: the library and this page again.
export async function refreshBook(shelf, id) {
  await shelf.reload();
  if (shelf.route.name === 'book' && shelf.route.id === id) shelf.draw();
}

