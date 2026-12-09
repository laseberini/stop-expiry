// Google sign-in (browser-only OAuth token), Drive backup file and Calendar reminders.
// No server: the browser talks to Google's APIs directly with a short-lived access token.
//
// Scopes are deliberately narrow:
//  - drive.file: the app can only see files it created itself (its backup file).
//  - calendar.app.created: the app can only manage calendars it created itself.

import { addDays, fmtDate, formatPeriod, todayISO } from './dates.js';

const SCOPE_DRIVE = 'https://www.googleapis.com/auth/drive.file';
const SCOPE_CAL = 'https://www.googleapis.com/auth/calendar.app.created';
const TOKEN_KEY = 'stopExpiry.token';
const BACKUP_NAME = 'stop-expiry-backup.json';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const CAL = 'https://www.googleapis.com/calendar/v3';

export class AuthError extends Error {}

const clientId = () => String(window.STOP_EXPIRY_CONFIG?.googleClientId || '').trim();
export const isConfigured = () => /\.apps\.googleusercontent\.com$/.test(clientId());

// ---------- token ----------
function readToken() {
  try {
    const t = JSON.parse(localStorage.getItem(TOKEN_KEY));
    return t && t.exp > Date.now() ? t : null;
  } catch {
    return null;
  }
}
let tok = readToken();
function storeToken(t) {
  tok = t;
  try {
    if (t) localStorage.setItem(TOKEN_KEY, JSON.stringify(t));
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* ignore */ }
}

export const hasToken = () => !!tok && tok.exp - 60_000 > Date.now();
export const accountEmail = () => tok?.email || '';
export const hasCalendarAccess = () => !!tok?.scope?.split(' ').includes(SCOPE_CAL);

function waitForGis() {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    (function check() {
      if (window.google?.accounts?.oauth2) return resolve();
      if (Date.now() - start > 10_000) return reject(new Error('Couldn’t load Google sign-in. Check your connection.'));
      setTimeout(check, 100);
    })();
  });
}

// The Google account last used on this device, so an expired sign-in can be renewed
// without asking again. Falls back to the email kept with an older (expired) token.
const ACCOUNT_KEY = 'stopExpiry.account';
export function lastAccount() {
  try {
    return localStorage.getItem(ACCOUNT_KEY) || JSON.parse(localStorage.getItem(TOKEN_KEY))?.email || '';
  } catch {
    return '';
  }
}

// One token client for the whole session, created as soon as Google's script loads, so a
// renewal can start straight from a tap (browsers block windows opened later than that).
let client = null;
let pending = null;
function getClient() {
  if (client || !isConfigured() || !window.google?.accounts?.oauth2) return client;
  const settle = (fn, arg) => {
    const p = pending;
    pending = null;
    p?.[fn](arg);
  };
  client = google.accounts.oauth2.initTokenClient({
    client_id: clientId(),
    scope: `${SCOPE_DRIVE} ${SCOPE_CAL}`,
    callback: (r) => (r.error ? settle('reject', new Error(r.error_description || r.error)) : settle('resolve', r)),
    error_callback: (err) =>
      settle('reject', new Error(err?.type === 'popup_closed' ? 'Sign-in was cancelled.' : err?.message || 'Sign-in failed.')),
  });
  return client;
}
if (isConfigured()) waitForGis().then(getClient).catch(() => {});

// Starts Google's token request right away (synchronously) and resolves once signed in.
function requestToken(overrides) {
  const c = getClient();
  if (!c) return null;
  pending?.reject(new Error('Sign-in was cancelled.'));
  const p = new Promise((resolve, reject) => (pending = { resolve, reject }));
  c.requestAccessToken(overrides);
  return p.then(finishSignIn);
}

export async function signIn() {
  await waitForGis();
  return requestToken({});
}

// Renew an expired sign-in for the account used before, without the account picker or
// consent screen. Call it straight from a tap: Google briefly opens and closes a window.
// Returns null when there's nothing to renew (never signed in here, or not loaded yet).
export function renewSilently() {
  const hint = lastAccount();
  if (!hint) return null;
  return requestToken({ prompt: '', login_hint: hint });
}

async function finishSignIn(resp) {
  if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPE_DRIVE)) {
    throw new Error('Google Drive access is needed for backups. Please allow it when signing in.');
  }
  storeToken({
    access_token: resp.access_token,
    exp: Date.now() + (Number(resp.expires_in) || 3600) * 1000,
    scope: resp.scope || '',
  });
  try {
    const r = await api(`${DRIVE}/about?fields=user(emailAddress)`);
    const j = await r.json();
    storeToken({ ...tok, email: j.user?.emailAddress || '' });
    if (tok.email) localStorage.setItem(ACCOUNT_KEY, tok.email);
  } catch { /* email is only cosmetic */ }
  return tok;
}

export function signOut() {
  const t = tok;
  storeToken(null);
  try {
    localStorage.removeItem(ACCOUNT_KEY);
  } catch { /* ignore */ }
  try {
    if (t && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(t.access_token, () => {});
  } catch { /* ignore */ }
}

async function api(url, { method = 'GET', json, body, headers = {}, allow = [] } = {}) {
  if (!hasToken()) throw new AuthError('Not signed in to Google.');
  const h = { Authorization: `Bearer ${tok.access_token}`, ...headers };
  if (json !== undefined) {
    h['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const r = await fetch(url, { method, headers: h, body });
  if (r.status === 401) {
    storeToken(null);
    throw new AuthError('Google sign-in expired.');
  }
  if (!r.ok && !allow.includes(r.status)) {
    let msg = `HTTP ${r.status}`;
    try {
      msg = (await r.json()).error?.message || msg;
    } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return r;
}

// ---------- Drive backup ----------
async function findBackup() {
  const q = encodeURIComponent(`name = '${BACKUP_NAME}' and trashed = false`);
  const r = await api(`${DRIVE}/files?q=${q}&spaces=drive&orderBy=modifiedTime desc&pageSize=1&fields=files(id,modifiedTime)`);
  return (await r.json()).files?.[0] || null;
}

export async function downloadBackup() {
  const f = await findBackup();
  if (!f) return null;
  const r = await api(`${DRIVE}/files/${f.id}?alt=media`);
  let data;
  try {
    data = JSON.parse(await r.text());
  } catch {
    // Never overwrite a backup we can't read.
    throw new Error('The backup file in Drive is damaged. Fix or delete it in Drive, then sync again.');
  }
  return { fileId: f.id, modifiedTime: f.modifiedTime, data };
}

export async function uploadBackup(data, fileId) {
  const body = JSON.stringify(data, null, 1);
  if (fileId) {
    await api(`${UPLOAD}/files/${fileId}?uploadType=media`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    return fileId;
  }
  const boundary = `stopexpiry${Math.random().toString(36).slice(2)}`;
  const metadata = {
    name: BACKUP_NAME,
    mimeType: 'application/json',
    description: 'Backup of the Stop Expiry app. Managed by the app.',
  };
  const multipart =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
  const r = await api(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipart,
  });
  return (await r.json()).id;
}

// ---------- Calendar reminders ----------
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export async function ensureCalendar(calendarId) {
  if (calendarId) {
    const r = await api(`${CAL}/calendars/${encodeURIComponent(calendarId)}`, { allow: [403, 404] });
    if (r.ok) return calendarId;
  }
  const r = await api(`${CAL}/calendars`, {
    method: 'POST',
    json: {
      summary: 'Stop Expiry',
      description: 'Expiry reminders from the Stop Expiry app. The app rewrites this calendar on every sync, so make changes in the app, not here.',
      timeZone: timeZone(),
    },
  });
  return (await r.json()).id;
}

// Calendar event IDs must use the characters a–v and 0–9.
function eventBase(id) {
  const s = String(id).toLowerCase();
  if (/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/.test(s)) return s.replace(/-/g, '');
  return Array.from(new TextEncoder().encode(String(id)), (b) => b.toString(16).padStart(2, '0')).join('');
}

function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

// Two events per item, both at 09:00 local time:
//  1. "heads-up" on (expiry − remind period), e.g. passport 6 months ahead.
//     Google only allows reminders up to 4 weeks before an event, which is why
//     this is its own event and not a reminder on the expiry event.
//  2. on the expiry date itself, with an extra pop-up the day before.
export function buildEvents(items) {
  const zone = timeZone();
  const today = todayISO();
  const at9 = (date) => ({
    start: { dateTime: `${date}T09:00:00`, timeZone: zone },
    end: { dateTime: `${date}T09:15:00`, timeZone: zone },
  });
  const events = [];
  for (const it of items) {
    const base = eventBase(it.id);
    const lines = [`Expires: ${fmtDate(it.expiryDate)}`, `Category: ${it.category}`];
    if (it.notes) lines.push(`Notes: ${it.notes}`);
    lines.push('', 'Managed by the Stop Expiry app.');
    const description = lines.join('\n');

    // Skip a heads-up whose date has already passed (item added late, or it already fired).
    const headsUp = addDays(it.expiryDate, -it.notifyDays);
    if (it.notifyDays > 0 && headsUp >= today) {
      events.push({
        id: `${base}r`,
        summary: `⏳ ${it.title} expires in ${formatPeriod(it.notifyDays)}`,
        description,
        ...at9(headsUp),
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 0 }, { method: 'email', minutes: 0 }] },
      });
    }
    events.push({
      id: `${base}e`,
      summary: `⚠️ ${it.title} expires today`,
      description,
      ...at9(it.expiryDate),
      reminders: {
        useDefault: false,
        overrides: [{ method: 'popup', minutes: 0 }, { method: 'popup', minutes: 1440 }, { method: 'email', minutes: 0 }],
      },
    });
  }
  for (const ev of events) {
    ev.transparency = 'transparent'; // shows as "free", doesn't block your schedule
    ev.extendedProperties = { private: { stopExpiry: '1', h: hash(JSON.stringify(ev)) } };
  }
  return events;
}

export async function syncEvents(calendarId, items) {
  const cal = `${CAL}/calendars/${encodeURIComponent(calendarId)}/events`;
  const want = new Map(buildEvents(items).map((e) => [e.id, e]));

  const have = new Map();
  let pageToken = '';
  do {
    const r = await api(
      `${cal}?maxResults=2500&showDeleted=false&fields=items(id,extendedProperties),nextPageToken` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''),
    );
    const j = await r.json();
    for (const e of j.items || []) have.set(e.id, e);
    pageToken = j.nextPageToken || '';
  } while (pageToken);

  let created = 0, updated = 0, removed = 0;
  for (const [id, ev] of want) {
    const cur = have.get(id);
    if (cur) {
      if (cur.extendedProperties?.private?.h !== ev.extendedProperties.private.h) {
        await api(`${cal}/${id}`, { method: 'PUT', json: ev });
        updated++;
      }
      continue;
    }
    const r = await api(cal, { method: 'POST', json: ev, allow: [409] });
    // 409: an event with this ID was deleted earlier. Bring it back.
    if (r.status === 409) await api(`${cal}/${id}`, { method: 'PUT', json: { ...ev, status: 'confirmed' } });
    created++;
  }
  for (const id of have.keys()) {
    if (!want.has(id)) {
      await api(`${cal}/${id}`, { method: 'DELETE', allow: [404, 410] });
      removed++;
    }
  }
  return { created, updated, removed };
}
