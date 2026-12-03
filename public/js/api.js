// Thin clients for the portal's proxy endpoints. Credentials never reach the browser.

export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function request(url, { method = 'GET', body, headers = {} } = {}) {
  const init = { method, headers: { Accept: 'application/json', 'X-MediaDesk': '1', ...headers }, credentials: 'same-origin' };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, init);
  if (res.status === 401 && url.startsWith('/portal') === false && (await isLoggedOut())) {
    window.dispatchEvent(new Event('mediadesk:logout'));
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  // A web page instead of an answer: a proxy in front of MediaDesk (Cloudflare, nginx…) or an
  // older server sent its own error page, so say that rather than show the page's HTML.
  if (typeof data === 'string' && /^\s*</.test(data) && /html/i.test(res.headers.get('content-type') || '')) throw new ApiError(pageError(res), res.status);
  // The server rejects requests from a page running code from before an update.
  if (data && data.code === 'stale-page') window.dispatchEvent(new Event('mediadesk:stale'));
  if (!res.ok) {
    const msg = (data && (data.error || data.message || (Array.isArray(data) && data[0]?.errorMessage))) || `HTTP ${res.status}`;
    throw new ApiError(msg, res.status);
  }
  return data;
}

// The message for an HTML page that came back instead of MediaDesk's own answer.
export function pageError(res) {
  const via = res.headers.get('cf-ray') || /cloudflare/i.test(res.headers.get('server') || '') ? 'Cloudflare' : 'the server or a proxy in front of MediaDesk';
  if (res.status === 524 || res.status === 504) return `MediaDesk took too long to answer, so ${via} gave up (HTTP ${res.status}). Try again.`;
  return `MediaDesk didn’t answer this itself: ${via} sent an error page instead (HTTP ${res.status}). Reload the page (Ctrl+F5); if it keeps happening, restart MediaDesk.`;
}

async function isLoggedOut() {
  try { const s = await (await fetch('/portal/session')).json(); return s.auth && !s.authed; } catch { return false; }
}

const qs = (params) => {
  if (!params) return '';
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
  return s ? `?${s}` : '';
};

function rest(base) {
  return {
    get: (path, params) => request(`${base}/${path}${qs(params)}`),
    post: (path, body, params) => request(`${base}/${path}${qs(params)}`, { method: 'POST', body: body ?? {} }),
    put: (path, body, params) => request(`${base}/${path}${qs(params)}`, { method: 'PUT', body }),
    del: (path, params) => request(`${base}/${path}${qs(params)}`, { method: 'DELETE' }),
    url: (path, params) => `${base}/${path}${qs(params)}`,
  };
}

export const radarr = rest('/api/radarr/api/v3');
export const sonarr = rest('/api/sonarr/api/v3');
export const jellyfin = rest('/api/jellyfin');
export const nzbget = (method, ...params) => request('/api/nzbget', { method: 'POST', body: { method, params } });
export const plex = rest('/api/plex');
// Plex wraps every answer in a MediaContainer.
export const plexGet = async (path, params) => (await plex.get(path, params))?.MediaContainer || {};
// Plex scales pictures itself; they come through MediaDesk so the token stays on the server.
export const plexImage = (pathOnServer, width = 300, height = Math.round(width * 1.5)) => (pathOnServer
  ? `/api/plex/photo/:/transcode?${new URLSearchParams({ width, height, minSize: 1, upscale: 1, url: pathOnServer })}` : null);

export const portal = {
  config: () => request('/portal/config'),
  saveConfig: (cfg) => request('/portal/config', { method: 'POST', body: cfg }),
  test: () => request('/portal/test'),
  session: () => request('/portal/session'),
  login: (password) => request('/portal/login', { method: 'POST', body: { password } }),
  logout: () => request('/portal/logout', { method: 'POST' }),
  notifications: () => request('/portal/notifications'),
  markRead: (app) => request('/portal/notifications/read', { method: 'POST', body: { app } }),
  clearNotifications: (app) => request('/portal/notifications/clear', { method: 'POST', body: { app } }),
  // Sign in with Plex (the PIN flow); the token never reaches the browser.
  plexPin: () => request('/portal/plex/pin', { method: 'POST', body: {} }),
  plexPinStatus: (id) => request(`/portal/plex/pin/${encodeURIComponent(id)}`),
  plexUse: (choice) => request('/portal/plex/use', { method: 'POST', body: choice }),
  // Send to Kindle: a test email through the saved email server.
  kindleTest: () => request('/portal/ebooks/kindle/test', { method: 'POST' }),
};

// Shared state filled at boot.
export const state = { config: null, jellyfinUser: null };

export async function jellyfinUserId() {
  if (state.jellyfinUser) return state.jellyfinUser;
  const configured = state.config?.services.jellyfin.userId;
  if (configured) return (state.jellyfinUser = configured);
  const users = await jellyfin.get('Users');
  const pick = users.find((u) => u.Policy?.IsAdministrator) || users[0];
  if (!pick) throw new Error('No Jellyfin users found');
  return (state.jellyfinUser = pick.Id);
}

export const jellyfinImage = (id, { type = 'Primary', height = 360, tag } = {}) =>
  jellyfin.url(`Items/${id}/Images/${type}`, { fillHeight: height, quality: 90, tag });

// This app's preferences from Settings (with defaults filled in by the server).
export const appPref = (app, key) => state.config?.appSettings?.[app]?.[key];

export const serviceLink = (svc) => state.config?.services[svc]?.publicUrl || '';
export const isConfigured = (svc) => Boolean(state.config?.services[svc]?.configured);
