// Ivac BGD Scanner: starts the local web server and opens the app in the browser.
//
// Runs the same way from the project (`npm start`) and as a packaged program
// (IvacBGDScanner.exe / IvacBGDScanner.app / IvacBGDScanner on Linux).
//
// Options: --port <n>  --strict-port  --no-open  --no-update-check  --self-test
// Environment: PORT, NO_OPEN, BGD_DATA_DIR, BGD_NO_UPDATE_CHECK

import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createApp } from './lib/app.js';
import { openAppDatabase } from './lib/db.js';
import { refreshSlotDates } from './lib/routes/settings.js';
import { createLifecycle } from './lib/lifecycle.js';
import { claimInstance, writeInstance, releaseInstance } from './lib/instance.js';
import { log, startLogFile } from './lib/log.js';
import { selfTest } from './lib/self-test.js';
import { createUpdater } from './lib/update/updater.js';
import { APP_NAME, APP_VERSION, IS_PACKAGED, resolveDataLocation } from './lib/runtime.js';

const HOST = '127.0.0.1';
const DEFAULT_PORT = 4321;
const PORT_TRIES = 20;
const STRICT_PORT_WAIT_MS = 15_000; // the old version may still be letting go of the port
const STRICT_PORT_RETRY_MS = 500;
const PRIVATE_DIR_MODE = 0o700; // applicant data: only this user may read it

let claimedDataDir = null; // released if starting fails

function parseArgs(argv) {
  const has = (flag) => argv.includes(flag);
  const valueOf = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const port = Number(valueOf('--port'));
  return {
    selfTest: has('--self-test'),
    strictPort: has('--strict-port'), // used by updates: the old version waits on this exact port
    noOpen: has('--no-open') || Boolean(process.env.NO_OPEN),
    noUpdateCheck: has('--no-update-check') || Boolean(process.env.BGD_NO_UPDATE_CHECK),
    port: Number.isInteger(port) && port > 0 ? port : Number(process.env.PORT) || DEFAULT_PORT,
  };
}

function openBrowser(url) {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  spawn(opener, [url], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

/** Prints what creating the database imported from .cache, if it just did. */
function reportMigration({ migration: m, file, backupDir }) {
  if (!m) return;
  log.info(`  ✔ Created ${file}${m.slotDates ? ` and imported ${m.slotDates} slot dates from .cache` : ''}.`);
  if (m.movedBackups) log.info(`  ✔ Moved ${m.movedBackups} backups to ${backupDir}.`);
  if (m.removed.length) log.info(`  ✔ Deleted the old files now in the database: ${m.removed.join(', ')}.`);
  if (m.cacheRemoved) log.info('  ✔ Removed the empty .cache folder.');
  else if (m.left.length) log.warn(`  ! Still in .cache (not used any more; check and delete by hand): ${m.left.join(', ')}`);
}

/**
 * Listens on `port`, or the next free one (up to 20 further). With `strict`, only
 * on `port`, retrying while it is busy for a few seconds. Resolves the server and its port.
 */
function listen(app, port, { strict = false } = {}) {
  const giveUpAt = Date.now() + STRICT_PORT_WAIT_MS;
  return new Promise((resolve, reject) => {
    const tryPort = (p) => {
      const server = app.listen(p, HOST);
      server.once('listening', () => resolve({ server, port: p }));
      server.once('error', (err) => {
        if (err.code !== 'EADDRINUSE') return reject(err);
        if (strict && Date.now() < giveUpAt) return setTimeout(() => tryPort(p), STRICT_PORT_RETRY_MS);
        if (!strict && p < port + PORT_TRIES) return tryPort(p + 1);
        reject(err);
      });
    };
    tryPort(port);
  });
}

async function runSelfTest() {
  try {
    console.log(JSON.stringify(await selfTest()));
    process.exit(0);
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: err.message }));
    process.exit(1);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selfTest) return runSelfTest();
  process.title = `${APP_NAME} ${APP_VERSION}`;

  const location = resolveDataLocation();
  fs.mkdirSync(location.dataDir, { recursive: true, mode: PRIVATE_DIR_MODE });
  startLogFile(location.dataDir);

  const claim = await claimInstance(location.dataDir);
  if (!claim.ok) {
    if (!claim.running) {
      log.warn(`  ${APP_NAME} is still starting in another window. Try again in a moment.`);
      return;
    }
    log.info(`  ${APP_NAME} is already running at ${claim.running.url}; opening it.`);
    if (!args.noOpen) openBrowser(claim.running.url);
    return;
  }
  claimedDataDir = location.dataDir;

  const { db } = openAppDatabase(location);
  reportMigration(db);

  const lifecycle = createLifecycle();
  lifecycle.listenForSignals();
  lifecycle.onStop(() => db.close());

  const updater = createUpdater({ db, location, lifecycle, enabled: !args.noUpdateCheck });
  const { app } = createApp({ db, location, stop: () => lifecycle.stop(0), updates: updater.routes });
  const { server, port } = await listen(app, args.port, { strict: args.strictPort });
  updater.setPort(port);
  writeInstance(location.dataDir, { port, version: APP_VERSION });
  lifecycle.onStop(() => releaseInstance(location.dataDir));
  const closeServer = () => new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  updater.setReleaseServer(closeServer);
  lifecycle.onStop(closeServer);

  const url = `http://localhost:${port}`;
  log.info(`\n  ✔ ${APP_NAME} ${APP_VERSION} is running at ${url}`);
  log.info(`    Data folder: ${location.dataDir}${location.fallback ? ' (the program folder is read-only)' : ''}`);
  if (IS_PACKAGED) log.info(process.platform === 'darwin'
    ? '    To stop the app, use Quit in its Settings.\n'
    : '    Keep this window open while you use the app. Close it, or use Quit in Settings, to stop.\n');
  if (!args.noOpen) openBrowser(url);

  refreshSlotDates(db).then((r) => {
    if (r.source !== 'live') log.warn(`  ! Could not download IVAC slot dates (${r.error}); using ${r.dates.length ? 'the saved list' : 'today as the check date'}.`);
  });
  updater.start();
}

/** A packaged app started by a double-click closes its window on exit: keep the error readable. */
function waitForEnter() {
  if (!IS_PACKAGED || !process.stdin.isTTY) return Promise.resolve();
  console.error('\n  Press Enter to close this window.');
  return new Promise((resolve) => process.stdin.once('data', resolve));
}

// With no console (macOS app, Linux double-click) a write can fail; that must not stop the app.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});

main().catch(async (err) => {
  if (claimedDataDir) releaseInstance(claimedDataDir);
  log.error(`\n  ✖ ${APP_NAME} could not start: ${err.message}`, err);
  if (err.code === 'EADDRINUSE') log.error(`    Ports ${DEFAULT_PORT}–${DEFAULT_PORT + PORT_TRIES} are all in use. Close other programs or start with --port <number>.`);
  await waitForEnter();
  process.exit(1);
});
