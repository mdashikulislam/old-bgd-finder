import express from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findPdfs, extractAll } from './lib/scanner.js';
import { matchRecords, compareFields, RULES } from './lib/matcher.js';
import { searchRecord, parseQueries, SEARCH_FIELDS } from './lib/search.js';
import { findDuplicates, DUP_FIELDS, KEY_LABELS } from './lib/duplicates.js';
import { setRegistrationDate } from './lib/regdate.js';
import { setFieldValue, EDITABLE_FIELDS } from './lib/fieldedit.js';
import { extractPdf } from './lib/extractor.js';
import { getDb, BACKUP_DIR } from './lib/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';
const START_PORT = Number(process.env.PORT) || 4321;

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Open the database now: on first run this creates database/app.db and imports .cache.
const db = getDb();
reportMigration(db);

/** Prints what creating the database imported from .cache, if it just did. */
function reportMigration({ migration: m, file }) {
  if (!m) return;
  const rel = (p) => path.relative(__dirname, p) || p;
  console.log(`  ✔ Created ${rel(file)}${m.slotDates ? ` and imported ${m.slotDates} slot dates from .cache` : ''}.`);
  if (m.movedBackups) console.log(`  ✔ Moved ${m.movedBackups} backups to ${rel(BACKUP_DIR)}.`);
  if (m.removed.length) console.log(`  ✔ Deleted the old files now in the database: ${m.removed.join(', ')}.`);
  if (m.cacheRemoved) console.log('  ✔ Removed the empty .cache folder.');
  else if (m.left.length) console.log(`  ! Still in .cache (not used any more; check and delete by hand): ${m.left.join(', ')}`);
}

// Close the database on exit (Ctrl+C, kill, nodemon restart) so app.db holds everything.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGUSR2']) {
  process.once(signal, () => {
    db.close();
    process.exit(0);
  });
}

// Only files that were part of a scan (this run, or any earlier one recorded in
// the database) may be served, revealed or edited.
const knownFiles = new Set();
let scanRunning = false;

const IS_WIN = process.platform === 'win32';

/** Normalise a user-typed or pasted folder path for the current OS. */
function cleanPath(input) {
  let p = String(input || '').trim();
  p = p.replace(/^["']+|["']+$/g, '').trim(); // Windows "Copy as path" wraps in quotes
  if (/^file:\/\//i.test(p)) {
    try { p = fileURLToPath(p); } catch { /* keep as typed */ }
  }
  if (!IS_WIN) p = p.replace(/\\ /g, ' '); // dragged from a POSIX terminal: "My\ Folder"
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(1));
  if (!p) return '';
  if (IS_WIN && /^[a-zA-Z]:$/.test(p)) p += '\\'; // "D:" alone means the drive root, not its cwd
  return path.resolve(p);
}

async function listDrives() {
  const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('');
  const found = await Promise.all(letters.map(async (l) => {
    const root = `${l}:\\`;
    const st = await fsp.stat(root).catch(() => null);
    return st?.isDirectory() ? root : null;
  }));
  return found.filter(Boolean).sort();
}

async function assertDir(p) {
  const st = await fsp.stat(p).catch(() => null);
  if (!st || !st.isDirectory()) throw new Error(`Folder not found: ${p}`);
}

app.get('/api/info', (_req, res) => {
  res.json({
    platform: process.platform,
    home: os.homedir(),
    rules: Object.entries(RULES).map(([key, r]) => ({ key, ...r })),
    searchFields: Object.entries(SEARCH_FIELDS).map(([key, f]) => ({ key, label: f.label })),
    dupFields: Object.entries(DUP_FIELDS).map(([key, f]) => ({ key, label: f.label })),
    dupKeyLabels: KEY_LABELS,
  });
});

// ---------- folder picking ----------

function nativePicker(title) {
  return new Promise((resolve, reject) => {
    let cmd, args;
    if (process.platform === 'darwin') {
      cmd = 'osascript';
      args = ['-e', `POSIX path of (choose folder with prompt "${title.replace(/"/g, '')}")`];
    } else if (process.platform === 'win32') {
      cmd = 'powershell.exe';
      args = ['-NoProfile', '-STA', '-Command',
        `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;` +
        `Add-Type -AssemblyName System.Windows.Forms;` +
        `$d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = '${title.replace(/'/g, '')}';` +
        `$f = New-Object System.Windows.Forms.Form -Property @{TopMost=$true};` +
        `if ($d.ShowDialog($f) -eq 'OK') { $d.SelectedPath }`];
    } else {
      cmd = 'zenity';
      args = ['--file-selection', '--directory', `--title=${title}`];
    }
    const run = (cmd, args, onMissing) => execFile(cmd, args, { timeout: 10 * 60 * 1000 }, (err, stdout, stderr) => {
      if (err?.code === 'ENOENT' && onMissing) return onMissing();
      const out = stdout.trim();
      if (out) return resolve(out.length > 1 ? out.replace(/[\/\\]$/, '') : out);
      // User cancelled (osascript -128 / zenity exit 1 / empty powershell output)
      if (!err || /-128|User canceled/i.test(stderr) || err.code === 1) return resolve(null);
      reject(err);
    });
    // Linux: zenity (GNOME) first, kdialog (KDE) as a fallback; otherwise the in-app browser is used.
    const kdialog = () => run('kdialog', ['--getexistingdirectory', os.homedir(), '--title', title]);
    run(cmd, args, cmd === 'zenity' ? kdialog : null);
  });
}

app.post('/api/pick-folder', async (req, res) => {
  try {
    const picked = await nativePicker(req.body?.title || 'Select a folder');
    res.json(picked ? { path: picked } : { cancelled: true });
  } catch {
    res.json({ unsupported: true });
  }
});

app.get('/api/browse', async (req, res) => {
  try {
    const raw = String(req.query.path ?? '');
    // Windows: an empty path after going "up" from a drive root lists the drives ("This PC").
    if (IS_WIN && raw === '' && req.query.drives === '1') {
      const drives = await listDrives();
      return res.json({ path: '', label: 'This PC', parent: null, dirs: drives.map((d) => ({ name: d, path: d })), pdfCount: 0 });
    }
    const dir = cleanPath(raw) || os.homedir();
    await assertDir(dir);
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const dirs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
      .map((name) => ({ name, path: path.join(dir, name) }));
    const pdfCount = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.pdf')).length;
    const parentDir = path.dirname(dir);
    const atRoot = parentDir === dir;
    // At a Windows drive root, "up" goes to the drive list (parent = '').
    const parent = atRoot ? (IS_WIN ? '' : null) : parentDir;
    res.json({ path: dir, label: dir, parent, dirs, pdfCount });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ---------- compare (Server-Sent Events) ----------

app.get('/api/compare', async (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const ac = new AbortController();
  res.on('close', () => ac.abort());

  if (scanRunning) {
    send('fail', { message: 'Another comparison is already running. Please wait for it to finish.' });
    return res.end();
  }
  scanRunning = true;
  const t0 = Date.now();

  try {
    const newPath = cleanPath(req.query.newPath);
    const oldPath = cleanPath(req.query.oldPath);
    const rules = String(req.query.rules || 'passport').split(',');
    if (!req.query.newPath || !req.query.oldPath) throw new Error('Please choose both folders.');
    await assertDir(newPath);
    await assertDir(oldPath);

    send('phase', { phase: 'discover', label: 'Finding PDF files…' });
    const [newFiles, oldFiles] = await Promise.all([findPdfs(newPath), findPdfs(oldPath)]);
    send('discovered', { newCount: newFiles.length, oldCount: oldFiles.length });
    if (!newFiles.length) throw new Error('No PDF files were found in the NEW folder.');
    if (!oldFiles.length) throw new Error('No PDF files were found in the OLD folder.');

    const total = newFiles.length + oldFiles.length;
    let done = 0;
    let lastEmit = 0;
    const tick = (rec, side) => {
      done++;
      knownFiles.add(rec.path);
      const now = Date.now();
      if (now - lastEmit > 120 || done === total) {
        lastEmit = now;
        send('progress', { done, total, side, current: rec.name });
      }
    };

    send('phase', { phase: 'new', label: 'Reading new files…' });
    const newRecs = await extractAll(newFiles, { rootDir: newPath, signal: ac.signal, onItem: (r) => tick(r, 'new') });
    if (ac.signal.aborted) return;
    send('phase', { phase: 'old', label: 'Reading old archive…' });
    const oldRecs = await extractAll(oldFiles, { rootDir: oldPath, signal: ac.signal, onItem: (r) => tick(r, 'old') });
    if (ac.signal.aborted) return;

    send('phase', { phase: 'match', label: 'Matching records…' });
    const results = matchRecords(newRecs, oldRecs, rules);

    const errors = [...newRecs, ...oldRecs]
      .filter((r) => r.error || !r.data?.hasText || (!r.data.passportNo && !r.data.nid && !r.data.fullName))
      .map((r) => ({
        path: r.path,
        name: r.name,
        reason: r.error || (!r.data?.hasText ? 'No text layer (scanned image PDF)' : 'No applicant fields detected'),
      }));

    send('done', {
      newPath,
      oldPath,
      rules,
      stats: {
        newCount: newRecs.length,
        oldCount: oldRecs.length,
        matched: results.filter((r) => r.matches.length).length,
        errors: errors.length,
        ms: Date.now() - t0,
      },
      results,
      errors,
    });
  } catch (err) {
    send('fail', { message: err.message });
  } finally {
    scanRunning = false;
    res.end();
  }
});

// ---------- search (Server-Sent Events) ----------

app.get('/api/search', async (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const ac = new AbortController();
  res.on('close', () => ac.abort());

  if (scanRunning) {
    send('fail', { message: 'Another scan is already running. Please wait for it to finish.' });
    return res.end();
  }
  scanRunning = true;
  const t0 = Date.now();

  try {
    const dir = cleanPath(req.query.path);
    const field = SEARCH_FIELDS[req.query.field] ? String(req.query.field) : 'passport';
    const queries = parseQueries(req.query.q || '');
    if (!req.query.path) throw new Error('Please choose a folder to search.');
    if (!queries.length) throw new Error('Please type something to search for.');
    await assertDir(dir);

    send('phase', { label: 'Finding PDF files…' });
    const files = await findPdfs(dir);
    if (!files.length) throw new Error('No PDF files were found in this folder.');
    send('discovered', { count: files.length });

    send('phase', { label: 'Searching PDFs…' });
    let done = 0;
    let lastEmit = 0;
    const recs = await extractAll(files, {
      rootDir: dir,
      signal: ac.signal,
      onItem: (rec) => {
        done++;
        knownFiles.add(rec.path);
        const now = Date.now();
        if (now - lastEmit > 120 || done === files.length) {
          lastEmit = now;
          send('progress', { done, total: files.length, current: rec.name });
        }
      },
    });
    if (ac.signal.aborted) return;

    const results = [];
    for (const rec of recs) {
      const m = searchRecord(rec, queries, field);
      if (m) results.push({ record: rec, ...m });
    }
    results.sort((a, b) => (a.record.data?.fullName || '').localeCompare(b.record.data?.fullName || ''));

    send('done', {
      path: dir,
      field,
      queries,
      notFound: queries.filter((q) => !results.some((r) => r.queries.includes(q))),
      stats: { scanned: recs.length, found: results.length, ms: Date.now() - t0 },
      results,
    });
  } catch (err) {
    send('fail', { message: err.message });
  } finally {
    scanRunning = false;
    res.end();
  }
});

// ---------- analyze (Server-Sent Events) ----------

const ANALYZE_FIELDS = ['givenName', 'surname', 'passportNo', 'nid', 'dob', 'gender', 'applicationId', 'phone', 'mobile', 'email', 'registrationDate'];

app.get('/api/analyze', async (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const ac = new AbortController();
  res.on('close', () => ac.abort());

  if (scanRunning) {
    send('fail', { message: 'Another scan is already running. Please wait for it to finish.' });
    return res.end();
  }
  scanRunning = true;
  const t0 = Date.now();

  try {
    const dir = cleanPath(req.query.path);
    if (!req.query.path) throw new Error('Please choose a folder to analyze.');
    await assertDir(dir);

    send('phase', { label: 'Finding PDF files…' });
    const files = await findPdfs(dir);
    if (!files.length) throw new Error('No PDF files were found in this folder.');
    send('discovered', { count: files.length });

    send('phase', { label: 'Reading PDFs…' });
    let done = 0;
    let lastEmit = 0;
    const recs = await extractAll(files, {
      rootDir: dir,
      signal: ac.signal,
      onItem: (rec) => {
        done++;
        knownFiles.add(rec.path);
        const now = Date.now();
        if (now - lastEmit > 120 || done === files.length) {
          lastEmit = now;
          send('progress', { done, total: files.length, current: rec.name });
        }
      },
    });
    if (ac.signal.aborted) return;

    const rows = [];
    const errors = [];
    for (const rec of recs) {
      if (rec.error || !rec.data?.hasText) {
        errors.push({ path: rec.path, name: rec.name, reason: rec.error || 'No readable text (scanned image?)' });
        continue;
      }
      const d = {};
      for (const k of ANALYZE_FIELDS) if (rec.data[k]) d[k] = rec.data[k];
      rows.push({ path: rec.path, name: rec.name, folder: rec.folder, relFolder: rec.relFolder, data: d });
    }
    rows.sort((a, b) => a.path.localeCompare(b.path));

    send('done', {
      path: dir,
      stats: { scanned: recs.length, readable: rows.length, unreadable: errors.length, ms: Date.now() - t0 },
      rows,
      errors,
    });
  } catch (err) {
    send('fail', { message: err.message });
  } finally {
    scanRunning = false;
    res.end();
  }
});

// ---------- duplicates (Server-Sent Events) ----------

const DUP_DATA_FIELDS = ['givenName', 'surname', 'passportNo', 'nid', 'applicationId', 'phone', 'mobile', 'email', 'registrationDate', 'dob'];

app.get('/api/duplicates', async (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const ac = new AbortController();
  res.on('close', () => ac.abort());

  if (scanRunning) {
    send('fail', { message: 'Another scan is already running. Please wait for it to finish.' });
    return res.end();
  }
  scanRunning = true;
  const t0 = Date.now();

  try {
    const dir = cleanPath(req.query.path);
    const field = DUP_FIELDS[req.query.field] ? String(req.query.field) : 'any';
    if (!req.query.path) throw new Error('Please choose a folder to check.');
    await assertDir(dir);

    send('phase', { label: 'Finding PDF files…' });
    const files = await findPdfs(dir);
    if (!files.length) throw new Error('No PDF files were found in this folder.');
    send('discovered', { count: files.length });

    send('phase', { label: 'Reading PDFs…' });
    let done = 0;
    let lastEmit = 0;
    const recs = await extractAll(files, {
      rootDir: dir,
      signal: ac.signal,
      onItem: (rec) => {
        done++;
        knownFiles.add(rec.path);
        const now = Date.now();
        if (now - lastEmit > 120 || done === files.length) {
          lastEmit = now;
          send('progress', { done, total: files.length, current: rec.name });
        }
      },
    });
    if (ac.signal.aborted) return;

    send('phase', { label: 'Looking for duplicates…' });
    const readable = recs.filter((r) => !r.error && r.data?.hasText);
    const slim = (rec) => {
      const d = {};
      for (const k of DUP_DATA_FIELDS) if (rec.data[k]) d[k] = rec.data[k];
      return { path: rec.path, name: rec.name, folder: rec.folder, relFolder: rec.relFolder, data: d };
    };
    const groups = findDuplicates(readable, field).map((g) => ({ key: g.key, label: g.label, value: g.value, records: g.records.map(slim) }));

    send('done', {
      path: dir,
      field,
      stats: {
        scanned: recs.length,
        readable: readable.length,
        unreadable: recs.length - readable.length,
        groups: groups.length,
        files: new Set(groups.flatMap((g) => g.records.map((r) => r.path))).size,
        ms: Date.now() - t0,
      },
      groups,
    });
  } catch (err) {
    send('fail', { message: err.message });
  } finally {
    scanRunning = false;
    res.end();
  }
});

// ---------- file actions ----------

function knownPath(p) {
  const abs = path.resolve(String(p || ''));
  if (!knownFiles.has(abs)) throw Object.assign(new Error('Unknown file'), { status: 403 });
  return abs;
}

app.get('/api/file', (req, res) => {
  try {
    const file = knownPath(req.query.path);
    res.type('application/pdf');
    res.set('Cache-Control', 'no-store'); // the file may be edited in place
    res.set('Content-Disposition', `inline; filename="${encodeURIComponent(path.basename(file))}"`);
    fs.createReadStream(file).on('error', () => res.status(404).end()).pipe(res);
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

app.post('/api/reveal', (req, res) => {
  try {
    const file = knownPath(req.body?.path);
    const open = req.body?.open;
    let cmd, args;
    if (process.platform === 'darwin') [cmd, args] = ['open', open ? [file] : ['-R', file]];
    else if (process.platform === 'win32') [cmd, args] = ['explorer.exe', open ? [file] : ['/select,', file]];
    else [cmd, args] = ['xdg-open', [open ? file : path.dirname(file)]];
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message });
  }
});

// ---------- editing PDFs in place ----------

const MAX_COMPARE_PAIRS = 200;

function assertNoScan() {
  if (scanRunning) throw Object.assign(new Error('A scan is running. Try again when it finishes.'), { status: 409 });
}

/** Saves `bytes` over `file` (atomically) after copying the original to database/backups. Returns the backup path. */
async function savePdfEdit(file, original, bytes) {
  await fsp.mkdir(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.join(BACKUP_DIR, `${stamp}__${path.basename(file)}`);
  await fsp.writeFile(backup, original);
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  await fsp.writeFile(tmp, bytes);
  await fsp.rename(tmp, file);
  return backup;
}

// Rewrites the web registration date (vertical margin line + signature "Date :").
app.post('/api/registration-date', async (req, res) => {
  try {
    assertNoScan();
    const file = knownPath(req.body?.path);
    const original = await fsp.readFile(file);
    const result = await setRegistrationDate(new Uint8Array(original), req.body?.date);
    const backup = await savePdfEdit(file, original, result.bytes);
    const data = await extractPdf(file);
    res.json({
      ok: true,
      registrationDate: data.registrationDate || result.formDate,
      webRegistration: result.webRegistration,
      signatureDate: result.signatureDate,
      backup,
    });
  } catch (err) {
    console.error('registration-date failed:', err);
    res.status(err.status || 400).json({ error: err.message });
  }
});

// Changes one applicant field (see lib/fieldedit.js for which ones and how).
app.post('/api/edit-field', async (req, res) => {
  try {
    assertNoScan();
    const file = knownPath(req.body?.path);
    const field = String(req.body?.field || '');
    if (!Object.hasOwn(EDITABLE_FIELDS, field)) throw new Error('This field cannot be edited.');
    const original = await fsp.readFile(file);
    const current = await extractPdf(file);
    const result = await setFieldValue(new Uint8Array(original), field, current[field], req.body?.value);
    const backup = await savePdfEdit(file, original, result.bytes);
    const data = await extractPdf(file);
    res.json({ ok: true, field, value: data[field] ?? result.value, data, backup });
  } catch (err) {
    console.error('edit-field failed:', err);
    res.status(err.status || 400).json({ error: err.message });
  }
});

// Marks a file as the primary copy by adding the primary mark (Settings, default "--pp")
// before its extension: "X.pdf" -> "X--pp.pdf". Never overwrites an existing file.
app.post('/api/make-primary', async (req, res) => {
  try {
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
    knownFiles.delete(file);
    knownFiles.add(target);
    res.json({ ok: true, path: target, name: path.basename(target), folder: path.dirname(target) });
  } catch (err) {
    console.error('make-primary failed:', err);
    res.status(err.status || 400).json({ error: err.message });
  }
});

// Re-runs the field-by-field comparison after an edit: { pairs: [{ a, b }] } -> [{ same, diff }].
app.post('/api/compare-fields', (req, res) => {
  const pairs = req.body?.pairs;
  if (!Array.isArray(pairs) || pairs.length > MAX_COMPARE_PAIRS) return res.status(400).json({ error: 'Invalid request.' });
  const strings = (o) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([, v]) => typeof v === 'string'));
  res.json({ results: pairs.map((p) => compareFields(strings(p?.a), strings(p?.b))) });
});

// ---------- settings & IVAC slot dates (stored in the database) ----------

// Settings the page may save, with a check for each value.
const isShortString = (v) => typeof v === 'string' && v.length <= 4096;
// The mark added to a file name by Make Primary (see /api/make-primary).
const DEFAULT_PRIMARY_MARK = '--pp';
const PRIMARY_MARK_MAX_LENGTH = 20;
// 1-20 characters that are allowed in a file name, without spaces at either end.
const isPrimaryMark = (v) => typeof v === 'string' && v.length > 0 && v.length <= PRIMARY_MARK_MAX_LENGTH
  && v === v.trim() && !/[\\/:*?"<>|\x00-\x1f]/.test(v) && !/^\.+$/.test(v);

const SETTING_RULES = {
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
};

app.get('/api/settings', (_req, res) => res.json(db.getSettings()));

// Saves { key: value } pairs; unknown keys or bad values are refused as a whole.
app.post('/api/settings', (req, res) => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
  const entries = body ? Object.entries(body) : [];
  const bad = entries.find(([k, v]) => !Object.hasOwn(SETTING_RULES, k) || !SETTING_RULES[k](v));
  if (!body || bad) return res.status(400).json({ error: bad ? `Invalid setting: ${bad[0]}` : 'Invalid request.' });
  db.putSettings(Object.fromEntries(entries));
  res.json({ ok: true });
});

const SLOT_DATES_URL = 'https://cdn.jsdelivr.net/gh/asif-iqbal-ju/ivac-slot-date/dates.json';
const SLOT_FETCH_TIMEOUT_MS = 8000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Downloads the IVAC slot dates and stores them. Returns { dates, source, error? }. */
async function refreshSlotDates() {
  try {
    const res = await fetch(SLOT_DATES_URL, { signal: AbortSignal.timeout(SLOT_FETCH_TIMEOUT_MS), headers: { 'Cache-Control': 'no-cache' } });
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

// Called by the page on every load: fresh list when online, the stored one otherwise.
app.get('/api/slot-dates', async (_req, res) => res.json(await refreshSlotDates()));

// Loaded by index.html before app.js so the page starts with the saved settings and slot dates.
app.get('/boot.js', (_req, res) => {
  const boot = { settings: db.getSettings(), slotDates: { ...db.getSlotDates(), source: 'saved' } };
  res.type('application/javascript').set('Cache-Control', 'no-store');
  res.send(`window.__BOOT__ = ${JSON.stringify(boot).replace(/</g, '\\u003c')};`);
});

// ---------- start ----------

function listen(port) {
  const server = app.listen(port, HOST, () => {
    const url = `http://localhost:${port}`;
    console.log(`\n  ✔ Ivac BGD Scanner is running at ${url}\n`);
    if (!process.env.NO_OPEN) {
      const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
      spawn(opener, [url], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
    }
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && port < START_PORT + 20) listen(port + 1);
    else throw err;
  });
}
listen(START_PORT);
refreshSlotDates().then((r) => {
  if (r.source !== 'live') console.log(`  ! Could not download IVAC slot dates (${r.error}); using ${r.dates.length ? 'the saved list' : 'today as the check date'}.`);
});
