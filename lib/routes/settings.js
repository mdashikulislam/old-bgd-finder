// Settings and IVAC slot dates, both stored in the database.

import express from 'express';

const isShortString = (v) => typeof v === 'string' && v.length <= 4096;
const isBoolean = (v) => typeof v === 'boolean';
// The mark added to a file name by Make Primary (see routes/edits.js).
export const DEFAULT_PRIMARY_MARK = '--pp';
const PRIMARY_MARK_MAX_LENGTH = 20;
// 1-20 characters that are allowed in a file name, without spaces at either end.
export const isPrimaryMark = (v) => typeof v === 'string' && v.length > 0 && v.length <= PRIMARY_MARK_MAX_LENGTH
  && v === v.trim() && !/[\\/:*?"<>|\x00-\x1f]/.test(v) && !/^\.+$/.test(v);

// Settings the page may save, with a check for each value.
export const SETTING_RULES = {
  theme: (v) => v === 'light' || v === 'dark',
  mode: isShortString,
  rules: (v) => Array.isArray(v) && v.length <= 20 && v.every(isShortString),
  newPath: isShortString,
  oldPath: isShortString,
  searchPath: isShortString,
  searchField: isShortString,
  analyzePath: isShortString,
  dupPath: isShortString,
  dupField: isShortString,
  primaryMark: isPrimaryMark,
  updateCheck: isBoolean, // no longer used (updates are mandatory); still accepted from older pages
  betaUpdates: isBoolean, // include test (pre-release) versions
};

const SLOT_DATES_URL = 'https://cdn.jsdelivr.net/gh/asif-iqbal-ju/ivac-slot-date/dates.json';
const SLOT_FETCH_TIMEOUT_MS = 8000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Downloads the IVAC slot dates and stores them. Returns { dates, source, error? }. */
export async function refreshSlotDates(db, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(SLOT_DATES_URL, { signal: AbortSignal.timeout(SLOT_FETCH_TIMEOUT_MS), headers: { 'Cache-Control': 'no-cache' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = await res.json();
    const dates = Array.isArray(list) ? list.filter((d) => typeof d === 'string' && ISO_DATE_RE.test(d)).sort() : [];
    if (!dates.length) throw new Error('the list is empty');
    db.saveSlotDates(dates);
    return { ...db.getSlotDates(), source: 'live' };
  } catch (err) {
    const saved = db.getSlotDates();
    return { ...saved, source: saved.dates.length ? 'saved' : 'none', error: err.name === 'TimeoutError' ? 'timed out' : err.message };
  }
}

/** @param {object} db the repository from lib/db.js */
export function settingsRoutes(db, { fetchImpl = fetch } = {}) {
  const router = express.Router();

  router.get('/api/settings', (_req, res) => res.json(db.getSettings()));

  // Saves { key: value } pairs; unknown keys or bad values are refused as a whole.
  router.post('/api/settings', (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
    const entries = body ? Object.entries(body) : [];
    const bad = entries.find(([k, v]) => !Object.hasOwn(SETTING_RULES, k) || !SETTING_RULES[k](v));
    if (!body || bad) return res.status(400).json({ error: bad ? `Invalid setting: ${bad[0]}` : 'Invalid request.' });
    db.putSettings(Object.fromEntries(entries));
    res.json({ ok: true });
  });

  // Called by the page on every load: fresh list when online, the stored one otherwise.
  router.get('/api/slot-dates', async (_req, res) => res.json(await refreshSlotDates(db, fetchImpl)));

  // Loaded by index.html before app.js so the page starts with the saved settings and slot dates.
  router.get('/boot.js', (_req, res) => {
    const boot = { settings: db.getSettings(), slotDates: { ...db.getSlotDates(), source: 'saved' } };
    res.type('application/javascript').set('Cache-Control', 'no-store');
    res.send(`window.__BOOT__ = ${JSON.stringify(boot).replace(/</g, '\\u003c')};`);
  });

  return router;
}
