// The Books app's Stats: time spent listening and reading (today, this week, all time, your streak),
// the last two weeks as bars, the year as a calendar of squares, books finished, the books you
// spent most time with, and recent listening and reading sessions.

import { h, clear } from '../../ui.js';
import { api, fmtTime, plural } from './library.js';

const DAY = 86400e3;
const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const mins = (s) => (s >= 3600 ? fmtTime(s, { long: true }) : `${Math.round(s / 60)} min`);

export async function statsPage(shelf) {
  const data = await api(`stats?tz=${new Date().getTimezoneOffset()}`);
  const days = data.days || {};
  const total = (d) => (days[d]?.listen || 0) + (days[d]?.read || 0);
  const today = new Date();
  const sumDays = (n) => { let l = 0; let r = 0; for (let i = 0; i < n; i++) { const d = days[key(new Date(today - i * DAY))]; l += d?.listen || 0; r += d?.read || 0; } return { l, r }; };
  const all = Object.values(days).reduce((a, d) => ({ l: a.l + d.listen, r: a.r + d.read }), { l: 0, r: 0 });
  // Streak: days in a row with any listening or reading, up to today (or yesterday).
  let streak = 0;
  for (let i = total(key(today)) ? 0 : 1; i < 3650; i++) { if (total(key(new Date(today - i * DAY))) >= 60) streak++; else break; }
  const year = today.getFullYear();
  const finishedYear = (data.finished || []).filter((f) => new Date(f.at).getFullYear() === year);
  const w = sumDays(7);
  const t = sumDays(1);
  const tile = (label, value, sub = '') => h('div', { class: 'bk-tile' }, h('span', { class: 'bk-tile-label' }, label), h('b', { class: 'bk-tile-value' }, value), sub ? h('span', { class: 'muted small' }, sub) : null);

  // The last 14 days: listening and reading stacked, one bar per day.
  const tip = h('div', { class: 'bk-tip', hidden: true });
  const last = Array.from({ length: 14 }, (_, i) => { const d = new Date(today - (13 - i) * DAY); return { d, l: days[key(d)]?.listen || 0, r: days[key(d)]?.read || 0 }; });
  const max = Math.max(600, ...last.map((x) => x.l + x.r));
  const showTip = (e, html) => { tip.hidden = false; clear(tip, ...html); const r = e.currentTarget.closest('.bk-chart').getBoundingClientRect(); tip.style.left = `${Math.min(r.width - 170, Math.max(0, e.clientX - r.left - 80))}px`; tip.style.top = `${Math.max(0, e.clientY - r.top - 70)}px`; };
  const bars = h('div', { class: 'bk-bars' }, last.map((x) => h('div', { class: 'bk-barcol', tabindex: '0', 'aria-label': `${x.d.toLocaleDateString()}: ${mins(x.l)} listening, ${mins(x.r)} reading`,
    onpointerenter: (e) => showTip(e, [h('b', {}, x.d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })), h('div', {}, h('i', { class: 'bk-sw listen' }), `Listening ${mins(x.l)}`), h('div', {}, h('i', { class: 'bk-sw read' }), `Reading ${mins(x.r)}`)]),
    onpointermove: (e) => { const r = e.currentTarget.closest('.bk-chart').getBoundingClientRect(); tip.style.left = `${Math.min(r.width - 170, Math.max(0, e.clientX - r.left - 80))}px`; },
    onpointerleave: () => { tip.hidden = true; } },
  h('div', { class: 'bk-barstack' },
    x.r ? h('i', { class: 'bk-seg read', style: { height: `${(x.r / max) * 100}%` } }) : null,
    x.l ? h('i', { class: 'bk-seg listen', style: { height: `${(x.l / max) * 100}%` } }) : null),
  h('span', { class: 'bk-barlabel' }, x.d.toLocaleDateString(undefined, { weekday: 'narrow' })))));
  const chart = h('div', { class: 'bk-chart' },
    h('div', { class: 'bk-chart-head' }, h('h3', {}, 'The last two weeks'), h('div', { class: 'bk-legend' }, h('span', {}, h('i', { class: 'bk-sw listen' }), 'Listening'), h('span', {}, h('i', { class: 'bk-sw read' }), 'Reading'))),
    h('div', { class: 'bk-plot' }, h('span', { class: 'bk-axis-top muted small' }, mins(max)), bars), tip);

  // The year: a square per day, darker for more time.
  const start = new Date(today - 364 * DAY);
  start.setDate(start.getDate() - start.getDay());
  const cells = [];
  for (let d = new Date(start); d <= today; d = new Date(d.getTime() + DAY)) {
    const s = total(key(d));
    const lvl = s <= 0 ? 0 : s < 900 ? 1 : s < 1800 ? 2 : s < 3600 ? 3 : 4;
    cells.push(h('i', { class: `bk-cell l${lvl}`, title: `${d.toLocaleDateString()}: ${s ? mins(s) : 'nothing'}` }));
  }
  const heat = h('div', { class: 'bk-chart' }, h('div', { class: 'bk-chart-head' }, h('h3', {}, 'The past year'),
    h('div', { class: 'bk-legend' }, 'Less ', [0, 1, 2, 3, 4].map((l) => h('i', { class: `bk-cell l${l}` })), ' More')), h('div', { class: 'bk-heat' }, cells));

  const book = (x) => { const b = shelf.byId(x.id); return h('button', { class: 'bk-statrow', onclick: () => b && shelf.go({ name: 'book', id: b.id }) }, h('span', {}, h('b', {}, x.title || b?.title || 'Book'), h('span', { class: 'muted small' }, ` ${x.author || b?.author || ''}`)), h('span', { class: 'muted small' }, x.text)); };
  return h('div', { class: 'bk-stats' },
    h('h2', { class: 'bk-pagetitle' }, 'Your listening and reading'),
    h('div', { class: 'bk-tiles' },
      tile('Today', mins(t.l + t.r), t.l || t.r ? `${mins(t.l)} listening · ${mins(t.r)} reading` : ''),
      tile('This week', mins(w.l + w.r), `${mins(w.l)} listening · ${mins(w.r)} reading`),
      tile('Streak', plural(streak, 'day'), 'in a row with 1 min or more'),
      tile(`Finished in ${year}`, plural(finishedYear.length, 'book'), `${finishedYear.filter((f) => f.kind === 'listen').length} listened · ${finishedYear.filter((f) => f.kind === 'read').length} read`),
      tile('All time', mins(all.l + all.r), `${mins(all.l)} listening · ${mins(all.r)} reading`)),
    chart, heat,
    h('div', { class: 'bk-statcols' },
      h('section', {}, h('h3', {}, 'Most time with'), (data.books || []).length ? (data.books || []).slice(0, 10).map((x) => book({ ...x, text: mins(x.listen + x.read) })) : h('p', { class: 'muted small' }, 'Nothing yet.')),
      h('section', {}, h('h3', {}, 'Finished'), (data.finished || []).length ? data.finished.slice(0, 15).map((x) => book({ ...x, text: `${x.kind === 'listen' ? '🎧' : '📖'} ${x.at ? new Date(x.at).toLocaleDateString() : ''}` })) : h('p', { class: 'muted small' }, 'Books you finish, or mark as finished, show up here.'))),
    h('section', {}, h('h3', {}, 'Recent sessions'), (data.recent || []).length ? h('table', { class: 'bk-sessions' }, h('tbody', {}, data.recent.slice(0, 30).map((x) => h('tr', {},
      h('td', {}, x.kind === 'listen' ? '🎧' : '📖'), h('td', {}, x.title), h('td', { class: 'muted' }, new Date(x.start).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })), h('td', { class: 'muted' }, mins(x.seconds)))))) : h('p', { class: 'muted small' }, 'Time is counted while an audiobook plays, and while a book is open and you’re turning pages.')));
}
