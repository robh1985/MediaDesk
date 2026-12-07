// Book Manager: converts and edits eBooks, comics and manga on the MediaDesk server, and serves
// /portal/bookmanager/… for the app (public/js/apps/bookmanager/).
//
// Comics and manga go through Kindle Comic Converter (KCC, https://github.com/ciromattia/kcc, ISC licence),
// run as a command-line tool (kcc-c2e) the way the eBook Reader runs Calibre. Its device profiles and
// options are the ones kcc-cloud (https://github.com/NilsLeo/kcc-cloud, ISC licence) puts in a web page;
// no code is copied from either. Other eBooks go through Calibre's ebook-convert, found by the eBook
// Reader (ebooks.js). MOBI and AZW3 comics come from KindleGen when it's installed (KCC uses it), and
// otherwise from Calibre, made from KCC's EPUB. KFX needs Calibre's KFX Output plugin (and Kindle Previewer).
//
// Every conversion or edit is a job in a queue that runs in the background (one at a time unless set
// otherwise), with its progress, a log and its output files kept for a few days. Outputs can be
// downloaded, sent to a Kindle, saved into the Books library or saved into a shared folder (Files).
//
// Editing: a book's details and cover written into the file (Calibre's ebook-meta, or ComicInfo.xml in a
// CBZ), and a page editor for comics: the pages are unpacked into a work folder, the browser reorders,
// deletes, rotates and splits them (rotated and split pages are drawn in the browser and sent back), and
// the result is packed into one CBZ or several.
'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { zipEntries, zipRead, writeStoredZip, naturalSort, isImageName, IMAGE_TYPES } = require('./ebooks');

class BMError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// KCC's device profiles (kindlecomicconverter/image.py): id, name, width, height, group.
const PROFILES = [
  ['K1', 'Kindle 1', 600, 670, 'Kindle'], ['K2', 'Kindle 2', 600, 670, 'Kindle'], ['KDX', 'Kindle DX/DXG', 824, 1000, 'Kindle'],
  ['K34', 'Kindle Keyboard/Touch', 600, 800, 'Kindle'], ['K57', 'Kindle 5/7', 600, 800, 'Kindle'], ['KPW', 'Kindle Paperwhite 1/2', 758, 1024, 'Kindle'],
  ['KV', 'Kindle Voyage', 1072, 1448, 'Kindle'], ['KPW34', 'Kindle Paperwhite 3/4/Oasis', 1072, 1448, 'Kindle'], ['K810', 'Kindle 8/10', 600, 800, 'Kindle'],
  ['KO', 'Kindle Oasis 2/3', 1264, 1680, 'Kindle'], ['K11', 'Kindle 11/2026', 1072, 1448, 'Kindle'], ['KPW5', 'Kindle Paperwhite 5/Signature Edition', 1236, 1648, 'Kindle'],
  ['KPW6', 'Kindle Paperwhite 6/2026', 1272, 1696, 'Kindle'], ['K1920', 'Kindle 1440×1920', 1440, 1920, 'Kindle'], ['KS1860', 'Kindle 1860', 1860, 1920, 'Kindle'],
  ['KS1920', 'Kindle 1920', 1920, 1920, 'Kindle'], ['KS1240', 'Kindle 1240', 1240, 1860, 'Kindle'], ['KS1324', 'Kindle 1324', 1324, 1986, 'Kindle'],
  ['KS', 'Kindle Scribe 1/2', 1860, 2480, 'Kindle'], ['KCS', 'Kindle Colorsoft', 1272, 1696, 'Kindle'], ['KS3', 'Kindle Scribe 3', 1986, 2648, 'Kindle'],
  ['KSCS', 'Kindle Scribe Colorsoft', 1986, 2648, 'Kindle'],
  ['KoMT', 'Kobo Mini/Touch', 600, 800, 'Kobo'], ['KoG', 'Kobo Glo', 768, 1024, 'Kobo'], ['KoGHD', 'Kobo Glo HD', 1072, 1448, 'Kobo'],
  ['KoA', 'Kobo Aura', 758, 1024, 'Kobo'], ['KoAHD', 'Kobo Aura HD', 1080, 1440, 'Kobo'], ['KoAH2O', 'Kobo Aura H2O', 1080, 1430, 'Kobo'],
  ['KoAO', 'Kobo Aura ONE', 1404, 1872, 'Kobo'], ['KoN', 'Kobo Nia', 758, 1024, 'Kobo'], ['KoC', 'Kobo Clara HD/2E/BW', 1072, 1448, 'Kobo'],
  ['KoCC', 'Kobo Clara Colour', 1072, 1448, 'Kobo'], ['KoL', 'Kobo Libra H2O/Libra 2', 1264, 1680, 'Kobo'], ['KoLC', 'Kobo Libra Colour', 1264, 1680, 'Kobo'],
  ['KoF', 'Kobo Forma', 1440, 1920, 'Kobo'], ['KoS', 'Kobo Sage', 1440, 1920, 'Kobo'], ['KoE', 'Kobo Elipsa', 1404, 1872, 'Kobo'],
  ['Rmk1', 'reMarkable 1', 1404, 1872, 'reMarkable'], ['Rmk2', 'reMarkable 2', 1404, 1872, 'reMarkable'], ['RmkPP', 'reMarkable Paper Pro', 1620, 2160, 'reMarkable'],
  ['RmkPPMove', 'reMarkable Paper Pro Move', 954, 1696, 'reMarkable'],
  ['OTHER', 'Other (choose the screen size)', 0, 0, 'Other'],
];
const PROFILE_IDS = new Set(PROFILES.map((p) => p[0]));
const KINDLE = new Set(PROFILES.filter((p) => p[4] === 'Kindle').map((p) => p[0]));
const KOBO = new Set(PROFILES.filter((p) => p[4] === 'Kobo').map((p) => p[0]));

// What each engine takes in (by extension) and makes.
const COMIC_IN = new Set(['cbz', 'cbr', 'cb7', 'cbt', 'zip', 'rar', '7z', 'pdf', 'epub']);
const BOOK_IN = new Set(['epub', 'mobi', 'azw', 'azw3', 'prc', 'fb2', 'txt', 'rtf', 'docx', 'odt', 'lit', 'pdf', 'html', 'htm', 'kepub', 'pdb', 'lrf', 'snb', 'tcr', 'pml', 'rb', 'cbz', 'cbr', 'cb7', 'cbc', 'chm', 'djvu', 'md', 'textile']);
const COMIC_OUT = ['epub', 'epub-split', 'kepub', 'cbz', 'pdf', 'mobi', 'azw3', 'kfx'];
const BOOK_OUT = ['epub', 'azw3', 'mobi', 'pdf', 'docx', 'fb2', 'rtf', 'txt', 'kfx'];
const META_FORMATS = new Set(['epub', 'azw3', 'mobi', 'azw', 'prc', 'pdf', 'docx', 'fb2', 'rtf', 'odt']);
const PAGE_ARCHIVES = new Set(['cbz', 'zip', 'cbr', 'rar', 'cb7', '7z', 'cbt', 'tar']);
const CALIBRE_PROFILES = ['default', 'kindle', 'kindle_pw', 'kindle_pw3', 'kindle_oasis', 'kindle_voyage', 'kindle_scribe', 'kindle_fire', 'kobo', 'tablet', 'generic_eink', 'generic_eink_hd', 'generic_eink_large', 'ipad3', 'nook', 'sony'];
const PAPER = ['a4', 'a5', 'a6', 'letter', 'legal', 'b5'];
const MAX_UPLOAD = 4 * 1024 * 1024 * 1024;
const MAX_PAGE = 80 * 1024 * 1024;
const MAX_KINDLE_EMAIL = 49 * 1024 * 1024;
const TYPES = { epub: 'application/epub+zip', pdf: 'application/pdf', cbz: 'application/vnd.comicbook+zip', mobi: 'application/x-mobipocket-ebook', azw3: 'application/vnd.amazon.ebook', kfx: 'application/octet-stream', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fb2: 'application/x-fictionbook+xml', rtf: 'application/rtf', txt: 'text/plain; charset=utf-8' };

const extOf = (name) => {
  const n = String(name).toLowerCase();
  if (n.endsWith('.kepub.epub')) return 'epub';
  return n.includes('.') ? n.split('.').pop() : '';
};
const cleanName = (name, max = 200) => path.basename(String(name || '')).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const stemOf = (name) => cleanName(name).replace(/\.kepub\.epub$/i, '').replace(/\.[^.]+$/, '') || 'Book';
const str = (v, max = 300) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const num = (v, lo, hi, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };
const int = (v, lo, hi, dflt) => Math.round(num(v, lo, hi, dflt));
const pick = (v, list, dflt) => (list.includes(v) ? v : dflt);
const xmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const newId = () => crypto.randomBytes(8).toString('hex');

// KCC's options, cleaned: everything the app can set, with KCC's defaults.
function cleanKcc(o = {}) {
  const profile = PROFILE_IDS.has(o.profile) ? o.profile : 'KPW5';
  let format = pick(o.format, COMIC_OUT, KINDLE.has(profile) ? 'epub' : 'epub');
  if (format === 'kepub' && !KOBO.has(profile)) format = 'epub';
  if (['epub-split', 'mobi', 'azw3', 'kfx'].includes(format) && !KINDLE.has(profile)) format = 'epub';
  // KCC's "Other" profile has no screen size of its own: without one, KCC stops with "division by zero".
  let customWidth = int(o.customWidth, 0, 6000, 0);
  let customHeight = int(o.customHeight, 0, 8000, 0);
  if (profile === 'OTHER') {
    if (!customWidth && !customHeight) { customWidth = 1536; customHeight = 2048; }
    else if (!customWidth) customWidth = Math.round(customHeight * 0.75);
    else if (!customHeight) customHeight = Math.round(customWidth / 0.75);
  }
  return {
    profile, format, customWidth, customHeight,
    manga: Boolean(o.manga), webtoon: Boolean(o.webtoon), hq: Boolean(o.hq), twoPanel: Boolean(o.twoPanel),
    // Spreads: 0 split, 1 rotate, 2 both; and how.
    splitter: int(o.splitter, 0, 2, 0), noRotate: Boolean(o.noRotate), rotateRight: Boolean(o.rotateRight), rotateFirst: Boolean(o.rotateFirst),
    spreadShift: Boolean(o.spreadShift), onePageLandscape: Boolean(o.onePageLandscape),
    // Cropping: 0 none, 1 margins, 2 margins and page numbers.
    cropping: int(o.cropping, 0, 2, 2), croppingPower: num(o.croppingPower, 0, 3, 1), preserveMargin: int(o.preserveMargin, 0, 50, 0),
    croppingMinimum: num(o.croppingMinimum, 0, 1, 0), interPanelCrop: int(o.interPanelCrop, 0, 2, 0),
    smartCoverCrop: Boolean(o.smartCoverCrop), coverFill: Boolean(o.coverFill),
    borders: pick(o.borders, ['auto', 'black', 'white'], 'auto'),
    upscale: Boolean(o.upscale), stretch: Boolean(o.stretch), noProcessing: Boolean(o.noProcessing),
    gamma: num(o.gamma, 0, 3, 0), autoLevel: Boolean(o.autoLevel), noAutoContrast: Boolean(o.noAutoContrast), colorAutoContrast: Boolean(o.colorAutoContrast),
    forceColor: Boolean(o.forceColor), eraseRainbow: Boolean(o.eraseRainbow),
    image: pick(o.image, ['jpeg', 'png', 'webp', 'mozjpeg'], 'jpeg'), jpegQuality: int(o.jpegQuality, 0, 95, 0), forcePngRgb: Boolean(o.forcePngRgb),
    maximizeStrips: Boolean(o.maximizeStrips), pdfWidth: Boolean(o.pdfWidth),
    targetSize: int(o.targetSize, 0, 4000, 0), batchSplit: int(o.batchSplit, 0, 2, 0),
    title: str(o.title, 200), author: str(o.author, 200), language: /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(o.language || '') ? o.language : '',
    keepComicInfo: Boolean(o.keepComicInfo), metadataTitle: int(o.metadataTitle, 0, 2, 0),
  };
}
// The KCC command line for those options.
function kccArgs(o, outDir, { kindlegen }) {
  const a = ['-p', o.profile];
  const fmt = { epub: 'EPUB', 'epub-split': 'EPUB-200MB', kepub: 'EPUB', cbz: 'CBZ', pdf: 'PDF', kfx: 'KFX', mobi: kindlegen ? 'MOBI' : 'EPUB', azw3: kindlegen ? 'MOBI' : 'EPUB' }[o.format];
  a.push('-f', fmt, '-o', outDir);
  if (o.format !== 'kepub') a.push('--nokepub');
  if (o.customWidth) a.push('--customwidth', String(o.customWidth));
  if (o.customHeight) a.push('--customheight', String(o.customHeight));
  if (o.manga) a.push('-m');
  if (o.webtoon) a.push('-w');
  if (o.hq) a.push('-q');
  if (o.twoPanel) a.push('-2');
  if (o.splitter) a.push('-r', String(o.splitter));
  if (o.noRotate) a.push('--norotate');
  if (o.rotateRight) a.push('--rotateright');
  if (o.rotateFirst) a.push('--rotatefirst');
  if (o.spreadShift) a.push('--spreadshift');
  if (o.onePageLandscape) a.push('--onepagelandscape');
  a.push('-c', String(o.cropping));
  if (o.croppingPower !== 1) a.push('--cp', String(o.croppingPower));
  if (o.preserveMargin) a.push('--preservemargin', String(o.preserveMargin));
  if (o.croppingMinimum) a.push('--cm', String(o.croppingMinimum));
  if (o.interPanelCrop) a.push('--ipc', String(o.interPanelCrop));
  if (o.smartCoverCrop) a.push('--smartcovercrop');
  if (o.coverFill) a.push('--coverfill');
  if (o.borders === 'black') a.push('--blackborders');
  if (o.borders === 'white') a.push('--whiteborders');
  if (o.upscale) a.push('-u');
  if (o.stretch) a.push('-s');
  if (o.noProcessing) a.push('-n');
  if (o.gamma) a.push('-g', String(o.gamma));
  if (o.autoLevel) a.push('--autolevel');
  if (o.noAutoContrast) a.push('--noautocontrast');
  if (o.colorAutoContrast) a.push('--colorautocontrast');
  if (o.forceColor) a.push('--forcecolor');
  if (o.eraseRainbow) a.push('--eraserainbow');
  if (o.image === 'png') a.push('--forcepng');
  if (o.image === 'webp') a.push('--webp');
  if (o.image === 'mozjpeg') a.push('--mozjpeg');
  if (o.forcePngRgb) a.push('--force-png-rgb');
  if (o.jpegQuality) a.push('--jpeg-quality', String(o.jpegQuality));
  if (o.maximizeStrips) a.push('--maximizestrips');
  if (o.pdfWidth) a.push('--pdfwidth');
  if (o.targetSize) a.push('--ts', String(o.targetSize));
  if (o.batchSplit) a.push('-b', String(o.batchSplit));
  if (o.title) a.push('-t', o.title);
  if (o.author) a.push('-a', o.author);
  if (o.language) a.push('--language', o.language);
  if (o.keepComicInfo) a.push('--keepcomicinfo', '1');
  if (o.metadataTitle) a.push('--metadatatitle', String(o.metadataTitle));
  return a;
}

// Calibre's options for other eBooks.
function cleanCalibre(o = {}) {
  return {
    format: pick(o.format, BOOK_OUT, 'epub'),
    profile: pick(o.profile, CALIBRE_PROFILES, 'default'),
    fontSize: num(o.fontSize, 0, 40, 0), lineHeight: num(o.lineHeight, 0, 40, 0),
    margin: o.margin === '' || o.margin == null ? null : num(o.margin, 0, 200, null),
    smarten: Boolean(o.smarten), unsmarten: Boolean(o.unsmarten), removeSpacing: Boolean(o.removeSpacing), heuristics: Boolean(o.heuristics),
    embedFonts: Boolean(o.embedFonts), noInlineToc: Boolean(o.noInlineToc), removeFirstImage: Boolean(o.removeFirstImage),
    paper: pick(o.paper, ['', ...PAPER], ''), pdfPageNumbers: Boolean(o.pdfPageNumbers),
    title: str(o.title, 300), authors: str(o.authors, 300), series: str(o.series, 200), seriesIndex: str(o.seriesIndex, 10).replace(/[^0-9.]/g, ''),
    language: str(o.language, 20), publisher: str(o.publisher, 200), tags: str(o.tags, 500),
  };
}
function calibreArgs(o) {
  const a = [];
  if (o.profile !== 'default') a.push('--output-profile', o.profile);
  if (o.fontSize) a.push('--base-font-size', String(o.fontSize));
  if (o.lineHeight) a.push('--minimum-line-height', String(o.lineHeight * 10));
  if (o.margin != null) for (const side of ['top', 'bottom', 'left', 'right']) a.push(`--margin-${side}`, String(o.margin));
  if (o.smarten) a.push('--smarten-punctuation');
  if (o.unsmarten) a.push('--unsmarten-punctuation');
  if (o.removeSpacing) a.push('--remove-paragraph-spacing');
  if (o.heuristics) a.push('--enable-heuristics');
  if (o.embedFonts && ['epub', 'azw3'].includes(o.format)) a.push('--embed-all-fonts');
  if (o.noInlineToc && ['azw3', 'mobi'].includes(o.format)) a.push('--no-inline-toc');
  if (o.removeFirstImage) a.push('--remove-first-image');
  if (o.format === 'pdf') { if (o.paper) a.push('--paper-size', o.paper); if (o.pdfPageNumbers) a.push('--pdf-page-numbers'); }
  if (o.title) a.push('--title', o.title);
  if (o.authors) a.push('--authors', o.authors.replace(/\s*,\s*/g, ' & '));
  if (o.series) a.push('--series', o.series);
  if (o.seriesIndex) a.push('--series-index', o.seriesIndex);
  if (o.language) a.push('--language', o.language);
  if (o.publisher) a.push('--publisher', o.publisher);
  if (o.tags) a.push('--tags', o.tags);
  return a;
}

// Details written into a book (ebook-meta or ComicInfo.xml).
function cleanMeta(o = {}) {
  return {
    title: str(o.title, 300), authors: str(o.authors, 300), series: str(o.series, 200), seriesIndex: str(o.seriesIndex, 10).replace(/[^0-9.]/g, ''),
    publisher: str(o.publisher, 200), year: str(o.year, 4).replace(/\D/g, ''), language: str(o.language, 20), tags: str(o.tags, 500),
    description: String(o.description ?? '').replace(/\u0000/g, '').slice(0, 20000), isbn: str(o.isbn, 20).replace(/[^0-9Xx-]/g, ''),
    manga: pick(o.manga, ['', 'Yes', 'YesAndRightToLeft', 'No'], ''), cover: o.cover ? str(o.cover, 40) : '',
  };
}
function comicInfoXml(m, prev = '') {
  const field = (tag) => { const r = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(prev); return r ? r[1] : ''; };
  const set = {
    Title: m.title ? xmlEsc(m.title) : field('Title'), Series: m.series ? xmlEsc(m.series) : field('Series'), Number: m.seriesIndex ? xmlEsc(m.seriesIndex) : field('Number'),
    Summary: m.description ? xmlEsc(m.description) : field('Summary'), Year: m.year || field('Year'), Writer: m.authors ? xmlEsc(m.authors) : field('Writer'),
    Publisher: m.publisher ? xmlEsc(m.publisher) : field('Publisher'), Genre: m.tags ? xmlEsc(m.tags) : field('Genre'), LanguageISO: m.language ? xmlEsc(m.language) : field('LanguageISO'),
    Manga: m.manga || field('Manga'),
  };
  const kept = prev.replace(/^[\s\S]*?<ComicInfo[^>]*>|<\/ComicInfo>[\s\S]*$/gi, '');
  const others = kept.replace(new RegExp(`<(${Object.keys(set).join('|')})>[\\s\\S]*?</\\1>\\s*`, 'gi'), '').replace(/<Pages>[\s\S]*?<\/Pages>\s*/i, '').trim();
  const body = Object.entries(set).filter(([, v]) => v).map(([k, v]) => `  <${k}>${v}</${k}>`).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>\n<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">\n${body}${others ? `\n  ${others}` : ''}\n</ComicInfo>\n`;
}

// A program run for a job: its output lines go to onLine; cancel() stops it and anything it started.
function runJobTool(cmd, args, { env, cwd, onLine, timeout = 6 * 3600e3 } = {}) {
  let child;
  const done = new Promise((resolve) => {
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: env || process.env, cwd, detached: process.platform !== 'win32' });
    } catch (e) { resolve({ code: -1, error: e.message }); return; }
    let buf = '';
    const feed = (c) => {
      buf += c.toString('utf8');
      const parts = buf.split(/\r?\n|\r/);
      buf = parts.pop();
      for (const l of parts) if (l.trim()) onLine?.(l);
      if (buf.length > 8000) { onLine?.(buf); buf = ''; }
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    const t = setTimeout(() => kill(), timeout);
    child.on('error', (e) => { clearTimeout(t); resolve({ code: -1, error: e.code === 'ENOENT' ? `${cmd} wasn’t found` : e.message }); });
    child.on('close', (code, signal) => { clearTimeout(t); if (buf.trim()) onLine?.(buf); resolve({ code: code ?? -1, signal }); });
  });
  function kill() {
    if (!child?.pid) return;
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    else { try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } } }
  }
  return { done, kill };
}
// A short run to see whether a tool is there (its output).
function probe(cmd, args, timeout = 30e3) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try { child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch { resolve(null); return; }
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeout);
    const add = (c) => { if (out.length < 200000) out += c; };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    child.on('error', () => { clearTimeout(t); resolve(null); });
    child.on('close', (code) => { clearTimeout(t); resolve({ code, out }); });
  });
}

async function walkFiles(dir, base = dir) {
  const out = [];
  let list = [];
  try { list = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of list) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walkFiles(abs, base));
    else if (e.isFile()) out.push(path.relative(base, abs));
  }
  return out.sort(naturalSort);
}
async function freeName(dir, name) {
  const stem = name.replace(/(\.kepub)?\.[^.]+$/i, '');
  const ext = name.slice(stem.length);
  let candidate = name;
  for (let n = 2; ; n++) {
    try { await fsp.access(path.join(dir, candidate)); } catch { return candidate; }
    candidate = `${stem} (${n})${ext}`;
  }
}
async function copyInto(src, dir, name) {
  await fsp.mkdir(dir, { recursive: true });
  const final = await freeName(dir, name);
  const part = path.join(dir, `.${final}.${crypto.randomBytes(3).toString('hex')}.part`);
  await fsp.copyFile(src, part);
  await fsp.rename(part, path.join(dir, final));
  return final;
}

// A plain grey page with a dark frame, as a PNG (for KCC's self-test).
function testPage(w = 600, hgt = 800) {
  const zlib = require('node:zlib');
  const raw = Buffer.alloc((w + 1) * hgt, 0xee);
  for (let y = 0; y < hgt; y++) {
    raw[y * (w + 1)] = 0;
    for (let x = 0; x < w; x++) if (x < 30 || x >= w - 30 || y < 30 || y >= hgt - 30 || (y > 380 && y < 420)) raw[y * (w + 1) + 1 + x] = 0x20;
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const v of buf) c = crcTable[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(hgt, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Why a tool failed, from its output: the exception at the end of a Python traceback (KCC reports most
// problems that way, and its Windows .exe then adds "Failed to execute script … due to unhandled
// exception"), or else the last line that sounds like an error.
function failureOf(lines, r = {}) {
  const real = lines.filter((l) => !l.startsWith('>') && !/^\[PYI-\d+:/i.test(l) && !/Failed to execute script/i.test(l));
  const tb = real.map((l) => l.trim()).reverse().find((l) => /^[A-Za-z_][\w.]*(Error|Exception|Warning|Interrupt|Exit)\b:?/.test(l));
  if (tb) {
    const msg = tb.replace(/^(builtins\.)?UserWarning:\s*/, '').replace(/<[^>]+>/g, '');
    if (/ZeroDivisionError/.test(msg)) return `${msg}. KCC had no screen size or no pages to work with: pick a device (“Other” needs a screen size) and check the book has JPEG, PNG or WebP pages.`;
    return /extract|7z|7-zip/i.test(msg) ? `${msg} KCC opens comics with 7-Zip: check that it's set up in Settings → Files.` : msg;
  }
  const last = real.slice().reverse().find((l) => /error|failed|missing|not supported|exception|denied|cannot|can't/i.test(l));
  if (last) return last.replace(/^ERROR:\s*/i, '');
  const pyi = lines.find((l) => /Failed to execute script/i.test(l));
  return pyi ? `${pyi.trim()} (see the log for the details)` : r.error || `it stopped with code ${r.code}`;
}

function createBookManager({ dataDir, mock = false, ebooks, getSevenZip = () => null, getUser = () => ({ id: 'owner', name: '', admin: true }), resolveShared = null, filesEnabled = () => false, getLibraryFolder = () => '' }) {
  const base = path.join(dataDir, 'bookmanager');
  const jobsDir = path.join(base, 'jobs');
  const upDir = path.join(base, 'uploads');
  const workDir = path.join(base, 'work');
  const backupDir = path.join(base, 'replaced');
  const stateFile = path.join(base, 'state.json');
  fs.mkdirSync(base, { recursive: true });

  // --- Saved state: settings, presets and the jobs (the queue and history) ---------------------------
  let state;
  try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { state = {}; }
  state.settings = { kccPath: '', kindlegenPath: '', concurrency: 1, keepDays: 7, ...(state.settings || {}) };
  state.presets ||= {};
  state.jobs ||= [];
  // Jobs that were running when MediaDesk stopped start again; anything sent along with them is not.
  for (const j of state.jobs) if (j.status === 'running') { j.status = 'queued'; j.progress = 0; j.stage = 'Waiting (MediaDesk restarted)'; }
  let writing = Promise.resolve();
  let saveTimer = null;
  function save(now = false) {
    clearTimeout(saveTimer);
    const go = () => {
      const snap = JSON.stringify({ ...state, jobs: state.jobs.map(({ _kindle, _proc, ...j }) => j) });
      writing = writing.then(async () => {
        await fsp.writeFile(`${stateFile}.tmp`, snap);
        await fsp.rename(`${stateFile}.tmp`, stateFile);
      }).catch((err) => console.error(`Book Manager: could not save (${err.message})`));
      return writing;
    };
    if (now) return go();
    saveTimer = setTimeout(go, 1500);
    return writing;
  }

  // --- Tools -----------------------------------------------------------------------------------------
  const isWin = process.platform === 'win32';
  let tools = { kcc: null, kccVersion: '', kindlegen: null, calibre: null, ebookMeta: null, kfx: false, sevenZip: null, checked: 0 };
  // A command to run: a program, or a Python script (KCC's kcc-c2e.py) run with Python.
  const commandFor = (p) => (/\.py$/i.test(p) ? { cmd: process.env.KCC_PYTHON || (isWin ? 'py' : 'python3'), pre: [p] } : { cmd: p, pre: [] });
  async function findKcc() {
    const set = state.settings.kccPath;
    const list = [set, process.env.KCC_PATH, 'kcc-c2e', 'kcc_c2e', ...(isWin ? ['kcc-c2e.exe', 'kcc_c2e.exe'] : ['/usr/local/bin/kcc-c2e', '/opt/kcc/kcc-c2e'])].filter(Boolean);
    // A folder: the newest kcc_c2e*.exe (or kcc-c2e.py) in it, as the releases page names them.
    const expanded = [];
    for (const c of list) {
      try {
        if (path.isAbsolute(c) && (await fsp.stat(c)).isDirectory()) {
          const names = (await fsp.readdir(c)).filter((n) => /^kcc[-_]c2e.*\.(exe|py)$/i.test(n) || /^kcc[-_]c2e$/i.test(n)).sort(naturalSort).reverse();
          expanded.push(...names.map((n) => path.join(c, n)));
          continue;
        }
      } catch { /* not there */ }
      expanded.push(c);
    }
    for (const c of [...new Set(expanded)]) {
      if (path.isAbsolute(c) && !fs.existsSync(c)) continue;
      const { cmd, pre } = commandFor(c);
      const r = await probe(cmd, [...pre, '-h'], 60e3);
      const m = r && /comic2ebook v?([\d.]+)/i.exec(r.out);
      if (m) return { path: c, version: m[1] };
    }
    return null;
  }
  async function findKindlegen() {
    const local = process.env.LOCALAPPDATA || '';
    const list = [state.settings.kindlegenPath, process.env.KINDLEGEN_PATH, 'kindlegen', ...(isWin ? ['C:\\Tools\\kindlegen.exe', path.join(local, 'Amazon', 'Kindle Previewer 3', 'lib', 'fc', 'bin', 'kindlegen.exe')] : ['/usr/local/bin/kindlegen'])].filter(Boolean);
    for (const c of [...new Set(list)]) {
      if (path.isAbsolute(c) && !fs.existsSync(c)) continue;
      const r = await probe(c, ['-locale', 'en']);
      if (r && /kindlegen/i.test(r.out)) return c;
    }
    return null;
  }
  async function detect() {
    if (mock) {
      tools = { kcc: 'demo', kccVersion: 'demo', kindlegen: null, calibre: 'demo', ebookMeta: 'demo', kfx: false, sevenZip: 'demo', checked: Date.now() };
      return tools;
    }
    const kcc = await findKcc();
    const calibre = await ebooks.calibrePath().catch(() => null);
    let ebookMeta = null;
    let kfx = false;
    if (calibre) {
      const dir = path.dirname(calibre);
      const meta = path.isAbsolute(calibre) ? path.join(dir, isWin ? 'ebook-meta.exe' : 'ebook-meta') : (isWin ? 'ebook-meta.exe' : 'ebook-meta');
      const r = await probe(meta, ['--version']);
      if (r && /calibre/i.test(r.out)) ebookMeta = meta;
      const customize = path.isAbsolute(calibre) ? path.join(dir, isWin ? 'calibre-customize.exe' : 'calibre-customize') : 'calibre-customize';
      const plugins = await probe(customize, ['-l'], 60e3);
      kfx = Boolean(plugins && /KFX Output/i.test(plugins.out));
    }
    tools = { kcc: kcc?.path || null, kccVersion: kcc?.version || '', kindlegen: await findKindlegen(), calibre, ebookMeta, kfx, sevenZip: getSevenZip() || null, checked: Date.now() };
    return tools;
  }
  const detecting = detect().catch((err) => console.error(`Book Manager: ${err.message}`));
  const calibreDebug = () => path.join(path.dirname(tools.calibre), isWin ? 'calibre-debug.exe' : 'calibre-debug');
  // KCC finds 7-Zip and KindleGen on the PATH: put MediaDesk's own copies there.
  function toolEnv() {
    const extra = [tools.sevenZip, tools.kindlegen].filter((p) => p && path.isAbsolute(p)).map((p) => path.dirname(p));
    const key = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'PATH';
    return { ...process.env, [key]: [...extra, process.env[key] || ''].join(path.delimiter), PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', QT_QPA_PLATFORM: 'offscreen' };
  }

  // A tiny comic converted by KCC, to see that it really works here (not just that it starts).
  async function selfTest() {
    if (mock || !tools.kcc) { tools.kccTest = null; return null; }
    const dir = path.join(base, 'selftest');
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(path.join(dir, 'out'), { recursive: true });
    const page = path.join(dir, '001.png');
    await fsp.writeFile(page, testPage());
    await writeStoredZip(path.join(dir, 'test.cbz'), [{ abs: page, name: '001.png' }, { abs: page, name: '002.png' }]);
    const { cmd, pre } = commandFor(tools.kcc);
    const lines = [];
    const r = await runJobTool(cmd, [...pre, '-p', 'KPW5', '-f', 'CBZ', '--nokepub', '-t', 'Test', '-o', path.join(dir, 'out'), path.join(dir, 'test.cbz')], { env: toolEnv(), onLine: (l) => lines.push(l.split(dir + path.sep).join('').split(dir).join('')), timeout: 180e3 }).done;
    const made = (await walkFiles(path.join(dir, 'out'))).length;
    tools.kccTest = r.code === 0 && made ? { ok: true, at: Date.now() } : { ok: false, at: Date.now(), error: failureOf(lines, r), log: lines.slice(-40) };
    if (!tools.kccTest.ok) console.error(`Book Manager: KCC's test conversion failed: ${tools.kccTest.error}`);
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    return tools.kccTest;
  }

  // --- Sources: books from the library, a shared folder or an upload ---------------------------------
  // Resolved while the request is being answered (shared folders depend on who's asking).
  async function resolveSource(src, me) {
    if (!src || typeof src !== 'object') throw new BMError(400, 'Choose a book');
    if (src.type === 'library') {
      const { book, abs } = await ebooks.bookFile(String(src.id || ''));
      return { abs, name: path.basename(book.path), label: book.title || path.basename(book.path), author: book.author || '', source: { type: 'library', id: book.id } };
    }
    if (src.type === 'shared') {
      if (!filesEnabled() || !resolveShared) throw new BMError(403, 'Files isn’t set up for you');
      const rel = String(src.path || '');
      const abs = await resolveShared(src.root, rel);
      const st = await fsp.stat(abs);
      if (!st.isFile() && !st.isDirectory()) throw new BMError(400, 'That isn’t a file');
      return { abs, name: path.basename(rel), label: stemOf(path.basename(rel)), author: '', dir: st.isDirectory(), source: { type: 'shared', root: Number(src.root), path: rel } };
    }
    if (src.type === 'upload') {
      const id = String(src.id || '');
      if (!/^[0-9a-f]{16}$/.test(id)) throw new BMError(400, 'Unknown upload');
      const dir = path.join(upDir, id);
      let info;
      try { info = JSON.parse(await fsp.readFile(path.join(dir, 'upload.json'), 'utf8')); } catch { throw new BMError(404, 'That upload has gone (uploads are kept for a few days)'); }
      if (info.owner !== me.id && !me.admin) throw new BMError(403, 'That upload is someone else’s');
      return { abs: path.join(dir, info.name), name: info.name, label: stemOf(info.name), author: '', source: { type: 'upload', id } };
    }
    throw new BMError(400, 'Choose a book');
  }

  // --- Jobs ------------------------------------------------------------------------------------------
  const running = new Map();
  const jobPublic = (j, me) => ({
    id: j.id, kind: j.kind, title: j.title, status: j.status, progress: j.progress, stage: j.stage, error: j.error || '',
    created: j.created, started: j.started || null, finished: j.finished || null, owner: j.ownerName, mine: j.owner === me.id,
    inputs: j.inputs.map((i) => ({ label: i.label, name: i.name, source: i.source })), format: j.options?.format || '', profile: j.options?.profile || '',
    outputs: (j.outputs || []).map((o, n) => ({ n, name: o.name, size: o.size })), delivered: j.delivered || [], deliver: j.deliver ? { kindle: j.deliver.kindle || [], library: Boolean(j.deliver.library), files: Boolean(j.deliver.files), replace: Boolean(j.deliver.replace) } : null,
    canReplace: Boolean(j.replaceable),
  });
  const visible = (me) => state.jobs.filter((j) => j.owner === me.id || me.admin);
  function findJob(id, me) {
    const j = state.jobs.find((x) => x.id === id);
    if (!j || (j.owner !== me.id && !me.admin)) throw new BMError(404, 'That job has gone');
    return j;
  }
  function log(j, line) {
    j.log ||= [];
    j.log.push(String(line).slice(0, 2000));
    if (j.log.length > 400) j.log.splice(0, j.log.length - 400);
  }
  function addJob(j) {
    state.jobs.push(j);
    // History is capped: the oldest finished jobs go first.
    const finished = state.jobs.filter((x) => ['done', 'failed', 'cancelled'].includes(x.status));
    if (finished.length > 300) for (const x of finished.slice(0, finished.length - 300)) removeJob(x);
    save();
    pump();
  }
  async function removeJob(j) {
    state.jobs = state.jobs.filter((x) => x !== j);
    await fsp.rm(path.join(jobsDir, j.id), { recursive: true, force: true }).catch(() => {});
  }
  function pump() {
    const limit = int(state.settings.concurrency, 1, 4, 1);
    for (const j of state.jobs) {
      if (running.size >= limit) break;
      if (j.status !== 'queued' || running.has(j.id)) continue;
      running.set(j.id, true);
      run(j).finally(() => { running.delete(j.id); save(); pump(); });
    }
  }

  async function run(j) {
    await detecting;
    j.status = 'running';
    j.started = Date.now();
    j.progress = 0;
    j.error = '';
    j.outputs = [];
    j.log = [];
    const dir = path.join(jobsDir, j.id);
    const out = path.join(dir, 'out');
    await fsp.rm(out, { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(out, { recursive: true });
    const stage = (s, p) => { j.stage = s; if (p != null) j.progress = Math.max(j.progress, Math.min(1, p)); save(); };
    try {
      for (const i of j.inputs) if (!i.dir) await fsp.access(i.abs).catch(() => { throw new BMError(404, `${i.label} can’t be found any more`); });
      if (j.kind === 'kcc') await runKcc(j, out, stage);
      else if (j.kind === 'calibre') await runCalibre(j, out, stage);
      else if (j.kind === 'meta') await runMeta(j, out, stage);
      else if (j.kind === 'pages') await runPages(j, out, stage);
      else throw new BMError(400, 'Unknown kind of job');
      if (j.status === 'cancelled') return;
      const files = (await walkFiles(out)).filter((f) => !f.endsWith('.part'));
      if (!files.length) throw new BMError(422, 'Nothing was made. See the log for why.');
      j.outputs = [];
      for (const f of files) j.outputs.push({ name: path.basename(f), file: f, size: (await fsp.stat(path.join(out, f))).size });
      j.status = 'done';
      j.progress = 1;
      j.stage = `Made ${j.outputs.length === 1 ? j.outputs[0].name : `${j.outputs.length} files`}`;
      j.finished = Date.now();
      log(j, `Finished: ${j.outputs.map((o) => o.name).join(', ')}`);
      await deliver(j);
    } catch (err) {
      if (j.status === 'cancelled') return;
      j.status = 'failed';
      j.error = err.message || String(err);
      j.stage = 'Failed';
      j.finished = Date.now();
      log(j, `Failed: ${j.error}`);
    } finally {
      j._proc = null;
      save(true);
    }
  }
  // Runs one program for a job, with its lines in the log; fails with the last useful line.
  async function tool(j, cmd, args, onLine) {
    // The command, with file names only (folders on the server aren't anyone's business).
    log(j, `> ${path.basename(cmd)} ${args.map((a) => (path.isAbsolute(a) ? path.basename(a) : a)).map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
    const hide = [...new Set([path.join(jobsDir, j.id), ...j.inputs.map((i) => (i.dir ? i.abs : path.dirname(i.abs)))])].sort((x, y) => y.length - x.length);
    const tidy = (l) => hide.reduce((t, d) => t.split(d + path.sep).join('').split(d).join(''), l);
    const proc = runJobTool(cmd, args, { env: toolEnv(), onLine: (l) => { log(j, tidy(l)); onLine?.(l); } });
    j._proc = proc;
    const from = (j.log || []).length;
    const r = await proc.done;
    j._proc = null;
    if (j.status === 'cancelled') throw new BMError(499, 'Cancelled');
    if (r.code !== 0) throw new BMError(422, `${path.basename(cmd).replace(/\.(exe|py)$/i, '')} failed: ${failureOf((j.log || []).slice(from), r)}`);
  }

  // Each input as book<N>.<ext> in the job's own folder: a hard link where it can be, otherwise a copy.
  async function stageInputs(j) {
    const dir = path.join(jobsDir, j.id, 'in');
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(dir, { recursive: true });
    const out = [];
    for (let k = 0; k < j.inputs.length; k++) {
      const i = j.inputs[k];
      const stem = `book${k + 1}`;
      const ext = i.dir ? '' : `.${String(path.extname(i.name || i.abs)).slice(1).toLowerCase().replace(/[^a-z0-9]/g, '') || 'cbz'}`;
      const abs = path.join(dir, stem + ext);
      if (i.dir) await fsp.cp(i.abs, abs, { recursive: true });
      else await fsp.link(i.abs, abs).catch(() => fsp.copyFile(i.abs, abs));
      out.push({ abs, stem, title: i.label || stemOf(i.name), label: i.label || stemOf(i.name) });
    }
    return out;
  }

  async function runKcc(j, out, stage) {
    const o = j.options;
    if (mock) return demoRun(j, out, stage, o.format === 'kepub' ? 'kepub.epub' : o.format === 'epub-split' ? 'epub' : o.format);
    if (!tools.kcc) throw new BMError(503, 'Kindle Comic Converter (KCC) isn’t installed on the MediaDesk server. See Settings → Book Manager.');
    if (o.format === 'kfx' && !(tools.calibre && tools.kfx)) throw new BMError(503, 'KFX needs Calibre with the KFX Output plugin (and Kindle Previewer) on the server.');
    if (['mobi', 'azw3'].includes(o.format) && !tools.kindlegen && !tools.calibre) throw new BMError(503, `${o.format.toUpperCase()} needs KindleGen or Calibre on the server.`);
    const raw = path.join(path.dirname(out), 'kcc');
    await fsp.rm(raw, { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(raw, { recursive: true });
    const { cmd, pre } = commandFor(tools.kcc);
    // KCC gets each book under a plain name (book1.cbz…) in the job's folder: its Windows .exe can stop with
    // "unhandled exception" while printing a path it can't write to the console (Japanese titles, say),
    // and short local paths avoid network-path and length troubles too. Titles keep the real names.
    const staged = await stageInputs(j);
    const author = o.author || (j.merge || staged.length === 1 ? j.inputs.find((i) => i.author)?.author || '' : '');
    const steps = [[/Running Fusion/i, 0.04, 'Combining files'], [/Preparing source images/i, 0.08, 'Unpacking pages'], [/Checking images/i, 0.15, 'Checking pages'], [/Processing images/i, 0.25, 'Processing pages'],
      [/Creating (CBZ|EPUB|PDF) file/i, 0.75, 'Packing'], [/Creating MOBI/i, 0.82, 'Making the Kindle book (KindleGen)'], [/Uploading covers|makeBook:/i, 0.9, 'Finishing']];
    stage('Starting KCC', 0.02);
    const runs = j.merge && staged.length > 1 ? [staged] : staged.map((x) => [x]);
    const names = new Map(); // KCC's output stem → the name it should have
    for (let n = 0; n < runs.length; n++) {
      const group = runs[n];
      const title = j.merge ? o.title || group[0].title : o.title && runs.length === 1 ? o.title : group[0].title;
      const args = [...pre, ...kccArgs({ ...o, title, author }, raw, { kindlegen: Boolean(tools.kindlegen) }), ...(group.length > 1 ? ['--filefusion'] : []), ...group.map((x) => x.abs)];
      names.set(group[0].stem, cleanName(title, 150) || group[0].stem);
      const many = runs.length > 1;
      await tool(j, cmd, args, (l) => {
        for (const [re, p, st] of steps) if (re.test(l)) stage(many ? `${st} (book ${n + 1} of ${runs.length})` : st, many ? (n + p) / runs.length : p);
      });
    }
    const made = await walkFiles(raw);
    // MOBI and AZW3 without KindleGen, and KFX: Calibre makes them from KCC's EPUB.
    const via = (o.format === 'kfx') || (['mobi', 'azw3'].includes(o.format) && !tools.kindlegen);
    for (const f0 of made) {
      const abs = path.join(raw, f0);
      // Back to real names (KCC names files after book1… and adds " [fused]" to merged ones).
      const base = path.basename(f0);
      const m = /^(book\d+)(?:\s*\[fused\])?(.*)$/.exec(base);
      const f = m && names.has(m[1]) ? `${names.get(m[1])}${m[2]}` : base;
      if (via && /\.epub$/i.test(f)) {
        const target = o.format;
        const dest = path.join(out, `${stemOf(f)}.${target}`);
        if (target === 'kfx') {
          stage('Making KFX (Calibre KFX Output)', 0.9);
          await tool(j, calibreDebug(), ['-r', 'KFX Output', '--', abs, dest]);
        } else {
          stage(`Making ${target.toUpperCase()} (Calibre)`, 0.9);
          await tool(j, tools.calibre, [abs, dest, '--output-profile', 'kindle_pw3', ...(target === 'mobi' ? ['--mobi-file-type', 'both'] : [])]);
        }
      } else if (o.format === 'azw3' && /\.mobi$/i.test(f)) {
        // KindleGen's KF8 book: Kindles read it as AZW3.
        await fsp.rename(abs, path.join(out, `${stemOf(f)}.azw3`));
      } else await fsp.rename(abs, path.join(out, path.basename(f)));
    }
    await fsp.rm(raw, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(path.join(path.dirname(out), 'in'), { recursive: true, force: true }).catch(() => {});
  }

  async function runCalibre(j, out, stage) {
    const o = j.options;
    const i = j.inputs[0];
    const target = o.format;
    if (mock) return demoRun(j, out, stage, target);
    if (!tools.calibre) throw new BMError(503, 'Calibre isn’t installed on the MediaDesk server (see Settings → Books).');
    if (target === 'kfx' && !tools.kfx) throw new BMError(503, 'KFX needs Calibre’s KFX Output plugin (and Kindle Previewer) on the server.');
    const name = `${cleanName(o.outName || stemOf(i.name), 150) || 'Book'}.${target}`;
    if (target === 'kfx') {
      stage('Making KFX (Calibre KFX Output)', 0.1);
      let src = i.abs;
      if (extOf(i.name) !== 'epub') { const tmp = path.join(path.dirname(out), 'tmp.epub'); await tool(j, tools.calibre, [i.abs, tmp, ...calibreArgs({ ...o, format: 'epub' })]); src = tmp; }
      await tool(j, calibreDebug(), ['-r', 'KFX Output', '--', src, path.join(out, name)]);
      return;
    }
    stage('Converting (Calibre)', 0.02);
    await tool(j, tools.calibre, [i.abs, path.join(out, name), ...calibreArgs(o)], (l) => {
      const m = /^(\d{1,3})% (.+)$/.exec(l.trim());
      if (m) stage(m[2].slice(0, 80), Number(m[1]) / 100);
    });
  }

  async function runMeta(j, out, stage) {
    const m = j.options;
    const i = j.inputs[0];
    const ext = extOf(i.name);
    const name = cleanName(i.name);
    const dest = path.join(out, name);
    const cover = m.cover ? path.join(upDir, m.cover, JSON.parse(await fsp.readFile(path.join(upDir, m.cover, 'upload.json'), 'utf8')).name) : null;
    stage('Writing the details', 0.2);
    if (ext === 'cbz' || ext === 'zip') {
      const buf = await fsp.readFile(i.abs);
      const zip = zipEntries(buf);
      const tmp = path.join(path.dirname(out), 'meta');
      await fsp.rm(tmp, { recursive: true, force: true });
      await fsp.mkdir(tmp, { recursive: true });
      const files = [];
      const ciName = [...zip.keys()].find((n) => /(^|\/)comicinfo\.xml$/i.test(n));
      const prev = ciName ? zipRead(buf, zip.get(ciName), 2 * 1024 * 1024)?.toString('utf8') || '' : '';
      let n = 0;
      if (cover) { const f = path.join(tmp, `c.${extOf(cover)}`); await fsp.copyFile(cover, f); files.push({ abs: f, name: `!000-cover.${extOf(cover)}` }); }
      for (const [entry, e] of zip) {
        if (entry.endsWith('/') || entry === ciName) continue;
        const f = path.join(tmp, String(n++));
        await fsp.writeFile(f, zipRead(buf, e, 1024 * 1024 * 1024));
        files.push({ abs: f, name: entry });
      }
      const ci = path.join(tmp, 'ComicInfo.xml');
      await fsp.writeFile(ci, comicInfoXml(m, prev));
      files.push({ abs: ci, name: 'ComicInfo.xml' });
      await writeStoredZip(`${dest}.part`, files);
      await fsp.rename(`${dest}.part`, dest);
      await fsp.rm(tmp, { recursive: true, force: true });
      return;
    }
    if (mock) { await fsp.copyFile(i.abs, dest); return; }
    if (!tools.ebookMeta) throw new BMError(503, 'Changing the details inside this kind of book needs Calibre on the MediaDesk server.');
    await fsp.copyFile(i.abs, dest);
    const a = [dest];
    if (m.title) a.push('--title', m.title);
    if (m.authors) a.push('--authors', m.authors.replace(/\s*,\s*/g, ' & '));
    if (m.series) a.push('--series', m.series);
    if (m.seriesIndex) a.push('--index', m.seriesIndex);
    if (m.publisher) a.push('--publisher', m.publisher);
    if (m.year) a.push('--date', `${m.year}-01-01`);
    if (m.language) a.push('--language', m.language);
    if (m.tags) a.push('--tags', m.tags);
    if (m.description) a.push('--comments', m.description);
    if (m.isbn) a.push('--isbn', m.isbn);
    if (cover) a.push('--cover', cover);
    await tool(j, tools.ebookMeta, a);
  }

  async function runPages(j, out, stage) {
    const w = path.join(workDir, j.work);
    const vols = j.options.volumes;
    for (let v = 0; v < vols.length; v++) {
      const vol = vols[v];
      stage(vols.length > 1 ? `Packing volume ${v + 1} of ${vols.length}` : 'Packing the pages', v / vols.length);
      const width = String(vol.pages.length).length;
      const files = vol.pages.map((p, n) => ({ abs: path.join(w, 'pages', p), name: `${String(n + 1).padStart(Math.max(3, width), '0')}.${extOf(p)}` }));
      for (const f of files) await fsp.access(f.abs).catch(() => { throw new BMError(404, 'The page editor’s pages have gone (they’re kept for a day). Open the book again.'); });
      if (vol.info) { const ci = path.join(w, `ComicInfo-${v}.xml`); await fsp.writeFile(ci, comicInfoXml(vol.info)); files.push({ abs: ci, name: 'ComicInfo.xml' }); }
      const dest = path.join(out, `${cleanName(vol.name, 150) || `Volume ${v + 1}`}.cbz`);
      await writeStoredZip(`${dest}.part`, files);
      await fsp.rename(`${dest}.part`, dest);
    }
  }

  // Demo mode: a job that pretends (the demo has no KCC), making a copy of the book.
  async function demoRun(j, out, stage, ext) {
    for (const [s, p] of [['Unpacking pages', 0.1], ['Processing pages', 0.3], ['Processing pages', 0.6], ['Packing', 0.85]]) {
      if (j.status === 'cancelled') throw new BMError(499, 'Cancelled');
      log(j, `${s}… (demo)`);
      stage(s, p);
      await new Promise((r) => setTimeout(r, 500));
    }
    for (const i of j.merge ? j.inputs.slice(0, 1) : j.inputs) if (!i.dir) await fsp.copyFile(i.abs, path.join(out, `${cleanName(j.options.title || j.options.outName || stemOf(i.name), 150)}.${ext}`));
  }

  // --- After a job: Send to Kindle, into the library, into a shared folder ---------------------------
  async function deliver(j) {
    const d = j.deliver;
    if (!d) return;
    j.delivered = [];
    if (d.replace && j.outputs.length === 1 && j.replaceable) {
      try { const r = await replaceOriginal(j, 0); j.delivered.push(`Replaced the book in Books (${r.name})`); } catch (err) { log(j, `Not replaced: ${err.message}`); j.delivered.push(`Not replaced in Books: ${err.message}`); }
    }
    for (let n = 0; n < j.outputs.length; n++) {
      if (d.library) {
        try { const r = await toLibrary(j, n, d.library); j.delivered.push(`Saved ${r.name} to Books`); } catch (err) { log(j, `Not saved to Books: ${err.message}`); j.delivered.push(`Not saved to Books: ${err.message}`); }
      }
      if (d.files) {
        try { const r = await copyInto(outFile(j, n), d.files.abs, j.outputs[n].name); j.delivered.push(`Saved ${r} to ${d.files.label}`); } catch (err) { log(j, `Not saved to Files: ${err.message}`); j.delivered.push(`Not saved to ${d.files.label}: ${err.message}`); }
      }
      if (d.kindle?.length) {
        if (!j._kindle) { j.delivered.push('Not sent to Kindle: MediaDesk restarted before the job finished. Use Send to Kindle.'); continue; }
        try { const r = await sendOut(j, n, d.kindle, j._kindle); j.delivered.push(`Sent ${r.name} to ${r.to}`); } catch (err) { log(j, `Not sent to Kindle: ${err.message}`); j.delivered.push(`Not sent to Kindle: ${err.message}`); }
      }
    }
    j._kindle = null;
  }
  const outFile = (j, n) => {
    const o = j.outputs?.[n];
    if (!o) throw new BMError(404, 'That file has gone');
    return path.join(jobsDir, j.id, 'out', o.file);
  };
  async function sendOut(j, n, to, kindle) {
    const o = j.outputs[n];
    const size = (await fsp.stat(outFile(j, n))).size;
    if (size > MAX_KINDLE_EMAIL && ['epub', 'pdf'].includes(extOf(o.name))) throw new BMError(413, `${o.name} is ${Math.round(size / 1048576)} MB, and Send to Kindle takes up to 50 MB. Convert it again with “Split for Send to Kindle” (Output → Size limit), or download it.`);
    const title = j.options?.title || j.inputs[0]?.label || stemOf(o.name);
    return ebooks.emailFile(outFile(j, n), { name: o.name.replace(/\.kepub\.epub$/i, '.epub'), title: j.outputs.length > 1 ? stemOf(o.name) : title, author: j.options?.author || j.options?.authors || j.inputs[0]?.author || '' }, to, kindle);
  }
  async function toLibrary(j, n, { folder = '' } = {}) {
    const lib = getLibraryFolder();
    if (!lib) throw new BMError(400, 'Choose a books folder in Settings → Books first');
    const sub = String(folder || '').replace(/\\/g, '/').split('/').filter((x) => x && x !== '.' && x !== '..').map((x) => cleanName(x)).filter(Boolean).join('/');
    const dir = path.join(lib, sub);
    if (!path.resolve(dir).startsWith(path.resolve(lib))) throw new BMError(400, 'That folder isn’t in the books folder');
    const name = await copyInto(outFile(j, n), dir, j.outputs[n].name);
    ebooks.invalidate();
    return { name, folder: sub };
  }
  // An edit saved over the library book it came from; the old file is kept for a while.
  async function replaceOriginal(j, n) {
    if (!j.replaceable) throw new BMError(400, 'Only edits of a library book can replace it');
    const { abs } = await ebooks.bookFile(j.inputs[0].source.id);
    const o = j.outputs[n];
    await fsp.mkdir(backupDir, { recursive: true });
    const backup = path.join(backupDir, `${Date.now()}-${path.basename(abs)}`);
    const target = extOf(o.name) === extOf(abs) ? abs : path.join(path.dirname(abs), await freeName(path.dirname(abs), o.name));
    const part = `${target}.${crypto.randomBytes(3).toString('hex')}.part`;
    await fsp.copyFile(outFile(j, n), part);
    await fsp.copyFile(abs, backup);
    if (target !== abs) await fsp.rm(abs);
    await fsp.rename(part, target);
    ebooks.invalidate();
    return { name: path.basename(target), backup: path.basename(backup) };
  }

  // --- Page editor work folders ----------------------------------------------------------------------
  async function unpack(src, dest, prefix) {
    const ext = extOf(src.name);
    const pages = [];
    if (src.dir) {
      for (const rel of await walkFiles(src.abs)) if (isImageName(rel.replace(/\\/g, '/'))) pages.push({ abs: path.join(src.abs, rel), name: rel });
      const out = [];
      for (let i = 0; i < pages.length; i++) { const n = `${prefix}-${String(i + 1).padStart(4, '0')}.${extOf(pages[i].name)}`; await fsp.copyFile(pages[i].abs, path.join(dest, n)); out.push(n); }
      return out;
    }
    if (ext === 'cbz' || ext === 'zip') {
      const buf = await fsp.readFile(src.abs);
      const zip = zipEntries(buf);
      const names = [...zip.keys()].filter((n) => isImageName(n)).sort(naturalSort);
      const out = [];
      for (let i = 0; i < names.length; i++) {
        const n = `${prefix}-${String(i + 1).padStart(4, '0')}.${extOf(names[i])}`;
        await fsp.writeFile(path.join(dest, n), zipRead(buf, zip.get(names[i]), MAX_PAGE));
        out.push(n);
      }
      return out;
    }
    if (!PAGE_ARCHIVES.has(ext)) throw new BMError(415, `${src.label}: the page editor opens comic archives (CBZ, CBR, CB7, CBT) and folders of pictures`);
    const seven = getSevenZip();
    if (!seven) throw new BMError(503, '7-Zip is needed to open this comic (see Settings → Files)');
    const tmp = path.join(dest, `.x-${prefix}`);
    await fsp.mkdir(tmp, { recursive: true });
    const r = await probe(seven, ['x', '-y', '-pnone', `-o${tmp}`, '--', src.abs], 15 * 60e3);
    const found = (await walkFiles(tmp)).filter((rel) => isImageName(rel.replace(/\\/g, '/')));
    if (!found.length) throw new BMError(422, r?.code ? `${src.label} couldn’t be opened` : `There are no pictures in ${src.label}`);
    const out = [];
    for (let i = 0; i < found.length; i++) { const n = `${prefix}-${String(i + 1).padStart(4, '0')}.${extOf(found[i])}`; await fsp.rename(path.join(tmp, found[i]), path.join(dest, n)); out.push(n); }
    await fsp.rm(tmp, { recursive: true, force: true });
    return out;
  }
  async function workInfo(id, me) {
    if (!/^[0-9a-f]{16}$/.test(id)) throw new BMError(404, 'Unknown page editor session');
    let info;
    try { info = JSON.parse(await fsp.readFile(path.join(workDir, id, 'work.json'), 'utf8')); } catch { throw new BMError(404, 'The page editor’s pages have gone (they’re kept for a day). Open the book again.'); }
    if (info.owner !== me.id && !me.admin) throw new BMError(403, 'That page editor session is someone else’s');
    return info;
  }

  // --- Clearing up: old outputs, uploads and work folders --------------------------------------------
  async function sweep() {
    const keep = int(state.settings.keepDays, 1, 365, 7) * 86400e3;
    const now = Date.now();
    for (const j of [...state.jobs]) if (['done', 'failed', 'cancelled'].includes(j.status) && now - (j.finished || j.created) > keep) await removeJob(j);
    const inUse = new Set(state.jobs.filter((j) => j.status === 'queued' || j.status === 'running').flatMap((j) => j.inputs.map((i) => i.source?.id)));
    for (const [dir, age] of [[upDir, keep], [workDir, 86400e3]]) {
      let list = [];
      try { list = await fsp.readdir(dir); } catch { continue; }
      for (const n of list) {
        if (inUse.has(n)) continue;
        try { const st = await fsp.stat(path.join(dir, n)); if (now - st.mtimeMs > age) await fsp.rm(path.join(dir, n), { recursive: true, force: true }); } catch { /* gone */ }
      }
    }
    try { for (const n of await fsp.readdir(backupDir)) { const st = await fsp.stat(path.join(backupDir, n)); if (now - st.mtimeMs > Math.max(keep, 30 * 86400e3)) await fsp.rm(path.join(backupDir, n), { force: true }); } } catch { /* none */ }
    save();
  }
  setInterval(() => sweep().catch(() => {}), 3600e3).unref?.();
  setTimeout(() => sweep().catch(() => {}), 30e3).unref?.();
  detecting.then(() => { pump(); selfTest().catch((err) => console.error(`Book Manager: ${err.message}`)); });

  // --- HTTP ------------------------------------------------------------------------------------------
  async function receive(req, dest, limit) {
    let size = 0;
    const counter = new Transform({ transform(chunk, enc, cb) { size += chunk.length; if (size > limit) cb(new BMError(413, 'That file is too big')); else cb(null, chunk); } });
    await pipeline(req, counter, fs.createWriteStream(dest, { flags: 'wx' }));
    if (!size) throw new BMError(400, 'That file is empty');
    return size;
  }
  async function sendFile(req, res, abs, type, name) {
    const st = await fsp.stat(abs);
    const headers = { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (name) headers['Content-Disposition'] = `attachment; filename="${name.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '') || 'book'}"; filename*=UTF-8''${encodeURIComponent(name)}`;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    await pipeline(fs.createReadStream(abs), res).catch(() => {});
  }
  const statusOf = (me, canChange) => ({
    mock, canChange, canLibrary: canChange && Boolean(getLibraryFolder()), libraryFolder: Boolean(getLibraryFolder()), files: filesEnabled(),
    tools: { kcc: Boolean(tools.kcc), kccVersion: tools.kccVersion, kccTest: canChange ? tools.kccTest || null : tools.kccTest ? { ok: tools.kccTest.ok } : null, kindlegen: Boolean(tools.kindlegen), calibre: Boolean(tools.calibre), ebookMeta: Boolean(tools.ebookMeta), kfx: tools.kfx, sevenZip: Boolean(getSevenZip()) },
    settings: canChange ? { ...state.settings, found: { kcc: tools.kcc || '', kindlegen: tools.kindlegen || '' } } : { concurrency: state.settings.concurrency, keepDays: state.settings.keepDays },
    profiles: PROFILES.map(([id, name, w, hgt, group]) => ({ id, name, w, h: hgt, group })),
    presets: state.presets[me.id] || [], kindle: ebooks.kindleDevices(),
    formats: { comicIn: [...COMIC_IN], bookIn: [...BOOK_IN], meta: [...META_FORMATS, 'cbz'], pages: [...PAGE_ARCHIVES] },
  });

  async function handle(req, res, url, { sendJson, readJson, canChange = false }) {
    const p = url.pathname.replace(/^\/portal\/bookmanager/, '') || '/';
    const me = getUser();
    const post = req.method === 'POST';
    try {
      if (p === '/status' && req.method === 'GET') { await detecting; return sendJson(res, 200, statusOf(me, canChange)); }
      if (p === '/settings' && post) {
        if (!canChange) throw new BMError(403, 'Only admins and parents can change Book Manager’s settings');
        const b = await readJson(req);
        const s = state.settings;
        if (mock && (b.kccPath != null || b.kindlegenPath != null)) throw new BMError(400, 'Tool locations can’t be changed in demo mode');
        if (typeof b.kccPath === 'string') s.kccPath = b.kccPath.trim().replace(/^"|"$/g, '').slice(0, 500);
        if (typeof b.kindlegenPath === 'string') s.kindlegenPath = b.kindlegenPath.trim().replace(/^"|"$/g, '').slice(0, 500);
        if (b.concurrency != null) s.concurrency = int(b.concurrency, 1, 4, 1);
        if (b.keepDays != null) s.keepDays = int(b.keepDays, 1, 365, 7);
        await save(true);
        await detect();
        await selfTest();
        pump();
        return sendJson(res, 200, statusOf(me, canChange));
      }
      if (p === '/recheck' && post) { await detect(); await selfTest(); return sendJson(res, 200, statusOf(me, canChange)); }
      if (p === '/presets' && post) {
        const b = await readJson(req);
        const list = Array.isArray(b.presets) ? b.presets : [];
        state.presets[me.id] = list.slice(0, 50).map((x) => ({ name: str(x.name, 80) || 'Preset', kind: x.kind === 'calibre' ? 'calibre' : 'kcc', options: x.kind === 'calibre' ? cleanCalibre(x.options) : cleanKcc(x.options) }));
        await save(true);
        return sendJson(res, 200, { presets: state.presets[me.id] });
      }
      // An upload: kept for a few days, used by jobs and as covers.
      if (p === '/upload' && post) {
        const name = cleanName(url.searchParams.get('name'));
        if (!name || !extOf(name)) throw new BMError(400, 'The file needs a name with an extension');
        const id = newId();
        const dir = path.join(upDir, id);
        await fsp.mkdir(dir, { recursive: true });
        try {
          const size = await receive(req, path.join(dir, name), MAX_UPLOAD);
          await fsp.writeFile(path.join(dir, 'upload.json'), JSON.stringify({ owner: me.id, name, size, at: Date.now() }));
          return sendJson(res, 200, { id, name, size });
        } catch (err) { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); throw err; }
      }
      if (p === '/jobs' && req.method === 'GET') {
        const list = visible(me).slice().reverse().map((j) => jobPublic(j, me));
        return sendJson(res, 200, { jobs: list, running: running.size });
      }
      // New jobs: one per book (or one for all of them, merged), all with the same options.
      if (p === '/jobs' && post) {
        await detecting;
        const b = await readJson(req);
        const kind = ['kcc', 'calibre', 'meta'].includes(b.kind) ? b.kind : null;
        if (!kind) throw new BMError(400, 'Convert how?');
        const sources = (Array.isArray(b.sources) ? b.sources : []).slice(0, 500);
        if (!sources.length) throw new BMError(400, 'Add a book first');
        const inputs = [];
        for (const s of sources) inputs.push(await resolveSource(s, me));
        for (const i of inputs) {
          const ext = extOf(i.name);
          if (kind === 'kcc' && !i.dir && !COMIC_IN.has(ext)) throw new BMError(415, `${i.label}: KCC takes comic archives (CBZ, CBR, CB7, ZIP, RAR, 7Z), PDF, EPUB and folders of pictures`);
          if (kind === 'calibre' && (i.dir || !BOOK_IN.has(ext))) throw new BMError(415, `${i.label}: Calibre can’t convert this kind of file`);
          if (kind === 'meta' && (i.dir || ![...META_FORMATS, 'cbz', 'zip'].includes(ext))) throw new BMError(415, `${i.label}: the details can’t be written into this kind of file`);
        }
        const options = kind === 'kcc' ? cleanKcc(b.options) : kind === 'calibre' ? cleanCalibre(b.options) : cleanMeta(b.options);
        if (kind === 'meta' && options.cover) await fsp.access(path.join(upDir, options.cover, 'upload.json')).catch(() => { throw new BMError(400, 'Upload the cover again'); });
        // Where the results go when they're ready.
        const d = b.deliver || {};
        const deliverTo = {};
        if (Array.isArray(d.kindle) && d.kindle.length) {
          const mine = ebooks.kindleDevices().map((x) => x.email.toLowerCase());
          if (!mine.length) throw new BMError(400, 'Set up Send to Kindle in Settings → Books first');
          const bad = d.kindle.find((e) => !mine.includes(String(e).toLowerCase()));
          if (bad) throw new BMError(400, `${bad} isn’t one of your Send-to-Kindle addresses`);
          deliverTo.kindle = d.kindle.map(String);
        }
        if (d.library) {
          if (!canChange) throw new BMError(403, 'Only admins and parents can add books to the shared library');
          if (!getLibraryFolder()) throw new BMError(400, 'Choose a books folder in Settings → Books first');
          deliverTo.library = { folder: str(d.library.folder, 300) };
        }
        if (d.files) {
          if (!filesEnabled() || !resolveShared) throw new BMError(403, 'Files isn’t set up for you');
          const abs = await resolveShared(d.files.root, String(d.files.path || ''));
          if (!(await fsp.stat(abs)).isDirectory()) throw new BMError(400, 'Choose a folder to save into');
          deliverTo.files = { abs, label: str(d.files.label || path.basename(abs), 200) };
        }
        if (d.replace) {
          if (kind !== 'meta' || !canChange || inputs[0].source.type !== 'library') throw new BMError(403, 'Only admins and parents can replace a library book with an edited one');
          deliverTo.replace = true;
        }
        const merge = kind === 'kcc' && Boolean(b.merge) && inputs.length > 1;
        const groups = merge || kind === 'meta' ? [inputs] : inputs.map((i) => [i]);
        if (kind === 'meta' && inputs.length > 1) throw new BMError(400, 'Edit the details of one book at a time');
        const kindle = deliverTo.kindle ? ebooks.kindleSettings() : null;
        const made = [];
        for (const g of groups) {
          const j = {
            id: newId(), kind, owner: me.id, ownerName: me.name || '', options, merge, inputs: g, deliver: Object.keys(deliverTo).length ? deliverTo : null,
            title: merge ? `${options.title || g[0].label} (${g.length} merged)` : kind === 'meta' ? `Details: ${g[0].label}` : g[0].label,
            status: 'queued', progress: 0, stage: 'Waiting', created: Date.now(), log: [],
            replaceable: kind === 'meta' && g[0].source.type === 'library' && canChange,
          };
          if (kindle) j._kindle = kindle;
          made.push(j);
          state.jobs.push(j);
        }
        await save(true);
        pump();
        return sendJson(res, 200, { jobs: made.map((j) => jobPublic(j, me)) });
      }
      let m = /^\/jobs\/([0-9a-f]{16})(?:\/(.+))?$/.exec(p);
      if (m) {
        const j = findJob(m[1], me);
        const act = m[2] || '';
        if (!act && req.method === 'GET') return sendJson(res, 200, { job: jobPublic(j, me), log: j.log || [] });
        if (!act && req.method === 'DELETE') {
          if (j.status === 'running') { j.status = 'cancelled'; j._proc?.kill(); }
          await removeJob(j);
          await save(true);
          return sendJson(res, 200, { ok: true });
        }
        if (act === 'cancel' && post) {
          if (j.status === 'queued' || j.status === 'running') {
            const was = j.status;
            j.status = 'cancelled';
            j.stage = 'Cancelled';
            j.finished = Date.now();
            log(j, 'Cancelled');
            if (was === 'running') j._proc?.kill();
            await save(true);
          }
          return sendJson(res, 200, { job: jobPublic(j, me) });
        }
        if (act === 'retry' && post) {
          if (j.status === 'running' || j.status === 'queued') throw new BMError(400, 'That job hasn’t finished');
          if (j.kind === 'pages') await workInfo(j.work, me);
          Object.assign(j, { status: 'queued', progress: 0, stage: 'Waiting', error: '', finished: null, delivered: [] });
          if (j.deliver?.kindle?.length) j._kindle = ebooks.kindleSettings();
          await save(true);
          pump();
          return sendJson(res, 200, { job: jobPublic(j, me) });
        }
        const o = /^out\/(\d+)(?:\/(kindle|library|files|replace))?$/.exec(act);
        if (o) {
          if (j.status !== 'done') throw new BMError(400, 'That job hasn’t finished');
          const n = Number(o[1]);
          const file = outFile(j, n);
          if (!o[2] && (req.method === 'GET' || req.method === 'HEAD')) return await sendFile(req, res, file, TYPES[extOf(j.outputs[n].name)] || 'application/octet-stream', j.outputs[n].name);
          if (!post) throw new BMError(405, 'Use POST');
          const b = await readJson(req);
          if (o[2] === 'kindle') {
            const to = Array.isArray(b.to) ? b.to.map(String) : [];
            if (mock) await new Promise((r) => setTimeout(r, 300));
            const r = await sendOut(j, n, to, ebooks.kindleSettings());
            return sendJson(res, 200, r);
          }
          if (o[2] === 'library') {
            if (!canChange) throw new BMError(403, 'Only admins and parents can add books to the shared library');
            return sendJson(res, 200, await toLibrary(j, n, { folder: b.folder }));
          }
          if (o[2] === 'replace') {
            if (!canChange) throw new BMError(403, 'Only admins and parents can change library books');
            return sendJson(res, 200, await replaceOriginal(j, n));
          }
          if (o[2] === 'files') {
            if (!filesEnabled() || !resolveShared) throw new BMError(403, 'Files isn’t set up for you');
            const dir = await resolveShared(b.root, String(b.path || ''));
            if (!(await fsp.stat(dir)).isDirectory()) throw new BMError(400, 'Choose a folder');
            return sendJson(res, 200, { name: await copyInto(file, dir, j.outputs[n].name) });
          }
        }
        throw new BMError(404, 'Not found');
      }
      // The page editor: a work folder with a book's pages (or several books', to merge them).
      if (p === '/work' && post) {
        const b = await readJson(req);
        const sources = (Array.isArray(b.sources) ? b.sources : []).slice(0, 200);
        if (!sources.length) throw new BMError(400, 'Add a comic first');
        const inputs = [];
        for (const s of sources) inputs.push(await resolveSource(s, me));
        const id = newId();
        const dir = path.join(workDir, id);
        await fsp.mkdir(path.join(dir, 'pages'), { recursive: true });
        try {
          const books = [];
          for (let k = 0; k < inputs.length; k++) {
            const pages = await unpack(inputs[k], path.join(dir, 'pages'), `b${k + 1}`);
            books.push({ label: inputs[k].label, name: inputs[k].name, source: inputs[k].source, pages });
          }
          const info = { owner: me.id, created: Date.now(), books, manga: Boolean(b.manga) };
          await fsp.writeFile(path.join(dir, 'work.json'), JSON.stringify(info));
          return sendJson(res, 200, { id, books });
        } catch (err) { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); throw err; }
      }
      m = /^\/work\/([0-9a-f]{16})(?:\/(page|save))?$/.exec(p);
      if (m) {
        const info = await workInfo(m[1], me);
        const dir = path.join(workDir, m[1]);
        if (!m[2] && req.method === 'GET') return sendJson(res, 200, { id: m[1], books: info.books });
        if (!m[2] && req.method === 'DELETE') { await fsp.rm(dir, { recursive: true, force: true }); return sendJson(res, 200, { ok: true }); }
        if (m[2] === 'page' && req.method === 'GET') {
          const name = path.basename(String(url.searchParams.get('name') || ''));
          const type = IMAGE_TYPES[extOf(name)];
          if (!type) throw new BMError(400, 'Not a page');
          const abs = path.join(dir, 'pages', name);
          const st = await fsp.stat(abs);
          res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
          return void await pipeline(fs.createReadStream(abs), res).catch(() => {});
        }
        // A page the browser drew (rotated, or one half of a spread).
        if (m[2] === 'page' && post) {
          const ext = pick(String(url.searchParams.get('ext') || ''), ['jpg', 'png', 'webp'], 'jpg');
          const name = `e-${newId()}.${ext}`;
          await receive(req, path.join(dir, 'pages', name), MAX_PAGE);
          await fsp.utimes(dir, new Date(), new Date()).catch(() => {});
          return sendJson(res, 200, { name });
        }
        if (m[2] === 'save' && post) {
          const b = await readJson(req);
          const have = new Set(await fsp.readdir(path.join(dir, 'pages')));
          const vols = (Array.isArray(b.volumes) ? b.volumes : []).slice(0, 200).map((v, k) => ({
            name: cleanName(v.name, 150) || `Volume ${k + 1}`,
            pages: (Array.isArray(v.pages) ? v.pages : []).map((x) => path.basename(String(x))).filter((x) => have.has(x)).slice(0, 20000),
            info: v.info ? cleanMeta(v.info) : null,
          })).filter((v) => v.pages.length);
          if (!vols.length) throw new BMError(400, 'There are no pages to save');
          const d = b.deliver || {};
          const deliverTo = {};
          if (d.library) {
            if (!canChange) throw new BMError(403, 'Only admins and parents can add books to the shared library');
            deliverTo.library = { folder: str(d.library.folder, 300) };
          }
          const first = info.books[0];
          if (d.replace) {
            if (!canChange || info.books.length !== 1 || vols.length !== 1 || first.source.type !== 'library') throw new BMError(403, 'Only one library book saved as one book can replace the original');
            deliverTo.replace = true;
          }
          const j = {
            id: newId(), kind: 'pages', owner: me.id, ownerName: me.name || '', work: m[1], options: { volumes: vols, format: 'cbz' }, merge: info.books.length > 1,
            inputs: info.books.map((x) => ({ label: x.label, name: x.name, source: x.source, abs: dir, dir: true })), deliver: Object.keys(deliverTo).length ? deliverTo : null,
            title: vols.length > 1 ? `${first.label}: ${vols.length} volumes` : `Pages: ${vols[0].name}`, status: 'queued', progress: 0, stage: 'Waiting', created: Date.now(), log: [],
            replaceable: info.books.length === 1 && vols.length === 1 && first.source.type === 'library' && canChange,
          };
          addJob(j);
          return sendJson(res, 200, { job: jobPublic(j, me) });
        }
      }
      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err.code === 'ENOENT') return sendJson(res, 404, { error: 'That file can’t be found' });
      if (!err.status) console.error('Book Manager:', err);
      if (res.headersSent) return res.end();
      return sendJson(res, err.status || 500, { error: err.status ? err.message : 'Book Manager had a problem' });
    }
  }

  return { handle, detect };
}

module.exports = { createBookManager, cleanKcc, kccArgs, cleanCalibre, calibreArgs, comicInfoXml, PROFILES };
