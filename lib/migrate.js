// One-time import of what older versions kept in .cache/, run when the
// database is created (see db.js):
//   .cache/app.db          earlier SQLite database     -> slot_dates
//   .cache/backups/        PDF copies taken on edits   -> moved to database/backups
//   .cache/pdf-index.json  old scan cache              -> not needed any more, deleted
// Settings are not taken from the old app.db: the browser holds the newer ones,
// and the page copies them in when the new database has none (see public/app.js).
//
// Only after the import is saved and checked are the old files deleted and
// .cache removed (if nothing else is in it). An old database that could not be
// read is left where it is and reported.

import fs from 'node:fs';
import path from 'node:path';

const OLD_SCAN_CACHE_FILES = ['pdf-index.json', 'pdf-index.json.migrated', 'pdf-index.json.tmp'];
const OLD_DB_FILES = ['app.db', 'app.db-wal', 'app.db-shm'];

/** Renames, falling back to copy + delete when the folders are on different disks. */
function moveFile(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
}

/** `file`, or `file` with a number before the extension when that name is taken. */
function freeName(file) {
  const ext = path.extname(file);
  const stem = file.slice(0, file.length - ext.length);
  let candidate = file;
  for (let i = 2; fs.existsSync(candidate); i++) candidate = `${stem} (${i})${ext}`;
  return candidate;
}

function removeIfEmpty(dir) {
  try {
    if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
  } catch { /* in use or not empty: leave it */ }
}

/** Deletes one file. False when the system refuses (for example, it is still open on Windows). */
function tryRemove(file) {
  try {
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** Moves every file in `fromDir` into `toDir`. Returns how many were moved. */
function moveBackups(fromDir, toDir) {
  if (!fs.existsSync(fromDir)) return 0;
  fs.mkdirSync(toDir, { recursive: true });
  let moved = 0;
  for (const name of fs.readdirSync(fromDir)) {
    const from = path.join(fromDir, name);
    if (!fs.statSync(from).isFile()) continue;
    moveFile(from, freeName(path.join(toDir, name)));
    moved++;
  }
  return moved;
}

/** Reads an earlier SQLite database's slot dates. */
function readOldDatabase(DatabaseSync, file) {
  const empty = { slotDates: [] };
  if (!fs.existsSync(file)) return { ...empty, ok: true };
  let old;
  try {
    old = new DatabaseSync(file);
    const tables = new Set(old.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    return {
      slotDates: tables.has('slot_dates') ? old.prepare('SELECT date FROM slot_dates').all().map((r) => r.date) : [],
      ok: true,
    };
  } catch (err) {
    console.error(`  ! Could not read ${file} (${err.message}); it is left in place.`);
    return { ...empty, ok: false };
  } finally {
    old?.close();
  }
}

/** Writes the old slot dates into the new database (inside a transaction). */
function writeImport(db, oldDb) {
  const addSlot = db.prepare('INSERT OR IGNORE INTO slot_dates (date) VALUES (?)');
  for (const d of oldDb.slotDates) addSlot.run(d);
}

/** True when the new database holds everything that was read from .cache. */
function importComplete(db, oldDb) {
  return db.prepare('SELECT COUNT(*) AS n FROM slot_dates').get().n === new Set(oldDb.slotDates).size
    && db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok';
}

/** Deletes the old files that are now in the database (or not needed), then .cache itself if empty. */
function removeOldFiles(legacyDir, oldDb) {
  const names = [...OLD_SCAN_CACHE_FILES, ...(oldDb.ok ? OLD_DB_FILES : [])];
  // On Windows a file another running copy still has open cannot be deleted; it stays and is
  // reported as left over instead of stopping the start-up.
  const removed = names.filter((name) => fs.existsSync(path.join(legacyDir, name)) && tryRemove(path.join(legacyDir, name)));
  removeIfEmpty(path.join(legacyDir, 'backups'));
  removeIfEmpty(legacyDir);
  return removed;
}

/**
 * Imports .cache into a newly created database.
 * @returns {null | { movedBackups: number, slotDates: number, removed: string[], left: string[],
 *   cacheRemoved: boolean }} null when there is no .cache
 */
export function importLegacy(db, { DatabaseSync, legacyDir, backupDir, transaction }) {
  if (!fs.existsSync(legacyDir)) return null;
  const movedBackups = moveBackups(path.join(legacyDir, 'backups'), backupDir);
  const oldDb = readOldDatabase(DatabaseSync, path.join(legacyDir, 'app.db'));
  transaction(db, () => writeImport(db, oldDb));

  const complete = importComplete(db, oldDb);
  if (!complete) console.error('  ! The import from .cache did not add up; the old files are left in place.');
  const removed = complete ? removeOldFiles(legacyDir, oldDb) : [];
  const left = fs.existsSync(legacyDir) ? fs.readdirSync(legacyDir) : [];

  return { movedBackups, slotDates: oldDb.slotDates.length, removed, left, cacheRemoved: !fs.existsSync(legacyDir) };
}
