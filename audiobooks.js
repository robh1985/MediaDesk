// Audiobooks for the Books app: finding them among the library's files, reading their length,
// chapters, tags and cover with ffprobe, making copies browsers can play, and the tools that change
// them (joining a folder of tracks into one M4B with chapters, and writing details into the files).
//
// An audiobook is a folder of audio files, played in name order (disc folders such as "CD 1" and
// "CD 2" belong to the folder above them), or a single audio file at the top of a books folder.

'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

const AUDIO = new Set(['mp3', 'm4a', 'm4b', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wav', 'wma', 'aif', 'aiff', 'mka', 'ape', 'wv', 'webm']);
const isAudioName = (n) => AUDIO.has(String(n).split('.').pop().toLowerCase());
// Played by every current browser as they are; the rest are converted once (to AAC in .m4a).
const PLAYS_EVERYWHERE = new Set(['mp3', 'm4a', 'm4b', 'aac', 'wav', 'flac']);
// Played by Chrome, Edge and Firefox but not every Safari: the browser asks for a copy when it can't.
const PLAYS_MOST = new Set(['ogg', 'oga', 'opus', 'webm']);
const MIME = { mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm' };
const DISC = /^(cd|dis[ck]|part)\s*\d+$/i;
const COVER_NAMES = /^(cover|folder|front|poster|albumart(small|large)?)\.(jpe?g|png|webp)$/i;
const naturalSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function run(cmd, args, { timeout = 60e3, limit = 32 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    let out = [];
    let size = 0;
    let err = '';
    let child;
    try { child = spawn(cmd, args, { windowsHide: true }); } catch (e) { resolve({ code: -1, out: Buffer.alloc(0), err: e.message }); return; }
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', (d) => { size += d.length; if (size <= limit) out.push(d); });
    child.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: Buffer.alloc(0), err: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: Buffer.concat(out), err }); });
  });
}

// Group the audio files found under a books folder into audiobooks.
// files: relative paths (forward slashes). Returns [{ rel, dir, tracks: [rel…] }].
function groupAudio(files) {
  const byDir = new Map();
  for (const f of files) {
    if (!isAudioName(f)) continue;
    const parts = f.split('/');
    parts.pop();
    // "Book/CD 1/01.mp3" belongs to "Book".
    while (parts.length && DISC.test(parts[parts.length - 1])) parts.pop();
    const dir = parts.join('/');
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(f);
  }
  const out = [];
  for (const [dir, tracks] of byDir) {
    tracks.sort(naturalSort);
    // Files at the top of the folder are a book each.
    if (!dir) for (const t of tracks) out.push({ rel: t, dir: '', tracks: [t] });
    else out.push({ rel: dir, dir, tracks });
  }
  return out;
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// What ffprobe says about one audio file: length, codec, tags, chapters, and whether it has a picture.
async function probe(ffprobe, abs) {
  const r = await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', abs], { timeout: 60e3 });
  if (r.code !== 0) throw new Error(r.err.trim().split('\n').pop() || 'ffprobe couldn’t read this file');
  const j = JSON.parse(r.out.toString('utf8') || '{}');
  const audio = (j.streams || []).find((s) => s.codec_type === 'audio');
  const pic = (j.streams || []).find((s) => s.codec_type === 'video' && (s.disposition?.attached_pic || ['mjpeg', 'png'].includes(s.codec_name)));
  const tags = { ...(audio?.tags || {}), ...(j.format?.tags || {}) };
  return {
    duration: num(j.format?.duration) || num(audio?.duration),
    codec: audio?.codec_name || '', bitrate: num(j.format?.bit_rate), channels: audio?.channels || 0, sampleRate: num(audio?.sample_rate),
    tags,
    chapters: (j.chapters || []).map((c) => ({ title: String(c.tags?.title || '').trim(), start: num(c.start_time), end: num(c.end_time) })).filter((c) => c.end > c.start),
    picture: pic ? { index: pic.index, codec: pic.codec_name } : null,
  };
}

// The picture inside an audio file (most M4B and many MP3 files have one).
async function extractCover(ffmpeg, abs, picture, outBase) {
  if (!ffmpeg || !picture) return null;
  const ext = picture.codec === 'png' ? 'png' : 'jpg';
  const out = `${outBase}.${ext}`;
  const r = await run(ffmpeg, ['-v', 'error', '-y', '-i', abs, '-map', `0:${picture.index}`, '-frames:v', '1', '-c', 'copy', '-f', 'image2', out], { timeout: 60e3 });
  if (r.code === 0 && fs.existsSync(out) && fs.statSync(out).size > 100) return path.basename(out);
  // Some pictures can't be copied out as they are: make a JPEG instead.
  const r2 = await run(ffmpeg, ['-v', 'error', '-y', '-i', abs, '-map', `0:${picture.index}`, '-frames:v', '1', `${outBase}.jpg`], { timeout: 60e3 });
  return r2.code === 0 && fs.existsSync(`${outBase}.jpg`) ? path.basename(`${outBase}.jpg`) : null;
}

// Chapters for a book made of tracks: each file's own chapters (moved along by where the file
// starts), or one chapter per file named from its title tag or file name.
function chaptersOf(tracks) {
  const out = [];
  let at = 0;
  for (const t of tracks) {
    const d = t.duration || 0;
    if (t.chapters?.length > 1 || (tracks.length === 1 && t.chapters?.length)) {
      for (const c of t.chapters) out.push({ title: c.title || `Chapter ${out.length + 1}`, start: at + c.start, end: at + Math.min(c.end, d || c.end) });
    } else {
      const name = (tracks.length > 1 ? t.tags?.title : '') || path.basename(t.rel).replace(/\.[^.]+$/, '').replace(/^\d+(\s*[-._]\s*|\s+)(?=\S)/, '');
      out.push({ title: String(name || `Part ${out.length + 1}`).trim(), start: at, end: at + d });
    }
    at += d;
  }
  return out.filter((c, i) => c.end > c.start || i === 0).map((c, i) => ({ id: i, ...c }));
}

// Whether the browser can play a track as it is, and the copy it gets otherwise.
function playable(ext) {
  ext = String(ext).toLowerCase();
  if (PLAYS_EVERYWHERE.has(ext)) return { direct: true, mime: MIME[ext] };
  if (PLAYS_MOST.has(ext)) return { direct: true, mime: MIME[ext], maybe: true };
  return { direct: false, mime: 'audio/mp4' };
}

// A copy of one track browsers can play: AAC in an .m4a, made once and kept.
async function convertTrack(ffmpeg, abs, out) {
  if (!ffmpeg) throw Object.assign(new Error('ffmpeg is needed to play this kind of audio file. Install it on the MediaDesk server (see Settings → Books).'), { status: 503 });
  const part = `${out}.part.m4a`;
  const r = await run(ffmpeg, ['-v', 'error', '-y', '-i', abs, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', part], { timeout: 6 * 3600e3, limit: 1024 * 1024 });
  if (r.code !== 0) { await fsp.rm(part, { force: true }).catch(() => {}); throw Object.assign(new Error(`ffmpeg couldn’t convert this track (${r.err.trim().split('\n').pop() || 'unknown error'})`), { status: 422 }); }
  await fsp.rename(part, out);
  return out;
}

// --- Tools ------------------------------------------------------------------------------------

// ffmpeg's metadata file: the book's details and its chapters.
function ffmetadata(meta, chapters) {
  const esc = (s) => String(s ?? '').replace(/([=;#\\\n])/g, '\\$1');
  const lines = [';FFMETADATA1'];
  const tag = (k, v) => { if (v != null && String(v) !== '') lines.push(`${k}=${esc(v)}`); };
  tag('title', meta.title);
  tag('album', meta.title);
  tag('artist', (meta.authors || []).join(', '));
  tag('album_artist', (meta.authors || []).join(', '));
  tag('composer', (meta.narrators || []).join(', '));
  tag('genre', (meta.genres || []).join(', '));
  tag('date', meta.year);
  tag('publisher', meta.publisher);
  tag('comment', meta.description ? String(meta.description).slice(0, 4000) : '');
  tag('description', meta.description ? String(meta.description).slice(0, 4000) : '');
  if (meta.series?.[0]?.name) { tag('series', meta.series[0].name); tag('series-part', meta.series[0].seq); tag('grouping', meta.series[0].name); }
  tag('asin', meta.asin);
  tag('isbn', meta.isbn);
  tag('language', meta.language);
  tag('media_type', '2');
  for (const c of chapters || []) {
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(c.start * 1000)}`, `END=${Math.round(c.end * 1000)}`);
    tag('title', c.title);
  }
  return `${lines.join('\n')}\n`;
}

// Join a book's tracks into one M4B with chapters and the cover, beside them. The tracks are
// kept (moved into a "Tracks (before M4B)" folder only if asked). Progress goes to onProgress(0..1).
async function makeM4b(ffmpeg, { dir, tracks, meta, chapters, cover, bitrate = '96k', onProgress = () => {} }) {
  if (!ffmpeg) throw Object.assign(new Error('ffmpeg is needed to make an M4B. Install it on the MediaDesk server.'), { status: 503 });
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mediadesk-m4b-'));
  try {
    const listFile = path.join(tmp, 'list.txt');
    await fsp.writeFile(listFile, tracks.map((t) => `file '${t.abs.replace(/'/g, "'\\''")}'`).join('\n'));
    const metaFile = path.join(tmp, 'meta.txt');
    await fsp.writeFile(metaFile, ffmetadata(meta, chapters));
    const name = `${String(meta.title || path.basename(dir)).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, ' ').trim().slice(0, 150) || 'Audiobook'}.m4b`;
    const out = path.join(dir, name);
    const part = path.join(tmp, 'out.m4b');
    const total = tracks.reduce((s, t) => s + (t.duration || 0), 0) || 1;
    // AAC tracks are copied as they are; anything else is encoded.
    const copy = tracks.every((t) => t.codec === 'aac');
    const args = ['-v', 'error', '-y', '-progress', 'pipe:1', '-f', 'concat', '-safe', '0', '-i', listFile, '-i', metaFile];
    if (cover) args.push('-i', cover);
    args.push('-map', '0:a', '-map_metadata', '1', '-map_chapters', '1');
    if (cover) args.push('-map', '2:v', '-c:v', 'copy', '-disposition:v', 'attached_pic');
    args.push('-c:a', copy ? 'copy' : 'aac', ...(copy ? [] : ['-b:a', bitrate]), '-movflags', '+faststart', '-f', 'mp4', part);
    await new Promise((resolve, reject) => {
      const child = spawn(ffmpeg, args, { windowsHide: true });
      let err = '';
      child.stdout.on('data', (d) => { const m = /out_time_us=(\d+)/.exec(String(d)); if (m) onProgress(Math.min(0.99, Number(m[1]) / 1e6 / total)); });
      child.stderr.on('data', (d) => { if (err.length < 20000) err += d; });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(Object.assign(new Error(`ffmpeg couldn’t make the M4B (${err.trim().split('\n').pop() || code})`), { status: 422 }))));
    });
    let dest = out;
    for (let n = 2; fs.existsSync(dest); n++) dest = out.replace(/\.m4b$/, ` (${n}).m4b`);
    await fsp.copyFile(part, `${dest}.part`);
    await fsp.rename(`${dest}.part`, dest);
    onProgress(1);
    return dest;
  } finally { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}

// Write a book's details (and chapters, for a single file) into its audio files, through a copy
// that replaces each file only once it's written.
async function writeTags(ffmpeg, { tracks, meta, chapters, cover }) {
  if (!ffmpeg) throw Object.assign(new Error('ffmpeg is needed to write details into audio files. Install it on the MediaDesk server.'), { status: 503 });
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'mediadesk-tags-'));
  let done = 0;
  try {
    for (const [i, t] of tracks.entries()) {
      const ext = path.extname(t.abs).slice(1).toLowerCase();
      if (!['mp3', 'm4a', 'm4b', 'flac', 'ogg', 'opus'].includes(ext)) continue;
      const metaFile = path.join(tmp, `meta${i}.txt`);
      await fsp.writeFile(metaFile, ffmetadata(meta, tracks.length === 1 ? chapters : []));
      const part = `${t.abs}.mediadesk.${ext}`;
      const withCover = cover && ['mp3', 'm4a', 'm4b'].includes(ext);
      const args = ['-v', 'error', '-y', '-i', t.abs, '-i', metaFile];
      if (withCover) args.push('-i', cover);
      args.push('-map', '0:a', '-map_metadata', '1', '-map_chapters', tracks.length === 1 ? '1' : '0');
      if (withCover) args.push('-map', '2:v', '-c:v', ext === 'mp3' ? 'mjpeg' : 'copy', '-disposition:v', 'attached_pic');
      args.push('-c:a', 'copy');
      if (tracks.length > 1) args.push('-metadata', `title=${t.title || path.basename(t.abs).replace(/\.[^.]+$/, '')}`, '-metadata', `track=${i + 1}/${tracks.length}`);
      if (ext === 'mp3') args.push('-id3v2_version', '3');
      if (ext === 'm4b' || ext === 'm4a') args.push('-f', 'mp4', '-movflags', '+faststart');
      args.push(part);
      const r = await run(ffmpeg, args, { timeout: 3600e3, limit: 1024 * 1024 });
      if (r.code !== 0) { await fsp.rm(part, { force: true }).catch(() => {}); throw Object.assign(new Error(`ffmpeg couldn’t write ${path.basename(t.abs)} (${r.err.trim().split('\n').pop() || r.code})`), { status: 422 }); }
      await fsp.rename(part, t.abs);
      done++;
    }
    return done;
  } finally { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
}

module.exports = { AUDIO, isAudioName, groupAudio, probe, extractCover, chaptersOf, playable, convertTrack, makeM4b, writeTags, ffmetadata, COVER_NAMES, MIME, run };
