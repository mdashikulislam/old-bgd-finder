// Installing an update in a packaged build:
//   1. download the new program next to the running one, prove it is the real
//      release (signed checksum list) and that it starts (--self-test);
//   2. back up the database, swap the program files (a running program may be
//      renamed on Windows, macOS and Linux), start the new version;
//   3. the old process waits for the new one to answer; if it never does, it puts
//      the old program (and, if needed, the old database) back and starts that.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isSignedBy, parseSums, sha256File } from './verify.js';
import { UPDATE_PUBLIC_KEY } from './config.js';
import { log } from '../log.js';

const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const SELF_TEST_TIMEOUT_MS = 90_000;
// Generous: on a slow Windows PC the antivirus scans the new program before it starts.
const START_TIMEOUT_MS = 120_000;
const CHILD_EXIT_WAIT_MS = 5000;
const HEALTH_POLL_MS = 500;
const KEEP_DB_BACKUPS = 3;
const MAX_TEXT_BYTES = 1024 * 1024; // checksum list and signature
const MAX_PROGRAM_BYTES = 400 * 1024 * 1024;
export const STATE_FILE = 'update-state.json';

/**
 * File names around the running program. The extension stays last (X.new.exe),
 * so Windows still treats each file as a program.
 */
export function programFiles(exe) {
  const ext = path.extname(exe).toLowerCase() === '.exe' ? path.extname(exe) : '';
  const stem = ext ? exe.slice(0, -ext.length) : exe;
  const named = (tag) => `${stem}.${tag}${ext}`;
  return { exe, download: named('download'), next: named('new'), old: named('old'), failed: named('failed') };
}

/** Deletes what earlier updates left next to the program (best effort: a file in use stays). */
export function cleanUpOldPrograms(exe) {
  const files = programFiles(exe);
  for (const file of [files.download, files.old, files.failed]) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // in use (antivirus, or the old copy still closing): try again next start
    }
  }
}

async function fetchText(url, fetchImpl) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`download failed (${res.status})`);
  if (Number(res.headers?.get?.('content-length')) > MAX_TEXT_BYTES) throw new Error('the checksum list is too large');
  const text = await res.text();
  if (text.length > MAX_TEXT_BYTES) throw new Error('the checksum list is too large');
  return text;
}

/** Streams a download to a new file (never through an existing file or link), stopping past `limit` bytes. */
async function downloadTo(url, file, { size, fetchImpl, onProgress }) {
  const limit = size || MAX_PROGRAM_BYTES;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
  await fsp.rm(file, { force: true }); // before any data flows
  let received = 0;
  const body = Readable.fromWeb(res.body);
  body.on('data', (chunk) => {
    received += chunk.length;
    if (received > limit) body.destroy(new Error('the download is larger than expected'));
    else if (size) onProgress?.(Math.min(1, received / size));
  });
  await pipeline(body, fs.createWriteStream(file, { mode: 0o755, flags: 'wx' }));
  return received;
}

/** Runs `program --self-test` and returns its report, or throws. */
export function runSelfTest(program, { execImpl = execFile } = {}) {
  return new Promise((resolve, reject) => {
    execImpl(program, ['--self-test'], { timeout: SELF_TEST_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
      const line = String(stdout || '').trim().split(/\r?\n/).pop() || '';
      let report = null;
      try {
        report = JSON.parse(line);
      } catch {
        // not JSON: handled below
      }
      if (report?.ok) return resolve(report);
      reject(new Error(`the new version did not pass its self-test (${report?.error || err?.message || 'no answer'})`));
    });
  });
}

/**
 * Downloads and checks the new program. Leaves it as "<exe>.new". Throws (and
 * deletes the download) on any mismatch.
 * @param {{ exe: string, update: { version: string, files: object }, fetchImpl?: typeof fetch,
 *   onProgress?: (fraction: number) => void, onStage?: (stage: string) => void,
 *   publicKey?: string, selfTest?: (file: string) => Promise<{ version: string }> }} options
 */
export async function downloadUpdate({ exe, update, fetchImpl = fetch, onProgress, onStage, publicKey = UPDATE_PUBLIC_KEY, selfTest = runSelfTest }) {
  const files = programFiles(exe);
  const { program, sumsUrl, signatureUrl } = update.files;
  try {
    onStage?.('downloading');
    const [sums, signature] = await Promise.all([fetchText(sumsUrl, fetchImpl), fetchText(signatureUrl, fetchImpl)]);
    if (!isSignedBy(sums, signature, publicKey)) throw new Error('the checksum list is not signed by the release key');
    const expected = parseSums(sums).get(program.name);
    if (!expected) throw new Error(`${program.name} is not in the checksum list`);

    const received = await downloadTo(program.url, files.download, { size: program.size, fetchImpl, onProgress });
    if (program.size && received !== program.size) throw new Error('the download is incomplete');
    onStage?.('verifying');
    if (await sha256File(files.download) !== expected) throw new Error('the download does not match its checksum');
    if (process.platform !== 'win32') await fsp.chmod(files.download, 0o755);

    const report = await selfTest(files.download);
    if (report.version !== update.version) throw new Error(`the download reports version ${report.version}, expected ${update.version}`);
    await fsp.rm(files.next, { force: true });
    await fsp.rename(files.download, files.next);
    return { file: files.next, sha256: expected };
  } catch (err) {
    await fsp.rm(files.download, { force: true });
    throw err;
  }
}

/** Copies the database before the switch; keeps the newest three copies. */
export function backupDatabase(db, dataDir, fromVersion) {
  const dir = path.join(dataDir, 'update-backups');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  // The time comes first so that sorting the names sorts them by age.
  const file = db.backupTo(path.join(dir, `app-${stamp}-v${fromVersion}.db`));
  const old = fs.readdirSync(dir).filter((n) => n.startsWith('app-') && n.endsWith('.db')).sort().reverse().slice(KEEP_DB_BACKUPS);
  for (const name of old) fs.rmSync(path.join(dir, name), { force: true });
  return file;
}

/** Waits until the app on `port` answers with `version`. False on timeout or when `child` exits first. */
export function waitForVersion(port, version, { child, timeoutMs = START_TIMEOUT_MS, fetchImpl = fetch } = {}) {
  return new Promise((resolve) => {
    let finished = false;
    const finish = (ok) => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      clearTimeout(limit);
      resolve(ok);
    };
    child?.once('exit', () => finish(false));
    const limit = setTimeout(() => finish(false), timeoutMs);
    const timer = setInterval(async () => {
      try {
        const res = await fetchImpl(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(HEALTH_POLL_MS * 2) });
        if (res.ok && (await res.json()).version === version) finish(true);
      } catch {
        // not up yet
      }
    }, HEALTH_POLL_MS);
  });
}

/**
 * Starts a program on `port`. `strict`: take exactly that port or exit, so the
 * old process knows where to look for it.
 *
 * On Windows the new version shares this console window (a detached process
 * would get none, and closing the window would no longer stop the app); Windows
 * does not stop it when this process exits. Elsewhere it gets its own session,
 * so closing a terminal does not stop it.
 */
function startProgram(exe, port, spawnImpl, { strict }) {
  const isWindows = process.platform === 'win32';
  const child = spawnImpl(exe, ['--port', String(port), ...(strict ? ['--strict-port'] : [])], {
    detached: !isWindows,
    stdio: isWindows ? 'inherit' : 'ignore',
    env: { ...process.env, NO_OPEN: '1' }, // the open page reconnects by itself
  });
  child.on('error', () => {});
  child.unref();
  return child;
}

/** Stops a child and waits (a few seconds at most) until it has let go of its files. */
function stopChild(child) {
  if (child.exitCode !== null && child.exitCode !== undefined) return Promise.resolve();
  return new Promise((resolve) => {
    const limit = setTimeout(resolve, CHILD_EXIT_WAIT_MS);
    child.once('exit', () => {
      clearTimeout(limit);
      resolve();
    });
    try {
      child.kill();
    } catch {
      clearTimeout(limit);
      resolve();
    }
  });
}

const writeState = (dataDir, state) => fs.writeFileSync(path.join(dataDir, STATE_FILE), JSON.stringify(state, null, 2));

/** Puts the old program and, when the new one changed its format, the old database back. */
function rollBack({ files, dbFile, backup, schemaBefore, readSchema }) {
  fs.rmSync(files.failed, { force: true });
  if (fs.existsSync(files.exe)) fs.renameSync(files.exe, files.failed);
  fs.renameSync(files.old, files.exe);
  if (readSchema(dbFile) > schemaBefore) {
    for (const suffix of ['-wal', '-shm']) fs.rmSync(dbFile + suffix, { force: true });
    fs.copyFileSync(backup, dbFile);
  }
}

/** PRAGMA user_version of a database file, without keeping it open. */
export function readSchemaVersion(file) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare('PRAGMA user_version').get().user_version;
  } finally {
    db.close();
  }
}

/**
 * Switches to the downloaded version and restarts. Resolves { ok } once the new
 * version answers (ok: true) or the old one is back (ok: false); the caller exits.
 * @param {object} o
 * @param {string} o.exe the running program file
 * @param {{ from: string, to: string }} o.versions
 * @param {number} o.port the port the new version should take over
 * @param {object} o.db the repository (backupTo, schemaVersion, file)
 * @param {string} o.dataDir
 * @param {() => Promise<void>} o.release stops the server, closes the database and lock
 * @param {string | null} [o.expectedSha256] checked again just before the switch
 */
export async function switchAndRestart({ exe, versions, port, db, dataDir, release, expectedSha256 = null, spawnImpl = spawn, waitFor = waitForVersion, readSchema = readSchemaVersion }) {
  const files = programFiles(exe);
  if (expectedSha256 && await sha256File(files.next) !== expectedSha256) throw new Error('the downloaded program changed after it was checked');
  const backup = backupDatabase(db, dataDir, versions.from);
  const schemaBefore = db.schemaVersion();
  const dbFile = db.file;
  swapPrograms(files);
  writeState(dataDir, { ...versions, backup, startedAt: new Date().toISOString() });

  // From here on this process has no server: it must end with some version running.
  try {
    await release();
    const child = startProgram(exe, port, spawnImpl, { strict: true });
    if (await waitFor(port, versions.to, { child })) return { ok: true };
    await stopChild(child);
    rollBack({ files, dbFile, backup, schemaBefore, readSchema });
    writeState(dataDir, { ...versions, failed: true, finishedAt: new Date().toISOString() });
  } catch (err) {
    log.error('Switching versions failed:', err);
    if (!fs.existsSync(files.exe) && fs.existsSync(files.old)) {
      try {
        fs.renameSync(files.old, files.exe);
      } catch (restoreErr) {
        log.error('Could not put the old program back:', restoreErr);
      }
    }
  }
  startProgram(fs.existsSync(files.exe) ? exe : files.old, port, spawnImpl, { strict: false });
  return { ok: false };
}

/** X -> X.old, X.new -> X. If the second rename fails, X is put back and the error rethrown. */
function swapPrograms(files) {
  fs.rmSync(files.old, { force: true });
  fs.renameSync(files.exe, files.old);
  try {
    fs.renameSync(files.next, files.exe);
  } catch (err) {
    fs.renameSync(files.old, files.exe);
    throw err;
  }
}

/**
 * Read once at start: what the last update did ({ from, to, failed? }), or null.
 * The file is removed so the message shows once.
 */
export function takeUpdateOutcome(dataDir) {
  const file = path.join(dataDir, STATE_FILE);
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.rmSync(file, { force: true });
    return state;
  } catch {
    return null;
  }
}
