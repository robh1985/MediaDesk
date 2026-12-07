// The eBook Reader's library: the books in one folder on this server (and its subfolders), with
// each book's title, author and cover, and where each reader is up to (page, bookmarks) kept on
// the server so a book opens where it was left on any device. Books can be uploaded into it.
//
// Formats: EPUB, PDF and CBZ comics are read by the browser as they are, and so are Kindle MOBI /
// AZW, FictionBook (FB2) and plain text. Comics in other archives (CBR is RAR, CB7, CBT) are
// repacked as CBZ by 7-Zip on this server; AZW3, Word, RTF, ODT and LIT books are converted to
// EPUB by Calibre's ebook-convert, when it's installed. Conversions are kept, so each happens once.
//
// Titles, authors and covers come from inside the books (EPUB and CBZ are zip files, read with a
// small zip reader; MOBI from its header; FB2 from its XML; other comics through 7-Zip); a PDF's
// cover is drawn by the browser the first time it's shown and sent back to be kept.

'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { sendMail } = require('./smtp');
const bmeta = require('./books-meta');
const abooks = require('./audiobooks');
const match = require('./books-match');

// Every kind of file the library takes (by extension) and the format it is.
const FORMATS = {
  epub: 'epub', pdf: 'pdf', cbz: 'cbz', cbr: 'cbr', cb7: 'cb7', cbt: 'cbt',
  mobi: 'mobi', azw: 'mobi', prc: 'mobi', azw3: 'azw3', fb2: 'fb2', txt: 'txt',
  rtf: 'rtf', docx: 'docx', odt: 'odt', lit: 'lit',
};
const COMIC_ARCHIVES = new Set(['cbr', 'cb7', 'cbt']);
const CALIBRE_FORMATS = new Set(['azw3', 'rtf', 'docx', 'odt', 'lit']);
const MAX_UPLOAD = 2 * 1024 * 1024 * 1024;
const MAX_KINDLE_EMAIL = 49 * 1024 * 1024; // Send to Kindle takes attachments up to 50 MB
// An email server that stops answering gives up after 20 s, well before proxies give up on the
// request (nginx after 60 s, Cloudflare after 100 s) and send their own HTML error page instead.
// Email failures are answered with 422, never 502: Cloudflare and other proxies replace a 502 from
// MediaDesk with their own "Bad gateway" page, so the real reason never reached the browser.
const SMTP_TIMEOUT = 20e3;
const formatOfName = (name) => FORMATS[String(name).split('.').pop().toLowerCase()] || null;
// How the browser reads a format: as it is, or after the server converts it (as).
function viewOf(format, tools) {
  if (['epub', 'pdf', 'cbz', 'mobi', 'fb2', 'txt'].includes(format)) return { view: format };
  if (COMIC_ARCHIVES.has(format)) return tools.sevenZip ? { view: 'cbz', as: 'cbz' } : { view: null, need: '7-Zip' };
  if (format === 'azw3') return tools.calibre ? { view: 'epub', as: 'epub' } : { view: 'mobi' }; // many AZW3 files also hold a MOBI copy
  if (CALIBRE_FORMATS.has(format)) return tools.calibre ? { view: 'epub', as: 'epub' } : { view: null, need: 'Calibre' };
  return { view: null };
}
const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif' };
const MAX_META_FILE = 400 * 1024 * 1024; // bigger books are listed without reading inside them
const MAX_COVER = 4 * 1024 * 1024;
// Bumped when more details are read from inside books, so every book is read again once.
const META_VERSION = 2;
const AUDIO_VERSION = 2; // the same for what's read from audiobooks

class BookError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// --- A small zip reader (central directory; stored and deflated entries) ---------------------

function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new BookError(422, 'This isn’t a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    out.set(name, { name, method, csize, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
function zipRead(buf, entry, limit = 50 * 1024 * 1024) {
  if (!entry) return null;
  const lp = entry.local;
  if (buf.readUInt32LE(lp) !== 0x04034b50) throw new BookError(422, 'Damaged zip entry');
  const start = lp + 30 + buf.readUInt16LE(lp + 26) + buf.readUInt16LE(lp + 28);
  const data = buf.subarray(start, start + entry.csize);
  if (entry.method === 0) return data;
  if (entry.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: limit });
  throw new BookError(422, 'Unsupported zip compression');
}

const decode = (s) => String(s || '').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
}).replace(/<[^>]+>/g, '').trim();
const attr = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(2).find((x) => x != null) ?? null;
const naturalSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const isImageName = (n) => Boolean(IMAGE_TYPES[n.split('.').pop().toLowerCase()]) && !/(^|\/)(__MACOSX|\.)/.test(n);

// Run a program; stdout as a Buffer (up to a limit).
function runTool(cmd, args, { timeout = 60e3, limit = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: -1, out: Buffer.alloc(0), err: e.message }); return; }
    const out = [];
    let size = 0;
    let err = '';
    const t = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', (c) => { size += c.length; if (size <= limit) out.push(c); else child.kill('SIGKILL'); });
    child.stderr.on('data', (c) => { if (err.length < 8000) err += c; });
    child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out: Buffer.alloc(0), err: e.message }); });
    child.on('close', (code) => { clearTimeout(t); resolve({ code, out: Buffer.concat(out), err }); });
  });
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
// Pictures into a zip (stored: they're compressed already), one file at a time.
async function writeStoredZip(out, files) {
  const fh = await fsp.open(out, 'w');
  const central = [];
  let offset = 0;
  try {
    for (const f of files) {
      const data = await fsp.readFile(f.abs);
      const name = Buffer.from(f.name);
      const crc = crc32(data);
      const head = Buffer.alloc(30);
      head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6);
      head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(name.length, 26);
      await fh.write(head); await fh.write(name); await fh.write(data);
      const cen = Buffer.alloc(46);
      cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
      cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(data.length, 24); cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
      central.push(cen, name);
      offset += 30 + name.length + data.length;
    }
    const cenBuf = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
    await fh.write(cenBuf); await fh.write(end);
  } finally { await fh.close(); }
}

// Kindle MOBI / AZW / AZW3: a Palm database whose first record has the title, and an EXTH block
// with the author and which picture is the cover.
function mobiMeta(buf) {
  if (buf.length < 78 || buf.toString('latin1', 60, 68) !== 'BOOKMOBI') throw new BookError(422, 'This isn’t a Kindle book');
  const n = buf.readUInt16BE(76);
  const rec = (i) => (i < n ? [buf.readUInt32BE(78 + i * 8), i + 1 < n ? buf.readUInt32BE(78 + (i + 1) * 8) : buf.length] : null);
  const [r0] = rec(0);
  if (buf.toString('latin1', r0 + 16, r0 + 20) !== 'MOBI') throw new BookError(422, 'This isn’t a Kindle book');
  const hlen = buf.readUInt32BE(r0 + 20);
  // The PalmDOC header says whether the text is encrypted (DRM, as in books bought from Amazon).
  const drm = buf.readUInt16BE(r0 + 12) !== 0;
  const enc = buf.readUInt32BE(r0 + 28) === 65001 ? 'utf8' : 'latin1';
  const nameOff = buf.readUInt32BE(r0 + 84);
  const nameLen = buf.readUInt32BE(r0 + 88);
  const firstImage = buf.readUInt32BE(r0 + 108);
  let title = buf.toString(enc, r0 + nameOff, r0 + nameOff + nameLen).trim();
  const authors = [];
  const ex = { subjects: [] };
  let cover = null;
  if (buf.readUInt32BE(r0 + 128) & 0x40) {
    let p = r0 + 16 + hlen;
    if (buf.toString('latin1', p, p + 4) === 'EXTH') {
      const count = buf.readUInt32BE(p + 8);
      p += 12;
      for (let i = 0; i < count && p + 8 <= buf.length; i++) {
        const type = buf.readUInt32BE(p);
        const len = buf.readUInt32BE(p + 4);
        const data = buf.subarray(p + 8, p + len);
        if (type === 100) authors.push(data.toString(enc).trim());
        if (type === 503) title = data.toString(enc).trim() || title;
        if (type === 201 && data.length >= 4) cover = data.readUInt32BE(0);
        if (type === 101) ex.publisher = data.toString(enc);
        if (type === 103) ex.description = data.toString(enc);
        if (type === 104) ex.isbn = data.toString(enc);
        if (type === 105) ex.subjects.push(data.toString(enc));
        if (type === 106) ex.date = data.toString(enc);
        if (type === 113) ex.asin = data.toString(enc);
        if (type === 524) ex.language = data.toString(enc);
        p += len;
      }
    }
  }
  let coverData = null;
  let coverExt = null;
  const r = cover != null && firstImage < 0xffffffff ? rec(firstImage + cover) : null;
  if (r) {
    coverData = buf.subarray(r[0], r[1]);
    coverExt = coverData[0] === 0xff ? 'jpg' : coverData[0] === 0x89 ? 'png' : coverData.toString('latin1', 0, 3) === 'GIF' ? 'gif' : null;
  }
  const info = { title: bmeta.clean(title, 300), authors: bmeta.names(authors), description: bmeta.plainText(ex.description), publisher: bmeta.clean(ex.publisher, 200), isbn: bmeta.isbnOf(ex.isbn), genres: bmeta.list(ex.subjects), year: bmeta.year(ex.date), asin: bmeta.clean(ex.asin, 20), language: bmeta.language(ex.language || '') };
  return { title, author: authors.join(', '), coverData: coverExt ? coverData : null, coverExt, drm, info };
}

// FictionBook: XML with the title, authors and a cover picture (base64) inside.
function fb2Meta(buf) {
  const head = buf.toString('utf8', 0, Math.min(buf.length, 4096));
  const enc = /encoding=["']([^"']+)/i.exec(head)?.[1]?.toLowerCase();
  const text = enc && /1251|cp1251/.test(enc) ? new TextDecoder('windows-1251').decode(buf) : enc && /1252|latin/.test(enc) ? buf.toString('latin1') : buf.toString('utf8');
  const info = /<title-info>([\s\S]*?)<\/title-info>/i.exec(text)?.[1] || '';
  const title = decode(/<book-title>([\s\S]*?)<\/book-title>/i.exec(info)?.[1]);
  const authors = [...info.matchAll(/<author>([\s\S]*?)<\/author>/gi)].map((m) => ['first-name', 'middle-name', 'last-name'].map((t) => decode(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`, 'i').exec(m[1])?.[1])).filter(Boolean).join(' ')).filter(Boolean);
  const coverRef = /<coverpage>[\s\S]*?href\s*=\s*["']#([^"']+)["']/i.exec(info)?.[1];
  let coverData = null;
  let coverExt = null;
  if (coverRef) {
    const bin = new RegExp(`<binary[^>]*id=["']${coverRef.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>([\\s\\S]*?)</binary>`, 'i').exec(text);
    if (bin) {
      coverData = Buffer.from(bin[1].replace(/\s+/g, ''), 'base64');
      coverExt = coverData[0] === 0xff ? 'jpg' : coverData[0] === 0x89 ? 'png' : coverData.toString('latin1', 0, 3) === 'GIF' ? 'gif' : null;
    }
  }
  const tag = (t) => decode(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)</${t}>`, 'i').exec(info)?.[1]);
  const seq = /<sequence\b[^>]*>/i.exec(info)?.[0];
  const pub = /<publish-info>([\s\S]*?)<\/publish-info>/i.exec(text)?.[1] || '';
  return { title, author: authors.join(', '), coverData: coverExt ? coverData : null, coverExt, info: {
    title: bmeta.clean(title, 300), authors: bmeta.names(authors), description: bmeta.plainText(/<annotation>([\s\S]*?)<\/annotation>/i.exec(info)?.[1] || ''),
    genres: bmeta.list([...info.matchAll(/<genre\b[^>]*>([\s\S]*?)<\/genre>/gi)].map((m) => decode(m[1]).replace(/_/g, ' '))),
    series: seq && attr(seq, 'name') ? [{ name: bmeta.clean(decode(attr(seq, 'name')), 200), seq: bmeta.seqOf(attr(seq, 'number')) }] : [],
    year: bmeta.year(tag('date')), language: bmeta.language(tag('lang')),
    publisher: bmeta.clean(decode(/<publisher>([\s\S]*?)<\/publisher>/i.exec(pub)?.[1]), 200), isbn: bmeta.isbnOf(decode(/<isbn>([\s\S]*?)<\/isbn>/i.exec(pub)?.[1])),
  } };
}

// Title, author and cover from an EPUB.
function epubMeta(buf) {
  const zip = zipEntries(buf);
  const container = zipRead(buf, zip.get('META-INF/container.xml'))?.toString('utf8') || '';
  const opfPath = attr(/<rootfile\b[^>]*>/i.exec(container)?.[0] || '', 'full-path');
  const opf = opfPath ? zipRead(buf, zip.get(opfPath))?.toString('utf8') || '' : '';
  const base = opfPath && opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const title = decode(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opf)?.[1]);
  const authors = [...opf.matchAll(/<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/gi)].map((m) => decode(m[1])).filter(Boolean);
  const items = [...opf.matchAll(/<item\b[^>]*>/gi)].map((m) => ({ id: attr(m[0], 'id'), href: attr(m[0], 'href'), type: attr(m[0], 'media-type') || '', props: attr(m[0], 'properties') || '' }));
  const coverId = attr([...opf.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]).find((t) => attr(t, 'name') === 'cover') || '', 'content');
  let cover = items.find((i) => /cover-image/.test(i.props)) || items.find((i) => coverId && i.id === coverId && i.type.startsWith('image/'))
    || items.find((i) => i.type.startsWith('image/') && /cover/i.test(`${i.id} ${i.href}`));
  let coverData = null;
  let coverExt = null;
  if (cover?.href) {
    const href = decodeURIComponent(cover.href);
    const entry = zip.get(path.posix.normalize(base + href)) || zip.get(href);
    coverData = zipRead(buf, entry, MAX_COVER * 4);
    coverExt = (href.split('.').pop() || '').toLowerCase();
  }
  return { title, author: authors.join(', '), coverData, coverExt, info: bmeta.opfMeta(opf) };
}

// A comic book: its first picture is the cover.
function cbzMeta(buf) {
  const zip = zipEntries(buf);
  const pics = [...zip.keys()].filter((n) => IMAGE_TYPES[n.split('.').pop().toLowerCase()] && !/(^|\/)(__MACOSX|\.)/.test(n)).sort(naturalSort);
  const ci = [...zip.keys()].find((n) => /(^|\/)comicinfo\.xml$/i.test(n));
  const info = ci ? bmeta.comicInfoMeta(zipRead(buf, zip.get(ci), 1024 * 1024)?.toString('utf8')) : null;
  return { title: info?.title || '', author: info?.authors?.join(', ') || '', pages: pics.length, coverData: pics.length ? zipRead(buf, zip.get(pics[0]), MAX_COVER * 4) : null, coverExt: pics[0]?.split('.').pop().toLowerCase(), info };
}

// "The_Hobbit - J.R.R. Tolkien" → title and author guessed from a file name.
function fromFileName(file) {
  const stem = path.basename(file).replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
  const m = /^(.+?)\s+-\s+(.+)$/.exec(stem);
  return m ? { title: m[1].trim(), author: m[2].trim() } : { title: stem, author: '' };
}

function createEbooks({ dataDir, getFolder, getAudioFolder = () => '', getFfmpeg = () => ({}), getMatchOptions = () => ({}), mock = false, sample = null, getSevenZip = () => null, getConvertPath = () => '', resolveShared = null, filesEnabled = () => false, getKindle = () => ({}), idSalt = '', readerKey = () => null, readerName = () => '' }) {
  const stateFile = path.join(dataDir, 'ebooks.json');
  const coverDir = path.join(dataDir, 'ebook-covers');
  const convDir = path.join(dataDir, 'ebook-converted');
  const inflight = new Map();

  // Calibre's ebook-convert: where it's set, on the PATH, or where Calibre installs it.
  let calibre = null;
  async function detectCalibre() {
    const isWin = process.platform === 'win32';
    const set = getConvertPath();
    const list = [set, process.env.EBOOK_CONVERT_PATH, isWin ? 'ebook-convert.exe' : 'ebook-convert',
      ...(isWin ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).flatMap((b) => [path.join(b, 'Calibre2', 'ebook-convert.exe'), path.join(b, 'Calibre', 'ebook-convert.exe')])
        : ['/usr/bin/ebook-convert', '/opt/calibre/ebook-convert', '/Applications/calibre.app/Contents/MacOS/ebook-convert'])].filter(Boolean);
    calibre = null;
    for (const cmd of [...new Set(list)]) {
      if (path.isAbsolute(cmd) && !fs.existsSync(cmd)) continue;
      const r = await runTool(cmd, ['--version'], { timeout: 30e3 });
      if (r.code === 0 && /calibre/i.test(r.out.toString())) { calibre = cmd; break; }
    }
    return calibre;
  }
  detectCalibre().catch(() => {});
  const tools = () => ({ sevenZip: Boolean(getSevenZip()), calibre: Boolean(calibre) });
  let state = null;
  let writing = Promise.resolve();
  let cache = { at: 0, folder: null, books: [] };

  const folder = () => (sample ? sample.dir : getFolder());

  function load() {
    if (state) return state;
    try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { state = null; }
    if (!state || typeof state !== 'object') state = {};
    state.books ||= {};
    state.meta ||= {};
    state.ameta ||= {}; // audiobooks: what ffprobe found
    state.edits ||= {}; // details someone changed in the app
    state.added ||= {}; // when each book first turned up
    state.collections ||= [];
    state.authors ||= {}; // authors' pictures and biographies
    state.sessions ||= {}; // listening and reading time, per person
    return state;
  }
  function save() {
    const snapshot = JSON.stringify(state);
    writing = writing.then(async () => {
      await fsp.mkdir(path.dirname(stateFile), { recursive: true });
      await fsp.writeFile(`${stateFile}.tmp`, snapshot);
      await fsp.rename(`${stateFile}.tmp`, stateFile);
    }).catch((err) => console.error(`eBook Reader: could not save (${err.message})`));
    return writing;
  }

  const idFor = (rel) => crypto.createHash('sha1').update(`${idSalt}${rel}`).digest('hex').slice(0, 16);
  // Reading places of the person asking: the first admin's are the ones from before accounts.
  const readingOf = (s) => { const k = readerKey(); if (!k) return s.books; s.byUser ||= {}; return (s.byUser[k] ||= {}); };
  // "Mine": the books each person likes and wants close at hand (ids of library books).
  const mineOf = (s) => { const k = readerKey(); if (!k) return (s.mine ||= []); s.mineBy ||= {}; return (s.mineBy[k] ||= []); };
  async function addMine(ids) {
    const list = mineOf(load());
    for (const id of ids) if (id && !list.includes(id)) list.unshift(id);
    await save();
    return list;
  }

  // Every file the library cares about, under one folder: books, audio files, and the details
  // and pictures kept beside them (Calibre's metadata.opf, cover.jpg).
  async function walk(root, rel = '', depth = 0, acc = { books: [], dirs: [], audio: [], side: new Map() }) {
    if (depth > 8 || acc.books.length + acc.audio.length > 40000) return acc;
    let entries;
    try { entries = await fsp.readdir(path.join(root, rel), { withFileTypes: true }); } catch { return acc; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name.endsWith('.part') || e.name.includes('.mediadesk.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (e.name !== 'Tracks (before M4B)') { acc.dirs.push(r); await walk(root, r, depth + 1, acc); } continue; }
      if (!e.isFile()) continue;
      if (formatOfName(e.name)) acc.books.push(r);
      else if (abooks.isAudioName(e.name)) acc.audio.push(r);
      else if (/^metadata\.opf$/i.test(e.name) || abooks.COVER_NAMES.test(e.name)) {
        if (!acc.side.has(rel)) acc.side.set(rel, {});
        const side = acc.side.get(rel);
        if (/\.opf$/i.test(e.name)) side.opf = r; else if (!side.cover || /^cover\./i.test(e.name)) side.cover = r;
      }
    }
    return acc;
  }

  // Title, author, cover and the rest of a book's details, read once per version of each file.
  async function metaFor(abs, id, format, st) {
    const stamp = `${st.size}:${Math.floor(st.mtimeMs)}`;
    const s = load();
    if (s.meta[id]?.stamp === stamp && (s.meta[id].v || 0) >= META_VERSION) return s.meta[id];
    let meta = { stamp, v: META_VERSION, title: '', author: '', cover: null };
    if (['epub', 'cbz', 'mobi', 'azw3', 'fb2'].includes(format) && st.size <= MAX_META_FILE) {
      try {
        const buf = await fsp.readFile(abs);
        const m = format === 'epub' ? epubMeta(buf) : format === 'cbz' ? cbzMeta(buf) : format === 'fb2' ? fb2Meta(buf) : mobiMeta(buf);
        meta = { ...meta, title: m.title, author: m.author, pages: m.pages, ...(m.drm ? { drm: true } : {}), ...(m.info ? { info: m.info } : {}) };
        if (m.coverData?.length && IMAGE_TYPES[m.coverExt]) {
          await fsp.mkdir(coverDir, { recursive: true });
          const name = `${id}.${m.coverExt}`;
          await fsp.writeFile(path.join(coverDir, name), m.coverData);
          meta.cover = name;
        }
      } catch (err) { meta.error = err.message; }
    } else if (COMIC_ARCHIVES.has(format) && getSevenZip()) {
      // Other comic archives: the first picture, through 7-Zip.
      try {
        const names = await archiveImages(abs);
        meta.pages = names.length;
        if (names[0]) {
          const r = await runTool(getSevenZip(), ['e', '-so', '-pnone', '--', abs, names[0]], { timeout: 60e3, limit: MAX_COVER * 4 });
          const ext = names[0].split('.').pop().toLowerCase();
          if (r.code === 0 && r.out.length && IMAGE_TYPES[ext]) {
            await fsp.mkdir(coverDir, { recursive: true });
            await fsp.writeFile(path.join(coverDir, `${id}.${ext}`), r.out);
            meta.cover = `${id}.${ext}`;
          }
        }
      } catch (err) { meta.error = err.message; }
    }
    // A PDF's cover drawn earlier by a browser stays while the file is unchanged.
    if (format === 'pdf' && s.meta[id]?.cover && s.meta[id].stamp === stamp) meta.cover = s.meta[id].cover;
    s.meta[id] = meta;
    save();
    return meta;
  }

  // Calibre's metadata.opf beside a book, read once per version.
  const opfCache = new Map();
  async function sideOpf(abs) {
    try {
      const st = await fsp.stat(abs);
      const key = `${abs}|${st.size}|${st.mtimeMs}`;
      if (!opfCache.has(key)) opfCache.set(key, bmeta.opfMeta(await fsp.readFile(abs, 'utf8')));
      return opfCache.get(key);
    } catch { return null; }
  }

  // --- Audiobooks: what ffprobe says about each one, read in the background ---------------------
  const probeQueue = [];
  const probing = new Set();
  let probeRunning = 0;
  const audioStamp = (tracks) => tracks.map((t) => `${t.rel}:${t.size}:${Math.floor(t.mtime)}`).join('|');
  function queueProbe(job) {
    if (probing.has(job.id)) return;
    probing.add(job.id);
    probeQueue.push(job);
    pumpProbes();
  }
  function pumpProbes() {
    while (probeRunning < 2 && probeQueue.length) {
      const job = probeQueue.shift();
      probeRunning++;
      probeAudio(job).catch((err) => console.error(`Books: couldn’t read ${job.rel} (${err.message})`)).finally(() => {
        probeRunning--;
        probing.delete(job.id);
        cache.at = 0;
        pumpProbes();
      });
    }
  }
  async function probeAudio({ id, dir, tracks, stamp }) {
    const { ffprobe, ffmpeg } = getFfmpeg() || {};
    const out = { stamp, v: AUDIO_VERSION, tracks: [], tags: {}, chapters: [], cover: null, duration: 0 };
    for (const t of tracks) {
      const abs = path.join(dir, t.rel);
      const tr = { rel: t.rel, size: t.size, duration: 0, codec: '', chapters: [] };
      if (ffprobe) {
        try {
          const p = await abooks.probe(ffprobe, abs);
          Object.assign(tr, { duration: p.duration, codec: p.codec, bitrate: p.bitrate, chapters: p.chapters, title: String(p.tags.title || p.tags.TITLE || '').slice(0, 200) });
          if (!out.tags.album && !out.tags.ALBUM && Object.keys(p.tags).length) out.tags = Object.fromEntries(Object.entries(p.tags).map(([k, v]) => [k, String(v).slice(0, 8000)]));
          if (!out.cover && p.picture && ffmpeg) {
            await fsp.mkdir(coverDir, { recursive: true });
            out.cover = await abooks.extractCover(ffmpeg, abs, p.picture, path.join(coverDir, `${id}-audio`)).catch(() => null);
          }
        } catch (err) { tr.error = err.message; }
      } else {
        out.noProbe = true;
        tr.duration = wavDuration(abs) || 0;
      }
      out.tracks.push(tr);
    }
    out.duration = out.tracks.reduce((s, t) => s + (t.duration || 0), 0);
    out.chapters = abooks.chaptersOf(out.tracks.map((t) => ({ ...t, tags: { title: t.title } })));
    load().ameta[id] = out;
    save();
  }
  // A WAV file's length, read from its header (demo mode, and servers without ffprobe).
  function wavDuration(abs) {
    if (!/\.wav$/i.test(abs)) return 0;
    try {
      const fd = fs.openSync(abs, 'r');
      const b = Buffer.alloc(64);
      fs.readSync(fd, b, 0, 64, 0);
      fs.closeSync(fd);
      if (b.toString('latin1', 0, 4) !== 'RIFF') return 0;
      const byteRate = b.readUInt32LE(28);
      return byteRate ? (fs.statSync(abs).size - 44) / byteRate : 0;
    } catch { return 0; }
  }

  // The library's folders: the books folder, and an audiobooks folder if one is set apart from it.
  function roots() {
    const out = [];
    const main = folder();
    if (main) out.push({ tag: '', dir: main });
    const audio = sample ? null : getAudioFolder();
    if (audio && (!main || path.resolve(audio) !== path.resolve(main))) out.push({ tag: '@audio/', dir: audio });
    return out;
  }
  const rootDir = (b) => roots().find((r) => r.tag === (b.root || ''))?.dir || folder();

  // Everything known about a book, best source first: what someone edited in the app, Calibre's
  // metadata.opf beside it, what's inside the files, then its folders and file name.
  function details(...sources) {
    const d = bmeta.merge(...sources);
    d.authors ||= [];
    d.narrators ||= [];
    d.series ||= [];
    d.genres ||= [];
    d.tags ||= [];
    for (const k of ['title', 'subtitle', 'description', 'publisher', 'year', 'language', 'isbn', 'asin']) d[k] ||= '';
    return d;
  }

  async function library(force = false) {
    const all = roots();
    if (!all.length) return { configured: false, books: [] };
    const dir = all[0].dir;
    if (!force && cache.folder === all.map((r) => r.dir).join('|') && Date.now() - cache.at < 30e3) return withViews({ configured: true, folder: dir, books: cache.books, folders: cache.folders, writable: cache.writable, scanning: probing.size > 0 });
    try { await fsp.access(dir); } catch { return { configured: true, folder: dir, error: `Can’t open the books folder (${dir})`, books: [] }; }
    const s = load();
    const firstScan = !s.scanned;
    const books = [];
    let folders = [];
    for (const root of all) {
      const acc = await walk(root.dir);
      if (!root.tag) folders = acc.dirs;
      const dirOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
      // A folder that holds one book (in one or more formats) is that book's own folder.
      const stemsIn = new Map();
      for (const rel of acc.books) {
        const d = dirOf(rel);
        if (!stemsIn.has(d)) stemsIn.set(d, new Set());
        stemsIn.get(d).add(path.basename(rel).replace(/\.[^.]+$/, '').toLowerCase());
      }
      const ownFolder = (d) => Boolean(d) && stemsIn.get(d)?.size === 1;
      const byDir = new Map();
      for (const rel of acc.books) {
        const abs = path.join(root.dir, rel);
        let st;
        try { st = await fsp.stat(abs); } catch { continue; }
        const format = formatOfName(rel);
        const id = idFor(root.tag + rel);
        const meta = await metaFor(abs, id, format, st);
        const guess = fromFileName(rel);
        const d = dirOf(rel);
        const own = ownFolder(d);
        const side = own ? acc.side.get(d) : null;
        const opf = side?.opf ? await sideOpf(path.join(root.dir, side.opf)) : null;
        const fromFolders = own && d.split('/').length >= 2 ? bmeta.folderMeta(d.split('/')) : null;
        const info = details(s.edits[id], opf, meta.info, { title: meta.title, authors: meta.author ? bmeta.names(meta.author) : [] }, fromFolders, { title: guess.title, authors: guess.author ? bmeta.names(guess.author) : [] });
        const book = {
          id, root: root.tag, path: rel, format, size: st.size, modified: st.mtimeMs, folder: d, ...info,
          cover: Boolean(s.edits[id]?.cover || meta.cover || side?.cover), coverV: s.edits[id]?.coverAt || Math.floor(st.mtimeMs),
          pages: meta.pages || null, ...(meta.drm ? { drm: true } : {}),
        };
        book._cover = s.edits[id]?.cover ? { file: path.join(coverDir, s.edits[id].cover) } : meta.cover ? { file: path.join(coverDir, meta.cover) } : side?.cover ? { file: path.join(root.dir, side.cover) } : null;
        books.push(book);
        if (own) {
          if (!byDir.has(d)) byDir.set(d, []);
          byDir.get(d).push(book);
        }
      }
      // Audiobooks, paired with the ebook in their folder when there is one.
      const PREFER = ['epub', 'azw3', 'mobi', 'pdf', 'fb2', 'docx', 'txt'];
      for (const g of abooks.groupAudio(acc.audio)) {
        const tracks = [];
        for (const rel of g.tracks) {
          try { const st = await fsp.stat(path.join(root.dir, rel)); tracks.push({ rel, size: st.size, mtime: st.mtimeMs }); } catch { /* gone */ }
        }
        if (!tracks.length) continue;
        const audioId = idFor(`audio:${root.tag}${g.rel}`);
        const stamp = audioStamp(tracks);
        let am = s.ameta[audioId];
        if (!am || am.stamp !== stamp || (am.v || 0) < AUDIO_VERSION || (am.noProbe && getFfmpeg()?.ffprobe)) {
          queueProbe({ id: audioId, rel: g.rel, dir: root.dir, tracks, stamp });
          if (am && am.stamp !== stamp) am = null;
        }
        const size = tracks.reduce((n, t) => n + t.size, 0);
        const modified = Math.max(...tracks.map((t) => t.mtime));
        const audio = {
          id: audioId, path: g.rel, tracks: tracks.length, size, duration: am?.duration || null, chapters: am?.chapters?.length || null,
          scanning: !am || probing.has(audioId), codec: am?.tracks?.[0]?.codec || g.tracks[0].split('.').pop().toLowerCase(),
        };
        const side = acc.side.get(g.dir) || (g.dir ? null : null);
        const partner = g.dir ? (byDir.get(g.dir) || []).slice().sort((a, b) => PREFER.indexOf(a.format) - PREFER.indexOf(b.format))[0] : null;
        const tagInfo = am ? bmeta.audioTagMeta(am.tags, tracks.length) : null;
        const fromFolders = g.dir ? bmeta.folderMeta(g.dir.split('/')) : (({ title, author }) => ({ title, authors: author ? bmeta.names(author) : [] }))(fromFileName(g.rel));
        if (partner && !partner.audio) {
          // One book you can read or listen to: the ebook's details first, then the audio's.
          Object.assign(partner, details(s.edits[partner.id] || s.edits[audioId], partner, tagInfo, fromFolders));
          partner.audio = audio;
          partner.size += size;
          if (!partner._cover && (am?.cover || side?.cover)) {
            partner._cover = am?.cover ? { file: path.join(coverDir, am.cover) } : { file: path.join(root.dir, side.cover) };
            partner.cover = true;
          }
          continue;
        }
        const opf = side?.opf ? await sideOpf(path.join(root.dir, side.opf)) : null;
        const edit = s.edits[audioId];
        const info = details(edit, opf, tagInfo, fromFolders);
        const book = {
          id: audioId, root: root.tag, path: g.rel, format: 'audio', size, modified, folder: g.dir, ...info, audio,
          cover: Boolean(edit?.cover || am?.cover || side?.cover), coverV: edit?.coverAt || Math.floor(modified), pages: null,
        };
        book._cover = edit?.cover ? { file: path.join(coverDir, edit.cover) } : am?.cover ? { file: path.join(coverDir, am.cover) } : side?.cover ? { file: path.join(root.dir, side.cover) } : null;
        books.push(book);
      }
    }
    // When each book first turned up ("Recently added"): its file's date on the first scan.
    let changed = false;
    for (const b of books) {
      if (!s.added[b.id]) { s.added[b.id] = firstScan ? Math.min(Date.now(), Math.floor(b.modified)) : Date.now(); changed = true; }
      b.added = s.added[b.id];
      b.author = b.authors.join(', ');
      b.title ||= path.basename(b.path).replace(/\.[^.]+$/, '');
    }
    if (firstScan) { s.scanned = Date.now(); changed = true; }
    if (changed) save();
    books.sort((a, b) => naturalSort(a.title, b.title));
    let writable = true;
    try { await fsp.access(dir, fs.constants.W_OK); } catch { writable = false; }
    cache = { at: Date.now(), folder: all.map((r) => r.dir).join('|'), books, folders: folders.sort(naturalSort).slice(0, 500), writable };
    return withViews({ configured: true, folder: dir, books, folders: cache.folders, writable, scanning: probing.size > 0 });
  }
  // What the browser gets for each book: how it's read with the tools there are now, and no
  // server-side details (or the long description, which the book's own page asks for).
  const LIST_SKIP = new Set(['_cover', 'description']);
  function publicBook(b, t, full = false) {
    const out = {};
    for (const [k, v] of Object.entries(b)) if (!k.startsWith('_') && (full || !LIST_SKIP.has(k))) out[k] = v;
    return { ...out, ...(b.format === 'audio' ? { view: null, listen: true } : viewOf(b.format, t)) };
  }
  function withViews(lib) {
    const t = tools();
    return { ...lib, tools: { ...t, ffmpeg: Boolean(getFfmpeg()?.ffmpeg), ffprobe: Boolean(getFfmpeg()?.ffprobe) }, books: lib.books.map((b) => publicBook(b, t)) };
  }

  async function bookFile(id) {
    let lib = await library();
    let b = cache.books.find((x) => x.id === id);
    if (!b) { await library(true); b = cache.books.find((x) => x.id === id); }
    if (!b) throw new BookError(404, 'That book isn’t in the library any more');
    if (b.format === 'audio') throw new BookError(400, 'That’s an audiobook');
    void lib;
    return { book: b, abs: path.join(rootDir(b), b.path) };
  }
  // A book of any kind (ebook or audiobook), as the library has it.
  async function findBook(id) {
    await library();
    let b = cache.books.find((x) => x.id === id || x.audio?.id === id);
    if (!b) { await library(true); b = cache.books.find((x) => x.id === id || x.audio?.id === id); }
    if (!b) throw new BookError(404, 'That book isn’t in the library any more');
    return b;
  }

  async function sendRange(req, res, abs, type, downloadName = null) {
    const st = await fsp.stat(abs);
    let start = 0, end = st.size - 1, status = 200;
    const headers = { 'Content-Type': type, ...(downloadName ? { 'Content-Disposition': `attachment; filename="${downloadName.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '') || 'book'}"; filename*=UTF-8''${encodeURIComponent(downloadName)}` } : {}), 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-cache', 'Last-Modified': st.mtime.toUTCString(), 'X-Content-Type-Options': 'nosniff' };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && st.size) {
      if (range[1] === '') start = Math.max(0, st.size - Number(range[2]));
      else { start = Number(range[1]); if (range[2] !== '') end = Math.min(end, Number(range[2])); }
      if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    }
    headers['Content-Length'] = st.size ? end - start + 1 : 0;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || !st.size) return res.end();
    await pipeline(fs.createReadStream(abs, { start, end }), res).catch(() => {});
  }

  const TYPES = { epub: 'application/epub+zip', pdf: 'application/pdf', cbz: 'application/vnd.comicbook+zip', mobi: 'application/x-mobipocket-ebook', azw3: 'application/vnd.amazon.ebook', txt: 'text/plain; charset=utf-8', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', rtf: 'application/rtf' };

  // --- Kindle -------------------------------------------------------------------------------------
  // A copy of a book for a Kindle: for the Kindle app on the device itself (it opens MOBI, AZW3,
  // PDF and text; anything else becomes AZW3 through Calibre), or for Amazon's Send to Kindle
  // email (it takes EPUB, PDF, Word, RTF and text; Kindle books become EPUB and comics PDF).
  const KINDLE_APP = new Set(['mobi', 'azw3', 'pdf', 'txt']);
  const SEND_TO_KINDLE = new Set(['epub', 'pdf', 'docx', 'rtf', 'txt']);
  // Send to Kindle: the book (converted if Amazon won't take it as it is) emailed to the Kindle address.
  // to: the addresses asked for (each must be one of the person's own); none means their only one.
  function recipients(k, to = []) {
    const list = k.emails?.length ? k.emails : k.email ? [{ name: 'Kindle', email: k.email }] : [];
    if (!list.length || !k.smtp?.host) throw new BookError(400, 'Set up Send to Kindle in Settings → Books first');
    if (!to.length) {
      if (list.length > 1) throw new BookError(400, 'Choose which Kindle to send it to');
      return [list[0].email];
    }
    const out = [];
    for (const t of to) {
      const d = list.find((x) => x.email.toLowerCase() === String(t).trim().toLowerCase());
      if (!d) throw new BookError(400, `${t} isn’t one of your Send-to-Kindle addresses`);
      if (!out.includes(d.email)) out.push(d.email);
    }
    return out;
  }
  const devicesOf = (k) => (k.smtp?.host ? (k.emails?.length ? k.emails : k.email ? [{ name: 'Kindle', email: k.email }] : []) : []);
  async function emailBook(book, abs, wanted = [], k = getKindle()) {
    const to = recipients(k, wanted);
    const copy = await kindleCopy(book, abs, 'email');
    const size = (await fsp.stat(copy.file)).size;
    if (size > MAX_KINDLE_EMAIL) throw new BookError(413, `This book is too big to email (${Math.round(size / 1048576)} MB; Send to Kindle takes up to 50 MB). Download it for the Kindle app instead.`);
    if (mock) { await new Promise((r) => setTimeout(r, 400)); return { sent: true, to: to.join(', '), name: copy.name, demo: true }; }
    await sendMail(k.smtp, {
      from: k.smtp.from || k.smtp.user, to, subject: book.title || copy.name,
      text: `${book.title || copy.name}${book.author ? ` by ${book.author}` : ''}, sent from MediaDesk.`,
      attachments: [{ filename: copy.name, type: copy.type, content: await fsp.readFile(copy.file) }],
    }, { timeout: SMTP_TIMEOUT }).catch((err) => { throw new BookError(422, err.message); });
    return { sent: true, to: to.join(', '), name: copy.name };
  }
  // A book in a shared folder, described like a library book (title and DRM from inside it).
  async function sharedBook(root, rel) {
    if (!filesEnabled() || !resolveShared) throw new BookError(403, 'Files isn’t set up');
    const abs = await resolveShared(root, rel);
    const format = formatOfName(rel);
    if (!format) throw new BookError(415, 'That isn’t a book');
    const st = await fsp.stat(abs);
    const id = crypto.createHash('sha1').update(`shared:${root}:${rel}`).digest('hex').slice(0, 16);
    const meta = await metaFor(abs, id, format, st);
    const guess = fromFileName(rel);
    return { book: { id, path: rel, format, title: meta.title || guess.title, author: meta.author || guess.author, ...(meta.drm ? { drm: true } : {}) }, abs };
  }
  async function kindleCopy(book, abs, purpose) {
    if (book.drm) throw new BookError(422, 'This book has DRM (it was bought from Amazon), so it can only be read in the Kindle app it came from');
    const stem = (book.title || path.basename(book.path).replace(/\.[^.]+$/, '')).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ').trim().slice(0, 150) || 'Book';
    const ext = path.extname(book.path).slice(1).toLowerCase();
    const keep = purpose === 'email' ? SEND_TO_KINDLE : KINDLE_APP;
    if (keep.has(book.format)) return { file: abs, name: `${stem}.${ext === 'azw' || ext === 'prc' ? 'mobi' : ext}`, type: TYPES[book.format] || 'application/octet-stream', converted: false };
    const target = purpose === 'email' ? (['cbz', 'cbr', 'cb7', 'cbt'].includes(book.format) ? 'pdf' : 'epub') : 'azw3';
    // Comics in RAR, 7z or tar archives become CBZ first.
    const src = COMIC_ARCHIVES.has(book.format) ? await converted(abs, book.id, 'cbz') : abs;
    if (!calibre) await detectCalibre();
    if (!calibre) throw new BookError(503, `Calibre is needed to make a ${target.toUpperCase()} copy of this book for the Kindle. Install Calibre on the MediaDesk server (see Settings → Books).`);
    return { file: await converted(src, `${book.id}:kindle:${target}`, target), name: `${stem}.${target}`, type: TYPES[target], converted: true };
  }

  // The pictures in a comic archive, in reading order.
  async function archiveImages(abs) {
    const r = await runTool(getSevenZip(), ['l', '-slt', '-ba', '-pnone', '--', abs], { timeout: 120e3 });
    if (r.code !== 0 && !r.out.length) throw new BookError(422, 'This comic book couldn’t be opened');
    const blocks = r.out.toString('utf8').split(/\r?\n\r?\n/);
    return blocks.map((b) => ({ p: /^Path = (.+)$/m.exec(b)?.[1]?.trim(), dir: /^Folder = \+/m.test(b) || /^Attributes = D/m.test(b) })).filter((x) => x.p && !x.dir && isImageName(x.p.replace(/\\/g, '/'))).map((x) => x.p).sort(naturalSort);
  }

  // Convert a book once (comics to CBZ with 7-Zip, others to EPUB with Calibre) and keep it.
  async function converted(abs, key, as) {
    const st = await fsp.stat(abs);
    const tag = crypto.createHash('sha1').update(`${key}|${st.size}|${Math.floor(st.mtimeMs)}`).digest('hex').slice(0, 20);
    const out = path.join(convDir, `${tag}.${as}`);
    if (fs.existsSync(out)) return out;
    if (inflight.has(out)) return inflight.get(out);
    const job = (async () => {
      await fsp.mkdir(convDir, { recursive: true });
      const part = path.join(convDir, `${tag}.part.${as}`);
      if (as === 'cbz') {
        const seven = getSevenZip();
        if (!seven) throw new BookError(503, '7-Zip is needed to open this comic book. See Settings → Files for how to add it.');
        const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mediadesk-comic-'));
        try {
          const r = await runTool(seven, ['x', '-y', '-pnone', `-o${tmp}`, '--', abs], { timeout: 15 * 60e3, limit: 1024 * 1024 });
          const pics = [];
          const scan = async (rel) => {
            for (const e of await fsp.readdir(path.join(tmp, rel), { withFileTypes: true })) {
              const r2 = rel ? `${rel}/${e.name}` : e.name;
              if (e.isDirectory()) await scan(r2); else if (isImageName(r2)) pics.push(r2);
            }
          };
          await scan('');
          if (!pics.length) throw new BookError(422, r.code ? 'This comic book couldn’t be opened (it may be damaged or need a password)' : 'There are no pictures in this comic book');
          pics.sort(naturalSort);
          const width = String(pics.length).length;
          await writeStoredZip(part, pics.map((rel, i) => ({ abs: path.join(tmp, rel), name: `${String(i + 1).padStart(width, '0')}.${rel.split('.').pop().toLowerCase()}` })));
        } finally { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
      } else {
        if (!calibre) await detectCalibre();
        if (!calibre) throw new BookError(503, 'Calibre is needed to open this kind of book. Install Calibre on the MediaDesk server (or set EBOOK_CONVERT_PATH).');
        const r = await runTool(calibre, [abs, part], { timeout: 15 * 60e3, limit: 4 * 1024 * 1024 });
        if (r.code !== 0 || !fs.existsSync(part)) throw new BookError(422, `Calibre couldn’t convert this book${/drm/i.test(r.err + r.out) ? ' (it has DRM)' : ''}`);
      }
      await fsp.rename(part, out);
      return out;
    })().finally(() => inflight.delete(out));
    inflight.set(out, job);
    return job;
  }

  // An upload, written to a file as it arrives.
  async function receive(req, dest, limit = MAX_UPLOAD) {
    let size = 0;
    const counter = new Transform({ transform(chunk, enc, cb) { size += chunk.length; if (size > limit) cb(new BookError(413, 'That file is too big')); else cb(null, chunk); } });
    const part = `${dest}.${crypto.randomBytes(4).toString('hex')}.part`;
    try {
      await pipeline(req, counter, fs.createWriteStream(part, { flags: 'wx' }));
      if (!size) throw new BookError(400, 'That file is empty');
      return part;
    } catch (err) { await fsp.rm(part, { force: true }).catch(() => {}); throw err; }
  }
  const cleanName = (name) => path.basename(String(name || '')).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

  // Reading state: where each book is up to, bookmarks and when it was last read. Keys are
  // library ids, "f:<shared folder>:<path>" for books opened from Files, or "l:<name>:<size>".
  const cleanKey = (k) => String(k || '').slice(0, 600);
  function cleanState(prev, body) {
    const next = { ...(prev || {}) };
    if (body.page != null) next.page = Math.max(0, Math.floor(Number(body.page) || 0));
    if (body.pages != null) next.pages = Math.max(0, Math.floor(Number(body.pages) || 0));
    if (body.progress != null) next.progress = Math.min(1, Math.max(0, Number(body.progress) || 0));
    if (body.anchor != null) next.anchor = String(body.anchor).slice(0, 300); // EPUB: chapter + position, survives a new page size
    if (Array.isArray(body.bookmarks)) next.bookmarks = body.bookmarks.slice(0, 500).map((b) => ({ page: Math.max(0, Math.floor(Number(b.page) || 0)), ...(b.time != null ? { time: Math.max(0, Number(b.time) || 0) } : {}), anchor: b.anchor ? String(b.anchor).slice(0, 300) : undefined, label: String(b.label || '').slice(0, 200), at: Number(b.at) || Date.now() }));
    if (body.title) next.title = String(body.title).slice(0, 300);
    if (body.author != null) next.author = String(body.author).slice(0, 300);
    if (body.format) next.format = body.format === 'audio' ? 'audio' : FORMATS[body.format] || next.format;
    if (body.finished != null) { if (body.finished && !next.finished) next.finishedAt = Date.now(); next.finished = Boolean(body.finished); }
    if (body.time != null) next.time = Math.max(0, Number(body.time) || 0); // audiobooks: seconds in
    if (body.duration != null) next.duration = Math.max(0, Number(body.duration) || 0);
    next.at = Date.now();
    return next;
  }

  // --- Books app helpers -------------------------------------------------------------------------
  const cleanIds = (v) => [...new Set((Array.isArray(v) ? v : []).map(String).filter((x) => /^[0-9a-f]{16}$/.test(x)))].slice(0, 5000);
  const cleanChapters = (list) => list.slice(0, 2000).map((c, i) => ({ id: i, title: bmeta.clean(c.title, 200) || `Chapter ${i + 1}`, start: Math.max(0, Number(c.start) || 0), end: Math.max(0, Number(c.end) || 0) }))
    .sort((a, b) => a.start - b.start).map((c, i, all) => ({ ...c, id: i, end: c.end > c.start ? c.end : all[i + 1]?.start || c.start }));
  const normTitle = (t) => String(t || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
  function similar(a, b) {
    const x = normTitle(a);
    const y = normTitle(b);
    if (!x || !y) return false;
    return x === y || x.startsWith(y) || y.startsWith(x) || (Math.min(x.length, y.length) > 6 && (x.includes(y) || y.includes(x)));
  }
  async function sendImage(res, file) {
    try {
      const buf = await fsp.readFile(file);
      res.writeHead(200, { 'Content-Type': IMAGE_TYPES[file.split('.').pop().toLowerCase()] || 'application/octet-stream', 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
      return res.end(buf);
    } catch { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"No picture"}'); }
  }
  async function saveCover(id, buf) {
    const type = match.imageType(buf);
    if (!type) throw new BookError(415, 'Covers are JPEG, PNG, WebP or GIF pictures');
    const s = load();
    const e = s.edits[id] ||= {};
    if (e.cover) await fsp.rm(path.join(coverDir, path.basename(e.cover)), { force: true }).catch(() => {});
    await fsp.mkdir(coverDir, { recursive: true });
    const name = `${id}-custom-${Date.now().toString(36)}.${type}`;
    await fsp.writeFile(path.join(coverDir, name), buf);
    e.cover = name;
    e.coverAt = Date.now();
  }
  // Use a match's details (only the fields asked for), its cover and its chapters.
  async function applyMatch(b, r, { fields, cover, chapters }) {
    const s = load();
    const picked = {};
    for (const f of fields) if (r[f] != null && !(Array.isArray(r[f]) && !r[f].length) && r[f] !== '') picked[f] = r[f];
    s.edits[b.id] = { ...(s.edits[b.id] || {}), ...bmeta.cleanEdit(picked) };
    let note = null;
    if (cover && r.cover) {
      try { await saveCover(b.id, mock ? demoCover(r.title) : await match.fetchImage(r.cover)); } catch (err) { note = `The cover couldn’t be downloaded (${err.message}).`; }
    }
    if (chapters && b.audio && r.asin) {
      try {
        const list = mock ? [] : await match.audibleChapters(r.asin, getMatchOptions());
        const am = s.ameta[b.audio.id];
        if (!list.length) note = 'Audible has no chapter list for this book.';
        else {
          const theirs = list[list.length - 1].end;
          const ours = am?.duration || 0;
          s.edits[b.id].chapters = cleanChapters(list);
          if (ours && Math.abs(theirs - ours) > Math.max(30, ours * 0.02)) note = `Audible’s chapters are for a recording ${fmtLen(theirs)} long, and this one is ${fmtLen(ours)}, so they may not line up. You can change or undo them under Chapters.`;
        }
      } catch (err) { note = `The chapters couldn’t be fetched (${err.message}).`; }
    }
    await save();
    return note;
  }
  const fmtLen = (sec) => { const h = Math.floor(sec / 3600); const m = Math.round((sec % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min`; };

  // Jobs that take a while (Quick match, the audio tools): the browser asks how they're going.
  const jobs = new Map();
  function newJob(title, total) {
    const job = { id: crypto.randomBytes(6).toString('hex'), title, total, done: 0, matched: 0, missed: [], failed: [], progress: 0, finished: false, at: Date.now() };
    jobs.set(job.id, job);
    for (const [k, j] of jobs) if (j.finished && Date.now() - j.at > 3600e3) jobs.delete(k);
    return job;
  }

  // Authors: a picture and a short biography, looked up once (and again after a month if none was found).
  const authorPublic = (a) => (a ? { name: a.name, bio: a.bio || '', photo: Boolean(a.photo), photoV: a.photoAt || 0, source: a.source || '', edited: Boolean(a.edited) } : null);
  async function saveAuthorPhoto(a, buf) {
    const type = match.imageType(buf);
    if (!type) throw new BookError(415, 'Pictures are JPEG, PNG, WebP or GIF');
    if (a.photo) await fsp.rm(path.join(coverDir, path.basename(a.photo)), { force: true }).catch(() => {});
    await fsp.mkdir(coverDir, { recursive: true });
    a.photo = `author-${crypto.createHash('sha1').update(a.name.toLowerCase()).digest('hex').slice(0, 16)}-${Date.now().toString(36)}.${type}`;
    a.photoAt = Date.now();
    await fsp.writeFile(path.join(coverDir, a.photo), buf);
  }
  async function authorOf(name, refresh = false) {
    const s = load();
    const key = name.toLowerCase();
    const have = s.authors[key];
    if (have && !refresh && (have.bio || have.photo || have.edited || Date.now() - (have.at || 0) < 30 * 86400e3)) return authorPublic(have);
    if (mock) { s.authors[key] = { name, bio: `${name} is one of the authors in MediaDesk’s demo library. On a real server, the picture and biography come from Audible or Open Library.`, at: Date.now(), source: 'Demo' }; await save(); return authorPublic(s.authors[key]); }
    let info = null;
    try { info = await match.authorInfo(name, getMatchOptions()); } catch (err) { if (have) return authorPublic(have); throw err; }
    const a = { ...(have || {}), name, at: Date.now(), ...(info && !have?.edited ? { bio: info.bio, source: info.source, asin: info.asin } : {}) };
    if (info?.photo && (refresh || !a.photo)) { try { await saveAuthorPhoto(a, await match.fetchImage(info.photo)); } catch { /* keep going without */ } }
    s.authors[key] = a;
    await save();
    return authorPublic(a);
  }

  // An audiobook's tracks as ffprobe found them (read now if the background scan hasn't yet).
  async function audioMeta(b) {
    const s = load();
    let am = s.ameta[b.audio.id];
    if (am && !probing.has(b.audio.id)) return am;
    const dir = rootDir(b);
    const single = b.audio.tracks === 1 && !b.folder && abooks.isAudioName(b.audio.path);
    const trackRels = single ? [b.audio.path] : (await walk(path.join(dir, b.audio.path))).audio.map((r) => `${b.audio.path}/${r}`).sort(naturalSort);
    const tracks = [];
    for (const rel of trackRels) { try { const st = await fsp.stat(path.join(dir, rel)); tracks.push({ rel, size: st.size, mtime: st.mtimeMs }); } catch { /* gone */ } }
    await probeAudio({ id: b.audio.id, dir, tracks, stamp: audioStamp(tracks) });
    am = s.ameta[b.audio.id];
    return am;
  }
  // A copy of an audio track browsers can play, made once.
  const audioJobs = new Map();
  async function audioCopy(abs) {
    const st = await fsp.stat(abs);
    const tag = crypto.createHash('sha1').update(`${abs}|${st.size}|${Math.floor(st.mtimeMs)}`).digest('hex').slice(0, 20);
    const out = path.join(convDir, `${tag}.m4a`);
    if (fs.existsSync(out)) return out;
    if (!audioJobs.has(out)) {
      audioJobs.set(out, (async () => { await fsp.mkdir(convDir, { recursive: true }); return abooks.convertTrack(getFfmpeg()?.ffmpeg, abs, out); })().finally(() => audioJobs.delete(out)));
    }
    return audioJobs.get(out);
  }
  let statsDirty = false;
  let lastStatsSave = 0;
  setInterval(() => { if (statsDirty) { statsDirty = false; save(); } }, 120e3).unref?.();

  // Demo mode: made-up matches and covers (the demo never reaches the book sites).
  function demoMatches(provider, q) {
    const t = q.title || 'Untitled';
    const base = { title: t, authors: ['A. N. Author'], publisher: 'Demo Press', year: '2021', language: 'English', genres: ['Fiction', 'Demo'], description: `A made-up match for “${t}”, so you can try Match in demo mode. On a real server, results come from ${provider === 'audible' ? 'Audible' : provider === 'openlibrary' ? 'Open Library' : 'Google Books'}.`, cover: 'demo:' };
    return [
      { ...base, provider, id: 'demo1', subtitle: 'A Demo Edition', series: [{ name: 'Demo Stories', seq: '1' }], isbn: '9780000000002', ...(provider === 'audible' ? { asin: 'B000DEMO01', narrators: ['Sam Reader'], duration: 3600 } : {}) },
      { ...base, provider, id: 'demo2', title: `${t} (Another Edition)`, year: '1998', authors: ['Someone Else'], cover: 'demo:' },
    ];
  }
  function demoCover(title) {
    // A tiny generated PNG would need a PNG writer; an SVG cover isn't allowed, so reuse a demo book's picture.
    const any = cache.books.find((x) => x._cover?.file && /\.(png|jpe?g)$/i.test(x._cover.file) && fs.existsSync(x._cover.file));
    if (!any) throw new BookError(422, 'No demo picture to use');
    void title;
    return fs.readFileSync(any._cover.file);
  }

  async function handle(req, res, url, { sendJson, readJson, readBody, canChange = false }) {
    const p = url.pathname.replace(/^\/portal\/ebooks/, '') || '/';
    try {
      if (p === '/library' && req.method === 'GET') {
        const lib = await library(url.searchParams.get('refresh') === '1');
        const k = getKindle();
        const authorPics = Object.fromEntries(Object.entries(load().authors).filter(([, v]) => v.photo).map(([k, v]) => [k, v.photoAt || 1]));
        return sendJson(res, 200, { ...lib, mock, canChange: Boolean(canChange), collections: load().collections, authorPics, reading: readingOf(load()), mine: mineOf(load()), sendToKindle: k.email && k.smtp?.host ? k.email : null, kindleDevices: devicesOf(k) });
      }
      let m = /^\/file\/([0-9a-f]{16})$/.exec(p);
      if (m && (req.method === 'GET' || req.method === 'HEAD')) {
        const { book, abs } = await bookFile(m[1]);
        const as = url.searchParams.get('as');
        if (as === 'cbz' || as === 'epub') return await sendRange(req, res, await converted(abs, book.id, as), TYPES[as]);
        return await sendRange(req, res, abs, TYPES[book.format] || 'application/octet-stream');
      }
      // A copy for the Kindle app on this device: made (converted if it has to be), then downloaded.
      m = /^\/file\/([0-9a-f]{16})\/kindle$/.exec(p);
      if (m && (req.method === 'POST' || req.method === 'GET' || req.method === 'HEAD')) {
        const { book, abs } = await bookFile(m[1]);
        const copy = await kindleCopy(book, abs, 'app');
        if (req.method === 'POST') return sendJson(res, 200, { name: copy.name, size: (await fsp.stat(copy.file)).size, converted: copy.converted });
        return await sendRange(req, res, copy.file, copy.type, copy.name);
      }
      // Send to Kindle: the book emailed to the reader's Kindle address.
      m = /^\/file\/([0-9a-f]{16})\/send-to-kindle$/.exec(p);
      if (m && req.method === 'POST') {
        const to = url.searchParams.getAll('to');
        recipients(getKindle(), to);
        const { book, abs } = await bookFile(m[1]);
        return sendJson(res, 200, await emailBook(book, abs, to));
      }
      // The same for a book in a shared folder (Files).
      if ((p === '/shared/kindle' || p === '/shared/send-to-kindle') && (req.method === 'POST' || req.method === 'GET' || req.method === 'HEAD')) {
        const { book, abs } = await sharedBook(url.searchParams.get('root'), url.searchParams.get('path') || '');
        if (p === '/shared/kindle') {
          const copy = await kindleCopy(book, abs, 'app');
          if (req.method === 'POST') return sendJson(res, 200, { name: copy.name, size: (await fsp.stat(copy.file)).size, converted: copy.converted });
          return await sendRange(req, res, copy.file, copy.type, copy.name);
        }
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'Send with POST' });
        return sendJson(res, 200, await emailBook(book, abs, url.searchParams.getAll('to')));
      }
      // What Send to Kindle can do here (for Files).
      if (p === '/kindle/status' && req.method === 'GET') {
        if (!calibre) await detectCalibre();
        const k = getKindle();
        return sendJson(res, 200, { tools: tools(), sendToKindle: k.email && k.smtp?.host ? k.email : null, kindleDevices: devicesOf(k), mock });
      }
      // A test email (to the From address, so nothing lands in the Kindle library).
      if (p === '/kindle/test' && req.method === 'POST') {
        const k = getKindle();
        if (!k.smtp?.host) throw new BookError(400, 'Fill in the email server first');
        const to = k.smtp.from || k.smtp.user;
        if (mock) return sendJson(res, 200, { sent: true, to, demo: true });
        await sendMail(k.smtp, { from: to, to, subject: 'MediaDesk test email', text: 'MediaDesk can send email through this server, so Send to Kindle will work once this address is on your Approved Personal Document E-mail List at Amazon.' }, { timeout: SMTP_TIMEOUT })
          .catch((err) => { throw new BookError(422, err.message); });
        return sendJson(res, 200, { sent: true, to });
      }
      // A book in a shared folder (Files), converted if it needs to be.
      if (p === '/shared' && (req.method === 'GET' || req.method === 'HEAD')) {
        if (!filesEnabled() || !resolveShared) throw new BookError(403, 'Files isn’t set up');
        const rel = url.searchParams.get('path') || '';
        const abs = await resolveShared(url.searchParams.get('root'), rel);
        const as = url.searchParams.get('as');
        if (as !== 'cbz' && as !== 'epub') throw new BookError(400, 'Convert to what?');
        return await sendRange(req, res, await converted(abs, `shared:${url.searchParams.get('root')}:${rel}`, as), TYPES[as]);
      }
      // A book from this device that needs converting: sent, converted, sent back, not kept.
      if (p === '/convert' && req.method === 'POST') {
        const name = cleanName(url.searchParams.get('name'));
        const format = formatOfName(name);
        const as = url.searchParams.get('as');
        if (!format || (as !== 'cbz' && as !== 'epub')) throw new BookError(400, 'That isn’t a book MediaDesk can convert');
        const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'mediadesk-book-'));
        try {
          const file = path.join(tmpDir, `book.${name.split('.').pop().toLowerCase()}`);
          await fsp.rename(await receive(req, file), file);
          const out = await converted(file, `upload:${name}:${crypto.randomBytes(6).toString('hex')}`, as);
          await sendRange(req, res, out, TYPES[as]);
          await fsp.rm(out, { force: true });
        } finally { await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {}); }
        return;
      }
      // Add a book to the library: written into the books folder (or one of its folders).
      if (p === '/upload' && req.method === 'POST') {
        const dir = folder();
        if (!dir) throw new BookError(400, 'Choose a books folder in Settings → Books first');
        const name = cleanName(url.searchParams.get('name'));
        if (!formatOfName(name)) throw new BookError(415, 'That isn’t a book the library takes');
        const sub = String(url.searchParams.get('folder') || '').replace(/\\/g, '/').split('/').filter((x) => x && x !== '.' && x !== '..').map(cleanName).filter(Boolean).join('/');
        const target = path.join(dir, sub);
        if (!path.resolve(target).startsWith(path.resolve(dir))) throw new BookError(400, 'That folder isn’t in the books folder');
        try { await fsp.mkdir(target, { recursive: true }); await fsp.access(target, fs.constants.W_OK); } catch { throw new BookError(403, 'MediaDesk can’t write to the books folder (it may be read-only)'); }
        const size = Number(req.headers['content-length']) || 0;
        // The same book already there: nothing to do.
        let dest = path.join(target, name);
        try {
          const st = await fsp.stat(dest);
          if (st.size === size) {
            req.resume();
            const lib = await library(true);
            const book = lib.books.find((b) => b.path === path.relative(dir, dest).split(path.sep).join('/'));
            if (book && url.searchParams.get('mine') !== '0') await addMine([book.id]);
            return sendJson(res, 200, { book, existed: true });
          }
          const stem = name.replace(/\.[^.]+$/, '');
          const ext = name.slice(stem.length);
          for (let n = 2; fs.existsSync(dest); n++) dest = path.join(target, `${stem} (${n})${ext}`);
        } catch { /* a new book */ }
        const part = await receive(req, dest);
        await fsp.rename(part, dest);
        const lib = await library(true);
        const rel = path.relative(dir, dest).split(path.sep).join('/');
        const book = lib.books.find((b) => b.path === rel) || null;
        // A book you add is on your Mine list too.
        if (book && url.searchParams.get('mine') !== '0') await addMine([book.id]);
        return sendJson(res, 200, { book });
      }
      m = /^\/cover\/([0-9a-f]{16})$/.exec(p);
      if (m && req.method === 'GET') {
        await library();
        const b = cache.books.find((x) => x.id === m[1] || x.audio?.id === m[1]);
        const file = b?._cover?.file || (load().meta[m[1]]?.cover ? path.join(coverDir, path.basename(load().meta[m[1]].cover)) : null);
        if (!file) return sendJson(res, 404, { error: 'No cover' });
        return await sendImage(res, file);
      }
      // A PDF's cover, drawn by the browser.
      if (m && req.method === 'POST') {
        const { book, abs } = await bookFile(m[1]);
        if (book.format !== 'pdf') throw new BookError(400, 'Only PDF covers are sent');
        const buf = await readBody(req, MAX_COVER).catch(() => { throw new BookError(413, 'That cover is too big'); });
        const type = buf[0] === 0x89 && buf[1] === 0x50 ? 'png' : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg' : buf.slice(0, 4).toString() === 'RIFF' ? 'webp' : null;
        if (!type) throw new BookError(415, 'Covers are PNG, JPEG or WebP');
        await fsp.mkdir(coverDir, { recursive: true });
        await fsp.writeFile(path.join(coverDir, `${book.id}.${type}`), buf);
        const st = await fsp.stat(abs);
        load().meta[book.id] = { ...(load().meta[book.id] || {}), stamp: `${st.size}:${Math.floor(st.mtimeMs)}`, cover: `${book.id}.${type}` };
        await save();
        cache.at = 0;
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/state' && req.method === 'GET') return sendJson(res, 200, { books: readingOf(load()) });
      // Add a book to Mine, or take it off.
      if (p === '/mine' && req.method === 'POST') {
        const body = await readJson(req);
        const id = String(body.id || '');
        if (!/^[0-9a-f]{16}$/.test(id)) throw new BookError(400, 'Which book?');
        const list = mineOf(load());
        const at = list.indexOf(id);
        if (body.on && at < 0) list.unshift(id);
        if (!body.on && at >= 0) list.splice(at, 1);
        await save();
        return sendJson(res, 200, { mine: list });
      }
      if (p === '/state' && req.method === 'POST') {
        const body = await readJson(req);
        const key = cleanKey(body.key);
        if (!key) throw new BookError(400, 'Which book?');
        const s = load();
        const mine = readingOf(s);
        if (body.forget) delete mine[key];
        else mine[key] = cleanState(mine[key], body);
        // Keep the 1000 most recently read.
        const keys = Object.keys(mine);
        if (keys.length > 1000) keys.sort((a, b) => (mine[a].at || 0) - (mine[b].at || 0)).slice(0, keys.length - 1000).forEach((k) => delete mine[k]);
        await save();
        return sendJson(res, 200, { state: mine[key] || null });
      }
      // --- Books app: details, covers, matching, collections, audiobooks, stats ------------------
      const mustChange = () => { if (!canChange) throw new BookError(403, 'Only an admin or a parent can change book details'); };
      m = /^\/book\/([0-9a-f]{16})$/.exec(p);
      if (m && req.method === 'GET') {
        const b = await findBook(m[1]);
        const s = load();
        const am = b.audio ? s.ameta[b.audio.id] : null;
        const files = [];
        if (b.format !== 'audio') files.push({ name: path.basename(b.path), path: b.path, size: b.size - (b.audio?.size || 0), format: b.format });
        if (am) for (const t of am.tracks) files.push({ name: path.basename(t.rel), path: t.rel, size: t.size, duration: t.duration, codec: t.codec, format: 'audio' });
        else if (b.audio) files.push({ name: b.audio.path, path: b.audio.path, size: b.audio.size, format: 'audio', tracks: b.audio.tracks });
        return sendJson(res, 200, { book: publicBook(b, tools(), true), files, edited: Object.keys(s.edits[b.id] || {}).filter((k) => bmeta.FIELDS.includes(k)), collections: s.collections.filter((c) => c.books.includes(b.id)).map((c) => c.id), canChange: Boolean(canChange) });
      }
      if (m && req.method === 'POST') {
        mustChange();
        const b = await findBook(m[1]);
        const body = await readJson(req);
        const s = load();
        const prev = s.edits[b.id] || {};
        const next = body.reset ? Object.fromEntries(Object.entries(prev).filter(([k]) => !bmeta.FIELDS.includes(k))) : { ...prev, ...bmeta.cleanEdit(body) };
        if (Array.isArray(body.chapters)) next.chapters = cleanChapters(body.chapters);
        if (body.chapters === null) delete next.chapters;
        s.edits[b.id] = next;
        await save();
        await library(true);
        return sendJson(res, 200, { book: publicBook(await findBook(b.id), tools(), true) });
      }
      // Change several books at once (Select): set or add to the same fields on each.
      if (p === '/books/edit' && req.method === 'POST') {
        mustChange();
        const body = await readJson(req);
        const ids = (Array.isArray(body.ids) ? body.ids : []).filter((x) => /^[0-9a-f]{16}$/.test(x)).slice(0, 2000);
        const set = bmeta.cleanEdit(body.set || {});
        const add = bmeta.cleanEdit(body.add || {});
        const s = load();
        for (const id of ids) {
          const b = cache.books.find((x) => x.id === id);
          if (!b) continue;
          const e = { ...(s.edits[id] || {}), ...set };
          for (const k of ['authors', 'narrators', 'genres', 'tags']) if (add[k]?.length) e[k] = [...new Set([...(e[k] || b[k] || []), ...add[k]])];
          for (const k of ['genres', 'tags']) if (Array.isArray(body.remove?.[k])) e[k] = (e[k] || b[k] || []).filter((x) => !body.remove[k].includes(x));
          if (add.series?.length) e.series = add.series;
          s.edits[id] = e;
        }
        await save();
        await library(true);
        return sendJson(res, 200, { ok: true, changed: ids.length });
      }
      // A book's cover: an uploaded picture, or one from a web address.
      m = /^\/book\/([0-9a-f]{16})\/cover$/.exec(p);
      if (m && (req.method === 'POST' || req.method === 'DELETE')) {
        mustChange();
        const b = await findBook(m[1]);
        const s = load();
        const e = s.edits[b.id] ||= {};
        if (e.cover) await fsp.rm(path.join(coverDir, path.basename(e.cover)), { force: true }).catch(() => {});
        delete e.cover;
        if (req.method === 'POST') {
          let buf;
          if ((req.headers['content-type'] || '').includes('json')) buf = await match.fetchImage(String((await readJson(req)).url || ''));
          else buf = await readBody(req, 10 * 1024 * 1024).catch(() => { throw new BookError(413, 'That picture is too big (10 MB at most)'); });
          await saveCover(b.id, buf);
        } else e.coverAt = Date.now();
        await save();
        await library(true);
        return sendJson(res, 200, { book: publicBook(await findBook(b.id), tools(), true) });
      }
      // Look a book up on Google Books, Open Library or Audible.
      if (p === '/match' && req.method === 'GET') {
        const q = Object.fromEntries(['title', 'author', 'isbn', 'asin'].map((k) => [k, url.searchParams.get(k) || '']));
        if (mock && !url.searchParams.get('live')) return sendJson(res, 200, { results: demoMatches(url.searchParams.get('provider'), q) });
        return sendJson(res, 200, { results: await match.search(url.searchParams.get('provider'), q, getMatchOptions()) });
      }
      // Use a match: the chosen details, the cover, and (from Audible) the chapters.
      m = /^\/book\/([0-9a-f]{16})\/match$/.exec(p);
      if (m && req.method === 'POST') {
        mustChange();
        const b = await findBook(m[1]);
        const body = await readJson(req);
        const r = body.result || {};
        const fields = Array.isArray(body.fields) ? body.fields.filter((f) => bmeta.FIELDS.includes(f)) : bmeta.FIELDS;
        const note = await applyMatch(b, r, { fields, cover: body.cover !== false && r.cover, chapters: Boolean(body.chapters) });
        await library(true);
        return sendJson(res, 200, { book: publicBook(await findBook(b.id), tools(), true), note });
      }
      // Quick match: many books at once, each with its best result (only empty details filled in,
      // unless asked to replace them).
      if (p === '/quick-match' && req.method === 'POST') {
        mustChange();
        const body = await readJson(req);
        const ids = (Array.isArray(body.ids) ? body.ids : []).filter((x) => /^[0-9a-f]{16}$/.test(x)).slice(0, 1000);
        const job = newJob('Quick match', ids.length);
        (async () => {
          for (const id of ids) {
            if (job.cancel) break;
            try {
              const b = await findBook(id);
              job.current = b.title;
              const provider = body.provider || (b.format === 'audio' ? 'audible' : 'google');
              const results = mock ? demoMatches(provider, { title: b.title }) : await match.search(provider, b.asin && provider === 'audible' ? { asin: b.asin } : b.isbn && provider !== 'audible' ? { isbn: b.isbn } : { title: b.title, author: b.authors[0] || '' }, getMatchOptions());
              const best = results.find((x) => similar(x.title, b.title)) || null;
              if (!best) { job.missed.push(b.title); continue; }
              const fields = body.overwrite ? bmeta.FIELDS.filter((f) => f !== 'title' || body.titles) : bmeta.FIELDS.filter((f) => { const v = b[f]; return v == null || v === '' || (Array.isArray(v) && !v.length) || (f === 'authors' && !b.authors.length); });
              await applyMatch(b, best, { fields, cover: (body.overwrite || !b.cover) && best.cover, chapters: false });
              job.matched++;
            } catch (err) { job.failed.push(`${id}: ${err.message}`); if (err.status === 429) break; }
            finally { job.done++; }
            if (!mock) await new Promise((r) => setTimeout(r, 800)); // gentle on the book sites
          }
          await library(true);
          job.finished = true;
        })().catch((err) => { job.error = err.message; job.finished = true; });
        return sendJson(res, 200, { job: job.id });
      }
      m = /^\/jobs\/([0-9a-f]+)$/.exec(p);
      if (m && req.method === 'GET') {
        const job = jobs.get(m[1]);
        if (!job) throw new BookError(404, 'That job has finished and been forgotten');
        return sendJson(res, 200, { job });
      }
      if (m && req.method === 'DELETE') { const job = jobs.get(m[1]); if (job) job.cancel = true; return sendJson(res, 200, { ok: true }); }
      // An author's picture and biography (looked up once, then kept).
      if (p === '/author' && req.method === 'GET') {
        const name = String(url.searchParams.get('name') || '').trim().slice(0, 200);
        if (!name) throw new BookError(400, 'Which author?');
        return sendJson(res, 200, { author: await authorOf(name, url.searchParams.get('refresh') === '1') });
      }
      if (p === '/author' && req.method === 'POST') {
        mustChange();
        const body = await readJson(req);
        const name = String(body.name || '').trim().slice(0, 200);
        const s = load();
        const key = name.toLowerCase();
        s.authors[key] = { ...(s.authors[key] || { name }), name, bio: bmeta.plainText(body.bio || ''), edited: true, at: Date.now() };
        await save();
        return sendJson(res, 200, { author: authorPublic(s.authors[key]) });
      }
      if (p === '/author/photo' && req.method === 'GET') {
        const a = load().authors[String(url.searchParams.get('name') || '').toLowerCase()];
        if (!a?.photo) return sendJson(res, 404, { error: 'No picture' });
        return await sendImage(res, path.join(coverDir, path.basename(a.photo)));
      }
      if (p === '/author/photo' && req.method === 'POST') {
        mustChange();
        const name = String(url.searchParams.get('name') || '').trim().slice(0, 200);
        const buf = await readBody(req, 10 * 1024 * 1024).catch(() => { throw new BookError(413, 'That picture is too big'); });
        const s = load();
        const key = name.toLowerCase();
        s.authors[key] = { ...(s.authors[key] || { name }), name, at: Date.now() };
        await saveAuthorPhoto(s.authors[key], buf);
        await save();
        return sendJson(res, 200, { author: authorPublic(s.authors[key]) });
      }
      // Collections: lists of books anyone can make and everyone sees.
      if (p === '/collections' && req.method === 'GET') return sendJson(res, 200, { collections: load().collections });
      if (p === '/collections' && req.method === 'POST') {
        const body = await readJson(req);
        const name = bmeta.clean(body.name, 120);
        if (!name) throw new BookError(400, 'Give the collection a name');
        const c = { id: crypto.randomBytes(6).toString('hex'), name, description: bmeta.plainText(body.description || '').slice(0, 2000), books: cleanIds(body.books), owner: readerKey() || 'owner', ownerName: readerName(), at: Date.now() };
        load().collections.push(c);
        await save();
        return sendJson(res, 200, { collection: c, collections: load().collections });
      }
      m = /^\/collections\/([0-9a-f]{12})$/.exec(p);
      if (m && (req.method === 'POST' || req.method === 'DELETE')) {
        const s = load();
        const c = s.collections.find((x) => x.id === m[1]);
        if (!c) throw new BookError(404, 'That collection has been deleted');
        const own = canChange || c.owner === (readerKey() || 'owner');
        if (req.method === 'DELETE') {
          if (!own) throw new BookError(403, 'Only the person who made this collection (or an admin or parent) can delete it');
          s.collections = s.collections.filter((x) => x !== c);
        } else {
          const body = await readJson(req);
          if ((body.name != null || body.description != null) && !own) throw new BookError(403, 'Only the person who made this collection (or an admin or parent) can rename it');
          if (body.name != null) c.name = bmeta.clean(body.name, 120) || c.name;
          if (body.description != null) c.description = bmeta.plainText(body.description).slice(0, 2000);
          if (Array.isArray(body.books)) c.books = cleanIds(body.books);
          for (const id of cleanIds(body.add)) if (!c.books.includes(id)) c.books.push(id);
          if (Array.isArray(body.remove)) c.books = c.books.filter((id) => !body.remove.includes(id));
          c.at = Date.now();
        }
        await save();
        return sendJson(res, 200, { collections: s.collections });
      }
      // Finished, or not: for reading and listening both.
      if (p === '/finished' && req.method === 'POST') {
        const body = await readJson(req);
        const s = load();
        const mine = readingOf(s);
        for (const id of cleanIds(body.ids)) {
          const b = await findBook(id).catch(() => null);
          if (!b) continue;
          const keys = [...(b.format !== 'audio' ? [b.id] : []), ...(b.audio ? [`a:${b.audio.id}`] : [])];
          for (const k of keys) {
            const prev = mine[k] || { title: b.title, author: b.author, format: b.format };
            mine[k] = { ...prev, finished: Boolean(body.on), ...(body.on ? { finishedAt: Date.now(), progress: 1 } : { finishedAt: undefined, ...(body.reset ? { progress: 0, page: 0, time: 0, anchor: undefined } : {}) }), at: Date.now() };
          }
        }
        await save();
        return sendJson(res, 200, { reading: mine });
      }
      // An audiobook's tracks and chapters, ready to play.
      m = /^\/audio\/([0-9a-f]{16})$/.exec(p);
      if (m && req.method === 'GET') {
        const b = await findBook(m[1]);
        if (!b.audio) throw new BookError(404, 'This book has no audio');
        const am = await audioMeta(b);
        let start = 0;
        const tracks = am.tracks.map((t, n) => {
          const ext = t.rel.split('.').pop().toLowerCase();
          const pl = abooks.playable(ext);
          const out = { n, name: t.title || path.basename(t.rel).replace(/\.[^.]+$/, ''), file: path.basename(t.rel), duration: t.duration || 0, start, size: t.size, codec: t.codec, ext, direct: pl.direct, maybe: Boolean(pl.maybe), mime: pl.mime };
          start += t.duration || 0;
          return out;
        });
        const edited = load().edits[b.id]?.chapters;
        return sendJson(res, 200, { id: b.audio.id, book: b.id, duration: am.duration, tracks, chapters: edited?.length ? edited : am.chapters, chaptersEdited: Boolean(edited?.length), noProbe: Boolean(am.noProbe), canConvert: Boolean(getFfmpeg()?.ffmpeg) });
      }
      m = /^\/audio\/([0-9a-f]{16})\/(\d+)$/.exec(p);
      if (m && (req.method === 'GET' || req.method === 'HEAD')) {
        const b = await findBook(m[1]);
        if (!b.audio) throw new BookError(404, 'This book has no audio');
        const am = await audioMeta(b);
        const t = am.tracks[Number(m[2])];
        if (!t) throw new BookError(404, 'That track isn’t there');
        const abs = path.join(rootDir(b), t.rel);
        if (url.searchParams.get('as') === 'm4a') return await sendRange(req, res, await audioCopy(abs), 'audio/mp4');
        const ext = t.rel.split('.').pop().toLowerCase();
        return await sendRange(req, res, abs, abooks.MIME[ext] || 'application/octet-stream');
      }
      // Lengths measured by the browser, for servers without ffprobe.
      m = /^\/audio\/([0-9a-f]{16})\/durations$/.exec(p);
      if (m && req.method === 'POST') {
        const b = await findBook(m[1]);
        const am = b.audio && load().ameta[b.audio.id];
        const body = await readJson(req);
        if (am?.noProbe && Array.isArray(body.durations)) {
          body.durations.forEach((d, i) => { if (am.tracks[i] && Number(d) > 0 && !am.tracks[i].duration) am.tracks[i].duration = Number(d); });
          am.duration = am.tracks.reduce((n, t) => n + (t.duration || 0), 0);
          am.chapters = abooks.chaptersOf(am.tracks.map((t) => ({ ...t, tags: { title: t.title } })));
          await save();
          cache.at = 0;
        }
        return sendJson(res, 200, { ok: true });
      }
      // Time spent listening and reading.
      if (p === '/session' && req.method === 'POST') {
        const body = await readJson(req);
        const seconds = Math.min(600, Math.max(0, Number(body.seconds) || 0));
        if (!seconds || !/^[0-9a-f]{16}$/.test(String(body.id || ''))) return sendJson(res, 200, { ok: true });
        const kind = body.kind === 'listen' ? 'listen' : 'read';
        const s = load();
        const key = readerKey() || 'owner';
        const list = s.sessions[key] ||= [];
        const now = Date.now();
        const last = list[list.length - 1];
        if (last && last.id === body.id && last.kind === kind && now - last.end < 15 * 60e3 && new Date(last.start).toDateString() === new Date(now).toDateString()) { last.seconds += seconds; last.end = now; }
        else {
          const b = cache.books.find((x) => x.id === body.id || x.audio?.id === body.id);
          list.push({ id: b?.id || body.id, kind, title: (b?.title || String(body.title || '')).slice(0, 200), author: (b?.author || '').slice(0, 200), start: now - seconds * 1000, end: now, seconds });
          if (list.length > 5000) list.splice(0, list.length - 5000);
        }
        statsDirty = true;
        if (now - lastStatsSave > 60e3) { lastStatsSave = now; await save(); }
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/stats' && req.method === 'GET') {
        const s = load();
        const tz = Math.max(-900, Math.min(900, Number(url.searchParams.get('tz')) || 0)); // minutes, as getTimezoneOffset()
        const dayOf = (t) => new Date(t - tz * 60e3).toISOString().slice(0, 10);
        const sessions = s.sessions[readerKey() || 'owner'] || [];
        const days = {};
        const byBook = {};
        for (const x of sessions) {
          const d = (days[dayOf(x.start)] ||= { listen: 0, read: 0 });
          d[x.kind] += x.seconds;
          const bb = (byBook[x.id] ||= { id: x.id, title: x.title, author: x.author, listen: 0, read: 0 });
          bb[x.kind] += x.seconds;
        }
        const reading = readingOf(s);
        const finished = Object.entries(reading).filter(([, v]) => v.finished).map(([k, v]) => ({ key: k, id: k.replace(/^a:/, ''), kind: k.startsWith('a:') ? 'listen' : 'read', title: v.title || '', author: v.author || '', at: v.finishedAt || v.at || 0 }));
        for (const f of finished) { const b = cache.books.find((x) => x.id === f.id || x.audio?.id === f.id); if (b) { f.id = b.id; f.title = b.title; f.author = b.author; } }
        return sendJson(res, 200, { days, books: Object.values(byBook).sort((a, b) => b.listen + b.read - a.listen - a.read).slice(0, 20), finished: finished.sort((a, b) => b.at - a.at), recent: sessions.slice(-60).reverse() });
      }
      // Tools for audiobooks: one M4B from a folder of tracks, or details written into the files.
      m = /^\/book\/([0-9a-f]{16})\/tools\/(m4b|tags)$/.exec(p);
      if (m && req.method === 'POST') {
        mustChange();
        const b = await findBook(m[1]);
        if (!b.audio) throw new BookError(400, 'This book has no audio');
        const { ffmpeg } = getFfmpeg() || {};
        if (!ffmpeg) throw new BookError(503, 'ffmpeg is needed for this. Install it on the MediaDesk server (see Settings → Books).');
        const body = await readJson(req).catch(() => ({}));
        const am = await audioMeta(b);
        const dir = rootDir(b);
        const tracks = am.tracks.map((t) => ({ ...t, abs: path.join(dir, t.rel) }));
        const meta = await findBook(b.id);
        const chapters = load().edits[b.id]?.chapters?.length ? load().edits[b.id].chapters : am.chapters;
        const cover = b._cover?.file && fs.existsSync(b._cover.file) && /\.(jpe?g|png)$/i.test(b._cover.file) ? b._cover.file : null;
        if (m[2] === 'm4b' && tracks.length < 2 && /\.m4b$/i.test(tracks[0]?.rel || '')) throw new BookError(400, 'This audiobook is already one M4B');
        const job = newJob(m[2] === 'm4b' ? 'Making an M4B' : 'Writing details into the files', 1);
        (async () => {
          try {
            if (m[2] === 'm4b') {
              const bookDir = path.join(dir, b.folder || '');
              const out = await abooks.makeM4b(ffmpeg, { dir: bookDir, tracks, meta, chapters, cover, bitrate: /^\d{2,3}k$/.test(body.bitrate || '') ? body.bitrate : '96k', onProgress: (x) => { job.progress = x; } });
              job.result = path.basename(out);
              // The old tracks move aside, so the book is the new M4B (and nothing is deleted).
              if (body.moveTracks !== false && tracks.length > 1) {
                const aside = path.join(bookDir, 'Tracks (before M4B)');
                await fsp.mkdir(aside, { recursive: true });
                for (const t of tracks) await fsp.rename(t.abs, path.join(aside, path.basename(t.abs))).catch(() => {});
                await fsp.writeFile(path.join(aside, '.mediadesk-ignore'), 'MediaDesk moved these tracks here after joining them into one M4B. Delete this folder once the M4B plays well.\n').catch(() => {});
              }
            } else {
              job.result = `${await abooks.writeTags(ffmpeg, { tracks, meta, chapters, cover })} file(s) updated`;
            }
            job.done = 1;
          } catch (err) { job.error = err.message; }
          await library(true).catch(() => {});
          job.finished = true;
        })();
        return sendJson(res, 200, { job: job.id });
      }
      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err.code === 'ENOENT') return sendJson(res, 404, { error: 'That book can’t be found' });
      if (!(err instanceof BookError) && !err.status) console.error('eBook Reader:', err);
      if (res.headersSent) return res.end();
      return sendJson(res, err.status || 500, { error: err.status ? err.message : 'Books had a problem' });
    }
  }

  // Books moved into the library from somewhere else (rel paths), onto the current person's Mine.
  async function adopt(rels) {
    const lib = await library(true);
    return addMine(rels.map((r) => lib.books.find((b) => b.path === r)?.id).filter(Boolean));
  }

  // For Book Manager: a library book's file, Calibre's ebook-convert, and Send to Kindle for any file.
  // kindle: the person's Send-to-Kindle settings, when sending for them outside a request (a finished job).
  async function emailFile(abs, { name, title = '', author = '' } = {}, to = [], kindle = getKindle()) {
    const st = await fsp.stat(abs);
    const id = crypto.createHash('sha1').update(`file:${abs}:${st.size}:${Math.floor(st.mtimeMs)}`).digest('hex').slice(0, 16);
    const format = formatOfName(name || abs);
    if (!format) throw new BookError(415, 'Send to Kindle takes EPUB, PDF, Word, RTF and text (and books MediaDesk can convert to them)');
    return emailBook({ id, path: name || path.basename(abs), format, title, author }, abs, to, kindle);
  }
  const calibrePath = async () => calibre || detectCalibre();

  return { handle, invalidate: () => { cache.at = 0; }, library, detectCalibre, adopt, bookFile, emailFile, calibrePath, folder, kindleDevices: () => devicesOf(getKindle()), kindleSettings: () => getKindle(), BookError };
}

module.exports = { createEbooks, zipEntries, zipRead, epubMeta, cbzMeta, mobiMeta, fb2Meta, writeStoredZip, FORMATS, naturalSort, isImageName, IMAGE_TYPES };
