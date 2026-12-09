import * as G from './google.js';
import { DAY, daysUntil, fmtDate, formatPeriod, formatSpan, isISODate } from './dates.js';

const APP_VERSION = '1.1.0';

const CATEGORIES = [
  { id: 'Food', emoji: '🍎', days: 3 },
  { id: 'Health', emoji: '💊', days: 14 },
  { id: 'Subs', emoji: '🎟️', days: 7 },
  { id: 'Finance', emoji: '💳', days: 30 },
  { id: 'Vehicles', emoji: '🚗', days: 30 },
  { id: 'Contracts', emoji: '📄', days: 90 },
  { id: 'IDs', emoji: '🪪', days: 180 },
  { id: 'Permits', emoji: '🎣', days: 180 },
  { id: 'Other', emoji: '📦', days: 30 },
];
const REMIND_OPTIONS = [1, 3, 7, 14, 30, 60, 90, 180, 365];
const catOf = (id) => CATEGORIES.find((c) => c.id === id) || CATEGORIES[CATEGORIES.length - 1];

// ---------- persistence (this device) ----------
const KEY_ITEMS = 'stopExpiry.items';
const KEY_META = 'stopExpiry.meta';

function readJSON(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
}
function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    toast('Could not save on this device. Storage may be full or blocked.');
    return false;
  }
}

let items = readJSON(KEY_ITEMS, []).map((x) => normalizeItem(x)).filter(Boolean);
// meta: { deleted: {id: isoTime}, calendarId, lastSyncedAt, dirty }
let meta = { deleted: {}, calendarId: null, lastSyncedAt: null, dirty: false, ...readJSON(KEY_META, {}) };

const saveItems = () => writeJSON(KEY_ITEMS, items);
const saveMeta = () => writeJSON(KEY_META, meta);

function normalizeItem(x, fallbackNotify) {
  if (!x || !isISODate(x.expiryDate)) return null;
  const category = CATEGORIES.some((c) => c.id === x.category) ? x.category : 'Other';
  let notify = Number(x.notifyDays ?? x.notifyPeriod);
  if (!Number.isFinite(notify) || notify < 0) notify = fallbackNotify ?? catOf(category).days;
  const now = new Date().toISOString();
  return {
    id: String(x.id || crypto.randomUUID()),
    title: String(x.title || '').trim().slice(0, 120) || 'Untitled',
    category,
    expiryDate: x.expiryDate,
    notifyDays: Math.round(notify),
    notes: String(x.notes || '').slice(0, 500),
    createdAt: x.createdAt || now,
    updatedAt: x.updatedAt || x.createdAt || now,
  };
}

// Newest change wins per item; deletions are remembered as tombstones so a
// sync from another device doesn't bring a deleted item back.
function mergeData(local, remote) {
  const ts = (s) => Date.parse(s) || 0;
  const byId = new Map();
  for (const src of [local, remote]) {
    for (const it of src.items) {
      const cur = byId.get(it.id);
      if (!cur || ts(it.updatedAt) > ts(cur.updatedAt)) byId.set(it.id, it);
    }
  }
  const deleted = { ...(local.deleted || {}) };
  for (const [id, t] of Object.entries(remote.deleted || {})) {
    if (!deleted[id] || ts(t) > ts(deleted[id])) deleted[id] = t;
  }
  for (const [id, t] of Object.entries(deleted)) {
    const it = byId.get(id);
    if (it && ts(t) >= ts(it.updatedAt)) byId.delete(id);
    else if (it) delete deleted[id]; // re-created after deletion
  }
  const cutoff = Date.now() - 365 * DAY;
  for (const [id, t] of Object.entries(deleted)) if (ts(t) < cutoff) delete deleted[id];
  return { items: [...byId.values()], deleted };
}

function parseBackup(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : null;
  if (!list) throw new Error('That file is not a Stop Expiry backup.');
  const parsed = list.map((x) => normalizeItem(x)).filter(Boolean);
  return {
    items: parsed,
    skipped: list.length - parsed.length,
    deleted: (data && typeof data.deleted === 'object' && data.deleted) || {},
    calendarId: data?.calendarId || null,
  };
}

const buildBackup = () => ({
  app: 'stop-expiry',
  version: 1,
  savedAt: new Date().toISOString(),
  calendarId: meta.calendarId,
  items,
  deleted: meta.deleted,
});

// ---------- status helpers ----------
function statusOf(item) {
  const d = daysUntil(item.expiryDate);
  if (d < 0) return 'expired';
  if (d <= item.notifyDays) return 'due';
  return 'ok';
}

function relative(d) {
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d === -1) return 'Yesterday';
  if (d < 0) return `${formatSpan(-d)} ago`;
  return `In ${formatSpan(d)}`;
}

// ---------- DOM helpers ----------
const $ = (id) => document.getElementById(id);
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

function timeAgo(isoStr) {
  const mins = Math.round((Date.now() - Date.parse(isoStr)) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  return `${Math.round(hrs / 24)} d ago`;
}

// ---------- rendering ----------
function render() {
  renderSummary();
  renderSyncBar();
  renderList();
  updateBadge();
}

function renderSummary() {
  const expired = items.filter((i) => statusOf(i) === 'expired').length;
  const due = items.filter((i) => statusOf(i) === 'due').length;
  const s = $('summary');
  s.replaceChildren();
  if (!items.length) return;
  if (expired) s.append(el('span', { class: 'chip expired' }, el('span', { class: 'dot' }), `${expired} expired`));
  if (due) s.append(el('span', { class: 'chip due' }, el('span', { class: 'dot' }), `${due} expiring soon`));
  if (!expired && !due) s.append(el('span', { class: 'chip clear' }, el('span', { class: 'dot' }), 'Nothing due soon'));
  s.append(el('span', { class: 'chip' }, `${items.length} tracked`));
}

let syncing = false;
let syncError = null;

function renderSyncBar() {
  const bar = $('syncBar');
  bar.className = 'sync-bar';
  bar.replaceChildren();
  let text = '';
  let action = null;
  if (syncing) {
    text = 'Syncing with Google…';
  } else if (!G.isConfigured()) {
    if (!items.length) return (bar.hidden = true);
    text = 'Not backed up yet. Google sync is not set up.';
    bar.classList.add('warn');
    action = ['Set up', openSettings];
  } else if (syncError) {
    text = `Sync failed: ${syncError}`;
    bar.classList.add('error');
    action = ['Retry', () => syncNow(true)];
  } else if (meta.dirty || !meta.lastSyncedAt) {
    if (!items.length && !meta.lastSyncedAt) {
      text = 'Already use Stop Expiry? Sync to bring in your items.';
    } else {
      text = 'Changes not backed up yet.';
      bar.classList.add('warn');
    }
    action = ['Sync now', () => syncNow(true)];
  } else {
    text = `Backed up and calendar updated ${timeAgo(meta.lastSyncedAt)}.`;
    action = G.hasToken() ? null : ['Sync', () => syncNow(true)];
  }
  bar.append(el('span', {}, text));
  if (action) {
    const b = el('button', { type: 'button' }, action[0]);
    b.addEventListener('click', action[1]);
    bar.append(b);
  }
  bar.hidden = false;
}

function renderList() {
  const list = $('list');
  list.replaceChildren();

  if (!items.length) {
    const add = el('button', { type: 'button', class: 'btn primary' }, 'Add your first item');
    add.addEventListener('click', () => openItem(null));
    const imp = el('button', { type: 'button', class: 'btn' }, 'Import a backup file');
    imp.addEventListener('click', () => $('importFile').click());
    list.append(
      el('div', { class: 'empty' },
        el('h2', {}, 'Nothing tracked yet'),
        el('p', {}, 'Add passports, licences, subscriptions, medicine. Anything with an expiry date.'),
        el('div', { class: 'btn-col' }, add, imp)),
    );
    return;
  }

  const q = $('search').value.trim().toLowerCase();
  const visible = items.filter((i) =>
    !q || i.title.toLowerCase().includes(q) || i.category.toLowerCase().includes(q) || i.notes.toLowerCase().includes(q));
  if (!visible.length) {
    list.append(el('p', { class: 'muted center' }, 'No matches.'));
    return;
  }

  const groups = { expired: [], due: [], ok: [] };
  for (const i of visible) groups[statusOf(i)].push(i);
  const byDate = (a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.title.localeCompare(b.title);
  groups.expired.sort((a, b) => byDate(b, a)); // most recently expired first
  groups.due.sort(byDate);
  groups.ok.sort(byDate);

  for (const [key, label] of [['expired', 'Expired'], ['due', 'Expiring soon'], ['ok', 'Later']]) {
    if (!groups[key].length) continue;
    list.append(
      el('section', { class: `group ${key}` },
        el('h2', {}, `${label} · ${groups[key].length}`),
        el('ul', {}, ...groups[key].map(itemRow))),
    );
  }
}

function itemRow(item) {
  const d = daysUntil(item.expiryDate);
  const st = statusOf(item);
  const sub = `${fmtDate(item.expiryDate)} · ${item.category}${item.notes ? ` · ${item.notes}` : ''}`;
  const btn = el('button', { type: 'button', class: `item ${st}` },
    el('span', { class: 'item-icon', 'aria-hidden': 'true' }, catOf(item.category).emoji),
    el('span', { class: 'item-main' },
      el('span', { class: 'item-title' }, item.title),
      el('span', { class: 'item-sub' }, sub)),
    el('span', { class: 'item-when' }, relative(d)),
  );
  btn.addEventListener('click', () => openItem(item));
  return el('li', {}, btn);
}

function updateBadge() {
  const n = items.filter((i) => statusOf(i) !== 'ok').length;
  try {
    if (n && navigator.setAppBadge) navigator.setAppBadge(n).catch(() => {});
    else if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
  } catch { /* not supported */ }
}

// ---------- add / edit ----------
const form = $('itemForm');
const f = (name) => form.elements.namedItem(name);
let editingId = null;
let remindTouched = false;

f('category').append(...CATEGORIES.map((c) => el('option', { value: c.id }, `${c.emoji}  ${c.id}`)));

function setRemindOptions(selected) {
  const opts = [...new Set([...REMIND_OPTIONS, selected])].sort((a, b) => a - b);
  f('notifyDays').replaceChildren(
    ...opts.map((n) => el('option', { value: String(n) }, n === 0 ? 'On the day' : `${formatPeriod(n)} before`)),
  );
  f('notifyDays').value = String(selected);
}

function openItem(item) {
  editingId = item?.id ?? null;
  form.reset();
  $('formError').hidden = true;
  $('itemDialogTitle').textContent = item ? 'Edit item' : 'Add item';
  $('deleteBtn').hidden = !item;
  f('title').value = item?.title ?? '';
  f('category').value = item?.category ?? 'Other';
  f('expiryDate').value = item?.expiryDate ?? '';
  f('notes').value = item?.notes ?? '';
  setRemindOptions(item?.notifyDays ?? catOf('Other').days);
  remindTouched = !!item;
  $('itemDialog').showModal();
  if (!item) f('title').focus();
}

f('category').addEventListener('change', () => {
  if (!remindTouched) setRemindOptions(catOf(f('category').value).days);
});
f('notifyDays').addEventListener('change', () => (remindTouched = true));
form.addEventListener('input', () => ($('formError').hidden = true));

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const title = f('title').value.trim();
  const expiryDate = f('expiryDate').value;
  const err = !title ? 'Give the item a name.' : !isISODate(expiryDate) ? 'Pick an expiry date.' : null;
  if (err) {
    $('formError').textContent = err;
    $('formError').hidden = false;
    return;
  }
  const now = new Date().toISOString();
  const existing = items.find((i) => i.id === editingId);
  const item = {
    id: existing?.id ?? crypto.randomUUID(),
    title,
    category: f('category').value,
    expiryDate,
    notifyDays: Number(f('notifyDays').value),
    notes: f('notes').value.trim(),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  items = existing ? items.map((i) => (i.id === item.id ? item : i)) : [...items, item];
  $('itemDialog').close();
  changed();
  toast(existing ? 'Saved' : `Added “${title}”`);
});

$('deleteBtn').addEventListener('click', () => {
  const item = items.find((i) => i.id === editingId);
  if (!item || !confirm(`Delete “${item.title}”?`)) return;
  items = items.filter((i) => i.id !== item.id);
  meta.deleted = { ...meta.deleted, [item.id]: new Date().toISOString() };
  $('itemDialog').close();
  changed();
  toast(`Deleted “${item.title}”`);
});

// Called from the Save / Delete taps. Every change syncs to Google: if the hour-long
// sign-in has run out, renew it now, while we're still inside the tap (browsers only
// let a page open Google's sign-in window straight from a tap), then sync.
function changed() {
  saveItems();
  meta.dirty = true;
  saveMeta();
  render();
  if (G.isConfigured() && !G.hasToken() && !syncing) {
    const renewal = G.renewSilently();
    if (renewal) {
      renewal.then(
        () => scheduleAutoSync(),
        () => {
          syncError = 'Google sign-in needed. Tap Retry.';
          render();
        },
      );
      return;
    }
  }
  scheduleAutoSync();
}

// ---------- Google sync ----------
let syncTimer = null;
let syncAgain = false;

function scheduleAutoSync() {
  if (syncing) {
    syncAgain = true;
    return;
  }
  if (!G.isConfigured() || !G.hasToken()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow(false), 1500);
}

async function syncNow(interactive) {
  if (!G.isConfigured()) {
    if (interactive) {
      toast('Google sync isn’t set up yet. Add your client ID to config.js (see SETUP.md).', 5000);
    }
    return;
  }
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncAgain = false;
  try {
    if (!G.hasToken()) {
      if (!interactive) return;
      await G.signIn();
    }
    syncing = true;
    syncError = null;
    render();
    renderSettings();

    const remote = await G.downloadBackup();
    const remoteData = remote ? parseBackup(remote.data) : { items: [], deleted: {}, calendarId: null };
    const merged = mergeData({ items, deleted: meta.deleted }, remoteData);
    items = merged.items;
    meta.deleted = merged.deleted;
    saveItems();

    let calendarNote = '';
    let calendarId = remoteData.calendarId || meta.calendarId || null;
    if (G.hasCalendarAccess()) {
      try {
        calendarId = await G.ensureCalendar(calendarId);
      } catch (e) {
        calendarNote = `Calendar: ${e.message}`;
      }
    } else {
      calendarNote = 'Calendar access was not granted, so no reminders were set.';
    }
    meta.calendarId = calendarId;

    await G.uploadBackup(buildBackup(), remote?.fileId);

    if (calendarId && !calendarNote) {
      try {
        await G.syncEvents(calendarId, items);
      } catch (e) {
        calendarNote = `Calendar: ${e.message}`;
      }
    }

    meta.lastSyncedAt = new Date().toISOString();
    if (!syncAgain) meta.dirty = false;
    saveMeta();
    if (calendarNote) toast(`Backed up to Drive. ${calendarNote}`, 6000);
    else if (interactive) toast('Backed up to Drive and calendar updated');
  } catch (e) {
    syncError = e instanceof G.AuthError ? 'Google sign-in expired. Tap Retry.' : e.message;
    if (interactive) toast(syncError, 5000);
  } finally {
    syncing = false;
    render();
    renderSettings();
    if (syncAgain) scheduleAutoSync();
  }
}

async function restoreFromDrive() {
  try {
    if (!G.hasToken()) await G.signIn();
    const remote = await G.downloadBackup();
    if (!remote) return toast('No backup found in your Google Drive yet.');
    const data = parseBackup(remote.data);
    const when = new Date(remote.modifiedTime).toLocaleString();
    if (!confirm(`Replace the ${items.length} item(s) on this device with the ${data.items.length} item(s) in your Drive backup from ${when}?`)) return;
    items = data.items;
    meta = { ...meta, deleted: data.deleted, calendarId: data.calendarId || meta.calendarId, dirty: false, lastSyncedAt: new Date().toISOString() };
    saveItems();
    saveMeta();
    syncError = null;
    render();
    renderSettings();
    toast(`Restored ${items.length} item(s) from Drive`);
  } catch (e) {
    toast(e instanceof G.AuthError ? 'Google sign-in expired. Try again.' : e.message, 5000);
  }
}

// ---------- settings ----------
function openSettings() {
  renderSettings();
  $('settingsDialog').showModal();
}

function renderSettings() {
  const configured = G.isConfigured();
  const connected = configured && G.hasToken();
  let status;
  if (!configured) status = 'Not set up yet. Add your Google OAuth client ID to config.js (see SETUP.md).';
  else if (syncing) status = 'Syncing…';
  else if (connected) status = `Connected${G.accountEmail() ? ` as ${G.accountEmail()}` : ''}.`;
  else status = 'Not connected on this device right now. You’ll be asked to sign in when you sync.';
  if (configured && meta.lastSyncedAt) status += ` Last sync ${timeAgo(meta.lastSyncedAt)}.`;
  $('googleStatus').textContent = status;
  $('syncBtn').hidden = !configured;
  $('syncBtn').textContent = connected ? 'Sync now' : 'Connect & sync';
  $('syncBtn').disabled = syncing;
  $('restoreBtn').hidden = !configured;
  $('disconnectBtn').hidden = !connected;
  $('versionLine').textContent = `Stop Expiry ${APP_VERSION} · data is stored on this device and in your Google Drive.`;
}

$('settingsBtn').addEventListener('click', openSettings);
$('syncBtn').addEventListener('click', () => syncNow(true));
$('restoreBtn').addEventListener('click', restoreFromDrive);
$('disconnectBtn').addEventListener('click', () => {
  G.signOut();
  renderSettings();
  render();
  toast('Disconnected. Your items stay on this device.');
});

$('exportBtn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(buildBackup(), null, 2)], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `stop-expiry-backup-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('importBtn').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = parseBackup(JSON.parse(await file.text()));
    const before = new Set(items.map((i) => i.id));
    const merged = mergeData({ items, deleted: meta.deleted }, { items: data.items, deleted: {} });
    items = merged.items;
    meta.deleted = merged.deleted;
    const added = items.filter((i) => !before.has(i.id)).length;
    changed();
    $('settingsDialog').close();
    toast(`Imported ${added} new item(s)${data.skipped ? `, skipped ${data.skipped} without a valid date` : ''}`, 5000);
  } catch (err) {
    toast(err instanceof SyntaxError ? 'That file isn’t valid JSON.' : err.message, 5000);
  }
});

// ---------- wiring ----------
$('addBtn').addEventListener('click', () => openItem(null));
$('search').addEventListener('input', renderList);

for (const dlg of document.querySelectorAll('dialog')) {
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('[data-close]')) dlg.close();
  });
}

let lastDay = new Date().toDateString();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const today = new Date().toDateString();
  if (today !== lastDay) {
    lastDay = today;
    render();
  }
  const stale = !meta.lastSyncedAt || Date.now() - Date.parse(meta.lastSyncedAt) > 5 * 60_000;
  if (G.hasToken() && stale) syncNow(false);
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
navigator.storage?.persist?.().catch(() => {});

render();
if (G.isConfigured() && G.hasToken()) syncNow(false);
