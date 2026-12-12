// SQLite storage for what the app remembers between runs:
//   settings     folders, tab, theme and options shown in the page
//   slot_dates   IVAC slot dates, used to check web registration validity
//   meta         bookkeeping (when the database was made, when slot dates were fetched)
//
// Everything lives in the database folder (git-ignored):
//   database/app.db      the database
//   database/backups/    a copy of each PDF taken before it was edited
//
// When database/app.db does not exist it is created, and whatever older versions
// kept in .cache/ is imported once (see migrate.js). Data read out of PDFs is
// never stored: every scan reads the PDFs fresh.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importLegacy } from './migrate.js';

// node:sqlite (Node >= 22.13) prints an "experimental" warning on load; hide only that one.
const emitWarning = process.emitWarning;
process.emitWarning = function quietSqlite(warning, ...rest) {
  if (String(warning?.message ?? warning).includes('SQLite is an experimental feature')) return;
  return emitWarning.call(process, warning, ...rest);
};
const { DatabaseSync } = await import('node:sqlite');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CUSTOM_DIR = process.env.BGD_DATA_DIR ? path.resolve(process.env.BGD_DATA_DIR) : null;
/** The database folder: database/, or BGD_DATA_DIR if set. */
export const DATA_DIR = CUSTOM_DIR || path.join(ROOT, 'database');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
/**
 * dataDir: where the database lives. legacyDir: where older versions kept their
 * data (.cache), imported when the database is created. With BGD_DATA_DIR set
 * (tests, previews) there is none, so the project's real .cache is never touched.
 */
export const DEFAULT_LOCATION = { dataDir: DATA_DIR, legacyDir: CUSTOM_DIR ? null : path.join(ROOT, '.cache') };

// 1: first version. 2: scan cache (pdf_records) removed. 3: edit log (edits) removed.
export const SCHEMA_VERSION = 3;
// Tables older versions had, dropped when such a database is opened.
const DROPPED_TABLES = ['pdf_records', 'edits'];
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS slot_dates (
    date TEXT PRIMARY KEY
  );
`;

const DB_FILES = ['app.db', 'app.db-wal', 'app.db-shm'];

/** Runs `fn` in one transaction: all of it is saved, or none of it. */
function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Creates the tables (and on a brand-new database imports .cache). Returns the import report or null. */
function setUp(db, { file, legacyDir, backupDir }, isNew) {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > SCHEMA_VERSION) throw new Error(`${file} was made by a newer version of the app; update the app.`);
  const upgrading = !isNew && version < SCHEMA_VERSION;
  transaction(db, () => {
    db.exec(SCHEMA);
    if (upgrading) for (const table of DROPPED_TABLES) db.exec(`DROP TABLE IF EXISTS ${table}`);
    if (isNew) db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('created_at', new Date().toISOString());
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
  if (upgrading) {
    db.exec('VACUUM'); // give the freed space back to the disk
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }
  if (!isNew || !legacyDir) return null;
  const report = importLegacy(db, { DatabaseSync, legacyDir, backupDir, transaction });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); // fold the import into app.db itself
  return report;
}

/**
 * Opens the database in `dataDir`, creating it (and importing .cache) when it is
 * missing, and returns its repository.
 * @param {{ dataDir: string, legacyDir: string | null }} location
 */
export function openDatabase(location = DEFAULT_LOCATION) {
  const file = path.join(location.dataDir, 'app.db');
  const backupDir = path.join(location.dataDir, 'backups');
  fs.mkdirSync(location.dataDir, { recursive: true });
  const isNew = !fs.existsSync(file);
  const db = new DatabaseSync(file);
  let migration;
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    migration = setUp(db, { file, legacyDir: location.legacyDir, backupDir }, isNew);
  } catch (err) {
    db.close();
    // A half-made new database is removed so the next start tries again from scratch.
    if (isNew) for (const name of DB_FILES) fs.rmSync(path.join(location.dataDir, name), { force: true });
    throw err;
  }
  return repository(db, { file, backupDir, migration });
}

/** The data operations the rest of the app uses. */
function repository(db, { file, backupDir, migration }) {
  const q = {
    allSettings: db.prepare('SELECT key, value FROM settings'),
    putSetting: db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)'),
    slotDates: db.prepare('SELECT date FROM slot_dates ORDER BY date'),
    addSlotDate: db.prepare('INSERT INTO slot_dates (date) VALUES (?)'),
    getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    putMeta: db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)'),
  };
  let closed = false;

  return {
    file,
    backupDir,
    /** What creating the database imported from .cache (see migrate.js), or null. */
    migration,

    // ----- settings -----
    getSettings() {
      return Object.fromEntries(q.allSettings.all().map((r) => [r.key, JSON.parse(r.value)]));
    },
    /** Saves several settings at once ({ key: value }). */
    putSettings(values) {
      transaction(db, () => { for (const [k, v] of Object.entries(values)) q.putSetting.run(k, JSON.stringify(v)); });
    },

    // ----- slot dates -----
    getSlotDates() {
      return { dates: q.slotDates.all().map((r) => r.date), fetchedAt: q.getMeta.get('slot_dates_fetched_at')?.value || null };
    },
    /** Replaces the stored slot dates with a freshly downloaded list. */
    saveSlotDates(dates) {
      transaction(db, () => {
        db.exec('DELETE FROM slot_dates');
        for (const d of new Set(dates)) q.addSlotDate.run(d);
        q.putMeta.run('slot_dates_fetched_at', new Date().toISOString());
      });
    },

    /** Closes the database; SQLite then folds the -wal file into app.db. Safe to call twice. */
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}

let shared = null;
/** The app's database, opened (and created + migrated if needed) on first use. */
export function getDb() {
  shared ||= openDatabase(DEFAULT_LOCATION);
  return shared;
}
