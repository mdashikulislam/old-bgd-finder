// Editing PDFs in place: registration date, single fields, and Make Primary.

import express from 'express';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { compareFields } from '../matcher.js';
import { setRegistrationDate } from '../regdate.js';
import { setFieldValue, EDITABLE_FIELDS } from '../fieldedit.js';
import { extractPdf } from '../extractor.js';
import { log } from '../log.js';
import { knownPathOf } from './files.js';
import { DEFAULT_PRIMARY_MARK } from './settings.js';

const MAX_COMPARE_PAIRS = 200;

/** Saves `bytes` over `file` (atomically) after copying the original to the backups folder. Returns the backup path. */
async function savePdfEdit(backupDir, file, original, bytes) {
  await fsp.mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.join(backupDir, `${stamp}__${path.basename(file)}`);
  await fsp.writeFile(backup, original);
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  await fsp.writeFile(tmp, bytes);
  await fsp.rename(tmp, file);
  return backup;
}

/** Wraps a JSON handler: errors become { error } with their status (400 by default) and are logged. */
function jsonAction(name, handler) {
  return async (req, res) => {
    try {
      res.json(await handler(req));
    } catch (err) {
      log.error(`${name} failed:`, err);
      res.status(err.status || 400).json({ error: err.message });
    }
  };
}

/**
 * @param {{ scanRunning: boolean, knownFiles: Set<string> }} state
 * @param {{ backupDir: string, getSettings: () => object }} db
 */
export function editRoutes(state, db) {
  const router = express.Router();
  const knownPath = knownPathOf(state.knownFiles);
  const assertNoScan = () => {
    if (state.scanRunning) throw Object.assign(new Error('A scan is running. Try again when it finishes.'), { status: 409 });
  };

  // Rewrites the web registration date (vertical margin line + signature "Date :").
  router.post('/api/registration-date', jsonAction('registration-date', async (req) => {
    assertNoScan();
    const file = knownPath(req.body?.path);
    const original = await fsp.readFile(file);
    const result = await setRegistrationDate(new Uint8Array(original), req.body?.date);
    const backup = await savePdfEdit(db.backupDir, file, original, result.bytes);
    const data = await extractPdf(file);
    return {
      ok: true,
      registrationDate: data.registrationDate || result.formDate,
      webRegistration: result.webRegistration,
      signatureDate: result.signatureDate,
      backup,
    };
  }));

  // Changes one applicant field (see lib/fieldedit.js for which ones and how).
  router.post('/api/edit-field', jsonAction('edit-field', async (req) => {
    assertNoScan();
    const file = knownPath(req.body?.path);
    const field = String(req.body?.field || '');
    if (!Object.hasOwn(EDITABLE_FIELDS, field)) throw new Error('This field cannot be edited.');
    const original = await fsp.readFile(file);
    const current = await extractPdf(file);
    const result = await setFieldValue(new Uint8Array(original), field, current[field], req.body?.value);
    const backup = await savePdfEdit(db.backupDir, file, original, result.bytes);
    const data = await extractPdf(file);
    return { ok: true, field, value: data[field] ?? result.value, data, backup };
  }));

  // Marks a file as the primary copy by adding the primary mark (Settings, default "--pp")
  // before its extension: "X.pdf" -> "X--pp.pdf". Never overwrites an existing file.
  router.post('/api/make-primary', jsonAction('make-primary', async (req) => {
    assertNoScan();
    const file = knownPath(req.body?.path);
    const mark = db.getSettings().primaryMark || DEFAULT_PRIMARY_MARK;
    const ext = path.extname(file);
    const base = path.basename(file, ext);
    if (base.toLowerCase().includes(mark.toLowerCase())) throw new Error('This file is already marked primary.');
    const target = path.join(path.dirname(file), `${base}${mark}${ext}`);
    const taken = await fsp.stat(target).then(() => true, () => false);
    if (taken) throw new Error(`A file named ${path.basename(target)} already exists in this folder.`);
    await fsp.rename(file, target);
    state.knownFiles.delete(file);
    state.knownFiles.add(target);
    return { ok: true, path: target, name: path.basename(target), folder: path.dirname(target) };
  }));

  // Re-runs the field-by-field comparison after an edit: { pairs: [{ a, b }] } -> [{ same, diff }].
  router.post('/api/compare-fields', (req, res) => {
    const pairs = req.body?.pairs;
    if (!Array.isArray(pairs) || pairs.length > MAX_COMPARE_PAIRS) return res.status(400).json({ error: 'Invalid request.' });
    const strings = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([, v]) => typeof v === 'string'));
    res.json({ results: pairs.map((p) => compareFields(strings(p?.a), strings(p?.b))) });
  });

  return router;
}
