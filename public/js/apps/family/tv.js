// TV mode: the organizer on a TV (Nvidia Shield, Google TV, Fire TV and other TV browsers), driven
// by the remote. The arrow keys (the D-pad) move between everything on the screen, OK/Enter presses
// it, Back closes whatever is open (then goes back to the start page), the text is sized for the
// couch, and the screen is kept on so the photo frame shows instead of the TV's own screensaver.
//
// It turns on by itself in TV browsers, can be forced on or off for one device with ?tv=1 / ?tv=0
// (?tv=auto goes back to automatic), and in Settings → General → TV on the organizer's own page.
// Only the organizer's own page (/family) uses it: inside MediaDesk the arrow keys belong to the desktop.

import { toast } from '../../ui.js';

const MODE_KEY = 'mediadesk.family.tv';
const SIZE_KEY = 'mediadesk.family.tvSize';
export const TV_MODES = [['auto', 'Automatic (on for TV browsers)'], ['on', 'On'], ['off', 'Off']];
export const TV_SIZES = [['smaller', 'Smaller'], ['auto', 'Automatic'], ['large', 'Large'], ['largest', 'Largest']];

const TV_UA = /\b(Android ?TV|GoogleTV|Google TV|SHIELD|AFT[A-Z]\w*|BRAVIA|SMART-?TV|SmartTV|Tizen|Web0S|webOS|CrKey|HbbTV|AppleTV|Roku|Chromecast)\b/i;

const get = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const put = (k, v, d) => { try { if (!v || v === d) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage blocked */ } };

export const tvSetting = () => get(MODE_KEY, 'auto');
export const tvSize = () => get(SIZE_KEY, 'auto');
export function setTvSetting(v) { put(MODE_KEY, v, 'auto'); applyTv(); }
export function setTvSize(v) { put(SIZE_KEY, v, 'auto'); applyTv(); }

// A TV browser: its name says so, or there's nothing to point with at all (no touch, no mouse).
export function looksLikeTv() {
  if (TV_UA.test(navigator.userAgent || '')) return true;
  try { return !matchMedia('(any-pointer: fine), (any-pointer: coarse)').matches && matchMedia('(any-pointer: none)').matches; } catch { return false; }
}
export const tvWanted = () => (tvSetting() === 'auto' ? looksLikeTv() : tvSetting() === 'on');
export const tvOn = () => document.documentElement.classList.contains('fam-tv');

// ?tv=1, ?tv=0 or ?tv=auto in the address: kept on this device.
export function tvFromAddress(params) {
  const v = params.get('tv');
  if (v === null) return;
  setTvSetting(['1', 'on', 'true', 'yes'].includes(v) ? 'on' : ['0', 'off', 'false', 'no'].includes(v) ? 'off' : 'auto');
}

// The organizer registers what Back does once nothing is open (go to the start page).
const hooks = { back: null };
export function tvHooks(h) { Object.assign(hooks, h); }

let started = false;
let meta = null;
let metaDefault = '';
let observer = null;

// Turn TV mode on or off to match the setting (and redo the text size).
export function applyTv() {
  const on = tvWanted();
  document.documentElement.classList.toggle('fam-tv', on);
  sizeText(on);
  if (on && !started) start();
  else if (!on && started) stop();
}

// --- Text size ------------------------------------------------------------------------------
// TV browsers lay pages out on a narrow "CSS" screen and scale it up (often 960 px across a 1080p
// TV). The viewport's width picks that scale: a narrower page means bigger text. Never below 780 px,
// so the organizer keeps its big-screen layout instead of the phone's.
function sizeText(on) {
  meta ||= document.querySelector('meta[name=viewport]');
  if (!meta) return;
  metaDefault ||= meta.getAttribute('content') || '';
  const across = Math.max(screen.width || 0, innerWidth || 0) || 1280;
  const size = tvSize();
  let w = 0;
  if (on) {
    if (size === 'smaller') w = Math.min(Math.round(across * 1.25), 1600);
    else if (size === 'large') w = Math.max(780, Math.round(Math.min(across, 1280) / 1.2));
    else if (size === 'largest') w = 780;
    else if (across > 1280) w = 1280; // Automatic: a TV that reports its full 1920 px gets 1.5× text.
  }
  meta.setAttribute('content', w ? `width=${w}, viewport-fit=cover` : metaDefault);
}

// --- Moving with the arrow keys -------------------------------------------------------------

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
// Things on top of the page, topmost first. The remote only moves inside the topmost one.
const LAYERS = ['.dialog-overlay', '.context-menu', '.fam-emoji-pop', '.fam-shop', '.fam-sleep', '.fam-frame', '.fam-bk', '.fam-cook', '.fam-overlay', '.fam-drawer:not([hidden])'];
const DIRS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

const shown = (el) => {
  if (!el.isConnected || el.closest('[hidden], [inert]')) return false;
  if (el.checkVisibility && !el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 || r.height > 0;
};

export function topLayer() {
  for (const sel of LAYERS) {
    const all = [...document.querySelectorAll(sel)].filter(shown);
    if (all.length) return all[all.length - 1];
  }
  return null;
}
const scopeOf = () => topLayer() || document.getElementById('family') || document.body;

// Where something is on the screen. A switch's real checkbox is hidden: use its label.
function rectOf(el) {
  const r = el.getBoundingClientRect();
  if (r.width * r.height >= 4) return r;
  return (el.closest('label') || el).getBoundingClientRect();
}

function candidates(scope) {
  const list = [...scope.querySelectorAll(FOCUSABLE)].filter((el) => shown(el) && rectOf(el).width * rectOf(el).height >= 4);
  // A layer that takes focus itself (the photo frame, sleep) counts too.
  if (scope.matches?.(FOCUSABLE) && !list.length) list.push(scope);
  return list;
}

// The nearest thing in that direction: first beyond the current edge, lined up counts more than
// close but off to the side.
function nearest(from, dir, list) {
  const a = rectOf(from);
  const acx = (a.left + a.right) / 2;
  const acy = (a.top + a.bottom) / 2;
  const score = (strict) => {
    let best = null;
    let bestScore = Infinity;
    for (const el of list) {
      if (el === from || el.contains(from) || from.contains(el)) continue;
      const b = rectOf(el);
      const bcx = (b.left + b.right) / 2;
      const bcy = (b.top + b.bottom) / 2;
      let along;
      let side;
      let overlap;
      if (dir === 'down' || dir === 'up') {
        along = dir === 'down' ? b.top - a.bottom : a.top - b.bottom;
        if (strict ? along < -2 : (dir === 'down' ? bcy <= acy + 1 : bcy >= acy - 1)) continue;
        overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        side = overlap > 0 ? 0 : -overlap;
        side += Math.abs(bcx - acx) * 0.05;
      } else {
        along = dir === 'right' ? b.left - a.right : a.left - b.right;
        if (strict ? along < -2 : (dir === 'right' ? bcx <= acx + 1 : bcx >= acx - 1)) continue;
        overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        side = overlap > 0 ? 0 : -overlap;
        side += Math.abs(bcy - acy) * 0.05;
      }
      const s = Math.max(0, along) + side * 2.5;
      if (s < bestScore) { bestScore = s; best = el; }
    }
    return best;
  };
  return score(true) || score(false);
}

// What had focus last in each layer (and on the page under them): where focus goes back to when a
// layer closes or a redraw takes the focused button away. Kept with where it was and what it said,
// to find the same button again after a redraw.
const ROOT = {};
const lastIn = new WeakMap();
const keyOf = (layer) => layer || ROOT;
const labelOf = (el) => `${el.tagName}|${el.className}|${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 80)}`;
const centre = (el) => { const r = rectOf(el); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }; };

function remembered(scopeLayer, list) {
  const info = lastIn.get(keyOf(scopeLayer));
  if (!info) return null;
  if (list.includes(info.el)) return info.el;
  const same = list.filter((el) => labelOf(el) === info.label);
  let pick = null;
  let best = Infinity;
  for (const el of same.length ? same : list) {
    const c = centre(el);
    const d = Math.hypot(c.x - info.at.x, c.y - info.at.y);
    if (d < best) { best = d; pick = el; }
  }
  return pick;
}

// Where to start when nothing has focus yet: what was last used here, the chosen section, or the
// first thing in reading order.
function startingPoint(scope, list) {
  const layer = topLayer();
  const auto = scope.querySelector('[autofocus]');
  if (auto && list.includes(auto)) return auto;
  const back = remembered(layer, list);
  if (back) return back;
  const picked = list.find((el) => el.matches('.fam-rail .fam-rail-btn.on'));
  if (picked && !layer) return picked;
  // Reading order, but not a sheet's × (OK there would close it straight away).
  const order = [...list].sort((x, y) => { const a = rectOf(x); const b = rectOf(y); return Math.abs(a.top - b.top) > 8 ? a.top - b.top : a.left - b.left; });
  return order.find((el) => !el.matches('[aria-label^="Close"]')) || order[0];
}

function focusEl(el) {
  if (!el) return;
  try { el.focus({ preventScroll: true, focusVisible: true }); } catch { el.focus(); }
  el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

// Text boxes keep the arrow keys while there's text to move through.
function keepsArrows(el, dir) {
  if (el instanceof HTMLTextAreaElement) {
    const at = el.selectionStart ?? 0;
    if (dir === 'up') return el.value.lastIndexOf('\n', at - 1) !== -1;
    if (dir === 'down') return el.value.indexOf('\n', el.selectionEnd ?? 0) !== -1;
    return dir === 'left' ? at > 0 : (el.selectionEnd ?? 0) < el.value.length;
  }
  if (el instanceof HTMLInputElement) {
    if (dir === 'up' || dir === 'down') return el.type === 'range' || el.type === 'number';
    let start = null;
    try { start = el.selectionStart; } catch { /* no caret on this type */ }
    if (start === null) return el.type === 'range';
    return dir === 'left' ? start > 0 || el.selectionEnd > 0 : el.selectionEnd < el.value.length;
  }
  return false;
}

let wasTop = null;
function onKeyCapture() { wasTop = topLayer(); }

function onKey(e) {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  // The Back button, where the browser hands it to the page.
  if (e.key === 'GoBack' || e.key === 'BrowserBack' || e.keyCode === 4) {
    e.preventDefault();
    back();
    return;
  }
  const dir = DIRS[e.key];
  if (!dir || e.defaultPrevented) return;
  // A key that just woke the photo frame or sleep screen does nothing else.
  if (wasTop && !wasTop.isConnected) return;
  const scope = scopeOf();
  const list = candidates(scope);
  if (!list.length) return;
  const cur = document.activeElement;
  if (!cur || cur === document.body || !scope.contains(cur) || !list.includes(cur)) {
    e.preventDefault();
    focusEl(startingPoint(scope, list));
    return;
  }
  if (keepsArrows(cur, dir)) return;
  e.preventDefault();
  const next = nearest(cur, dir, list);
  if (next) focusEl(next);
  else {
    // Nothing further that way: scroll what's there instead, so long pages can still be read.
    const vertical = dir === 'up' || dir === 'down';
    const by = (dir === 'up' || dir === 'left' ? -1 : 1) * 160;
    for (let box = cur.parentElement; box && box !== document.body; box = box.parentElement) {
      const o = getComputedStyle(box)[vertical ? 'overflowY' : 'overflowX'];
      if (!/(auto|scroll)/.test(o) || (vertical ? box.scrollHeight <= box.clientHeight : box.scrollWidth <= box.clientWidth)) continue;
      box.scrollBy(vertical ? { top: by, behavior: 'smooth' } : { left: by, behavior: 'smooth' });
      break;
    }
  }
}

function onFocusIn(e) {
  if (!(e.target instanceof Element)) return;
  const layer = topLayer();
  if (layer && !layer.contains(e.target)) return;
  lastIn.set(keyOf(layer), { el: e.target, at: centre(e.target), label: labelOf(e.target) });
}

// --- Back -------------------------------------------------------------------------------------

// Close the topmost thing, or go back to the start page. Returns true if it did something.
function closeTop() {
  const layer = topLayer();
  if (layer) {
    if (layer.matches('.fam-emoji-pop')) {
      const btn = layer.previousElementSibling;
      layer.remove();
      btn?.focus();
      return true;
    }
    if (layer.matches('.fam-sleep, .fam-frame')) { layer.click(); return true; }
    // Everything else closes with Esc; failing that, its close button.
    const target = layer.contains(document.activeElement) ? document.activeElement : layer;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
    if (layer.isConnected && shown(layer)) {
      const close = layer.querySelector('[aria-label^="Close"], .fam-shop-done, .dialog-actions .btn:first-child');
      close?.click();
    }
    return true;
  }
  return Boolean(hooks.back?.());
}

let leaving = false;
const back = () => closeTop();

// Back in TV browsers is the browser's own back: keep one extra page in the history, and when it's
// used, close something and put it back. With nothing left to close, the next Back leaves.
function guard() {
  if (history.state?.famTv) return;
  history.pushState({ ...(history.state || {}), famTv: 1 }, '');
}
function onPop() {
  if (leaving) return;
  if (back()) { guard(); return; }
  leaving = true;
  toast('Press Back again to leave the organizer', { timeout: 3000 });
  setTimeout(() => { leaving = false; guard(); }, 3000);
}

// --- Focus that went missing ------------------------------------------------------------------
// Lists redraw when something changes (ticking off a chore), which takes the focused button away;
// closing a sheet takes away what had focus in it. Put focus back on the same thing (or the nearest
// one), back where it was before the sheet opened, or into anything that opens.
let lastTop = null;
let pending = false;

function check() {
  pending = false;
  if (!tvOn()) return;
  const layer = topLayer();
  const scope = scopeOf();
  const cur = document.activeElement;
  const opened = Boolean(layer) && layer !== lastTop;
  lastTop = layer;
  const inScope = cur && cur !== document.body && scope.contains(cur);
  if (inScope && (!opened || layer.contains(cur))) return;
  if (opened && layer.matches('.fam-frame, .fam-sleep')) return;
  const list = candidates(scope);
  if (list.length) focusEl(startingPoint(scope, list));
}
const soon = () => { if (!pending) { pending = true; requestAnimationFrame(() => setTimeout(check, 30)); } };

// --- Keeping the screen on --------------------------------------------------------------------
// The Screen Wake Lock needs https; over plain http on the home network, a tiny silent video that
// never ends does the same in Android TV browsers.
const BLANK_WEBM = 'data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAH9EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggEeTbuMU6uEHFO7a1OsggHn7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAwV0GNTGF2ZjYwLjE2LjEwMESJiECfQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYhJFx4twpDi65yBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhDuaygDgibCBELqBEJqBAhJUw2f8c3OgY8CAZ8iaRaOHRU5DT0RFUkSHjUxhdmY2MC4xNi4xMDBzc9ZjwItjxYhJFx4twpDi62fIoUWjh0VOQ09ERVJEh5RMYXZjNjAuMzEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDIuMDAwMDAwMDAwAB9DtnXD54EAo6OBAACAEAIAnQEqEAAQAABHCIWFiJmEiAICAAwNYAD+/6tQgKOZgQPoALEBAAEQEAAYADA/9AwAAAD+/6tQgBxTu2uRu4+zgQC3iveBAfGCAZ/wgQM=';
let lock = null;
let video = null;
async function keepAwake() {
  if (document.visibilityState !== 'visible' || !tvOn()) return;
  if (navigator.wakeLock && window.isSecureContext) {
    try { lock = await navigator.wakeLock.request('screen'); return; } catch { /* fall back to the video */ }
  }
  if (!video) {
    video = document.createElement('video');
    Object.assign(video, { muted: true, loop: true, playsInline: true, src: BLANK_WEBM });
    video.setAttribute('playsinline', '');
    video.setAttribute('aria-hidden', 'true');
    video.className = 'fam-tv-awake';
    document.body.append(video);
  }
  video.play().catch(() => {});
}
function letSleep() {
  try { lock?.release(); } catch { /* already gone */ }
  lock = null;
  video?.remove();
  video = null;
}
const onVisible = () => { if (document.visibilityState === 'visible') keepAwake(); };
// Autoplay may wait for the first key press.
const onFirstKey = () => { keepAwake(); };

// --- On and off -------------------------------------------------------------------------------

function start() {
  started = true;
  addEventListener('keydown', onKeyCapture, true);
  addEventListener('keydown', onKey);
  addEventListener('keydown', onFirstKey, { once: true, capture: true });
  addEventListener('popstate', onPop);
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('visibilitychange', onVisible);
  observer = new MutationObserver(soon);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  guard();
  keepAwake();
  soon();
}

function stop() {
  started = false;
  removeEventListener('keydown', onKeyCapture, true);
  removeEventListener('keydown', onKey);
  removeEventListener('keydown', onFirstKey, { capture: true });
  removeEventListener('popstate', onPop);
  document.removeEventListener('focusin', onFocusIn);
  document.removeEventListener('visibilitychange', onVisible);
  observer?.disconnect();
  observer = null;
  letSleep();
}
