// One copy of the app per data folder: a second start opens the browser on the
// copy that is already running instead of starting another server.

import fs from 'node:fs';
import path from 'node:path';
import { APP_ID } from './runtime.js';

const FILE = 'instance.json';
const PROBE_TIMEOUT_MS = 1500;

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // exists, but belongs to another user
  }
}

async function probeHealth(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/**
 * The copy of the app already running for this data folder, or null.
 * A lock file left by a crash (dead process, or a port that is not this app) is ignored.
 * @returns {Promise<{ pid: number, port: number, version: string, url: string } | null>}
 */
export async function findRunningInstance(dataDir, { isAlive = pidAlive, probe = probeHealth } = {}) {
  let info;
  try {
    info = JSON.parse(fs.readFileSync(path.join(dataDir, FILE), 'utf8'));
  } catch {
    return null;
  }
  if (!Number.isInteger(info?.pid) || !Number.isInteger(info?.port) || info.pid === process.pid) return null;
  if (!isAlive(info.pid)) return null;
  const health = await probe(info.port);
  if (health?.app !== APP_ID || health.pid !== info.pid) return null;
  return { ...info, url: `http://localhost:${info.port}` };
}

const STARTING_GRACE_MS = 20_000; // a copy that claimed the lock this recently may still be starting
const WAIT_FOR_START_MS = 10_000;
const WAIT_POLL_MS = 500;

/** Creates the lock file only if there is none (atomic), marked as starting. */
function createLock(file) {
  try {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, starting: true, startedAt: new Date().toISOString() }), { flag: 'wx' });
    return true;
  } catch (err) {
    if (err.code === 'EEXIST') return false;
    throw err;
  }
}

function readLock(file) {
  try {
    return { info: JSON.parse(fs.readFileSync(file, 'utf8')), age: Date.now() - fs.statSync(file).mtimeMs };
  } catch {
    return { info: null, age: Infinity };
  }
}

/**
 * Takes the single-copy lock before anything else opens the database, so two
 * quick double-clicks cannot start two copies. Returns { ok: true } when this
 * process may start, or { ok: false, running } with the copy already running
 * (running is null when another copy is still starting).
 */
export async function claimInstance(dataDir, { isAlive = pidAlive, probe = probeHealth, waitMs = WAIT_FOR_START_MS } = {}) {
  const file = path.join(dataDir, FILE);
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (createLock(file)) return { ok: true };
    const running = await findRunningInstance(dataDir, { isAlive, probe });
    if (running) return { ok: false, running };
    const { info, age } = readLock(file);
    const otherIsStarting = Number.isInteger(info?.pid) && info.pid !== process.pid && isAlive(info.pid) && age < STARTING_GRACE_MS;
    if (!otherIsStarting) {
      fs.rmSync(file, { force: true }); // left by a crash, or by a copy that is gone
      continue;
    }
    if (Date.now() >= deadline) return { ok: false, running: null };
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
}

/** Records this process as the running copy. */
export function writeInstance(dataDir, { port, version }) {
  const info = { pid: process.pid, port, version, startedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dataDir, FILE), JSON.stringify(info, null, 2));
}

/** Removes the record, if it is still this process's. */
export function releaseInstance(dataDir) {
  const file = path.join(dataDir, FILE);
  try {
    if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.rmSync(file, { force: true });
  } catch {
    // already gone or unreadable: nothing to release
  }
}
