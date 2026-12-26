// The four scans, each streamed to the page with Server-Sent Events.

import express from 'express';
import { findPdfs, extractAll } from '../scanner.js';
import { matchRecords } from '../matcher.js';
import { searchRecord, parseQueries, SEARCH_FIELDS } from '../search.js';
import { findDuplicates, DUP_FIELDS } from '../duplicates.js';
import { cleanPath, assertDir } from '../paths.js';
import { scanStream, progressCounter } from '../http/scan-stream.js';

const ANALYZE_FIELDS = ['givenName', 'surname', 'passportNo', 'nid', 'dob', 'gender', 'applicationId', 'phone', 'mobile', 'email', 'registrationDate', 'journeyDate'];
const DUP_DATA_FIELDS = ['givenName', 'surname', 'passportNo', 'nid', 'applicationId', 'phone', 'mobile', 'email', 'registrationDate', 'dob'];
const BUSY = 'Another scan is already running. Please wait for it to finish.';

/** Only the listed fields of a record's data, for smaller responses. */
function pick(data, keys) {
  return Object.fromEntries(keys.filter((k) => data[k]).map((k) => [k, data[k]]));
}

/** Finds the PDFs in one folder for a single-folder scan; fails clearly when there are none. */
async function filesIn(query, missingMessage, send) {
  const dir = cleanPath(query.path);
  if (!query.path) throw new Error(missingMessage);
  await assertDir(dir);
  send('phase', { label: 'Finding PDF files…' });
  const files = await findPdfs(dir);
  if (!files.length) throw new Error('No PDF files were found in this folder.');
  send('discovered', { count: files.length });
  return { dir, files };
}

/** Reads every file of a single-folder scan with progress. */
function readAll(files, dir, { send, signal, knownFiles }) {
  const tick = progressCounter({ total: files.length, send, knownFiles });
  return extractAll(files, { rootDir: dir, signal, onItem: (rec) => tick(rec) });
}

function compare(state) {
  return scanStream(state, 'Another comparison is already running. Please wait for it to finish.', async ({ query, send, signal, startedAt }) => {
    const newPath = cleanPath(query.newPath);
    const oldPath = cleanPath(query.oldPath);
    const rules = String(query.rules || 'passport').split(',');
    if (!query.newPath || !query.oldPath) throw new Error('Please choose both folders.');
    await assertDir(newPath);
    await assertDir(oldPath);

    send('phase', { phase: 'discover', label: 'Finding PDF files…' });
    const [newFiles, oldFiles] = await Promise.all([findPdfs(newPath), findPdfs(oldPath)]);
    send('discovered', { newCount: newFiles.length, oldCount: oldFiles.length });
    if (!newFiles.length) throw new Error('No PDF files were found in the NEW folder.');
    if (!oldFiles.length) throw new Error('No PDF files were found in the OLD folder.');

    const tick = progressCounter({ total: newFiles.length + oldFiles.length, send, knownFiles: state.knownFiles });
    send('phase', { phase: 'new', label: 'Reading new files…' });
    const newRecs = await extractAll(newFiles, { rootDir: newPath, signal, onItem: (r) => tick(r, { side: 'new' }) });
    if (signal.aborted) return undefined;
    send('phase', { phase: 'old', label: 'Reading old archive…' });
    const oldRecs = await extractAll(oldFiles, { rootDir: oldPath, signal, onItem: (r) => tick(r, { side: 'old' }) });
    if (signal.aborted) return undefined;

    send('phase', { phase: 'match', label: 'Matching records…' });
    const results = matchRecords(newRecs, oldRecs, rules);
    const errors = [...newRecs, ...oldRecs]
      .filter((r) => r.error || !r.data?.hasText || (!r.data.passportNo && !r.data.nid && !r.data.fullName))
      .map((r) => ({
        path: r.path,
        name: r.name,
        reason: r.error || (!r.data?.hasText ? 'No text layer (scanned image PDF)' : 'No applicant fields detected'),
      }));
    return {
      newPath,
      oldPath,
      rules,
      stats: {
        newCount: newRecs.length,
        oldCount: oldRecs.length,
        matched: results.filter((r) => r.matches.length).length,
        errors: errors.length,
        ms: Date.now() - startedAt,
      },
      results,
      errors,
    };
  });
}

function search(state) {
  return scanStream(state, BUSY, async ({ query, send, signal, startedAt }) => {
    const field = SEARCH_FIELDS[query.field] ? String(query.field) : 'passport';
    const queries = parseQueries(query.q || '');
    if (query.path && !queries.length) throw new Error('Please type something to search for.');
    const { dir, files } = await filesIn(query, 'Please choose a folder to search.', send);
    send('phase', { label: 'Searching PDFs…' });
    const recs = await readAll(files, dir, { send, signal, knownFiles: state.knownFiles });
    if (signal.aborted) return undefined;

    const results = recs
      .map((rec) => ({ rec, m: searchRecord(rec, queries, field) }))
      .filter(({ m }) => m)
      .map(({ rec, m }) => ({ record: rec, ...m }))
      .sort((a, b) => (a.record.data?.fullName || '').localeCompare(b.record.data?.fullName || ''));
    return {
      path: dir,
      field,
      queries,
      notFound: queries.filter((q) => !results.some((r) => r.queries.includes(q))),
      stats: { scanned: recs.length, found: results.length, ms: Date.now() - startedAt },
      results,
    };
  });
}

function analyze(state) {
  return scanStream(state, BUSY, async ({ query, send, signal, startedAt }) => {
    const { dir, files } = await filesIn(query, 'Please choose a folder to analyze.', send);
    send('phase', { label: 'Reading PDFs…' });
    const recs = await readAll(files, dir, { send, signal, knownFiles: state.knownFiles });
    if (signal.aborted) return undefined;

    const unreadable = (rec) => rec.error || !rec.data?.hasText;
    const errors = recs.filter(unreadable)
      .map((rec) => ({ path: rec.path, name: rec.name, reason: rec.error || 'No readable text (scanned image?)' }));
    const rows = recs.filter((rec) => !unreadable(rec))
      .map((rec) => ({ path: rec.path, name: rec.name, folder: rec.folder, relFolder: rec.relFolder, data: pick(rec.data, ANALYZE_FIELDS) }))
      .sort((a, b) => a.path.localeCompare(b.path));
    return {
      path: dir,
      stats: { scanned: recs.length, readable: rows.length, unreadable: errors.length, ms: Date.now() - startedAt },
      rows,
      errors,
    };
  });
}

function duplicates(state) {
  return scanStream(state, BUSY, async ({ query, send, signal, startedAt }) => {
    const field = DUP_FIELDS[query.field] ? String(query.field) : 'any';
    const { dir, files } = await filesIn(query, 'Please choose a folder to check.', send);
    send('phase', { label: 'Reading PDFs…' });
    const recs = await readAll(files, dir, { send, signal, knownFiles: state.knownFiles });
    if (signal.aborted) return undefined;

    send('phase', { label: 'Looking for duplicates…' });
    const readable = recs.filter((r) => !r.error && r.data?.hasText);
    const slim = (rec) => ({ path: rec.path, name: rec.name, folder: rec.folder, relFolder: rec.relFolder, data: pick(rec.data, DUP_DATA_FIELDS) });
    const groups = findDuplicates(readable, field)
      .map((g) => ({ key: g.key, label: g.label, value: g.value, records: g.records.map(slim) }));
    return {
      path: dir,
      field,
      stats: {
        scanned: recs.length,
        readable: readable.length,
        unreadable: recs.length - readable.length,
        groups: groups.length,
        files: new Set(groups.flatMap((g) => g.records.map((r) => r.path))).size,
        ms: Date.now() - startedAt,
      },
      groups,
    };
  });
}

/** @param {{ scanRunning: boolean, knownFiles: Set<string> }} state */
export function scanRoutes(state) {
  const router = express.Router();
  router.get('/api/compare', compare(state));
  router.get('/api/search', search(state));
  router.get('/api/analyze', analyze(state));
  router.get('/api/duplicates', duplicates(state));
  return router;
}
