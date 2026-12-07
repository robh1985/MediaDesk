// The eBook Reader's library: one, shared by everyone. "Mine" is each person's own list of the
// books they like and want close at hand (a book's `mine`); books you add go on it.

export const baseOf = () => '';
// Where a new book goes: a folder of the library.
export const uploadUrl = (dest, name) => `/portal/ebooks/upload?${new URLSearchParams({ name, folder: String(dest || '').replace(/^mine:/, '') })}`;

export async function loadLibrary(api, refresh = false) {
  const lib = await api(`library${refresh ? '?refresh=1' : ''}`);
  const mine = new Set(lib.mine || []);
  return { ...lib, books: (lib.books || []).map((b) => ({ ...b, mine: mine.has(b.id) })) };
}

// Add a book to Mine, or take it off; returns the new list.
export async function setMine(api, lib, book, on) {
  const r = await api('mine', { method: 'POST', body: JSON.stringify({ id: book.id, on }) });
  lib.mine = r.mine;
  for (const b of lib.books) b.mine = r.mine.includes(b.id);
  return r.mine;
}

// The places a book can be added to, as [value, label] for a <select>.
export function destinations(lib) {
  return ['', ...(lib?.folders || [])].map((f) => [f, f ? `in ${f}` : 'in the books folder']);
}

// --- The Books app: helpers shared by the library, book pages and the player ---------------------

export const api = async (path, opts = {}) => {
  const res = await fetch(`/portal/ebooks/${path}`, { credentials: 'same-origin', ...opts, headers: { 'X-MediaDesk': '1', ...(opts.body && !(opts.body instanceof Blob) && !(opts.body instanceof File) ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
};
export const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

export const isAudio = (b) => b?.format === 'audio';
export const hasAudio = (b) => Boolean(b?.audio);
export const canRead = (b) => Boolean(b) && b.format !== 'audio';
export const KIND = (f) => (f === 'audio' ? 'audio' : f === 'pdf' ? 'pdf' : ['cbz', 'cbr', 'cb7', 'cbt'].includes(f) ? 'comic' : 'book');
export const listenKey = (b) => (b?.audio ? `a:${b.audio.id}` : null);

// Where someone is up to in a book: reading, listening, and which of them was more recent.
export function progressOf(b, reading = {}) {
  const r = b.format !== 'audio' ? reading[b.id] : null;
  const l = b.audio ? reading[`a:${b.audio.id}`] : null;
  const rp = r ? (r.finished ? 1 : r.progress || 0) : 0;
  const lp = l ? (l.finished ? 1 : l.progress || (l.duration ? (l.time || 0) / l.duration : 0)) : 0;
  const listenFirst = l && (!r || (l.at || 0) >= (r.at || 0));
  const at = Math.max(r?.at || 0, l?.at || 0);
  const finished = Boolean(r?.finished || l?.finished);
  return { read: r, listen: l, readPct: rp, listenPct: lp, pct: finished ? 1 : listenFirst ? lp : rp || lp, finished, started: rp > 0 || lp > 0 || Boolean(l?.time), at, listenFirst: Boolean(listenFirst) };
}

export function fmtTime(sec, { long = false } = {}) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const hh = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (long) return hh ? `${hh} h ${m} min` : m ? `${m} min` : `${s} s`;
  return hh ? `${hh}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
export function parseTime(text) {
  const parts = String(text).trim().split(':').map(Number);
  if (parts.some((x) => !Number.isFinite(x))) return null;
  return parts.reduce((acc, x) => acc * 60 + x, 0);
}
export const seriesLabel = (s) => (s?.name ? `${s.name}${s.seq ? ` #${s.seq}` : ''}` : '');
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const coverUrl = (b) => `/portal/ebooks/cover/${b.id}?v=${b.coverV || Math.floor(b.modified || 0)}`;
