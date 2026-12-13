// The app's update service: checks at start and every hour, tells the page what it
// found, and installs on request. See check.js and install.js for the steps.
//
// Updates are mandatory in the downloaded programs: once a newer release with a
// build for this system is known, the page shows only the update screen and the
// API refuses everything except updating, health, info, settings and Quit. When
// GitHub cannot be reached the app keeps working (it cannot know about updates).

import express from 'express';
import semver from 'semver';
import { fetchReleases, pickUpdate } from './check.js';
import { cleanUpOldPrograms, downloadUpdate, switchAndRestart, takeUpdateOutcome } from './install.js';
import { RELEASES_PAGE } from './config.js';
import { APP_VERSION, IS_PACKAGED, isWritableDir, platformTag, programDir } from '../runtime.js';
import { releaseInstance } from '../instance.js';
import { log } from '../log.js';

const FIRST_CHECK_DELAY_MS = 1_000;
const CHECK_EVERY_MS = 60 * 60 * 1000; // GitHub allows 60 unauthenticated checks an hour
const UPDATE_REQUIRED_STATUS = 426; // HTTP "Upgrade Required"
// What still works while an update is required: the routes the update screen needs.
const ALLOWED_WHILE_REQUIRED = [/^\/update\//, /^\/settings$/];

/** Why this copy cannot replace itself, or null when it can. */
function installBlocker(execPath = process.execPath) {
  if (!IS_PACKAGED) return 'This copy runs from the project folder: update it with "git pull" and "npm install".';
  if (!isWritableDir(programDir(execPath))) {
    return process.platform === 'darwin'
      ? 'macOS keeps this app read-only. Move IvacBGDScanner to the Applications folder (or download the new version) to update.'
      : 'The program folder is read-only. Download the new version from the Releases page.';
  }
  return null;
}

/**
 * @param {object} o
 * @param {object} o.db the repository (settings, backups)
 * @param {{ dataDir: string }} o.location
 * @param {{ stop: (code?: number) => Promise<void>, onStop: Function }} o.lifecycle
 * @param {boolean} o.enabled false with --no-update-check / BGD_NO_UPDATE_CHECK (no automatic checks)
 * @param {boolean} [o.mandatory] a newer release must be installed before the app can be used (downloaded programs)
 * @param {typeof fetch} [o.fetchImpl]
 * @param {(code: number) => void} [o.exit]
 * @param {{ blocker?: string | null, download?: Function, switchVersions?: Function, exe?: string }} [o.testing] replacements for tests
 */
export function createUpdater({ db, location, lifecycle, enabled, mandatory = IS_PACKAGED, fetchImpl = fetch, exit = (code) => process.exit(code), testing = {} }) {
  const build = platformTag();
  const blocker = 'blocker' in testing ? testing.blocker : installBlocker();
  const download = testing.download || downloadUpdate;
  if (IS_PACKAGED && !blocker) cleanUpOldPrograms(process.execPath); // copies left by the last update
  const switchVersions = testing.switchVersions || switchAndRestart;
  const outcome = takeUpdateOutcome(location.dataDir);
  let port = null;
  let releaseServer = null;
  let timer = null;
  let status = {
    current: APP_VERSION,
    build,
    releasesPage: RELEASES_PAGE,
    checking: false,
    lastChecked: null,
    checkError: null,
    latest: null,
    available: false,
    mandatory,
    required: false, // mandatory and a newer release has a build for this system
    canInstall: false,
    blocker,
    state: 'idle', // idle | downloading | verifying | restarting | failed
    progress: 0,
    error: null,
    // Shown once after a restart: { from, to, failed? }
    outcome: outcome && (outcome.failed || outcome.to === APP_VERSION) ? outcome : null,
  };
  if (status.outcome?.failed) log.warn(`  ! The update to ${status.outcome.to} did not start; ${APP_VERSION} was put back.`);
  else if (status.outcome) log.info(`  ✔ Updated from ${status.outcome.from} to ${APP_VERSION}.`);

  const set = (patch) => {
    status = { ...status, ...patch };
  };
  const settings = () => {
    const s = db.getSettings();
    return {
      automatic: enabled,
      beta: typeof s.betaUpdates === 'boolean' ? s.betaUpdates : Boolean(semver.prerelease(APP_VERSION)),
    };
  };

  async function check() {
    if (status.checking) return status;
    set({ checking: true });
    try {
      const releases = await fetchReleases({ version: APP_VERSION, fetchImpl });
      const latest = pickUpdate(releases, { current: APP_VERSION, beta: settings().beta, build });
      const hasBuild = Boolean(latest?.files);
      set({ latest, available: Boolean(latest), required: mandatory && hasBuild, canInstall: hasBuild && !blocker, checkError: null });
    } catch (err) {
      set({ checkError: err.name === 'TimeoutError' ? 'GitHub did not answer in time' : err.message });
    } finally {
      set({ checking: false, lastChecked: new Date().toISOString() });
    }
    return status;
  }

  async function install(state) {
    const update = status.latest;
    const exe = testing.exe || process.execPath;
    try {
      const downloaded = await download({
        exe,
        update,
        fetchImpl,
        onStage: (stage) => set({ state: stage }),
        onProgress: (progress) => set({ progress }),
      });
      if (state.scanRunning) throw new Error('A scan started while downloading. Try again when it finishes.');
      set({ state: 'restarting', progress: 1 });
      log.info(`  … Installing ${update.version}: restarting.`);
      const result = await switchVersions({
        exe,
        versions: { from: APP_VERSION, to: update.version },
        port,
        db,
        dataDir: location.dataDir,
        expectedSha256: downloaded?.sha256 || null,
        release: async () => {
          await releaseServer?.();
          db.close();
          releaseInstance(location.dataDir);
        },
      });
      log.info(result.ok ? `  ✔ ${update.version} is running.` : `  ! ${update.version} did not start; ${APP_VERSION} was put back.`);
      exit(0);
    } catch (err) {
      log.error('Update failed:', err);
      set({ state: 'failed', error: err.message, progress: 0 });
    }
  }

  function routes(state) {
    const router = express.Router();
    router.get('/api/update/status', (_req, res) => res.set('Cache-Control', 'no-store').json({ ...status, automatic: settings().automatic, beta: settings().beta }));
    router.post('/api/update/check', async (_req, res) => {
      await check();
      res.json({ ...status, automatic: settings().automatic, beta: settings().beta });
    });
    router.post('/api/update/install', (_req, res) => {
      if (!status.canInstall || !status.latest) return res.status(409).json({ error: status.blocker || 'No update to install.' });
      if (['downloading', 'verifying', 'restarting'].includes(status.state)) return res.status(409).json({ error: 'The update is already being installed.' });
      if (state.scanRunning) return res.status(409).json({ error: 'A scan is running. Try again when it finishes.' });
      set({ state: 'downloading', progress: 0, error: null });
      install(state);
      res.json({ ok: true });
    });
    router.post('/api/update/dismiss', (_req, res) => {
      set({ outcome: null });
      res.json({ ok: true });
    });
    // Mounted before the other API routes: while an update is required, they are refused.
    router.use('/api', (req, res, next) => {
      if (!status.required || ALLOWED_WHILE_REQUIRED.some((re) => re.test(req.path))) return next();
      res.status(UPDATE_REQUIRED_STATUS).json({ error: `Update required: install version ${status.latest.version} to keep using the app.`, updateRequired: true });
    });
    return router;
  }

  return {
    routes,
    /** The port the server got (the new version takes it over). */
    setPort(p) {
      port = p;
    },
    /** How to stop the HTTP server without exiting (used just before switching versions). */
    setReleaseServer(fn) {
      releaseServer = fn;
    },
    /** First check right after start, then every hour, while automatic checks are on. */
    start() {
      const tick = () => {
        if (settings().automatic) check();
      };
      setTimeout(tick, FIRST_CHECK_DELAY_MS).unref();
      timer = setInterval(tick, CHECK_EVERY_MS);
      timer.unref();
      lifecycle.onStop(() => clearInterval(timer));
    },
    check,
  };
}
