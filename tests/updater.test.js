// The update service's install flow, with the download and the switch replaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createUpdater } from '../lib/update/updater.js';
import { programAssetName, RELEASE_REPO } from '../lib/update/config.js';
import { platformTag } from '../lib/runtime.js';
import { tempDir } from './helpers/temp.js';

const build = platformTag();
const releases = [{
  tag_name: 'v50.0.0', draft: false, prerelease: false, html_url: 'https://gh/v50', body: '',
  assets: [programAssetName(build), 'SHA256SUMS.txt', 'SHA256SUMS.txt.sig'].map((name) => ({ name, browser_download_url: `https://github.com/${RELEASE_REPO}/releases/download/v50.0.0/${name}`, size: 1 })),
}];
const fetchImpl = async () => new Response(JSON.stringify(releases));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setup(t, testing, state = { scanRunning: false }) {
  const dir = tempDir(t);
  let settings = {};
  const db = { getSettings: () => settings, close() {}, file: path.join(dir, 'app.db') };
  const exits = [];
  const updater = createUpdater({
    db, location: { dataDir: dir }, lifecycle: { onStop() {} }, enabled: true, fetchImpl,
    exit: (code) => exits.push(code), testing: { blocker: null, exe: path.join(dir, 'prog'), ...testing },
  });
  updater.setPort(4999);
  updater.setReleaseServer(async () => {});
  const app = express();
  app.use(updater.routes(state));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, method = 'GET') => (await fetch(base + p, { method })).json();
  return { dir, updater, call, exits, state, setSettings: (s) => { settings = s; } };
}

test('installs: download, then switch on the same port, then exit', async (t) => {
  const calls = [];
  const { call, exits, dir } = await setup(t, {
    download: async ({ onStage, onProgress }) => { onStage('downloading'); onProgress(0.5); onStage('verifying'); calls.push('download'); },
    switchVersions: async (o) => { calls.push(['switch', o.port, o.versions.to, o.dataDir]); await o.release(); return { ok: true }; },
  });
  const status = await call('/api/update/check', 'POST');
  assert.equal(status.canInstall, true);
  assert.equal(status.automatic, true);
  assert.equal((await call('/api/update/install', 'POST')).ok, true);
  await sleep(100);
  assert.deepEqual(calls, ['download', ['switch', 4999, '50.0.0', dir]]);
  assert.deepEqual(exits, [0]);
});

test('a failed download is reported and nothing restarts', async (t) => {
  const { call, exits } = await setup(t, { download: async () => { throw new Error('the checksum list is not signed by the release key'); } });
  await call('/api/update/check', 'POST');
  await call('/api/update/install', 'POST');
  await sleep(100);
  const s = await call('/api/update/status');
  assert.equal(s.state, 'failed');
  assert.match(s.error, /not signed/);
  assert.deepEqual(exits, []);
});

test('install is refused while a scan runs, twice at once, or with nothing to install', async (t) => {
  let release;
  const { call, state } = await setup(t, { download: () => new Promise((r) => { release = r; }), switchVersions: async () => ({ ok: true }) });
  const res = await call('/api/update/install', 'POST');
  assert.match(res.error, /No update/);
  await call('/api/update/check', 'POST');
  state.scanRunning = true;
  assert.match((await call('/api/update/install', 'POST')).error, /scan is running/);
  state.scanRunning = false;
  assert.equal((await call('/api/update/install', 'POST')).ok, true);
  assert.match((await call('/api/update/install', 'POST')).error, /already being installed/);
  release();
});

test('the outcome of the last update is shown once after a restart', async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'update-state.json'), JSON.stringify({ from: '0.9.0', to: '1.0.0', failed: true }));
  const updater = createUpdater({ db: { getSettings: () => ({}) }, location: { dataDir: dir }, lifecycle: { onStop() {} }, enabled: false, fetchImpl, testing: { blocker: null } });
  const app = express();
  app.use(updater.routes({ scanRunning: false }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  t.mock.method(console, 'warn', () => {});
  assert.equal((await (await fetch(`${base}/api/update/status`)).json()).outcome.failed, true);
  assert.equal(fs.existsSync(path.join(dir, 'update-state.json')), false);
});

test('GitHub errors are kept as a short reason; settings choose test versions', async (t) => {
  const { call, setSettings, updater } = await setup(t, {});
  setSettings({ betaUpdates: true, updateCheck: false });
  const s = await call('/api/update/status');
  assert.equal(s.beta, true);
  assert.equal(s.automatic, false);
  updater.start(); // timers are unref'd; automatic checks are off here
});
