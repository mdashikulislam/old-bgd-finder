import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../lib/db.js';

const BACKUP_NAME = '2026-11-30T10-49-38-426Z__NAHID BGD 9NOV.pdf';
const CURRENT_TABLES = ['settings', 'slot_dates'];

/** A temp project root: dataDir = root/database, legacyDir = root/.cache (not created). */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bgd-db-'));
  const location = { dataDir: path.join(root, 'database'), legacyDir: path.join(root, '.cache') };
  return { root, location, cache: location.legacyDir, data: location.dataDir };
}

function writeJsonCache(cache) {
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, 'pdf-index.json'), JSON.stringify({ version: 2, entries: { '/a/A.pdf|1|1': { passportNo: 'X' } } }));
}

function writeBackup(cache, name = BACKUP_NAME) {
  fs.mkdirSync(path.join(cache, 'backups'), { recursive: true });
  fs.writeFileSync(path.join(cache, 'backups', name), 'pdf');
}

/** A database as the first SQLite version made it (version 1: scan cache and edit log tables). */
function writeVersion1Database(file, { slotDates = [], settings = {}, records = 0, edits = 0 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE pdf_records (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime_ms REAL NOT NULL,
      data TEXT NOT NULL, extractor_version INTEGER NOT NULL, extracted_at TEXT NOT NULL);
    CREATE TABLE edits (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, action TEXT NOT NULL, field TEXT,
      old_value TEXT, new_value TEXT, backup_path TEXT, created_at TEXT NOT NULL);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE slot_dates (date TEXT PRIMARY KEY);
    PRAGMA user_version = 1;`);
  const addRecord = db.prepare('INSERT INTO pdf_records VALUES (?, 1, 1, ?, 2, ?)');
  for (let i = 0; i < records; i++) addRecord.run(`/a/${i}.pdf`, JSON.stringify({ passportNo: 'X'.repeat(500) }), 'now');
  const addEdit = db.prepare("INSERT INTO edits (path, action, created_at) VALUES (?, 'edit', 'now')");
  for (let i = 0; i < edits; i++) addEdit.run(`/a/${i}.pdf`);
  for (const d of slotDates) db.prepare('INSERT INTO slot_dates VALUES (?)').run(d);
  for (const [k, v] of Object.entries(settings)) db.prepare('INSERT INTO settings VALUES (?, ?)').run(k, JSON.stringify(v));
  db.close();
}

const tablesOf = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  db.close();
  return names;
};

test('fresh install: creates database/app.db with only settings and slot dates', () => {
  const { location, data, cache } = project();
  const db = openDatabase(location);
  assert.equal(db.file, path.join(data, 'app.db'));
  assert.equal(db.migration, null);
  db.close();
  assert.deepEqual(tablesOf(path.join(data, 'app.db')), CURRENT_TABLES);
  assert.ok(!fs.existsSync(cache), '.cache is not created');
});

test('upgrade from the JSON version: the old scan cache is deleted, backups are moved, .cache is removed', () => {
  const { location, data, cache } = project();
  writeJsonCache(cache);
  writeBackup(cache);

  const db = openDatabase(location);
  assert.equal(db.migration.movedBackups, 1);
  assert.deepEqual(db.migration.removed, ['pdf-index.json']);
  assert.ok(fs.existsSync(path.join(data, 'backups', BACKUP_NAME)), 'backup file moved into database/backups');
  assert.ok(!fs.existsSync(cache));
  assert.equal(db.migration.cacheRemoved, true);
  db.close();
});

test('upgrade from the earlier .cache/app.db (still open elsewhere): slot dates come across', () => {
  const { location, cache } = project();
  writeVersion1Database(path.join(cache, 'app.db'), { records: 3, edits: 2, slotDates: ['2026-12-17', '2026-12-20'], settings: { theme: 'dark' } });
  writeJsonCache(cache);
  const holder = new DatabaseSync(path.join(cache, 'app.db')); // another copy of the app has it open
  holder.exec("INSERT INTO slot_dates (date) VALUES ('2026-12-24')"); // a change still in the -wal file

  const db = openDatabase(location);
  holder.close();
  assert.equal(db.migration.slotDates, 3);
  assert.deepEqual(db.getSlotDates().dates, ['2026-12-17', '2026-12-20', '2026-12-24']);
  assert.deepEqual(db.getSettings(), {}, 'settings come from the browser, not the old database');
  if (process.platform === 'win32') {
    // Windows will not delete a file that was open during the import: it is left and reported.
    assert.ok(db.migration.left.includes('app.db'));
  } else {
    assert.ok(!fs.existsSync(cache));
  }
  db.close();
  assert.deepEqual(tablesOf(db.file), CURRENT_TABLES);
});

test('an existing older database/app.db: scan cache and edit log tables are dropped, the rest kept, file shrinks', () => {
  const { location, data } = project();
  const file = path.join(data, 'app.db');
  writeVersion1Database(file, { records: 2000, edits: 50, slotDates: ['2026-12-17'], settings: { theme: 'dark', newPath: '/x', rules: ['nid'] } });
  const before = fs.statSync(file).size;

  const db = openDatabase(location);
  assert.equal(db.migration, null);
  assert.deepEqual(db.getSettings(), { theme: 'dark', newPath: '/x', rules: ['nid'] });
  assert.deepEqual(db.getSlotDates().dates, ['2026-12-17']);
  db.close();
  assert.deepEqual(tablesOf(file), CURRENT_TABLES);
  assert.ok(fs.statSync(file).size < before / 4, `file shrank (${before} -> ${fs.statSync(file).size} bytes)`);
});

test('a version-2 database (edit log, no scan cache) is upgraded too', () => {
  const { location, data } = project();
  const file = path.join(data, 'app.db');
  writeVersion1Database(file, { edits: 5, settings: { theme: 'light' } });
  const v2 = new DatabaseSync(file);
  v2.exec('DROP TABLE pdf_records; PRAGMA user_version = 2;');
  v2.close();

  const db = openDatabase(location);
  assert.deepEqual(db.getSettings(), { theme: 'light' });
  db.close();
  assert.deepEqual(tablesOf(file), CURRENT_TABLES);
});

test('a version-3 database (with the meta table) is upgraded: meta dropped, settings and slot dates kept', () => {
  const { location, data } = project();
  const file = path.join(data, 'app.db');
  writeVersion1Database(file, { slotDates: ['2026-12-17'], settings: { rules: ['nid'] } });
  const v3 = new DatabaseSync(file);
  v3.exec("DROP TABLE pdf_records; DROP TABLE edits; INSERT INTO meta VALUES ('created_at', 'x'); PRAGMA user_version = 3;");
  v3.close();

  const db = openDatabase(location);
  assert.deepEqual(db.getSettings(), { rules: ['nid'] });
  assert.deepEqual(db.getSlotDates().dates, ['2026-12-17']);
  db.close();
  assert.deepEqual(tablesOf(file), CURRENT_TABLES);
});

test('re-start: nothing is imported again, data is kept, a new .cache is left alone', () => {
  const { location, cache } = project();
  writeBackup(cache);
  const first = openDatabase(location);
  first.putSettings({ theme: 'dark' });
  first.close();

  writeJsonCache(cache);
  const db = openDatabase(location);
  assert.equal(db.migration, null);
  assert.deepEqual(db.getSettings(), { theme: 'dark' });
  assert.ok(fs.existsSync(path.join(cache, 'pdf-index.json')), 'an existing database never imports again');
  db.close();
});

test('an unreadable old database is left in .cache and reported; the rest is imported', () => {
  const { location, cache } = project();
  writeBackup(cache);
  fs.writeFileSync(path.join(cache, 'app.db'), 'this is not a database');
  const quiet = console.error;
  console.error = () => {};
  try {
    const db = openDatabase(location);
    assert.equal(db.migration.movedBackups, 1);
    assert.deepEqual(db.migration.left, ['app.db']);
    assert.equal(db.migration.cacheRemoved, false);
    db.close();
  } finally {
    console.error = quiet;
  }
});

test('a failed migration removes the half-made database so the next start tries again', () => {
  const { location, data, cache } = project();
  writeBackup(cache);
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'backups'), 'not a folder'); // moving backups will fail

  assert.throws(() => openDatabase(location));
  assert.ok(!fs.existsSync(path.join(data, 'app.db')), 'no half-made database left');
  assert.ok(fs.existsSync(path.join(cache, 'backups', BACKUP_NAME)), 'old data untouched');

  fs.rmSync(path.join(data, 'backups'));
  const db = openDatabase(location);
  assert.equal(db.migration.movedBackups, 1);
  db.close();
});

test('custom folder (BGD_DATA_DIR): no legacy folder, nothing imported', () => {
  const { root } = project();
  const db = openDatabase({ dataDir: path.join(root, 'custom'), legacyDir: null });
  assert.equal(db.migration, null);
  db.close();
});

test('settings and slot dates round-trip', () => {
  const { location } = project();
  const db = openDatabase(location);
  db.putSettings({ theme: 'dark', rules: ['passport', 'nid'] });
  assert.deepEqual(db.getSettings(), { theme: 'dark', rules: ['passport', 'nid'] });
  db.saveSlotDates(['2026-12-17', '2026-12-17', '2027-01-05']);
  assert.deepEqual(db.getSlotDates(), { dates: ['2026-12-17', '2027-01-05'] });
  db.close();
  db.close(); // closing twice is harmless
});
