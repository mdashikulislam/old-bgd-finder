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

async function setup(t, testing, state = { scanRunning: false }, { mandatory = false, fetch: fetchReleases = fetchImpl } = {}) {
  const dir = tempDir(t);
  let settings = {};
  const db = { getSettings: () => settings, close() {}, file: path.join(dir, 'app.db') };
  const exits = [];
  const updater = createUpdater({
    db, location: { dataDir: dir }, lifecycle: { onStop() {} }, enabled: true, mandatory, fetchImpl: fetchReleases,
    exit: (code) => exits.push(code), testing: { blocker: null, exe: path.join(dir, 'prog'), ...testing },
  });
  updater.setPort(4999);
  updater.setReleaseServer(async () => {});
  const app = express();
  app.use(updater.routes(state));
  app.get('/api/analyze', (_req, res) => res.json({ ok: true })); // stands for the app's other routes
  app.get('/api/settings', (_req, res) => res.json({ theme: 'dark' }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, method = 'GET') => (await fetch(base + p, { method })).json();
  const statusOf = async (p, method = 'GET') => (await fetch(base + p, { method })).status;
  return { dir, updater, call, statusOf, exits, state, setSettings: (s) => { settings = s; } };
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

test('settings choose test versions; automatic checks cannot be turned off', async (t) => {
  const { call, setSettings } = await setup(t, {});
  setSettings({ betaUpdates: true, updateCheck: false }); // updateCheck from an older page is ignored
  const s = await call('/api/update/status');
  assert.equal(s.beta, true);
  assert.equal(s.automatic, true);
});

test('mandatory: a newer release locks the app until it is installed', async (t) => {
  const { call, statusOf } = await setup(t, {}, undefined, { mandatory: true });
  assert.equal(await statusOf('/api/analyze'), 200, 'usable before anything newer is known');
  const s = await call('/api/update/check', 'POST');
  assert.equal(s.mandatory, true);
  assert.equal(s.required, true);
  assert.equal(await statusOf('/api/analyze'), 426);
  const refused = await call('/api/analyze');
  assert.equal(refused.updateRequired, true);
  assert.match(refused.error, /Update required: install version 50\.0\.0/);
  assert.equal(await statusOf('/api/update/status'), 200, 'the update screen still works');
  assert.equal(await statusOf('/api/settings'), 200, 'the theme still loads');
});

test('mandatory: a copy that cannot replace itself is locked too, with a download', async (t) => {
  const { call, statusOf } = await setup(t, { blocker: 'The program folder is read-only.' }, undefined, { mandatory: true });
  const s = await call('/api/update/check', 'POST');
  assert.equal(s.required, true);
  assert.equal(s.canInstall, false);
  assert.match(s.latest.pageUrl, /^https:\/\//);
  assert.equal(await statusOf('/api/analyze'), 426);
});

test('mandatory: never locks without a build for this system, when offline, or in development', async (t) => {
  const noBuild = [{ ...releases[0], assets: [] }];
  const cases = [
    { name: 'release without this build', options: { mandatory: true, fetch: async () => new Response(JSON.stringify(noBuild)) } },
    { name: 'GitHub unreachable', options: { mandatory: true, fetch: async () => { throw new TypeError('fetch failed'); } } },
    { name: 'GitHub rate limit', options: { mandatory: true, fetch: async () => new Response('{}', { status: 403 }) } },
    { name: 'development copy', options: { mandatory: false } },
  ];
  for (const { name, options } of cases) {
    const { call, statusOf } = await setup(t, {}, undefined, options);
    const s = await call('/api/update/check', 'POST');
    assert.equal(s.required, false, name);
    assert.equal(await statusOf('/api/analyze'), 200, name);
  }
});
