// Looking books up online for the Books app's Match: Google Books, Open Library and Audible
// (with Audnexus for an audiobook's chapters and authors' pictures). All free and without a key
// (Google Books takes an optional API key, for when its shared allowance runs out).
// Results come back in the Books app's own shape (see books-meta.js), with a cover address.

'use strict';

const { plainText, names, list, clean, isbnOf, seqOf, year, language } = require('./books-meta');

const UA = 'MediaDesk/1.0 (self-hosted media portal)';
const AUDIBLE_REGIONS = { us: 'com', ca: 'ca', uk: 'co.uk', au: 'com.au', fr: 'fr', de: 'de', jp: 'co.jp', it: 'it', in: 'in', es: 'es' };

class MatchError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function getJson(url, { timeout = 15e3 } = {}) {
  let res;
  try { res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(timeout) }); } catch (err) {
    throw new MatchError(502, err.name === 'TimeoutError' ? 'The book site took too long to answer' : `The book site couldn’t be reached (${err.cause?.code || err.message})`);
  }
  if (res.status === 429) throw new MatchError(429, 'The book site says too many searches were made. Try again later (or add a Google Books API key in Settings → Books).');
  if (res.status === 404) return null;
  if (!res.ok) throw new MatchError(502, `The book site answered ${res.status}`);
  return res.json();
}
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();
const https = (u) => (u ? String(u).replace(/^http:\/\//, 'https://') : '');

// --- Google Books ---------------------------------------------------------------------------
async function googleBooks({ title, author, isbn }, { key } = {}) {
  const q = isbn ? `isbn:${isbn}` : [title && `intitle:${title}`, author && `inauthor:${author}`].filter(Boolean).join('+');
  if (!q) return [];
  const j = await getJson(`https://www.googleapis.com/books/v1/volumes?${qs({ q, maxResults: 12, printType: 'books', key })}`);
  return (j?.items || []).map((it) => {
    const v = it.volumeInfo || {};
    const ids = v.industryIdentifiers || [];
    const img = v.imageLinks || {};
    return {
      provider: 'google', id: it.id, title: clean(v.title, 300), subtitle: clean(v.subtitle, 300), authors: names(v.authors || []),
      description: plainText(v.description), publisher: clean(v.publisher, 200), year: year(v.publishedDate),
      genres: list((v.categories || []).flatMap((c) => c.split(/\s*\/\s*/))), language: language(v.language),
      isbn: isbnOf(ids.find((i) => i.type === 'ISBN_13')?.identifier || ids.find((i) => i.type === 'ISBN_10')?.identifier), pages: v.pageCount || null,
      cover: https((img.extraLarge || img.large || img.medium || img.thumbnail || img.smallThumbnail || '').replace(/&edge=curl/, '').replace(/zoom=\d/, 'zoom=1')),
    };
  });
}

// --- Open Library ---------------------------------------------------------------------------
async function openLibrary({ title, author, isbn }) {
  const fields = 'key,title,subtitle,author_name,first_publish_year,publisher,isbn,subject,cover_i,language,number_of_pages_median';
  const j = await getJson(`https://openlibrary.org/search.json?${qs(isbn ? { isbn, fields, limit: 10 } : { title, author, fields, limit: 10 })}`, { timeout: 25e3 });
  const docs = (j?.docs || []).slice(0, 10);
  // The description lives on each work's own page: fetch it for the first few.
  const details = await Promise.all(docs.slice(0, 6).map((d) => getJson(`https://openlibrary.org${d.key}.json`, { timeout: 15e3 }).catch(() => null)));
  return docs.map((d, i) => {
    const w = details[i] || {};
    const desc = typeof w.description === 'string' ? w.description : w.description?.value;
    return {
      provider: 'openlibrary', id: d.key, title: clean(d.title, 300), subtitle: clean(d.subtitle, 300), authors: names(d.author_name || []),
      description: plainText(String(desc || '').replace(/\(\[source\]\[\d+\]\)[\s\S]*$/, '').replace(/-{4,}[\s\S]*$/, '')), publisher: clean(d.publisher?.[0], 200),
      year: d.first_publish_year ? String(d.first_publish_year) : '', genres: list((d.subject || []).slice(0, 8)),
      language: language(d.language?.[0] || ''), isbn: isbnOf((d.isbn || []).find((x) => x.length === 13) || d.isbn?.[0]), pages: d.number_of_pages_median || null,
      cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : '',
    };
  });
}

// --- Audible (and Audnexus) ---------------------------------------------------------------------
const AUDIBLE_GROUPS = 'contributors,product_desc,product_extended_attrs,product_attrs,media,series,category_ladders';
function audibleProduct(p) {
  const genres = [];
  for (const l of p.category_ladders || []) if (l.root === 'Genres') for (const c of l.ladder || []) if (!genres.includes(c.name)) genres.push(c.name);
  const imgs = p.product_images || {};
  return {
    provider: 'audible', id: p.asin, asin: p.asin, title: clean(p.title, 300), subtitle: clean(p.subtitle, 300),
    authors: names((p.authors || []).map((a) => a.name)), narrators: names((p.narrators || []).map((a) => a.name)),
    series: (p.series || []).map((s) => ({ name: clean(s.title, 200), seq: seqOf(s.sequence) })).filter((s) => s.name),
    description: plainText(p.publisher_summary || p.merchandising_summary || ''), publisher: clean(p.publisher_name, 200),
    year: year(p.release_date || p.issue_date), genres: list(genres.slice(0, 8)), language: language(p.language || ''),
    duration: p.runtime_length_min ? p.runtime_length_min * 60 : null,
    cover: https(imgs['1024'] || imgs['500'] || Object.values(imgs).pop() || ''),
  };
}
async function audible({ title, author, asin }, { region = 'us' } = {}) {
  const tld = AUDIBLE_REGIONS[region] || 'com';
  if (asin) {
    const j = await getJson(`https://api.audible.${tld}/1.0/catalog/products/${encodeURIComponent(asin)}?${qs({ response_groups: AUDIBLE_GROUPS, image_sizes: '500,1024' })}`);
    return j?.product?.title ? [audibleProduct(j.product)] : [];
  }
  if (!title && !author) return [];
  const j = await getJson(`https://api.audible.${tld}/1.0/catalog/products?${qs({ title, author, num_results: 12, products_sort_by: 'Relevance', response_groups: AUDIBLE_GROUPS, image_sizes: '500,1024' })}`);
  return (j?.products || []).filter((p) => p.title).map(audibleProduct);
}
// An audiobook's chapters from Audnexus (Audible's own chapter list).
async function audibleChapters(asin, { region = 'us' } = {}) {
  const j = await getJson(`https://api.audnex.us/books/${encodeURIComponent(asin)}/chapters?${qs({ region })}`);
  if (!j?.chapters?.length) return [];
  return j.chapters.map((c, i) => ({ id: i, title: clean(c.title, 200) || `Chapter ${i + 1}`, start: c.startOffsetMs / 1000, end: (c.startOffsetMs + c.lengthMs) / 1000 }));
}

// An author's picture and short biography: Audnexus first (Audible's author pages), then Open Library.
async function authorInfo(name, { region = 'us' } = {}) {
  const want = String(name || '').trim();
  if (!want) return null;
  const same = (a, b) => a.toLowerCase().replace(/[^a-z]/g, '') === b.toLowerCase().replace(/[^a-z]/g, '');
  try {
    const found = await getJson(`https://api.audnex.us/authors?${qs({ name: want, region })}`);
    const hit = (found || []).find((a) => same(a.name, want));
    if (hit) {
      const a = await getJson(`https://api.audnex.us/authors/${hit.asin}?${qs({ region })}`);
      if (a && (a.description || a.image)) return { name: a.name || want, asin: hit.asin, bio: plainText(a.description), photo: https(a.image), source: 'Audible' };
    }
  } catch { /* try Open Library */ }
  const s = await getJson(`https://openlibrary.org/search/authors.json?${qs({ q: want, limit: 5 })}`, { timeout: 25e3 });
  const doc = (s?.docs || []).find((d) => same(d.name, want)) || s?.docs?.[0];
  if (!doc) return null;
  const a = await getJson(`https://openlibrary.org/authors/${doc.key}.json`, { timeout: 15e3 }).catch(() => null);
  const bio = typeof a?.bio === 'string' ? a.bio : a?.bio?.value;
  return { name: doc.name || want, bio: plainText(bio || ''), photo: a?.photos?.some((p) => p > 0) ? `https://covers.openlibrary.org/a/olid/${doc.key}-L.jpg` : '', source: 'Open Library' };
}

const PROVIDERS = { google: googleBooks, openlibrary: openLibrary, audible };
async function search(provider, query, opts = {}) {
  const fn = PROVIDERS[provider];
  if (!fn) throw new MatchError(400, 'Which site should the book be looked up on?');
  const q = { title: clean(query.title, 200), author: clean(query.author, 200), isbn: isbnOf(query.isbn), asin: clean(query.asin, 20).toUpperCase() };
  return fn(q, opts);
}

// Download a cover picture (from a match, or an address someone pasted).
async function fetchImage(url, max = 10 * 1024 * 1024) {
  let u;
  try { u = new URL(url); } catch { throw new MatchError(400, 'That isn’t a web address'); }
  if (!/^https?:$/.test(u.protocol)) throw new MatchError(400, 'Covers come from http or https addresses');
  // Only public addresses: never this server or the home network.
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$|\[?f[cd])/i.test(u.hostname)) throw new MatchError(400, 'Covers come from public web addresses');
  let res;
  try { res = await fetch(u, { headers: { 'User-Agent': UA, Accept: 'image/*' }, signal: AbortSignal.timeout(20e3), redirect: 'follow' }); } catch (err) { throw new MatchError(502, `The picture couldn’t be downloaded (${err.cause?.code || err.message})`); }
  if (!res.ok) throw new MatchError(502, `The picture couldn’t be downloaded (${res.status})`);
  const len = Number(res.headers.get('content-length')) || 0;
  if (len > max) throw new MatchError(413, 'That picture is too big');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new MatchError(413, 'That picture is too big');
  return buf;
}
const imageType = (buf) => (buf[0] === 0x89 && buf[1] === 0x50 ? 'png' : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg' : buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP' ? 'webp' : buf.slice(0, 3).toString() === 'GIF' ? 'gif' : null);

module.exports = { search, audibleChapters, authorInfo, fetchImage, imageType, MatchError, AUDIBLE_REGIONS };
