// Book details for the Books app: what's read from the files themselves (an EPUB's or Calibre's
// OPF, a comic's ComicInfo.xml, an audiobook's tags) and from the folders books are kept in
// (Author / Series / Title), merged into one shape the app shows and edits:
//
//   { title, subtitle, authors[], narrators[], series[{ name, seq }], description, genres[],
//     tags[], publisher, year, language, isbn, asin }
//
// Later sources fill in only what earlier ones left empty, and anything someone edits in the app
// wins over all of them.

'use strict';

const decode = (s) => String(s ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e.toLowerCase()];
  if (named) return named;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
}).trim();
const attr = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(2).find((x) => x != null) ?? null;

// A description may be HTML (Calibre, Audible) or plain text: keep it as plain text with
// paragraphs, which the app shows safely.
function plainText(s) {
  let t = String(s ?? '');
  if (/&lt;\/?[a-z]/i.test(t) && !/<[a-z]/i.test(t)) t = decode(t);
  t = t.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h[1-6]|li)>/gi, '\n\n').replace(/<li\b[^>]*>/gi, '• ').replace(/<[^>]+>/g, '');
  return decode(t).replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000);
}
const clean = (s, max = 500) => String(s ?? '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const year = (s) => /\b(1[0-9]{3}|20[0-9]{2})\b/.exec(String(s ?? ''))?.[1] || '';
// "Smith, John & Jane Doe; Bob" → names, with "Last, First" turned round when it's one person.
function names(v) {
  const list = Array.isArray(v) ? v : String(v ?? '').split(/\s*(?:;|&|\band\b|\/)\s*/i);
  const out = [];
  for (let n of list) {
    n = clean(n, 200);
    if (!n) continue;
    // "Tolkien, J. R. R." (one comma, short second part) is one person, written last name first.
    const m = /^([^,]+),\s*([^,]+)$/.exec(n);
    if (m && m[2].split(/\s+/).length <= 3 && !/\b(jr|sr|ii|iii|phd)\.?$/i.test(m[2])) n = `${m[2]} ${m[1]}`;
    if (n.includes(',') && !Array.isArray(v)) { out.push(...n.split(/\s*,\s*/).map((x) => clean(x, 200)).filter(Boolean)); continue; }
    out.push(n);
  }
  return [...new Set(out)].slice(0, 30);
}
const list = (v, max = 40) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/\s*[;,/|]\s*/)).map((x) => clean(x, 100)).filter(Boolean))].slice(0, max);
const seqOf = (s) => { const m = /(\d+(?:\.\d+)?)/.exec(String(s ?? '')); return m ? String(Number(m[1])) : ''; };
function isbnOf(s) {
  const d = String(s ?? '').replace(/^urn:isbn:/i, '').replace(/[^0-9Xx]/g, '').toUpperCase();
  return d.length === 13 || d.length === 10 ? d : '';
}

const FIELDS = ['title', 'subtitle', 'authors', 'narrators', 'series', 'description', 'genres', 'tags', 'publisher', 'year', 'language', 'isbn', 'asin'];
const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
// Fill in what's missing from later sources.
function merge(...sources) {
  const out = {};
  for (const src of sources) {
    if (!src) continue;
    for (const k of FIELDS) if (empty(out[k]) && !empty(src[k])) out[k] = src[k];
  }
  // A series named without its number takes the number another source gives it.
  if (out.series?.some((x) => !x.seq)) {
    out.series = out.series.map((x) => {
      if (x.seq) return x;
      for (const src of sources) { const m = src?.series?.find?.((y) => y.seq && y.name?.toLowerCase() === x.name.toLowerCase()); if (m) return { ...x, seq: m.seq }; }
      return x;
    });
  }
  return out;
}

// What someone typed in the edit form, checked and trimmed.
function cleanEdit(body) {
  const out = {};
  if (body.title != null) out.title = clean(body.title, 300);
  if (body.subtitle != null) out.subtitle = clean(body.subtitle, 300);
  if (body.authors != null) out.authors = names(Array.isArray(body.authors) ? body.authors : String(body.authors).split(/\s*[;,]\s*/));
  if (body.narrators != null) out.narrators = names(Array.isArray(body.narrators) ? body.narrators : String(body.narrators).split(/\s*[;,]\s*/));
  if (body.series != null) out.series = (Array.isArray(body.series) ? body.series : []).map((s) => ({ name: clean(s?.name, 200), seq: clean(s?.seq, 20) })).filter((s) => s.name).slice(0, 10);
  if (body.description != null) out.description = plainText(body.description);
  if (body.genres != null) out.genres = list(body.genres);
  if (body.tags != null) out.tags = list(body.tags);
  if (body.publisher != null) out.publisher = clean(body.publisher, 200);
  if (body.year != null) out.year = year(body.year) || '';
  if (body.language != null) out.language = clean(body.language, 40);
  if (body.isbn != null) out.isbn = isbnOf(body.isbn) || clean(body.isbn, 20);
  if (body.asin != null) out.asin = clean(body.asin, 20).toUpperCase();
  return out;
}

// --- OPF (an EPUB's package file, or Calibre's metadata.opf beside a book) ---------------------
const LANGS = { en: 'English', eng: 'English', fr: 'French', fre: 'French', fra: 'French', de: 'German', ger: 'German', deu: 'German', es: 'Spanish', spa: 'Spanish', it: 'Italian', ita: 'Italian', nl: 'Dutch', dut: 'Dutch', nld: 'Dutch', pt: 'Portuguese', por: 'Portuguese', sv: 'Swedish', swe: 'Swedish', da: 'Danish', dan: 'Danish', no: 'Norwegian', nor: 'Norwegian', nb: 'Norwegian', fi: 'Finnish', fin: 'Finnish', pl: 'Polish', pol: 'Polish', ru: 'Russian', rus: 'Russian', ja: 'Japanese', jpn: 'Japanese', zh: 'Chinese', chi: 'Chinese', zho: 'Chinese' };
const language = (s) => { const c = clean(s, 40); return LANGS[c.toLowerCase().split(/[-_]/)[0]] || c; };

function opfMeta(xml) {
  const opf = String(xml || '');
  const metaBlock = /<(?:opf:)?metadata\b[\s\S]*?<\/(?:opf:)?metadata>/i.exec(opf)?.[0] || opf;
  const tags = (name) => [...metaBlock.matchAll(new RegExp(`<dc:${name}\\b([^>]*)>([\\s\\S]*?)</dc:${name}>`, 'gi'))].map((m) => ({ attrs: m[1], id: attr(m[1], 'id'), text: decode(m[2]) }));
  const metas = [...metaBlock.matchAll(/<meta\b([^>]*?)(?:\/>|>([\s\S]*?)<\/meta>)/gi)].map((m) => ({ attrs: m[1], name: attr(m[1], 'name'), content: attr(m[1], 'content'), property: attr(m[1], 'property'), refines: attr(m[1], 'refines'), id: attr(m[1], 'id'), text: decode(m[2] || '') }));
  const refine = (id, prop) => (id ? metas.find((m) => m.refines === `#${id}` && m.property === prop)?.text : null);
  const titles = tags('title');
  let title = titles[0]?.text || '';
  let subtitle = titles.find((t) => refine(t.id, 'title-type') === 'subtitle')?.text || '';
  if (subtitle && subtitle === title) title = titles.find((t) => t.text !== subtitle)?.text || title;
  const authors = [];
  const narrators = [];
  for (const c of [...tags('creator'), ...tags('contributor')]) {
    const role = (attr(c.attrs, 'opf:role') || attr(c.attrs, 'role') || refine(c.id, 'role') || (/<dc:creator/i.test(c.attrs) ? 'aut' : '')).toLowerCase();
    const isCreator = !role || role === 'aut';
    if (role === 'nrt' || role === 'narrator') narrators.push(c.text);
    else if (isCreator && c.text) authors.push(c.text);
  }
  // Creators without a role are authors; contributors (Calibre's "calibre" producer) aren't.
  const creators = tags('creator').filter((c) => { const r = (attr(c.attrs, 'opf:role') || attr(c.attrs, 'role') || refine(c.id, 'role') || 'aut').toLowerCase(); return r === 'aut'; }).map((c) => c.text);
  const series = [];
  const calSeries = metas.find((m) => m.name === 'calibre:series')?.content;
  if (calSeries) series.push({ name: clean(calSeries, 200), seq: seqOf(metas.find((m) => m.name === 'calibre:series_index')?.content) });
  for (const m of metas.filter((x) => x.property === 'belongs-to-collection')) {
    const type = refine(m.id, 'collection-type');
    if (type && type !== 'series') continue;
    if (!series.some((s) => s.name.toLowerCase() === m.text.toLowerCase())) series.push({ name: clean(m.text, 200), seq: seqOf(refine(m.id, 'group-position')) });
  }
  const ids = tags('identifier');
  const isbn = ids.map((i) => (/isbn/i.test(i.attrs) || /^urn:isbn:/i.test(i.text) || /^97[89]\d{10}$/.test(i.text.replace(/-/g, '')) ? isbnOf(i.text) : '')).find(Boolean) || '';
  const asin = ids.map((i) => (/(asin|mobi-asin|amazon)/i.test(i.attrs) ? clean(i.text, 20) : '')).find(Boolean) || '';
  const subjects = tags('subject').map((s) => s.text);
  return {
    title: clean(title, 300), subtitle: clean(subtitle, 300),
    authors: names(creators.length ? creators : authors), narrators: names(narrators),
    series, description: plainText(tags('description')[0]?.text || ''), genres: list(subjects),
    publisher: clean(tags('publisher')[0]?.text, 200), year: year(tags('date')[0]?.text),
    language: language(tags('language')[0]?.text || ''), isbn, asin,
  };
}

// --- ComicInfo.xml (inside CBZ and other comic archives) ----------------------------------------
function comicInfoMeta(xml) {
  const t = (name) => decode(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i').exec(String(xml || ''))?.[1] || '');
  const seriesName = t('Series');
  const num = t('Number');
  return {
    title: clean(t('Title') || (seriesName && num ? `${seriesName} #${num}` : ''), 300),
    authors: names(t('Writer')), series: seriesName ? [{ name: clean(seriesName, 200), seq: seqOf(num) }] : [],
    description: plainText(t('Summary')), genres: list(t('Genre')), tags: list(t('Tags')),
    publisher: clean(t('Publisher'), 200), year: year(t('Year')), language: language(t('LanguageISO')),
  };
}

// --- Folders: Author / Series / "1 - Title (2004) {Narrator}" -----------------------------------
// Only used for books kept in a folder of their own (audiobooks, and ebooks in Calibre-style
// Author/Title folders). `parts` are the folders from the library's top down to the book's own.
const DISC = /^(cd|dis[ck]|part|vol(ume)?)\s*\d+$/i;
const GENERIC = /^(audio\s*books?|e-?books?|books|library|media|my books|kindle|calibre( library)?)$/i;
function folderMeta(parts) {
  let p = parts.filter((x) => x && !DISC.test(x));
  while (p.length > 1 && GENERIC.test(p[0])) p = p.slice(1);
  if (p.length > 3) p = p.slice(-3);
  if (!p.length) return {};
  let titlePart = p[p.length - 1];
  const out = {};
  const narr = /\s*\{([^}]+)\}\s*/.exec(titlePart);
  if (narr) { out.narrators = names(narr[1]); titlePart = titlePart.replace(narr[0], ' ').trim(); }
  const yr = /^\(?((?:1[0-9]|20)\d{2})\)?\s*-\s*/.exec(titlePart) || /\s*[([]((?:1[0-9]|20)\d{2})[)\]]\s*$/.exec(titlePart);
  if (yr) { out.year = yr[1]; titlePart = titlePart.replace(yr[0], ' ').trim(); }
  // "Book 1 - Title", "Vol. 2. Title", "1. Title", "#3 - Title"
  const seq = /^(?:(?:book|vol(?:ume)?\.?|#)\s*)?(\d+(?:\.\d+)?)\s*[-.:]\s+(.+)$/i.exec(titlePart);
  if (seq && p.length >= 3) { out.seq = seq[1]; titlePart = seq[2].trim(); }
  const sub = /^(.+?)\s+-\s+(.+)$/.exec(titlePart);
  if (sub && p.length >= 2) { titlePart = sub[1].trim(); out.subtitle = sub[2].trim(); }
  out.title = clean(titlePart.replace(/[_]+/g, ' '), 300);
  if (p.length >= 2) out.authors = names(p[0]);
  if (p.length >= 3) out.series = [{ name: clean(p[p.length - 2], 200), seq: out.seq || '' }];
  delete out.seq;
  return out;
}

// --- Audio tags (from ffprobe) --------------------------------------------------------------------
function audioTagMeta(tags = {}, trackCount = 1) {
  const t = {};
  for (const [k, v] of Object.entries(tags || {})) t[k.toLowerCase()] = String(v ?? '');
  const g = (...keys) => keys.map((k) => t[k]).find((v) => v && v.trim()) || '';
  // In a folder of tracks, the title tag is each track's name and the album is the book.
  const bookTitle = trackCount > 1 ? g('album', 'title') : g('album', 'title');
  const seriesName = g('series', 'mvnm', 'movementname', 'show', 'grouping');
  const seriesPart = g('series-part', 'mvin', 'movement', 'episode_sort');
  return {
    title: clean(bookTitle.replace(/\s*\((un)?abridged\)\s*$/i, ''), 300), subtitle: clean(g('subtitle'), 300),
    authors: names(g('album_artist', 'artist', 'author', 'writer')),
    narrators: names(g('narrator', 'narratedby', 'composer', 'performer')),
    series: seriesName && seriesName !== bookTitle ? [{ name: clean(seriesName, 200), seq: seqOf(seriesPart) }] : [],
    description: plainText(g('description', 'comment', 'synopsis', 'desc', 'lyrics')), genres: list(g('genre')),
    publisher: clean(g('publisher', 'label', 'copyright').replace(/^(©|\(c\)|℗)\s*\d{0,4}\s*/i, ''), 200), year: year(g('date', 'year', 'originaldate', 'releasedate')),
    language: language(g('language', 'lang')), isbn: isbnOf(g('isbn')), asin: clean(g('asin', 'audible_asin'), 20),
  };
}

module.exports = { FIELDS, merge, cleanEdit, opfMeta, comicInfoMeta, folderMeta, audioTagMeta, plainText, names, list, clean, decode, isbnOf, seqOf, year, language };
