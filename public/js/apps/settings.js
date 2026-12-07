// Settings: a page per app (connection, notifications, preferences), plus general options.

import { sharesSection } from '../netshares-ui.js';
import { LEAGUES } from '../scores.js';
import { h, clear, toast, toastError, spinner, confirmDialog, contextMenu, debounce } from '../ui.js';
import { icon, appIcon } from '../icons.js';
import { portal, state, radarr, sonarr, nzbget, jellyfin, isConfigured } from '../api.js';
import { applyAppearance, appearance, APPEARANCE_DEFAULTS, WALLPAPERS, ACCENTS, WALLPAPER_FITS, useCustomWallpaper, setWallpaperFromFile } from '../desktop.js';
import { pickFile } from '../fileapi.js';
import { layout, updateDock, updateDesktop, resetLayout, PLACEABLE_EXCLUDE } from '../layout.js';
import { getApps } from '../wm.js';
import { SCREENSAVERS } from '../savers.js';
import * as screensaver from '../screensaver.js';
import { renderAccount, renderUsers } from './users-settings.js';

const SERVICES = {
  radarr: { name: 'Radarr', port: 7878, hint: 'Radarr → Settings → General → Security → API Key' },
  sonarr: { name: 'Sonarr', port: 8989, hint: 'Sonarr → Settings → General → Security → API Key' },
  nzbget: { name: 'NZBGet', port: 6789, hint: 'NZBGet → Settings → Security → ControlUsername / ControlPassword' },
  jellyfin: { name: 'Jellyfin', port: 8096, hint: 'Jellyfin → Dashboard → API Keys → +' },
  pikvm: { name: 'PiKVM', port: 443, hint: 'the PiKVM web login (user admin unless you changed it). MediaDesk signs in for you; the password stays on the MediaDesk server.' },
  plex: { name: 'Plex', port: 32400, hint: 'easiest is “Sign in with Plex” above. To paste a token instead: in Plex Web open any movie → ⋯ → Get Info → View XML, and copy X-Plex-Token from the address bar.' },
};

const NOTIFICATIONS = {
  radarr: [['notifyImported', 'A movie finishes downloading'], ['notifyGrabbed', 'A release is grabbed (sent to the downloader)'], ['notifyHealth', 'Radarr reports a problem']],
  sonarr: [['notifyImported', 'An episode finishes downloading'], ['notifyGrabbed', 'A release is grabbed (sent to the downloader)'], ['notifyHealth', 'Sonarr reports a problem']],
  nzbget: [['notifyComplete', 'A download finishes'], ['notifyFailed', 'A download fails']],
  jellyfin: [['notifyPlayback', 'Someone starts watching something']],
  pikvm: [],
  plex: [['notifyPlayback', 'Someone starts watching something'], ['notifyAdded', 'New movies or episodes are added']],
};

// Colours that tell General's parts apart: on their tab, their menu entry and their page.
const PART_COLORS = { general: '#3b82f6', notifications: '#f59e0b', menubar: '#22c55e', appearance: '#ec4899', dock: '#8b5cf6', screensaver: '#14b8a6' };

// Where a page's settings are kept, shown at the top of the page.
const SCOPES = {
  device: { label: 'Saved on this device', icon: icon.disk, help: 'Kept in this browser only, so your phone and computer can be set up differently.' },
  everyone: { label: 'Saved for everyone', icon: icon.globe, help: 'Kept on the MediaDesk server and used on every device, for everyone.' },
  account: { label: 'Saved to your account', icon: icon.user, help: 'Kept on the MediaDesk server with your account, so it follows you to every device.' },
};

export const settingsApp = {
  id: 'settings', name: 'Settings', icon: appIcon.settings, size: [980, 680], description: 'Apps, connections & appearance',
  open(win, opts = {}) {
    const page = (id, label, ic, render, extra = {}) => ({ id, label, icon: ic, render, ...extra });
    const appIconSmall = (svc) => `<span class="settings-nav-app">${appIcon[svc]}</span>`;
    // Admins set MediaDesk up; everyone has their own account, appearance and desktop.
    const admin = !state.me || state.me.role === 'admin';
    const has = (a) => !state.me || state.me.allowed.includes(a);
    const signIn = Boolean(state.config?.auth);
    const part = (id, label, ic, render, extra) => page(id, label, ic, render, { color: PART_COLORS[id], ...extra });
    // General comes first and holds the everyday options as its parts, each with its own colour.
    const general = [
      admin ? part('general', 'Connections', icon.heartPulse, renderConnections, { desc: 'Test every app’s connection', scope: 'everyone', keys: 'test status connected server' }) : null,
      admin ? part('notifications', 'Notifications', icon.bell, renderNotifications, { desc: 'Pop-ups and app badges', scope: 'everyone', keys: 'popups pop-ups toast badge count bell alerts' }) : null,
      admin ? part('menubar', 'Menu bar', icon.bolt, renderMenuBar, { desc: 'Live sports scores', scope: 'everyone', keys: 'scores nfl nba nhl mlb football basketball hockey baseball teams sports' }) : null,
      part('appearance', 'Appearance', icon.image, renderAppearance, { desc: 'Theme, accent colour, wallpaper', scope: 'device', keys: 'theme dark light mode accent color colour wallpaper background picture widgets icons motion transparency window positions' }),
      part('dock', 'Dock & Desktop', icon.grid, renderDockPage, { desc: 'Dock size, position and apps', scope: 'device', keys: 'dock magnification autohide hide position desktop icons groups apps title bar' }),
      part('screensaver', 'Screensaver', icon.moon, renderScreensaver, { desc: 'Screensaver, delay and lock', scope: admin ? 'everyone' : 'account', keys: 'screen saver lock password idle toasters matrix maze pipes 3d text' }),
    ].filter(Boolean);
    const svcKeys = { radarr: 'movies', sonarr: 'tv shows series episodes', nzbget: 'downloads usenet', jellyfin: 'media server playback', pikvm: 'kvm remote keyboard video', plex: 'media server sign in token libraries' };
    const svcDesc = { radarr: 'Connection, alerts and movies', sonarr: 'Connection, alerts and shows', nzbget: 'Connection, alerts and downloads', jellyfin: 'Connection and playback', pikvm: 'Connection and sign-in', plex: 'Sign-in, alerts and libraries' };
    const services = admin ? Object.keys(SERVICES).map((svc) => page(svc, SERVICES[svc].name, appIconSmall(svc), (c) => renderApp(c, svc),
      { desc: svcDesc[svc], scope: 'everyone', keys: `${svcKeys[svc]} url api key address connection`, service: svc, setUp: Boolean(state.config.services?.[svc]?.configured) })) : [];
    const apps = [
      ...services,
      admin ? page('music', 'Music', appIconSmall('music'), renderMusic, { desc: 'Music library folder', scope: 'everyone', keys: 'songs albums library folder' }) : null,
      admin ? page('files', 'Files', appIconSmall('files'), renderFiles, { desc: 'Shared folders, shares and cloud', scope: 'everyone', keys: 'folders network shares smb nfs webdav cloud google drive onedrive icloud dropbox usb 7-zip archive' }) : null,
      admin ? page('console', 'The Game Console', appIconSmall('console'), renderConsole, { desc: 'Games folder', scope: 'everyone', keys: 'games roms emulator' }) : null,
      has('roms') && (admin || state.config?.canUpdate) ? page('roms', 'ROM Manager', appIconSmall('roms'), (c) => import('./roms.js').then((m) => m.renderRomsSettings(c, { section })), { desc: 'DAT, ROM and ToSort folders', scope: 'everyone', keys: 'roms dat no-intro redump mame tosort romvault collection fix' }) : null,
      has('bookmanager') ? page('bookmanager', 'Book Manager', appIconSmall('bookmanager'), (c) => import('./bookmanager/bookmanager.js').then((m) => m.renderBookManagerSettings(c, { section })), { desc: 'Kindle Comic Converter, KindleGen and jobs', scope: 'everyone', keys: 'bookmanager book manager kcc kindle comic converter manga convert kindlegen kfx calibre' }) : null,
      admin ? page('ebooks', 'Books', appIconSmall('ebooks'), renderEbooks, { desc: 'Books and audiobooks folders, Match and Send to Kindle', scope: 'everyone', keys: 'ebooks audiobooks kindle calibre library audible google match ffmpeg' })
        : has('ebooks') ? page('ebooks', 'Books', appIconSmall('ebooks'), renderMyKindle, { desc: 'Send to Kindle', scope: 'account', keys: 'ebooks books kindle email' }) : null,
    ].filter(Boolean);
    // Apps not connected yet wait under "Set up more apps", so the list shows what's in use.
    const ready = apps.filter((p) => !p.service || p.setUp);
    const notReady = apps.filter((p) => p.service && !p.setUp);
    const layout = settingsLayout([
      { id: 'general', label: 'General', icon: icon.sliders, parts: general },
      signIn ? page('account', 'My account', icon.user, renderAccount, { desc: 'Name, password and sign-in', scope: 'account', keys: 'profile password passkey two-step 2fa avatar colour log out' }) : null,
      admin ? page('users', 'Users', icon.users, renderUsers, { desc: 'Accounts and app access', scope: 'everyone', keys: 'accounts invite people roles admin access' }) : null,
      apps.length ? { heading: 'Apps' } : null,
      ...ready,
      notReady.length ? { more: 'Set up more apps', pages: notReady } : null,
      { heading: '' },
      page('about', 'About', icon.heartPulse, renderAbout, { desc: 'Version, updates, shortcuts and reload', keys: 'version update upgrade github keyboard shortcuts reload log out restart' }),
    ].filter(Boolean), { initial: opts.tab, services: Object.keys(SERVICES).filter((s) => services.some((p) => p.id === s)) });
    win.body.append(h('div', { class: 'settings' }, layout.root));
    win.on('reopen', (o) => { if (o?.tab) layout.show(o.tab); });
  },
};

// The open Settings window's hooks: the page's one "Saved" tick, and connection results for the
// dots beside each app in the menu.
let flashSaved = () => {};
let connResults = () => {};

// Settings' pages are listed in a menu: pinned on the left when the window is wide enough, otherwise
// a drawer that slides in from the left behind the ☰ button. An entry with `parts` (General) is a
// page whose parts show as coloured tabs along its top and indented under it in the menu;
// `{ heading }` labels a group, and `{ more, pages }` folds pages away behind one button.
function settingsLayout(entries, { initial, services = [] } = {}) {
  const pageBox = h('div', { class: 'settings-page' });
  const content = h('div', { class: 'app-content settings-pages' });
  const pages = [];
  for (const e of entries) {
    if (e.parts) e.parts.forEach((p) => pages.push({ ...p, parent: e }));
    else if (e.pages) pages.push(...e.pages);
    else if (!('heading' in e)) pages.push(e);
  }
  const buttons = new Map();
  const dots = new Map();
  let current = null;
  let cleanup = null;
  const history = [];

  // The bar along the top of every page: ☰ (when the menu isn't pinned), Back, the "Saved" tick
  // and where this page's settings are kept.
  const menuBtn = h('button', { class: 'btn btn-icon settings-menu-btn', title: 'All settings', 'aria-label': 'Show all settings', 'aria-expanded': 'false', html: icon.menu, onclick: () => openDrawer() });
  const backBtn = h('button', { class: 'btn btn-sm settings-back', hidden: true, onclick: () => goBack() });
  const saved = h('span', { class: 'settings-saved', 'aria-live': 'polite' }, h('span', { html: icon.check }), 'Saved');
  const scopeTag = h('span', { class: 'settings-scope small' });
  const bar = h('div', { class: 'settings-bar' }, menuBtn, backBtn, h('span', { class: 'settings-bar-gap' }), saved, scopeTag);
  content.append(bar, pageBox);

  const label = (p) => (p.parent ? `${p.parent.label} › ${p.label}` : p.label);
  const navBtn = (p, cls = '') => {
    const dot = p.service ? h('span', { class: 'settings-nav-dot', title: 'Checking…' }) : null;
    if (dot) dots.set(p.service, dot);
    const b = h('button', { class: `nav-item settings-nav-item ${cls}`, style: p.color ? { '--sc': p.color } : null, dataset: { search: `${p.label} ${p.desc || ''} ${p.keys || ''} ${p.parent?.label || ''}`.toLowerCase() }, onclick: () => { closeDrawer(); show(p.id); } },
      h('span', { class: 'nav-icon', html: p.icon || '' }),
      h('span', { class: 'settings-nav-text' }, h('span', { class: 'settings-nav-label' }, p.label), p.desc ? h('span', { class: 'settings-nav-desc' }, p.desc) : null),
      dot);
    buttons.set(p.id, b);
    return b;
  };
  const search = h('input', { class: 'input settings-search', type: 'search', placeholder: 'Search settings', 'aria-label': 'Search settings', spellcheck: 'false' });
  const noMatch = h('p', { class: 'small muted settings-nomatch', hidden: true }, 'No settings match.');
  const list = h('nav', { class: 'settings-drawer-list', 'aria-label': 'Settings' });
  let moreBox = null;
  for (const e of entries) {
    if (e.parts) {
      const head = h('button', { class: 'nav-item settings-nav-group', onclick: () => { closeDrawer(); show(e.parts[0].id); } }, h('span', { class: 'nav-icon', html: e.icon }), h('span', {}, e.label));
      buttons.set(`group:${e.id}`, head);
      list.append(h('div', { class: 'settings-nav-section' }, head, h('div', { class: 'settings-nav-parts' }, e.parts.map((p) => navBtn(p, 'settings-nav-part')))));
    } else if (e.pages) {
      const inner = h('div', { class: 'settings-nav-more-list', hidden: true }, e.pages.map((p) => navBtn(p)));
      const toggle = h('button', { class: 'nav-item settings-nav-more', 'aria-expanded': 'false', onclick: () => {
        inner.hidden = !inner.hidden;
        toggle.setAttribute('aria-expanded', String(!inner.hidden));
      } }, h('span', { class: 'nav-icon', html: icon.plus }), h('span', { class: 'settings-nav-text' }, h('span', { class: 'settings-nav-label' }, `${e.more} (${e.pages.length})`), h('span', { class: 'settings-nav-desc' }, 'Not connected yet')));
      moreBox = { inner, toggle };
      list.append(h('div', { class: 'settings-nav-section' }, toggle, inner));
    } else if ('heading' in e) list.append(e.heading ? h('div', { class: 'settings-nav-heading' }, e.heading) : h('div', { class: 'settings-nav-sep' }));
    else list.append(navBtn(e));
  }
  list.append(noMatch);

  // Search: keep the entries whose name, description or keywords match every word typed.
  const filter = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    list.classList.toggle('searching', words.length > 0);
    let any = false;
    list.querySelectorAll('.settings-nav-item').forEach((b) => {
      const hit = words.every((w) => b.dataset.search.includes(w));
      b.hidden = words.length > 0 && !hit;
      if (hit) any = true;
    });
    list.querySelectorAll('.settings-nav-section').forEach((s) => { s.hidden = words.length > 0 && !s.querySelector('.settings-nav-item:not([hidden])'); });
    if (moreBox) moreBox.inner.hidden = words.length ? false : moreBox.toggle.getAttribute('aria-expanded') !== 'true';
    noMatch.hidden = !words.length || any;
  };
  search.addEventListener('input', filter);
  search.addEventListener('keydown', (e) => {
    // preventDefault: otherwise the Enter also presses ☰, which has the focus once the menu closes.
    if (e.key === 'Enter') { e.preventDefault(); list.querySelector('.settings-nav-item:not([hidden])')?.click(); }
    if (e.key === 'Escape' && search.value) { e.stopPropagation(); search.value = ''; filter(); }
  });

  const closeBtn = h('button', { class: 'btn btn-icon settings-drawer-close', 'aria-label': 'Close', title: 'Close', html: icon.x, onclick: () => closeDrawer() });
  const panel = h('div', { class: 'settings-drawer-panel', 'aria-label': 'All settings' },
    h('div', { class: 'settings-drawer-head' }, h('span', {}, 'Settings'), closeBtn),
    h('div', { class: 'settings-search-row' }, search),
    list);
  const drawer = h('div', { class: 'settings-drawer', hidden: true, onkeydown: (e) => { if (e.key === 'Escape' && !pinned) { e.stopPropagation(); closeDrawer(); } } },
    h('div', { class: 'settings-drawer-shade', onclick: () => closeDrawer() }), panel);

  // Wide windows keep the menu pinned open on the left; narrow ones (and phones) use the drawer.
  let pinned = false;
  let openedBy = null;
  let isOpen = false;
  function setPinned(on) {
    if (on === pinned) return;
    pinned = on;
    root.classList.toggle('pinned', on);
    isOpen = false;
    drawer.classList.remove('open');
    drawer.hidden = !on;
    panel.setAttribute('role', on ? 'navigation' : 'dialog');
    if (on) panel.removeAttribute('aria-modal'); else panel.setAttribute('aria-modal', 'true');
  }
  function openDrawer() {
    if (pinned) return;
    openedBy = document.activeElement;
    isOpen = true;
    drawer.hidden = false;
    menuBtn.setAttribute('aria-expanded', 'true');
    // Slide in on the next frame, unless it was closed again in the meantime.
    requestAnimationFrame(() => drawer.classList.toggle('open', isOpen));
    (buttons.get(current) || list.querySelector('.nav-item'))?.focus({ preventScroll: true });
  }
  function closeDrawer() {
    if (pinned || !isOpen) return;
    isOpen = false;
    drawer.classList.remove('open');
    menuBtn.setAttribute('aria-expanded', 'false');
    setTimeout(() => { if (!isOpen && !pinned) drawer.hidden = true; }, 230);
    if (openedBy?.isConnected) openedBy.focus({ preventScroll: true });
  }

  flashSaved = () => {
    saved.classList.add('show');
    clearTimeout(saved.timer);
    saved.timer = setTimeout(() => saved.classList.remove('show'), 1600);
  };
  connResults = (res) => {
    for (const [svc, dot] of dots) {
      const r = res?.[svc];
      if (!r) continue;
      dot.className = `settings-nav-dot ${r.ok ? 'ok' : 'bad'}`;
      dot.title = r.ok ? 'Connected' : `Not connected: ${r.error || ''}`;
    }
  };

  function goBack() {
    const id = history.pop();
    if (id) show(id, { back: true });
  }

  function show(id, { back = false } = {}) {
    const p = pages.find((x) => x.id === id) || pages[0];
    // A finished search is cleared, so the whole menu shows again.
    if (search.value) { search.value = ''; filter(); }
    if (!back && current && current !== p.id) { history.push(current); if (history.length > 20) history.shift(); }
    current = p.id;
    buttons.forEach((b, key) => b.classList.toggle('active', key === p.id || key === `group:${p.parent?.id}`));
    if (moreBox && moreBox.inner.contains(buttons.get(p.id))) { moreBox.inner.hidden = false; moreBox.toggle.setAttribute('aria-expanded', 'true'); }
    const prev = pages.find((x) => x.id === history[history.length - 1]);
    backBtn.hidden = !prev;
    if (prev) { clear(backBtn, h('span', { class: 'settings-back-arrow' }, '←'), h('span', { class: 'settings-back-text' }, h('span', { class: 'settings-back-to' }, 'Back to '), prev.label)); backBtn.title = `Back to ${label(prev)}`; }
    const scope = SCOPES[p.scope];
    scopeTag.hidden = !scope;
    if (scope) { clear(scopeTag, h('span', { html: scope.icon }), scope.label); scopeTag.title = scope.help; }
    saved.classList.remove('show');
    content.style.setProperty('--sc', p.color || 'var(--accent)');
    if (typeof cleanup === 'function') cleanup();
    clear(pageBox);
    content.scrollTop = 0;
    const nav = { show };
    if (p.parent) {
      // General: its title, then its parts as coloured tabs, then the chosen part.
      const body = h('div', { class: 'settings-part' });
      pageBox.append(
        h('div', { class: 'pane-header' }, h('h2', {}, p.parent.label)),
        p.parent.parts.length > 1 ? h('div', { class: 'settings-tabs', role: 'tablist' }, p.parent.parts.map((x) =>
          h('button', { class: `settings-tab ${x.id === p.id ? 'active' : ''}`, style: { '--sc': x.color }, role: 'tab', 'aria-selected': String(x.id === p.id), onclick: () => show(x.id) },
            h('span', { class: 'settings-tab-icon', html: x.icon }), x.label))) : null,
        body);
      cleanup = p.render(body, nav);
      // On a phone the tabs scroll sideways: bring the chosen one into view.
      pageBox.querySelector('.settings-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else cleanup = p.render(pageBox, nav);
  }

  const root = h('div', { class: 'app-layout settings-layout' }, drawer, content);
  // Pin the menu when the window is wide enough for it and the page side by side.
  const ro = new ResizeObserver(() => { if (root.clientWidth) setPinned(root.clientWidth >= 760); });
  ro.observe(root);
  show(initial);
  if (services.length) portal.test().then((res) => connResults(res)).catch(() => {});
  return { root, show, refresh: () => show(current), destroy: () => { ro.disconnect(); if (typeof cleanup === 'function') cleanup(); } };
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

const prefs = (app) => state.config.appSettings?.[app] || {};
const connected = (version) => `Connected${version ? ` · ${/^\d/.test(version) ? 'v' : ''}${version}` : ''}`;

// Preferences save as soon as they change; one "Saved" tick shows at the top of the page.
async function savePref(app, patch) {
  try {
    state.config = await portal.saveConfig({ appSettings: { [app]: patch } });
    dispatchEvent(new CustomEvent('mediadesk:prefs', { detail: { app } }));
    flashSaved();
  } catch (err) { toastError(err, 'Could not save'); }
}

function section(title, ...children) {
  return h('section', { class: 'settings-section' }, h('h3', { class: 'section-title' }, title), ...children);
}

// "Reset this page" at the foot of a page, after a confirmation.
function resetRow(what, message, run) {
  return h('div', { class: 'settings-reset' }, h('button', { class: 'btn', onclick: async () => {
    if (!(await confirmDialog({ title: `Reset ${what}?`, message, confirm: 'Reset', danger: true }))) return;
    await run();
    flashSaved();
    toast(`${what} reset`);
  } }, h('span', { html: icon.refresh }), 'Reset this page'));
}

function toggle(app, key, label, help) {
  const input = h('input', { type: 'checkbox', checked: prefs(app)[key] });
  input.addEventListener('change', () => savePref(app, { [key]: input.checked }));
  return h('label', { class: 'pref-row' }, input, h('span', {}, h('span', {}, label), help ? h('span', { class: 'small muted pref-help' }, help) : null));
}

function select(app, key, label, options, _sec, { numeric = false, help } = {}) {
  const el = h('select', { class: 'input' }, options.map(([v, l]) => h('option', { value: v, selected: String(prefs(app)[key]) === String(v) }, l)));
  el.addEventListener('change', () => savePref(app, { [key]: numeric ? Number(el.value) : el.value }));
  return h('label', { class: 'pref-row pref-select' }, h('span', {}, h('span', {}, label), help ? h('span', { class: 'small muted pref-help' }, help) : null), el);
}

// ---------------------------------------------------------------------------
// General: Connections, Notifications, Menu bar
// ---------------------------------------------------------------------------

const demoNotice = () => (state.config.mock ? h('div', { class: 'notice' }, 'Demo mode: connections and folders can’t be changed, but preferences can be tried out until the demo restarts.') : null);

function renderConnections(container, nav) {
  const statusList = h('div', { class: 'conn-list' });
  container.append(demoNotice(),
    section('Connections',
      h('p', { class: 'small muted' }, 'Click an app to change its connection. Each app’s page is also under Apps in the menu.'),
      statusList,
      h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => testAll() }, h('span', { html: icon.heartPulse }), 'Test all connections'))));

  const testAll = async () => {
    clear(statusList, Object.entries(SERVICES).map(([svc, s]) => h('div', { class: 'conn-row' }, h('span', { class: 'service-icon', html: appIcon[svc] }), s.name, h('span', { class: 'conn-status' }, h('span', { class: 'spinner sm' })))));
    try {
      const res = await portal.test();
      connResults(res);
      clear(statusList, Object.entries(SERVICES).map(([svc, s]) => {
        const r = res[svc];
        return h('button', { class: 'conn-row', title: `${s.name} settings`, onclick: () => nav.show(svc) },
          h('span', { class: 'service-icon', html: appIcon[svc] }), s.name,
          h('span', { class: 'conn-status' }, h('span', { class: `dot ${r.ok ? 'ok' : 'bad'}` }), r.ok ? connected(r.version) : r.error));
      }));
    } catch (err) { toastError(err); }
  };
  testAll();
}

function renderNotifications(container) {
  const popups = h('input', { type: 'checkbox', checked: prefs('general').actionPopups !== false });
  popups.addEventListener('change', () => savePref('general', { actionPopups: popups.checked }));
  container.append(demoNotice(),
    section('Pop-ups',
      h('label', { class: 'pref-row' }, popups, h('span', {}, h('span', {}, 'Show a pop-up to confirm things I do'),
        h('span', { class: 'small muted pref-help' }, 'For example “Movie added” or “Downloads paused”. Errors always pop up.')))),
    section('App badges',
      h('p', { class: 'small muted' }, 'Things that happen in your apps, such as a finished download, add to the number on that app’s icon instead of popping up. Opening the app clears its number, and the bell in the menu bar lists everything. MediaDesk keeps counting even when no browser is open. Choose what counts on each app’s page.')));
}

function renderMenuBar(container) {
  // Live scores in the menu bar: each league on or off, and only some teams.
  const leagueRow = ([l, name]) => {
    const on = h('input', { type: 'checkbox', checked: prefs('general')[`${l}Scores`] !== false });
    const teams = h('input', { class: 'input sc-teams', value: prefs('general')[`${l}Teams`] || '', placeholder: { nfl: 'All teams — or e.g. KC, BUF', nba: 'All teams — or e.g. BOS, LAL', nhl: 'All teams — or e.g. TOR, EDM', mlb: 'All teams — or e.g. NYY, LAD' }[l], spellcheck: 'false', autocapitalize: 'characters', disabled: !on.checked, 'aria-label': `${name} teams` });
    on.addEventListener('change', () => { teams.disabled = !on.checked; savePref('general', { [`${l}Scores`]: on.checked }); });
    teams.addEventListener('change', () => { const v = teams.value.toUpperCase().split(/[^A-Za-z]+/).filter(Boolean).join(', '); teams.value = v; savePref('general', { [`${l}Teams`]: v }); });
    return h('div', { class: 'pref-row sc-row', dataset: { league: l } }, h('label', { class: 'sc-on' }, on, h('span', {}, `Show live ${name} scores`)), teams);
  };
  container.append(demoNotice(),
    section('Live scores',
      h('p', { class: 'small muted' }, 'While games are on, each one shows in turn in the menu bar with the teams’ logos and scores. Click the score for the day’s games. Type team abbreviations to show only their games there (blank for every game).'),
      LEAGUES.map(leagueRow)));
}

// ---------------------------------------------------------------------------
// Per-app pages
// ---------------------------------------------------------------------------

function renderApp(container, svc) {
  const meta = SERVICES[svc];
  const conn = state.config.services[svc];
  const status = h('span', { class: 'conn-status' });
  container.append(
    h('div', { class: 'pane-header' }, h('span', { class: 'settings-app-icon', html: appIcon[svc] }), h('h2', {}, meta.name), status),
    connectionSection(svc, status));

  let notif;
  if (NOTIFICATIONS[svc].length) {
    notif = section('Notifications',
      h('p', { class: 'small muted' }, `Count these on the ${meta.name} icon:`),
      NOTIFICATIONS[svc].map(([key, label]) => toggle(svc, key, label, null, () => notif)));
    container.append(notif);
  }

  const prefsBox = h('div', {});
  container.append(prefsBox);
  if (!conn.configured) {
    prefsBox.append(h('p', { class: 'muted small' }, `Connect ${meta.name} to see its other settings.`));
  } else {
    prefsBox.append(spinner('Loading options…'));
    ({ radarr: arrPrefs, sonarr: arrPrefs, nzbget: nzbgetPrefs, jellyfin: jellyfinPrefs, plex: plexPrefs, pikvm: pikvmPrefs })[svc](prefsBox, svc)
      .catch((err) => clear(prefsBox, h('p', { class: 'small muted' }, `Couldn’t load ${meta.name}’s options: ${err.message}`)));
  }

  portal.test().then((res) => {
    const r = res[svc];
    clear(status, h('span', { class: `dot ${r.ok ? 'ok' : 'bad'}` }), r.ok ? connected(r.version) : r.error);
    if (r.warning) status.parentElement.after(h('div', { class: 'notice' }, r.warning));
  }).catch(() => {});
}

function connectionSection(svc, statusEl) {
  const meta = SERVICES[svc];
  const c = state.config.services[svc];
  const locked = state.config.mock;
  const f = {};
  const field = (key, label, attrs = {}) => {
    f[key] = h('input', { class: 'input', value: attrs.value ?? c[key] ?? '', ...attrs, disabled: locked });
    return h('label', { class: 'field' }, h('span', {}, label), f[key]);
  };
  const save = h('button', { class: 'btn btn-primary', disabled: locked }, h('span', { html: icon.check }), 'Save & reconnect');
  const sec = section('Connection',
    svc === 'plex' ? plexSignInBox(statusEl) : null,
    h('div', { class: 'field-grid' },
      field('url', 'Server URL (as seen by the MediaDesk server)', { placeholder: svc === 'pikvm' ? 'https://192.168.1.50' : `http://192.168.1.10:${meta.port}` }),
      field('publicUrl', 'Browser URL for “Open in…” links (optional)', { placeholder: 'Same as server URL' }),
      svc === 'nzbget' || svc === 'pikvm' ? [
        field('username', 'Username', { placeholder: svc === 'pikvm' ? 'admin' : 'nzbget' }),
        field('password', 'Password', { type: 'password', value: '', placeholder: c.hasPassword ? '•••••••• (unchanged)' : '' }),
      ] : field('apiKey', svc === 'plex' ? 'Plex token' : 'API key', { type: 'password', value: '', placeholder: c.hasApiKey ? '•••••••• (unchanged)' : svc === 'plex' ? 'Paste a Plex token' : 'Paste API key', autocomplete: 'off' })),
    svc === 'pikvm' ? h('label', { class: 'pref-row' }, f.verifyTls = h('input', { type: 'checkbox', checked: Boolean(c.verifyTls), disabled: locked }),
      h('span', {}, h('span', {}, 'Verify the certificate'), h('span', { class: 'small muted pref-help' }, 'Leave off unless your PiKVM has a certificate this server trusts — PiKVM uses its own self-signed one by default.'))) : null,
    h('div', { class: 'small muted' }, `Where to find it: ${meta.hint}`),
    h('div', { class: 'btn-row' }, save));
  save.onclick = async () => {
    save.disabled = true;
    try {
      state.config = await portal.saveConfig({ services: { [svc]: Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.value])) } });
      const r = (await portal.test())[svc];
      clear(statusEl, h('span', { class: `dot ${r.ok ? 'ok' : 'bad'}` }), r.ok ? connected(r.version) : r.error);
      toast(`${meta.name} saved`, { body: 'Reloading to reconnect…', type: 'success' });
      setTimeout(() => location.reload(), 1200);
    } catch (err) { toastError(err, 'Could not save'); save.disabled = false; }
  };
  return sec;
}

async function arrPrefs(box, svc) {
  const api = svc === 'radarr' ? radarr : sonarr;
  const noun = svc === 'radarr' ? 'movies' : 'series';
  const [profiles, roots] = await Promise.all([api.get('qualityprofile'), api.get('rootfolder')]);
  let add, cal;
  add = section(`Adding ${noun}`,
    select(svc, 'qualityProfileId', 'Quality profile', [[0, 'Last one I used'], ...profiles.map((p) => [p.id, p.name])], () => add, { numeric: true }),
    select(svc, 'rootFolder', 'Root folder', [['', 'Last one I used'], ...roots.map((r) => [r.path, r.path])], () => add),
    svc === 'radarr'
      ? select(svc, 'minimumAvailability', 'Minimum availability', [['announced', 'Announced'], ['inCinemas', 'In cinemas'], ['released', 'Released']], () => add,
        { help: 'When Radarr starts looking for a release.' })
      : select(svc, 'monitor', 'Episodes to monitor', [['all', 'All episodes'], ['future', 'Future episodes'], ['missing', 'Missing episodes'], ['existing', 'Existing episodes'],
        ['firstSeason', 'First season'], ['latestSeason', 'Latest season'], ['pilot', 'Pilot episode'], ['none', 'None']], () => add),
    svc === 'sonarr' ? toggle(svc, 'seasonFolder', 'Use season folders', null, () => add) : null,
    toggle(svc, 'searchOnAdd', 'Start searching as soon as it’s added', null, () => add));
  cal = section('Calendar',
    select(svc, 'calendarDays', 'Show upcoming releases for', [[7, '1 week'], [14, '2 weeks'], [28, '4 weeks'], [60, '2 months']], () => cal, { numeric: true }));
  clear(box, add, cal);
}

async function nzbgetPrefs(box) {
  const conf = await nzbget('config');
  const cats = conf.filter((o) => /^Category\d+\.Name$/.test(o.Name) && o.Value).map((o) => o.Value);
  let add, bar;
  add = section('Adding NZBs',
    select('nzbget', 'defaultCategory', 'Default category', [['', 'No category'], ...cats.map((c) => [c, c])], () => add),
    select('nzbget', 'defaultPriority', 'Default priority', [[0, 'Normal'], [50, 'High'], [100, 'Very high'], [900, 'Force'], [-50, 'Low'], [-100, 'Very low']], () => add, { numeric: true }));
  bar = section('Menu bar',
    toggle('nzbget', 'speedInMenuBar', 'Show download speed in the menu bar', null, () => bar));
  clear(box, add, bar);
}

async function jellyfinPrefs(box) {
  const users = await jellyfin.get('Users');
  const current = state.config.services.jellyfin.userId || '';
  const userSel = h('select', { class: 'input', disabled: state.config.mock },
    h('option', { value: '' }, 'First administrator (automatic)'),
    users.map((u) => h('option', { value: u.Id, selected: u.Id === current }, `${u.Name}${u.Policy?.IsAdministrator ? ' (admin)' : ''}`)));
  let browse, home, desk;
  userSel.addEventListener('change', async () => {
    try {
      state.config = await portal.saveConfig({ services: { jellyfin: { userId: userSel.value } } });
      state.jellyfinUser = null;
      savePref('jellyfin', {}, browse.status);
    } catch (err) { toastError(err, 'Could not save'); }
  });
  browse = section('Browsing',
    h('label', { class: 'pref-row pref-select' }, h('span', {}, h('span', {}, 'Browse as'),
      h('span', { class: 'small muted pref-help' }, 'Whose watched status, favourites and “Continue watching” MediaDesk shows.')), userSel));
  home = section('Home screen rows',
    toggle('jellyfin', 'rowResume', 'Continue watching', null, () => home),
    toggle('jellyfin', 'rowNextUp', 'Next up', null, () => home),
    toggle('jellyfin', 'rowLatest', 'Recently added', null, () => home));
  desk = section('Desktop',
    toggle('jellyfin', 'nowPlayingWidget', 'Show the Now playing widget', null, () => desk));
  clear(box, browse, home, desk);
}

// Sign in with Plex: Plex's own sign-in page approves MediaDesk, then you pick the server and the
// address MediaDesk should use to reach it. The token is kept on the MediaDesk server.
function plexSignInBox(statusEl) {
  const box = h('div', { class: 'plex-signin' });
  const start = h('button', { class: 'btn btn-primary plex-signin-btn' }, h('span', { html: appIcon.plex }), 'Sign in with Plex');
  const note = h('div', { class: 'small muted' }, 'Opens plex.tv in a new tab. After you approve MediaDesk, choose your server here.');
  box.append(h('div', { class: 'btn-row' }, start), note);
  start.onclick = async () => {
    start.disabled = true;
    // Open the tab straight away (in the click) so pop-up blockers allow it.
    const tab = window.open('about:blank', '_blank');
    try {
      const pin = await portal.plexPin();
      if (tab && pin.authUrl !== 'about:blank') tab.location = pin.authUrl;
      else if (tab) tab.close();
      clear(note, h('span', { class: 'spinner sm' }), ' Waiting for you to approve MediaDesk on plex.tv… ',
        pin.authUrl !== 'about:blank' ? h('a', { href: pin.authUrl, target: '_blank', rel: 'noopener' }, 'Open the sign-in page') : null);
      const began = Date.now();
      let r;
      while (box.isConnected && Date.now() - began < 10 * 60e3) {
        r = await portal.plexPinStatus(pin.id);
        if (r.done) break;
        await new Promise((res) => setTimeout(res, 2000));
      }
      if (!r?.done) throw new Error('Sign-in timed out. Try again.');
      chooseServer(pin.id, r.servers);
    } catch (err) {
      tab?.close();
      toastError(err, 'Plex sign-in failed');
      clear(note, 'Opens plex.tv in a new tab. After you approve MediaDesk, choose your server here.');
      start.disabled = false;
    }
  };
  const chooseServer = (pinId, servers) => {
    if (!servers.length) {
      clear(note, 'Signed in, but this Plex account has no servers. Sign in with the account that owns (or was shared) your server.');
      start.disabled = false;
      return;
    }
    const serverSel = h('select', { class: 'input' }, servers.map((s) => h('option', { value: s.id }, `${s.name}${s.owned ? '' : ' (shared with you)'}`)));
    const uriSel = h('select', { class: 'input' });
    const custom = h('input', { class: 'input', placeholder: 'Or type an address, e.g. http://192.168.1.20:32400' });
    const fill = () => {
      const s = servers.find((x) => x.id === serverSel.value);
      // Local addresses first: the MediaDesk server is usually on the same network as Plex.
      const list = [...s.connections].sort((a, b) => (b.local - a.local) || (a.relay - b.relay));
      clear(uriSel, list.map((c) => h('option', { value: c.uri }, `${c.uri}${c.local ? ' · local' : c.relay ? ' · relay (slow)' : ' · remote'}`)));
    };
    serverSel.onchange = fill;
    fill();
    const use = h('button', { class: 'btn btn-primary' }, h('span', { html: icon.check }), 'Use this server');
    use.onclick = async () => {
      use.disabled = true;
      try {
        state.config = await portal.plexUse({ pin: pinId, server: serverSel.value, uri: custom.value.trim() || uriSel.value });
        const t = (await portal.test()).plex;
        clear(statusEl, h('span', { class: `dot ${t.ok ? 'ok' : 'bad'}` }), t.ok ? connected(t.version) : t.error);
        if (!t.ok) { toastError(new Error(t.error), 'Signed in, but MediaDesk can’t reach that address'); use.disabled = false; return; }
        if (t.warning) {
          // Signed in, but not with full access: say so here rather than reloading past it.
          clear(box, h('div', { class: 'notice' }, t.warning));
          toast('Plex connected, with limited access', { body: 'Reload the page when you’re done.', type: 'warning' });
          return;
        }
        toast('Plex connected', { body: 'Reloading…', type: 'success' });
        setTimeout(() => location.reload(), 1200);
      } catch (err) { toastError(err, 'Could not save'); use.disabled = false; }
    };
    clear(box,
      h('div', { class: 'small' }, 'Signed in to Plex. Choose your server and the address the MediaDesk server should use to reach it:'),
      h('div', { class: 'field-grid' },
        h('label', { class: 'field' }, h('span', {}, 'Server'), serverSel),
        h('label', { class: 'field' }, h('span', {}, 'Address'), uriSel),
        h('label', { class: 'field' }, h('span', {}, 'Custom address (optional)'), custom)),
      h('div', { class: 'btn-row' }, use));
  };
  return box;
}

async function pikvmPrefs(box) {
  let use;
  use = section('Using PiKVM',
    select('pikvm', 'video', 'Screen', [['stream', 'Live video (MJPEG stream)'], ['snapshots', 'Pictures, a few a second (for slow links or proxies that block streams)']], () => use),
    toggle('pikvm', 'confirmPower', 'Ask before power actions', 'Shut down, force off and reset ask first.', () => use));
  clear(box, use);
}

async function plexPrefs(box) {
  const { serverInfo } = await import('./plex-common.js');
  const info = await serverInfo(true);
  let account, home, play, desk;
  account = section('Server',
    h('div', { class: 'pref-row' }, h('span', {}, h('span', {}, info.friendlyName || 'Plex Media Server'),
      h('span', { class: 'small muted pref-help' }, [`Version ${info.version || '?'}`, info.myPlexUsername ? `signed in as ${info.myPlexUsername}` : null].filter(Boolean).join(' · '))),
    h('span', { class: `badge ${info.myPlexSubscription ? 'badge-plexpass' : ''}` }, info.myPlexSubscription ? 'Plex Pass' : 'No Plex Pass')));
  home = section('Plex Viewer home rows',
    toggle('plex', 'rowContinue', 'Continue watching', null, () => home),
    toggle('plex', 'rowOnDeck', 'On deck', null, () => home),
    toggle('plex', 'rowRecent', 'Recently added', null, () => home));
  play = section('Playback',
    select('plex', 'quality', 'Video quality', [['original', 'Original (convert only when needed)'], ['20000', '20 Mbps · 1080p'], ['12000', '12 Mbps · 1080p'], ['8000', '8 Mbps · 1080p'],
      ['4000', '4 Mbps · 720p'], ['2000', '2 Mbps · 720p'], ['1500', '1.5 Mbps · 480p'], ['720', '720 kbps · 360p']], () => play,
    { help: 'Lower it when watching over a slow connection. You can also change it while watching (⚙).' }),
    toggle('plex', 'autoplayNext', 'Play the next episode automatically', null, () => play));
  desk = section('Desktop',
    toggle('plex', 'nowPlayingWidget', 'Show Plex streams in the Now playing widget', null, () => desk));
  clear(box, account, home, play, desk);
}

// ---------------------------------------------------------------------------
// Music
// ---------------------------------------------------------------------------

function renderMusic(container) {
  let vis, bar;
  vis = section('Visualizer',
    select('music', 'visAutoSeconds', 'Change preset every', [[0, 'Never (stay on one)'], [10, '10 seconds'], [20, '20 seconds'], [40, '40 seconds'], [60, '1 minute']], () => vis, { numeric: true }),
    select('music', 'visQuality', 'Picture quality', [['low', 'Low (smoothest on slow devices)'], ['medium', 'Medium'], ['high', 'High (sharpest)']], () => vis,
      { help: 'Takes effect the next time Music opens.' }));
  bar = section('Menu bar', toggle('music', 'nowPlayingInMenuBar', 'Show the playing song in the menu bar', null, () => bar));
  container.append(
    h('div', { class: 'pane-header' }, h('span', { class: 'settings-app-icon', html: appIcon.music }), h('h2', {}, 'Music')),
    h('p', { class: 'small muted' }, 'Music plays songs from your Jellyfin music library and from folders shared in Files. Your playlist, volume and equalizer are remembered on each device.'),
    vis, bar);
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

function renderConsole(container) {
  const cfg = state.config;
  const input = h('input', { class: 'input', value: cfg.games?.folder || '', disabled: cfg.mock, spellcheck: 'false', placeholder: 'For example D:\\Games or /mnt/games' });
  const save = h('button', { class: 'btn btn-primary', disabled: cfg.mock }, h('span', { html: icon.check }), 'Save folder');
  const status = h('div', { class: 'small muted' });
  container.append(h('div', { class: 'pane-header' }, h('span', { class: 'settings-app-icon', html: appIcon.console }), h('h2', {}, 'The Game Console')));
  if (cfg.mock) container.append(h('div', { class: 'notice' }, 'Demo mode: The Game Console shows sample games plus a small test cartridge that MediaDesk makes itself, and the folder can’t be changed.'));
  container.append(
    section('Games folder',
      h('p', { class: 'muted small' }, 'The root folder for The Game Console on the computer running MediaDesk, as a full path. Inside it: ROMS\\<console>\\<game files> for cartridge games, ROMS\\<console>\\<game name>\\<disc files> for disc games, BIOS\\<console>\\<BIOS files>, Saves\\<console>\\<game name>\\<save files> and Box Art\\<console>\\<game name>.png. In The Game Console, Settings → Library makes these folders and can move games you already have into them. A folder without a ROMS folder still works the old way (read only, with saves kept by MediaDesk).'),
      h('label', { class: 'field' }, h('span', {}, 'Folder'), input),
      status,
      h('div', { class: 'btn-row' }, save, h('button', { class: 'btn', onclick: () => import('../wm.js').then((wm) => wm.openApp('console')) }, h('span', { html: icon.external }), 'Open The Game Console'))),
    section('Emulators',
      h('p', { class: 'muted small' }, 'Games run in your browser with EmulatorJS. The MediaDesk server downloads each console’s emulator from npm the first time it’s needed and keeps it with its settings, so the server needs internet access once per console. Themes, controller mappings and each console’s options are in the app itself (Start / Menu button, or the ⚙ button).')));
  fetch('/portal/games/library', { credentials: 'same-origin' }).then((r) => r.json()).then((lib) => {
    if (lib.configured) status.textContent = `${lib.games.length} game${lib.games.length === 1 ? '' : 's'} found${lib.bios?.length ? `, ${lib.bios.length} BIOS file${lib.bios.length === 1 ? '' : 's'}` : ''}.`;
  }).catch((err) => { status.textContent = err.message; });
  save.onclick = async () => {
    save.disabled = true;
    try {
      state.config = await portal.saveConfig({ gamesFolder: input.value.trim() });
      toast('Games folder saved', { type: 'success', icon: appIcon.console });
      clear(container);
      renderConsole(container);
    } catch (err) { toastError(err, 'Could not save the folder'); save.disabled = false; }
  };
}

// Your Send-to-Kindle addresses: a name and an address for each Kindle (or Amazon account).
function kindleAddressList(k = {}) {
  const rows = h('div', { class: 'kindle-list', style: { display: 'flex', flexDirection: 'column', gap: '8px', margin: '4px 0 8px' } });
  const row = (d = { name: '', email: '' }) => {
    const name = h('input', { class: 'input', value: d.name || '', placeholder: 'Name (e.g. Rob’s Kindle Fire)', maxlength: 60, 'aria-label': 'Kindle name' });
    const email = h('input', { class: 'input', type: 'email', value: d.email || '', placeholder: 'yourname_123@kindle.com', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Send-to-Kindle email' });
    const el = h('div', { class: 'kindle-row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
      h('div', { style: { flex: '1 1 160px' } }, name), h('div', { style: { flex: '2 1 220px' } }, email),
      h('button', { class: 'btn btn-icon btn-sm', type: 'button', title: 'Remove this Kindle', 'aria-label': 'Remove this Kindle', html: icon.trash, onclick: () => { el.remove(); if (!rows.children.length) rows.append(row()); } }));
    el.values = () => ({ name: name.value.trim(), email: email.value.trim() });
    return el;
  };
  const set = (cfg = {}) => {
    const list = cfg.emails?.length ? cfg.emails : cfg.email ? [{ name: 'Kindle', email: cfg.email }] : [];
    clear(rows);
    rows.append(...(list.length ? list.map(row) : [row()]));
  };
  set(k);
  const add = h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { const r = row(); rows.append(r); r.querySelector('input').focus(); } }, h('span', { html: icon.plus }), 'Add another Kindle');
  return {
    el: h('div', { class: 'field' }, h('span', {}, 'Your Send-to-Kindle emails'), rows, h('div', {}, add)),
    values: () => [...rows.children].map((r) => r.values()).filter((d) => d.email),
    set,
  };
}

// Not an admin: just your own Send to Kindle addresses (an admin sets up the email server).
function renderMyKindle(container) {
  const k = state.config.ebooks?.kindle || {};
  const list = kindleAddressList(k);
  container.append(h('div', { class: 'pane-header' }, h('span', { class: 'settings-app-icon', html: appIcon.ebooks }), h('h2', {}, 'Books')),
    section('Send to Kindle',
      h('p', { class: 'muted small' }, 'Send books to your Kindle library (every device with the Kindle app). Your Send-to-Kindle address is at amazon.com → Manage Your Content and Devices → Preferences → Personal Document Settings.'),
      k.smtp?.ready ? null : h('div', { class: 'notice' }, 'An admin still has to set up the email server MediaDesk sends through (Settings → Books).'),
      list.el,
      h('p', { class: 'muted small' }, 'On the same Amazon page, add the address MediaDesk sends from to the Approved Personal Document E-mail List (ask your admin which one).'),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn btn-primary', onclick: async () => {
        try { state.config = await portal.saveConfig({ kindle: { emails: list.values() } }); list.set(state.config.ebooks?.kindle); toast('Saved', { type: 'success', timeout: 1500 }); } catch (err) { toastError(err, 'Not saved'); }
      } }, 'Save'))));
}

// Send to Kindle: books emailed to the reader's Kindle address, through their own email account.
function kindleSection(cfg) {
  const k = cfg.ebooks?.kindle || { email: '', smtp: {} };
  const m = k.smtp || {};
  const inp = (value, attrs = {}) => h('input', { class: 'input', value: value ?? '', spellcheck: 'false', autocomplete: 'off', ...attrs });
  const list = kindleAddressList(k);
  const host = inp(m.host, { placeholder: 'smtp.gmail.com' });
  const port = inp(m.port || 587, { type: 'number', min: 1, max: 65535, style: { maxWidth: '110px' } });
  const security = h('select', { class: 'input' }, [['starttls', 'STARTTLS (usually port 587)'], ['tls', 'SSL/TLS (usually port 465)'], ['none', 'None (not recommended)']].map(([v, l]) => h('option', { value: v, selected: (m.security || 'starttls') === v }, l)));
  security.addEventListener('change', () => { if (security.value === 'tls' && Number(port.value) === 587) port.value = 465; if (security.value === 'starttls' && Number(port.value) === 465) port.value = 587; });
  const user = inp(m.user, { placeholder: 'you@gmail.com' });
  const pass = inp('', { type: 'password', autocomplete: 'new-password', placeholder: m.hasPassword ? 'Saved (leave blank to keep it)' : 'Password or app password' });
  const from = inp(m.from, { type: 'email', placeholder: 'you@gmail.com (the address Amazon must approve)' });
  const status = h('div', { class: 'small muted' });
  const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint ? h('small', { class: 'muted' }, hint) : null);
  const values = () => ({ emails: list.values(), smtp: { host: host.value.trim(), port: Number(port.value) || 587, security: security.value, user: user.value.trim(), from: from.value.trim(), ...(pass.value ? { pass: pass.value } : {}) } });
  const save = h('button', { class: 'btn btn-primary', onclick: async () => {
    save.disabled = true;
    try { state.config = await portal.saveConfig({ kindle: values() }); list.set(state.config.ebooks?.kindle); pass.value = ''; pass.placeholder = state.config.ebooks?.kindle?.smtp?.hasPassword ? 'Saved (leave blank to keep it)' : 'Password or app password'; toast('Send to Kindle saved', { type: 'success', icon: appIcon.ebooks }); } catch (err) { toastError(err, 'Could not save'); }
    save.disabled = false;
  } }, h('span', { html: icon.check }), 'Save');
  const test = h('button', { class: 'btn', onclick: async () => {
    test.disabled = true;
    status.textContent = 'Saving and sending a test email…';
    try {
      state.config = await portal.saveConfig({ kindle: values() });
      pass.value = '';
      const r = await portal.kindleTest();
      status.textContent = r.demo ? 'Demo: nothing is really sent.' : `A test email was sent to ${r.to}. If it arrives, Send to Kindle is ready.`;
    } catch (err) { status.textContent = `The test email couldn’t be sent: ${err.message}`; }
    test.disabled = false;
  } }, 'Send a test email');
  return section('Send to Kindle',
    h('p', { class: 'muted small' }, 'Send books from the library to your Kindle library: Amazon adds them to every device with the Kindle app (Kindle Fire, phone, Kindle e-reader) and keeps your place in step. MediaDesk emails each book through your own email account, so fill in its email server below.'),
    list.el,
    h('p', { class: 'muted small' }, 'Find each address at amazon.com → Manage Your Content and Devices → Preferences → Personal Document Settings (it ends in @kindle.com). These addresses are yours; everyone else adds their own in their Settings.'),
    h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } }, h('div', { style: { flex: '1 1 220px' } }, field('Email server (SMTP)', host)), h('div', {}, field('Port', port)), h('div', { style: { flex: '1 1 200px' } }, field('Encryption', security))),
    h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } }, h('div', { style: { flex: '1 1 200px' } }, field('User name', user)), h('div', { style: { flex: '1 1 200px' } }, field('Password', pass))),
    field('Send from', from, 'Add this address to the Approved Personal Document E-mail List on the same Amazon page, or Amazon ignores the books.'),
    h('p', { class: 'muted small' }, 'Gmail: server smtp.gmail.com, port 587, STARTTLS, your Gmail address, and an app password (myaccount.google.com → Security → App passwords). Outlook.com: smtp-mail.outlook.com, port 587. The password is kept on the MediaDesk server and never shown again.'),
    status,
    h('div', { class: 'btn-row' }, save, test));
}

const AUDIBLE_REGIONS = [['us', 'United States'], ['uk', 'United Kingdom'], ['ca', 'Canada'], ['au', 'Australia'], ['in', 'India'], ['de', 'Germany'], ['fr', 'France'], ['it', 'Italy'], ['es', 'Spain'], ['jp', 'Japan']];

function renderEbooks(container) {
  const cfg = state.config;
  const eb = cfg.ebooks || {};
  const input = h('input', { class: 'input', value: eb.folder || '', disabled: cfg.mock, spellcheck: 'false', placeholder: 'For example D:\\Books or /mnt/books' });
  const audioInput = h('input', { class: 'input', value: eb.audiobooksFolder || '', disabled: cfg.mock, spellcheck: 'false', placeholder: 'Optional. For example D:\\Audiobooks or /mnt/audiobooks' });
  const save = h('button', { class: 'btn btn-primary', disabled: cfg.mock }, h('span', { html: icon.check }), 'Save folders');
  const status = h('div', { class: 'small muted' });
  container.append(h('div', { class: 'pane-header' }, h('span', { class: 'settings-app-icon', html: appIcon.ebooks }), h('h2', {}, 'Books')));
  if (cfg.mock) container.append(h('div', { class: 'notice' }, 'Demo mode: Books shows a few small books and audiobooks MediaDesk makes itself, and the folders can’t be changed.'));
  container.append(
    section('Folders',
      h('p', { class: 'muted small' }, 'Where your eBooks and audiobooks are on the computer running MediaDesk, as full paths. Everything in them and their subfolders appears in Books: EPUB, PDF, Kindle (MOBI, AZW, AZW3), FictionBook (FB2), plain text, comic books (CBZ, CBR, CB7, CBT), and audiobooks (M4B, MP3, M4A, FLAC, OGG, Opus and more), as one file or a folder of files. Folders named like Author/Series/1 - Title {Narrator} are understood, and so are Calibre’s metadata.opf and cover.jpg. An eBook and its audiobook in the same folder become one book you can read and listen to. Where you’re up to is kept by MediaDesk, so it carries on from the same place on any device.'),
      h('label', { class: 'field' }, h('span', {}, 'Books folder'), input),
      h('label', { class: 'field' }, h('span', {}, 'Audiobooks folder'), audioInput),
      h('p', { class: 'muted small' }, 'Audiobooks can also live in the books folder; a separate audiobooks folder is only needed if they’re kept elsewhere.'),
      status,
      h('div', { class: 'btn-row' }, save, h('button', { class: 'btn', onclick: () => import('../wm.js').then((wm) => wm.openApp('ebooks')) }, h('span', { html: icon.external }), 'Open Books'))));
  // Match: where book details, covers and chapters are looked up.
  const region = h('select', { class: 'input' }, AUDIBLE_REGIONS.map(([v, l]) => h('option', { value: v, selected: (eb.audibleRegion || 'us') === v }, l)));
  const gkey = h('input', { class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: eb.hasGoogleKey ? 'Saved (leave blank to keep it)' : 'Optional' });
  const saveMatch = h('button', { class: 'btn' }, h('span', { html: icon.check }), 'Save');
  const clearKey = eb.hasGoogleKey ? h('button', { class: 'btn btn-ghost' }, 'Remove the key') : null;
  container.append(section('Match',
    h('p', { class: 'muted small' }, 'Match finds a book’s details, cover, series and (for audiobooks) narrator and chapters online, on Google Books, Open Library and Audible. Admins and parents can use it from a book’s page.'),
    h('label', { class: 'field' }, h('span', {}, 'Audible store'), region),
    h('label', { class: 'field' }, h('span', {}, 'Google Books API key'), gkey),
    h('p', { class: 'muted small' }, 'Google Books works without a key but allows only a few searches a day; a free key from the Google Cloud console lifts that.'),
    h('div', { class: 'btn-row' }, saveMatch, clearKey)));
  const saveBooks = async (books, btn) => {
    btn.disabled = true;
    try { state.config = await portal.saveConfig({ books }); toast('Saved', { type: 'success', timeout: 1500 }); clear(container); renderEbooks(container); } catch (err) { toastError(err, 'Not saved'); btn.disabled = false; }
  };
  saveMatch.onclick = () => saveBooks({ audibleRegion: region.value, ...(gkey.value.trim() ? { googleKey: gkey.value.trim() } : {}) }, saveMatch);
  if (clearKey) clearKey.onclick = () => saveBooks({ googleKey: '' }, clearKey);
  container.append(kindleSection(cfg));
  const toolsEl = h('div', {});
  container.append(section('Opening other formats', toolsEl));
  fetch('/portal/ebooks/library', { credentials: 'same-origin' }).then((r) => r.json()).then((lib) => {
    if (lib.error) status.textContent = lib.error;
    else if (lib.configured) {
      const n = lib.books.length;
      const audio = lib.books.filter((b) => b.audio).length;
      status.textContent = `${n} book${n === 1 ? '' : 's'} found${audio ? `, ${audio} with audio` : ''}${lib.scanning ? ' (still reading audiobooks)' : ''}${lib.writable === false ? '. The books folder is read-only, so books can’t be added from devices' : ''}.`;
    }
    const t = lib.tools || {};
    const row = (ok, name, what) => h('div', { style: { display: 'flex', gap: '10px', alignItems: 'flex-start', margin: '8px 0' } },
      h('span', { html: (ok ? icon.check : icon.x).replace('<svg', '<svg width="18" height="18"'), style: { color: ok ? 'var(--ok)' : 'var(--text-muted)', flex: 'none', width: '18px', height: '18px', marginTop: '1px' } }),
      h('span', {}, h('b', {}, name), ` — ${what}${ok ? '' : ' (not installed)'}`));
    clear(toolsEl,
      h('p', { class: 'muted small' }, 'EPUB, PDF, Kindle MOBI/AZW, FB2, text and CBZ comics open as they are. Other formats, and audiobook details, use tools installed on the MediaDesk server:'),
      row(t.ffprobe && t.ffmpeg, 'ffmpeg', 'audiobook lengths, chapters and covers; playing formats a browser can’t (WMA, some OGG/FLAC); the tools that make one M4B and write details into the files. Set it up under Settings → Files if it’s missing.'),
      row(t.sevenZip, '7-Zip', 'comic books in RAR, 7z and tar archives (CBR, CB7, CBT)'),
      row(t.calibre, 'Calibre', 'AZW3 (better than reading its MOBI copy), Word (DOCX), RTF, ODT and LIT books, converted to EPUB. Install Calibre on the server, or set EBOOK_CONVERT_PATH to its ebook-convert program, then press Check again.'),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: async (e) => { e.currentTarget.disabled = true; try { state.config = await portal.saveConfig({ recheckTools: true }); } catch { /* shown below */ } clear(container); renderEbooks(container); } }, h('span', { html: icon.refresh }), 'Check again')));
  }).catch((err) => { status.textContent = err.message; });
  save.onclick = async () => {
    save.disabled = true;
    try {
      state.config = await portal.saveConfig({ ebooksFolder: input.value.trim(), audiobooksFolder: audioInput.value.trim() });
      toast('Folders saved', { type: 'success', icon: appIcon.ebooks });
      clear(container);
      renderEbooks(container);
    } catch (err) { toastError(err, 'Could not save the folders'); save.disabled = false; }
  };
}

// Aliases (a friendlier name shown under the full path) and colour tags for shared folders.
const TAG_COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899', '#6b7280'];
function folderDetails(cfg) {
  const files = cfg.files || {};
  let tags = (files.tags || []).map((t) => ({ ...t }));
  const info = Object.fromEntries((files.folders || []).map((f) => [f.path, { alias: f.alias || '', tags: [...(f.tags || [])] }]));
  const tagBox = h('div', { class: 'fm-tags-edit' });
  const cards = h('div', { class: 'fm-folder-cards' });
  const status = h('span', { class: 'small muted' });
  const save = debounce(async () => {
    try {
      state.config = await portal.saveConfig({ fileTags: tags, fileRootInfo: info });
      // Keep the ids the server settled on.
      tags = (state.config.files.tags || []).map((t) => ({ ...t }));
      dispatchEvent(new Event('mediadesk:folders'));
      status.textContent = 'Saved';
      setTimeout(() => { status.textContent = ''; }, 1500);
    } catch (err) { toastError(err, 'Could not save'); }
  }, 500);
  const chip = (t, on, onclick) => h('button', { class: `tag-chip ${on ? 'on' : ''}`, style: { '--tag': t.color }, onclick, 'aria-pressed': String(on) }, h('span', { class: 'tag-dot' }), t.name);

  const drawTags = () => clear(tagBox,
    tags.map((t) => {
      const name = h('input', { class: 'input tag-name', value: t.name, maxlength: 30, 'aria-label': 'Tag name' });
      name.addEventListener('input', () => { t.name = name.value; drawCards(); save(); });
      const colors = h('div', { class: 'tag-colors' }, TAG_COLORS.map((c) => h('button', { class: `tag-swatch ${t.color === c ? 'on' : ''}`, style: { background: c }, 'aria-label': `Colour ${c}`, onclick: () => { t.color = c; drawTags(); drawCards(); save(); } })));
      return h('div', { class: 'tag-row' }, h('span', { class: 'tag-dot big', style: { '--tag': t.color } }), name, colors,
        h('button', { class: 'btn btn-icon btn-sm', title: 'Delete tag', html: icon.trash, onclick: () => {
          tags = tags.filter((x) => x !== t);
          for (const v of Object.values(info)) v.tags = v.tags.filter((x) => x !== t.id);
          drawTags(); drawCards(); save();
        } }));
    }),
    h('div', { class: 'tag-add' },
      h('button', { class: 'btn btn-sm', onclick: () => {
        const n = tags.length + 1;
        tags.push({ id: Math.random().toString(36).slice(2, 10), name: `Tag ${n}`, color: TAG_COLORS[(n - 1) % TAG_COLORS.length] });
        drawTags(); drawCards(); save();
        tagBox.querySelectorAll('.tag-name')[tags.length - 1]?.select();
      } }, h('span', { html: icon.plus }), 'New tag')));

  const drawCards = () => clear(cards, (files.folders || []).length ? files.folders.map((f) => {
    const v = info[f.path];
    const alias = h('input', { class: 'input fm-alias', value: v.alias, maxlength: 60, placeholder: `Alias (optional) — shown instead of “${f.folderName}”` });
    alias.addEventListener('input', () => { v.alias = alias.value; aliasLine.textContent = v.alias.trim() || ''; aliasLine.hidden = !v.alias.trim(); save(); });
    const aliasLine = h('div', { class: 'fm-card-alias', hidden: !v.alias }, v.alias);
    return h('div', { class: 'fm-card' },
      h('div', { class: 'fm-card-path' }, f.path),
      aliasLine,
      alias,
      tags.length ? h('div', { class: 'tag-chips' }, tags.map((t) => chip(t, v.tags.includes(t.id), () => {
        v.tags = v.tags.includes(t.id) ? v.tags.filter((x) => x !== t.id) : [...v.tags, t.id];
        drawCards(); save();
      }))) : h('div', { class: 'small muted' }, 'Create a tag above to tag this folder.'));
  }) : h('div', { class: 'small muted' }, 'Add a shared folder above first.'));

  drawTags(); drawCards();
  return section('Folder names & tags',
    h('p', { class: 'muted small' }, 'Give a shared folder an alias to show in Files instead of its folder name, and tag folders to group and filter them. Changes save as you type.'),
    h('div', { class: 'fm-tags-head' }, h('strong', {}, 'Tags'), status), tagBox,
    h('div', { class: 'fm-tags-head' }, h('strong', {}, 'Shared folders')), cards);
}

function renderFiles(container) {
  const cfg = state.config;
  const files = cfg.files || { roots: [] };
  const area = h('textarea', { class: 'input fm-roots-input', rows: 6, spellcheck: 'false', disabled: cfg.mock,
    placeholder: 'One folder per line, for example:\nD:\\Media\nC:\\Users\\You\\Downloads' });
  // Network shares are listed in their own section (not typed here).
  const netRoots = new Set((files.folders || []).filter((f) => f.network).map((f) => f.path));
  area.value = files.roots.filter((r) => !netRoots.has(r)).join('\n');
  const suggestions = h('div', { class: 'chips' });
  const save = h('button', { class: 'btn btn-primary', disabled: cfg.mock }, h('span', { html: icon.check }), 'Save folders');

  container.append(h('div', { class: 'pane-header' }, h('span', { class: 'settings-app-icon', html: appIcon.files }), h('h2', {}, 'Files')));
  if (cfg.mock) container.append(h('div', { class: 'notice' }, 'Demo mode: Files is using sample folders in a temporary directory, and this list can’t be changed.'));
  else if (files.reason === 'password') {
    container.append(h('div', { class: 'notice notice-warn' },
      h('strong', {}, 'Files needs a portal password. '),
      'Files can change anything in the folders you share, so it stays switched off until MediaDesk has a password. On Windows, run install-windows.cmd again to set one; otherwise set PORTAL_PASSWORD.'));
  }
  let view;
  view = section('Viewing', toggle('files', 'showHidden', 'Show hidden files (names starting with a dot)', null, () => view));
  container.append(
    section('Shared folders',
      h('p', { class: 'muted small' }, 'The Files app can browse, upload, rename, move and delete anything inside these folders on the computer running MediaDesk, and nothing outside them. Use full paths as that computer sees them.'),
      area,
      h('div', { class: 'small muted', style: { margin: '10px 0 6px' } }, 'Suggestions from your connected apps:'),
      suggestions,
      h('div', { class: 'btn-row' }, save)),
    section('Network shares and cloud storage',
      h('p', { class: 'muted small' }, 'Connect cloud storage — Google Drive, OneDrive, iCloud Drive, Dropbox, Box, pCloud, MEGA or S3 — or a share on another computer or NAS — a Windows / SMB share, an NFS export, an SFTP folder or a WebDAV folder (Nextcloud) — and it’s one of the shared folders above, in Files and every app that uses them. The MediaDesk server connects it (and reconnects it when it starts); cloud storage goes through rclone, a free program on the server.'),
      sharesSection(async () => { try { state.config = await portal.config(); window.dispatchEvent(new Event('mediadesk:folders')); } catch { /* later */ } })),
    folderDetails(cfg),
    view,
    previewHelpers(cfg));

  const addLine = (p) => {
    const lines = area.value.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.includes(p)) area.value = [...lines, p].join('\n');
  };
  (async () => {
    const found = [];
    const tryAdd = async (label, fn) => { try { (await fn()).forEach((p) => p && found.push([p, label])); } catch { /* app unreachable */ } };
    await Promise.all([
      isConfigured('radarr') && tryAdd('Radarr', async () => (await radarr.get('rootfolder')).map((r) => r.path)),
      isConfigured('sonarr') && tryAdd('Sonarr', async () => (await sonarr.get('rootfolder')).map((r) => r.path)),
      isConfigured('nzbget') && tryAdd('NZBGet', async () => {
        const conf = await nzbget('config');
        const get = (n) => conf.find((o) => o.Name === n)?.Value || '';
        const main = get('MainDir');
        return [get('DestDir'), get('InterDir')].map((v) => v.replace('${MainDir}', main));
      }),
    ].filter(Boolean));
    clear(suggestions, found.length
      ? found.map(([p, label]) => h('button', { class: 'badge badge-info chip-btn', disabled: cfg.mock, onclick: () => addLine(p) }, `+ ${p} (${label})`))
      : h('span', { class: 'small muted' }, 'None found.'));
  })();

  save.onclick = async () => {
    save.disabled = true;
    try {
      state.config = await portal.saveConfig({ fileRoots: area.value.split('\n').map((l) => l.trim()).filter(Boolean) });
      toast('Folders saved', { body: state.config.files.enabled ? 'Open Files from the dock to manage them.' : '', type: 'success', icon: appIcon.files });
      clear(container);
      renderFiles(container);
    } catch (err) { toastError(err, 'Could not save folders'); save.disabled = false; }
  };
}

// Optional programs that let Preview open more kinds of file.
function previewHelpers(cfg) {
  const m = cfg.media || {};
  const win = /Win/.test(navigator.platform);
  const row = (ok, name, what, install) => h('div', { class: 'helper-row' },
    h('span', { class: `helper-dot ${ok ? 'ok' : ''}` }),
    h('div', { class: 'grow' }, h('strong', {}, name), h('span', { class: 'small muted' }, ok ? ` — found. ${what}` : ` — not found. ${what}`),
      ok ? null : h('div', { class: 'small helper-install' }, install)));
  const ffPath = h('input', { class: 'input', value: m.ffmpegPath || '', placeholder: win ? 'C:\\ffmpeg\\bin\\ffmpeg.exe (optional)' : '/usr/bin/ffmpeg (optional)', disabled: cfg.mock });
  const z = cfg.archive || {};
  const zPath = h('input', { class: 'input', value: z.sevenZipPath || '', placeholder: win ? 'C:\\Program Files\\7-Zip\\7z.exe (optional)' : '/usr/bin/7zz (optional)', disabled: cfg.mock });
  const loPath = h('input', { class: 'input', value: m.libreOfficePath || '', placeholder: win ? 'C:\\Program Files\\LibreOffice\\program\\soffice.exe (optional)' : '/usr/bin/soffice (optional)', disabled: cfg.mock });
  const check = h('button', { class: 'btn' }, h('span', { html: icon.refresh }), 'Check again');
  const sec = section('Helper programs',
    h('p', { class: 'muted small' }, 'Preview opens pictures, PDFs and most documents by itself. Free programs on the MediaDesk computer let it (and the Archive Expander) do more:'),
    row(m.ffmpeg, 'ffmpeg', 'Plays any video or audio format (AVI, WMV, MKV with any codec, FLV, MPEG-TS, WMA, AC3, …) and shows TIFF/HEIC pictures.',
      win ? h('span', {}, 'Install: open PowerShell and run ', h('code', {}, 'winget install Gyan.FFmpeg'), ', then restart MediaDesk (restart-windows.cmd).')
        : h('span', {}, 'Install: ', h('code', {}, 'sudo apt install ffmpeg'), ' (Docker images include it), then restart MediaDesk.')),
    row(m.office, 'LibreOffice', 'Shows Word, Excel and PowerPoint files exactly as they print, including older .doc and .ppt files.',
      win ? h('span', {}, 'Install: ', h('code', {}, 'winget install TheDocumentFoundation.LibreOffice'), ', then press Check again.')
        : h('span', {}, 'Install: ', h('code', {}, 'sudo apt install libreoffice-core libreoffice-writer libreoffice-calc libreoffice-impress'), ' (Docker: build with ', h('code', {}, '--build-arg WITH_OFFICE=true'), ').')),
    row(z.available, '7-Zip', `${z.available ? `(${z.version}) ` : ''}Lets the Archive Expander open, extract and create archives: 7z, ZIP, RAR, TAR, GZ, ISO, CAB, DMG, WIM and dozens more.`,
      win ? h('span', {}, 'Install: ', h('code', {}, 'winget install 7zip.7zip'), ' (or from 7-zip.org), then press Check again.')
        : h('span', {}, 'Install: ', h('code', {}, 'sudo apt install 7zip'), ' (older systems: ', h('code', {}, 'p7zip-full'), '; for RAR also ', h('code', {}, '7zip-rar'), '; macOS: ', h('code', {}, 'brew install sevenzip'), '; Docker images include it), then press Check again.')),
    h('details', { class: 'helper-paths' }, h('summary', { class: 'small' }, 'Installed somewhere unusual?'),
      h('label', { class: 'field' }, h('span', {}, 'ffmpeg program'), ffPath),
      h('label', { class: 'field' }, h('span', {}, 'LibreOffice program (soffice)'), loPath),
      h('label', { class: 'field' }, h('span', {}, '7-Zip program (7zz, 7z or 7z.exe)'), zPath)),
    h('div', { class: 'btn-row' }, check));
  check.onclick = async () => {
    check.disabled = true;
    try {
      state.config = await portal.saveConfig({ recheckTools: true, ...(cfg.mock ? {} : { ffmpegPath: ffPath.value, libreOfficePath: loPath.value, sevenZipPath: zPath.value }) });
      const t = state.config.media, a = state.config.archive || {};
      toast('Checked', { body: `ffmpeg ${t.ffmpeg ? 'found' : 'not found'} · LibreOffice ${t.office ? 'found' : 'not found'} · 7-Zip ${a.available ? 'found' : 'not found'}`, type: t.ffmpeg && t.office && a.available ? 'success' : 'info' });
      sec.replaceWith(previewHelpers(state.config));
    } catch (err) { toastError(err, 'Could not check'); check.disabled = false; }
  };
  return sec;
}

// ---------------------------------------------------------------------------
// Appearance & About
// ---------------------------------------------------------------------------

function renderAppearance(container) {
  const a = appearance();
  const set = (patch) => { applyAppearance({ ...appearance(), ...patch }); clear(container); renderAppearance(container); flashSaved(); };
  container.append(
    h('p', { class: 'small muted' }, 'Appearance is saved in this browser, so each device can look different.'),
    h('h3', { class: 'section-title' }, 'Theme'),
    h('div', { class: 'seg' }, [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) =>
      h('button', { class: `seg-btn ${a.theme === v ? 'active' : ''}`, onclick: () => set({ theme: v }) }, l))),
    h('h3', { class: 'section-title' }, 'Accent colour'),
    h('div', { class: 'swatches' }, Object.entries(ACCENTS).map(([k, v]) =>
      h('button', { class: `swatch ${a.accent === k ? 'active' : ''}`, title: k, style: { background: v }, onclick: () => set({ accent: k }) }))),
    h('h3', { class: 'section-title' }, 'Wallpaper'),
    wallpaperPicker(a, set),
    h('h3', { class: 'section-title' }, 'Desktop'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: a.widgets, onchange: (e) => set({ widgets: e.target.checked }) }), ' Show widgets on the desktop'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: a.icons, onchange: (e) => set({ icons: e.target.checked }) }), ' Show desktop icons'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: a.reduceMotion, onchange: (e) => set({ reduceMotion: e.target.checked }) }), ' Reduce motion & transparency'),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn', onclick: () => {
      Object.keys(localStorage).filter((k) => k.startsWith('mediadesk.win.')).forEach((k) => localStorage.removeItem(k));
      toast('Window positions reset');
    } }, 'Reset window positions')),
    resetRow('Appearance', 'Theme, accent colour, wallpaper and desktop options go back to how they started on this device. Your uploaded pictures are kept.', () => {
      applyAppearance({ ...APPEARANCE_DEFAULTS }); clear(container); renderAppearance(container);
    }));
}

// Built-in wallpapers, your own pictures, and how a picture fills the screen.
function wallpaperPicker(a, set) {
  const grid = h('div', { class: 'wallpapers' });
  const fitRow = h('div', { class: 'wp-fit' });
  const status = h('div', { class: 'small muted wp-status' });
  const isImage = (e) => /\.(jpe?g|png|webp|gif|avif|bmp|svg)$/i.test(e.name);
  let customs = [];

  const upload = async (file) => {
    status.textContent = `Uploading ${file.name}…`;
    try {
      const res = await fetch(`/portal/wallpapers/upload?${new URLSearchParams({ name: file.name })}`, {
        method: 'POST', credentials: 'same-origin', headers: { 'X-MediaDesk': '1', 'Content-Type': file.type || 'application/octet-stream' }, body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      status.textContent = '';
      await useCustomWallpaper(data);
      set({});
    } catch (err) { status.textContent = ''; toastError(err, 'Could not add the picture'); }
  };
  const fromDevice = () => {
    const input = h('input', { type: 'file', accept: 'image/*', style: { display: 'none' } });
    input.addEventListener('change', () => { if (input.files[0]) upload(input.files[0]); input.remove(); });
    document.body.append(input);
    input.click();
  };
  const fromServer = async () => {
    const pick = await pickFile({ mode: 'open', title: 'Choose a picture', accept: isImage });
    if (!pick) return;
    status.textContent = `Adding ${pick.name}…`;
    try { await setWallpaperFromFile(pick.root, pick.path); status.textContent = ''; set({}); }
    catch (err) { status.textContent = ''; toastError(err, 'Could not use that picture'); }
  };
  const remove = async (w) => {
    if (!(await confirmDialog({ title: 'Delete wallpaper?', message: `“${w.name}” will be removed from your wallpapers.`, confirm: 'Delete', danger: true }))) return;
    try {
      const res = await fetch('/portal/wallpapers/delete', { method: 'POST', credentials: 'same-origin', headers: { 'X-MediaDesk': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: w.id }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      const cur = appearance();
      set(cur.wallpaper === 'custom' && cur.customWallpaper?.id === w.id ? { wallpaper: 'aurora', customWallpaper: null } : {});
    } catch (err) { toastError(err, 'Could not delete'); }
  };

  const draw = () => {
    clear(grid,
      Object.entries(WALLPAPERS).map(([k, w]) =>
        h('button', { class: `wallpaper-opt ${a.wallpaper === k ? 'active' : ''}`, style: { background: w.css }, onclick: () => set({ wallpaper: k }) }, h('span', {}, w.name))),
      customs.map((w) => h('div', { class: `wallpaper-opt wp-custom ${a.wallpaper === 'custom' && a.customWallpaper?.id === w.id ? 'active' : ''}`, role: 'button', tabindex: '0', title: w.name,
        onclick: async () => { await useCustomWallpaper(w); set({}); },
        onkeydown: async (e) => { if (e.key === 'Enter') { await useCustomWallpaper(w); set({}); } } },
      h('img', { src: w.url, alt: '', loading: 'lazy' }), h('span', {}, w.name),
      h('button', { class: 'wp-delete', title: 'Delete', 'aria-label': `Delete ${w.name}`, html: icon.x, onclick: (e) => { e.stopPropagation(); remove(w); } }))),
      h('button', { class: 'wallpaper-opt wp-add', onclick: (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        contextMenu(r.left, r.bottom + 4, [
          { label: 'From this device…', icon: icon.upload || icon.plus, action: fromDevice },
          { label: 'From shared folders…', icon: icon.folder, disabled: !state.config.files?.enabled, action: fromServer },
        ]);
      } }, h('span', { class: 'wp-add-icon', html: icon.plus }), h('span', {}, 'Add picture…')));
    fitRow.hidden = a.wallpaper !== 'custom';
    clear(fitRow, h('span', { class: 'small muted' }, 'Picture position'),
      h('div', { class: 'seg' }, Object.entries(WALLPAPER_FITS).map(([k, [label]]) =>
        h('button', { class: `seg-btn ${(a.wallpaperFit || 'fill') === k ? 'active' : ''}`, onclick: () => set({ wallpaperFit: k }) }, label))));
  };
  draw();
  fetch('/portal/wallpapers', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : [])).then((list) => { customs = list; draw(); }).catch(() => {});
  // Drop a picture onto the grid to add it.
  grid.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); grid.classList.add('drop'); } });
  grid.addEventListener('dragleave', () => grid.classList.remove('drop'));
  grid.addEventListener('drop', (e) => { e.preventDefault(); grid.classList.remove('drop'); const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/')); if (f) upload(f); });
  return h('div', {}, grid, fitRow, status, h('p', { class: 'small muted' }, 'Your pictures are stored on the MediaDesk server, so every device can use them.'));
}

function renderDockPage(container) {
  const d = layout().dock;
  const phone = innerWidth < 760;
  const rerender = () => { clear(container); renderDockPage(container); };
  const set = (patch) => { updateDock(patch); rerender(); flashSaved(); };
  const slider = (label, key, min, max, disabled) => {
    const out = h('span', { class: 'small muted slider-val' }, `${d[key]} px`);
    const input = h('input', { type: 'range', min, max, step: 2, value: d[key], disabled, class: 'pref-slider' });
    input.addEventListener('input', () => { out.textContent = `${input.value} px`; updateDock({ [key]: Number(input.value) }); flashSaved(); });
    return h('label', { class: `pref-row pref-select ${disabled ? 'dimmed' : ''}` }, h('span', {}, h('span', {}, label)), input, out);
  };
  const check = (label, key, help, disabled) => h('label', { class: `pref-row ${disabled ? 'dimmed' : ''}` },
    h('input', { type: 'checkbox', checked: d[key], disabled, onchange: (e) => set({ [key]: e.target.checked }) }),
    h('span', {}, h('span', {}, label), help ? h('span', { class: 'small muted pref-help' }, help) : null));
  const seg = (options, value, onPick, disabled) => h('div', { class: 'seg' }, options.map(([v, l]) =>
    h('button', { class: `seg-btn ${value === v ? 'active' : ''}`, disabled, onclick: () => onPick(v) }, l)));

  const dock = section('Dock',
    phone ? h('p', { class: 'small muted' }, 'On phones the dock always sits at the bottom at a fixed size. Which apps it holds can still be changed below.') : null,
    slider('Size', 'size', 32, 80, phone),
    check('Magnification', 'magnify', 'Icons grow as the pointer passes over them.', phone),
    d.magnify ? slider('Magnified size', 'magnifySize', 48, 128, phone) : null,
    h('div', { class: `pref-row pref-select ${phone ? 'dimmed' : ''}` }, h('span', {}, h('span', {}, 'Position on screen')),
      seg([['left', 'Left'], ['bottom', 'Bottom'], ['right', 'Right']], d.position, (v) => set({ position: v }), phone)),
    check('Automatically hide and show the Dock', 'autohide', 'Windows get the whole screen; move the pointer to the edge to bring the dock back.', phone),
    check('Show only open apps', 'onlyOpen', 'The Dock holds Search & apps, the apps you have open, and Settings. Turn off to keep your chosen apps in it.'),
    check('Show indicators for open apps', 'indicators'),
    d.onlyOpen ? null : check('Show open apps that aren’t kept in the Dock', 'showOpen'),
    h('div', { class: 'pref-row pref-select' }, h('span', {}, h('span', {}, 'Double-click a window’s title bar to')),
      seg([['zoom', 'Zoom'], ['minimize', 'Minimise']], d.titleDoubleClick, (v) => set({ titleDoubleClick: v }))));

  const l = layout();
  const onDesktop = (id) => l.desktop.items.some((it) => (it.type === 'app' && it.id === id) || (it.type === 'group' && it.apps.includes(id)));
  const apps = getApps().filter((a) => !PLACEABLE_EXCLUDE.has(a.id)).sort((a, b) => a.name.localeCompare(b.name));
  const list = h('div', { class: 'dock-apps' },
    h('div', { class: 'dock-apps-head small muted' }, h('span', {}, 'App'), h('span', {}, 'In Dock'), h('span', {}, 'On desktop')),
    apps.map((a) => h('div', { class: 'dock-apps-row' },
      h('span', { class: 'dock-apps-name' }, h('span', { class: 'dock-apps-icon', html: a.icon }), a.name),
      h('input', { type: 'checkbox', 'aria-label': `${a.name} in Dock`, checked: d.apps.includes(a.id), disabled: d.onlyOpen, onchange: (e) => set({ apps: e.target.checked ? [...d.apps, a.id] : d.apps.filter((x) => x !== a.id) }) }),
      h('input', { type: 'checkbox', 'aria-label': `${a.name} on desktop`, checked: onDesktop(a.id), onchange: (e) => {
        updateDesktop((dk) => {
          if (e.target.checked) dk.items.push({ type: 'app', id: a.id });
          else {
            dk.items = dk.items.filter((it) => !(it.type === 'app' && it.id === a.id));
            dk.items.forEach((it) => { if (it.type === 'group') it.apps = it.apps.filter((x) => x !== a.id); });
          }
        });
        rerender();
        flashSaved();
      } }))));
  const appsSec = section('Apps', h('p', { class: 'small muted' }, d.onlyOpen
    ? 'The Dock shows only open apps, so “In Dock” applies when “Show only open apps” is off. Drop one desktop icon onto another to make a group.'
    : 'You can also drag apps in the Dock to reorder them, drag them off to remove them, and drag desktop icons onto the Dock. Drop one desktop icon onto another to make a group.'),
    list,
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn', onclick: () => { resetLayout('dock'); rerender(); toast('Dock reset'); } }, 'Reset Dock'),
      h('button', { class: 'btn', onclick: async () => {
        if (!(await confirmDialog({ title: 'Reset the desktop?', message: 'Icons go back to their original places and groups are removed.', confirm: 'Reset', danger: true }))) return;
        resetLayout('desktop'); rerender(); toast('Desktop reset');
      } }, 'Reset desktop icons & groups')));

  container.append(h('p', { class: 'small muted' }, 'Saved in this browser, so your phone and computer can be arranged differently.'),
    dock, appsSec,
    resetRow('Dock & Desktop', 'The Dock and the desktop icons go back to how they started on this device, and icon groups are removed.', () => {
      resetLayout('dock'); resetLayout('desktop'); rerender();
    }));
}

function renderScreensaver(container) {
  const p = prefs('screensaver');
  const canLock = screensaver.passwordAvailable();
  let main, pick, opts;
  const enabled = h('input', { type: 'checkbox', checked: p.enabled });
  enabled.addEventListener('change', () => { savePref('screensaver', { enabled: enabled.checked }, main.status); refreshDisabled(); });
  const timeout = select('screensaver', 'timeoutMin', 'Start after', [1, 2, 3, 5, 10, 15, 20, 30, 45, 60].map((m) => [m, m === 1 ? '1 minute' : m === 60 ? '1 hour' : `${m} minutes`]), () => main, { numeric: true });
  const lockBox = h('input', { type: 'checkbox', checked: p.requirePassword && canLock, disabled: !canLock });
  lockBox.addEventListener('change', () => savePref('screensaver', { requirePassword: lockBox.checked }, main.status));
  main = section('Screensaver',
    h('label', { class: 'pref-row' }, enabled, h('span', {}, h('span', {}, 'Use a screensaver'),
      h('span', { class: 'small muted pref-help' }, 'Starts when MediaDesk hasn’t been used for a while. Move the mouse, tap or press a key to return.'))),
    timeout,
    h('label', { class: `pref-row ${canLock ? '' : 'disabled'}` }, lockBox, h('span', {}, h('span', {}, 'Require password to return'),
      h('span', { class: 'small muted pref-help' }, canLock
        ? 'Locks MediaDesk in every tab on this browser until the portal password is entered. Jellyfin music keeps playing.'
        : 'Needs a portal password. On Windows, run install-windows.cmd again to set one; otherwise set PORTAL_PASSWORD.'))));
  const refreshDisabled = () => { [timeout, lockBox.closest('.pref-row')].forEach((el) => el.classList.toggle('dimmed', !enabled.checked)); };

  const current = () => prefs('screensaver').saver;
  const card = (id, name, origin) => h('button', { class: `ss-card ${current() === id ? 'active' : ''}`, dataset: { id }, onclick: () => choose(id) },
    h('span', { class: `ss-thumb ss-thumb-${id}` }), h('strong', {}, name), h('span', { class: 'small muted' }, origin));
  const grid = h('div', { class: 'ss-grid' }, card('random', 'Random', 'A different one each time'), SCREENSAVERS.map((s) => card(s.id, s.name, s.origin)));
  const choose = async (id) => {
    await savePref('screensaver', { saver: id }, pick.status);
    grid.querySelectorAll('.ss-card').forEach((c) => c.classList.toggle('active', c.dataset.id === id));
  };
  pick = section('Choose a screensaver', grid,
    h('div', { class: 'btn-row' }, h('button', { class: 'btn btn-primary', onclick: () => screensaver.start({ id: current(), preview: true }) }, h('span', { html: icon.play }), 'Preview')));

  const text = h('input', { class: 'input', value: p.text || '', maxlength: 40, placeholder: 'MediaDesk' });
  text.addEventListener('change', () => savePref('screensaver', { text: text.value.trim() || 'MediaDesk' }, opts.status));
  opts = section('Options',
    toggle('screensaver', 'skipVideo', 'Don’t start while a video is playing', null, () => opts),
    h('label', { class: 'pref-row pref-select' }, h('span', {}, h('span', {}, '3D Text message'), h('span', { class: 'small muted pref-help' }, 'The words shown by the 3D Text screensaver.')), text));

  container.append(main, pick, opts,
    h('p', { class: 'small muted' }, 'Tip: the MediaDesk menu (top left) can start the screensaver or lock the screen at any time.'),
    // The same starting values as the server's (appsettings.js).
    resetRow('Screensaver', 'The screensaver goes back to its starting settings: off, after 10 minutes, Flying Toasters, no password.', async () => {
      await savePref('screensaver', { enabled: false, timeoutMin: 10, saver: 'toasters', requirePassword: false, skipVideo: true, text: 'MediaDesk' });
      clear(container); renderScreensaver(container);
    }));
  refreshDisabled();
}

function renderAbout(container) {
  container.append(h('div', { class: 'about' },
    h('div', { class: 'about-logo', html: appIcon.dashboard }),
    h('h2', {}, 'MediaDesk'),
    h('p', { class: 'muted' }, 'One desktop for Radarr, Sonarr, NZBGet and Jellyfin.'),
    h('p', { class: 'small muted' }, `Version ${state.config.version || 'unknown'}`),
    state.config.canUpdate ? renderUpdates() : null,
    h('p', { class: 'small muted' }, 'API keys stay on the MediaDesk server; your browser only talks to MediaDesk.'),
    h('div', { class: 'kbd-list' },
      h('div', {}, h('kbd', {}, 'Ctrl'), ' + ', h('kbd', {}, 'Space'), ' or ', h('kbd', {}, '/'), ' Search everything'),
      h('div', {}, h('kbd', {}, 'Alt'), ' + ', h('kbd', {}, 'W'), ' Close window'),
      h('div', {}, 'Drag a window to a screen edge to snap it; to the top to maximise.'),
      h('div', {}, 'On touch screens, press and hold for the right-click menu.')),
    h('div', { class: 'btn-row about-actions' },
      // The same as "Reload now" after an update: loads MediaDesk afresh.
      h('button', { class: 'btn', title: 'Load MediaDesk again (picks up an update)', onclick: () => location.reload() }, h('span', { html: icon.refresh }), 'Reload'),
      state.config.auth ? h('button', { class: 'btn', onclick: () => portal.logout().then(() => location.reload()) }, h('span', { html: icon.lock }), 'Log out') : null)));
}

// Updates from GitHub, for admins and parents. The server checks who may; the service applies
// the update, restarts MediaDesk and goes back to the old version if the new one doesn't start.
function renderUpdates() {
  const box = h('section', { class: 'update-panel' });
  const short = (sha) => String(sha || '').slice(0, 7);
  const when = (d) => (d ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
  let polling = null;

  const resultNote = (last) => {
    if (!last || ['pending', 'applying', 'trial'].includes(last.status)) return null;
    const ago = last.finishedAt ? ` on ${when(last.finishedAt)}` : '';
    if (last.status === 'done') return h('p', { class: 'update-note update-ok' }, `✓ Updated to ${short(last.to)}${ago}${last.by ? ` by ${last.by}` : ''}.`);
    return h('p', { class: 'update-note update-bad' }, `${last.status === 'rolled-back' ? '↩ Update undone' : '⚠ Update failed'}${ago}. ${last.error || ''}`);
  };

  const draw = (st, { busyText } = {}) => {
    const head = h('div', { class: 'update-head' },
      h('h3', {}, 'Updates'),
      h('span', { class: `update-badge ${st?.behind ? 'update-badge-new' : ''}` }, !st ? '' : st.busy ? 'Updating…' : st.behind ? `${st.behind} new change${st.behind === 1 ? '' : 's'}` : st.error ? 'Couldn’t check' : st.git ? 'Up to date' : 'Not set up'));
    if (!st) return clear(box, head, h('p', { class: 'small muted' }, busyText || 'Checking GitHub…'));
    const rows = [];
    if (st.current) rows.push(h('p', { class: 'small' }, 'Running ', h('code', {}, short(st.current.sha)), ` · ${st.current.subject}`, h('span', { class: 'muted' }, ` (${when(st.current.date)})`)));
    if (st.busy) {
      rows.push(h('p', { class: 'update-note' }, h('span', { class: 'update-spin' }), `${busyText || 'Updating and restarting MediaDesk. This page reconnects by itself; it usually takes under a minute.'}`));
    } else {
      rows.push(resultNote(st.last));
      if (st.error) rows.push(h('p', { class: 'update-note update-bad' }, `Couldn’t reach GitHub: ${st.error}`));
      if (st.behind) {
        rows.push(h('ul', { class: 'update-list' }, st.changes.slice(0, 15).map((c) => h('li', {}, h('span', {}, c.subject), h('span', { class: 'small muted' }, ` ${when(c.date)}`)))),
          st.behind > 15 ? h('p', { class: 'small muted' }, `…and ${st.behind - 15} more.`) : null);
        if (st.why) rows.push(h('p', { class: 'update-note update-bad' }, st.why));
      } else if (!st.git) rows.push(h('p', { class: 'update-note' }, st.why || 'This copy wasn’t installed with Git, so it can’t update itself.'));
      else if (!st.error) rows.push(h('p', { class: 'small muted' }, 'MediaDesk is up to date.'));
    }
    const apply = h('button', { class: 'btn btn-primary', disabled: !st.canApply, onclick: () => confirmApply(st) }, h('span', { html: icon.download }), 'Update and restart');
    const recheck = h('button', { class: 'btn', disabled: st.busy, onclick: async () => {
      recheck.disabled = true;
      try { draw(await req('/portal/update/check', 'POST')); } catch (err) { toastError(err, 'Couldn’t check for updates'); recheck.disabled = false; }
    } }, h('span', { html: icon.refresh }), 'Check now');
    clear(box, head, ...rows.filter(Boolean),
      h('div', { class: 'btn-row' }, st.behind ? apply : null, recheck),
      h('p', { class: 'small muted' }, `Last checked ${when(st.checkedAt)}${st.remote ? ` · ${st.remote.replace(/^https?:\/\//, '').replace(/\.git$/, '')}` : ''}. Settings, accounts and data are kept; if the new version doesn’t start, the previous one is put back.`));
    if (st.busy) watch(st.last?.id);
  };

  const req = (url, method = 'GET') => fetch(url, { method, headers: { 'X-MediaDesk': '1', Accept: 'application/json' }, credentials: 'same-origin' })
    .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`); return d; });

  async function confirmApply(st) {
    const ok = await confirmDialog({ title: 'Update MediaDesk?', message: `MediaDesk will download ${st.behind} change${st.behind === 1 ? '' : 's'} and restart. Everyone using it will be disconnected for about a minute, and videos or music playing through MediaDesk will stop.`, confirm: 'Update and restart' });
    if (!ok) return;
    draw(null, { busyText: 'Starting the update…' });
    try {
      const { job } = await req('/portal/update/apply', 'POST');
      draw({ ...st, busy: true, last: job, canApply: false });
    } catch (err) { toastError(err, 'Couldn’t update'); draw(await req('/portal/update').catch(() => st)); }
  }

  // While the server restarts, requests fail; keep asking until the update has an outcome.
  function watch(id) {
    if (polling) return;
    const started = Date.now();
    polling = setInterval(async () => {
      if (!box.isConnected) { clearInterval(polling); polling = null; return; }
      let st = null;
      try { st = await req('/portal/update'); } catch { /* restarting */ }
      if (st && !st.busy && (!id || st.last?.id === id)) {
        clearInterval(polling); polling = null;
        draw(st);
        if (st.last?.status === 'done') {
          toast('MediaDesk was updated', { body: 'Reload to use the new version.', timeout: 0, action: { label: 'Reload now', onClick: () => location.reload() } });
        } else if (st.last) toast('The update didn’t work', { type: 'error', body: st.last.error || 'The previous version is still running.', timeout: 12000 });
      } else if (Date.now() - started > 5 * 60e3) {
        clearInterval(polling); polling = null;
        clear(box, h('h3', {}, 'Updates'), h('p', { class: 'update-note update-bad' }, 'MediaDesk hasn’t come back after five minutes. On the server, open logs\\mediadesk.log, or run restart-windows.cmd.'));
      }
    }, 2500);
  }

  draw(null);
  req('/portal/update').then((st) => draw(st)).catch((err) => clear(box, h('h3', {}, 'Updates'), h('p', { class: 'update-note update-bad' }, err.message)));
  return box;
}
