// End-to-end test of the self-update, with two real builds and a release server
// on this computer (no GitHub, a throw-away signing key, made-up data only):
//
//   node scripts/update-e2e.mjs <old program> <new program>
//
// The new program must report a higher version (build it with BGD_BUILD_VERSION).
// Checks: the old copy finds the update and locks itself (updates are mandatory),
// downloads and verifies it, backs up
// the database, swaps the program file and restarts as the new version on the
// same port, the new version reports the update once, and Quit stops it.

import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { signSums } from '../lib/update/verify.js';
import { programAssetName, SUMS_FILE, SIGNATURE_FILE } from '../lib/update/config.js';

const [oldArg, newArg] = process.argv.slice(2);
if (!oldArg || !newArg || !fs.existsSync(oldArg) || !fs.existsSync(newArg)) {
  console.error('Usage: node scripts/update-e2e.mjs <old program> <new program>');
  process.exit(2);
}
const UPDATE_TIMEOUT_MS = 240_000;
const IS_WIN = process.platform === 'win32';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivac-update-'));
const appDir = path.join(tmp, 'app');
const dataDir = path.join(tmp, 'data');
const exe = path.join(appDir, IS_WIN ? 'IvacBGDScanner.exe' : 'IvacBGDScanner');
const port = 4900 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;

let failures = 0;
const check = (ok, text) => {
  console.log(`${ok ? '  ✔' : '  ✖'} ${text}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const selfTestOf = (program) => JSON.parse(execFileSync(program, ['--self-test'], { encoding: 'utf8', timeout: 120_000 }).trim().split(/\r?\n/).pop());

async function api(p, method = 'GET') {
  const res = await fetch(base + p, { method, signal: AbortSignal.timeout(5000) });
  return res.json();
}

async function waitFor(test, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const value = await test();
      if (value) return value;
    } catch {
      // not up (yet)
    }
    await sleep(500);
  }
  return null;
}

/** A tiny GitHub Releases stand-in: the release list and its files. */
function startReleaseServer({ version, build, files }) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const src = `http://127.0.0.1:${server.address().port}`;
      if (req.url === '/releases') {
        const assets = Object.keys(files).map((name) => ({ name, size: fs.statSync(files[name]).size, browser_download_url: `${src}/download/v${version}/${name}` }));
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify([{ tag_name: `v${version}`, draft: false, prerelease: false, html_url: `${src}/page`, body: 'Test release', assets }]));
      }
      const name = decodeURIComponent(req.url.split('/').pop());
      if (req.url.startsWith(`/download/v${version}/`) && files[name]) return fs.createReadStream(files[name]).pipe(res);
      res.statusCode = 404;
      res.end();
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function main() {
  const oldInfo = selfTestOf(oldArg);
  const newInfo = selfTestOf(newArg);
  console.log(`Update test: ${oldInfo.version} -> ${newInfo.version} (${oldInfo.build}) on port ${port}`);

  // The installed copy, and a signed release that holds the new program.
  fs.mkdirSync(appDir, { recursive: true });
  fs.copyFileSync(oldArg, exe);
  fs.chmodSync(exe, 0o755);
  const releaseDir = path.join(tmp, 'release');
  fs.mkdirSync(releaseDir);
  const assetName = programAssetName(newInfo.build);
  fs.copyFileSync(newArg, path.join(releaseDir, assetName));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const sums = `${sha256(path.join(releaseDir, assetName))}  ${assetName}\n`;
  fs.writeFileSync(path.join(releaseDir, SUMS_FILE), sums);
  fs.writeFileSync(path.join(releaseDir, SIGNATURE_FILE), signSums(sums, privateKey.export({ type: 'pkcs8', format: 'pem' })));
  const files = Object.fromEntries([assetName, SUMS_FILE, SIGNATURE_FILE].map((n) => [n, path.join(releaseDir, n)]));
  const releaseServer = await startReleaseServer({ version: newInfo.version, build: newInfo.build, files });

  const env = {
    ...process.env,
    BGD_DATA_DIR: dataDir,
    PORT: String(port),
    NO_OPEN: '1',
    BGD_NO_UPDATE_CHECK: '1',
    BGD_UPDATE_TEST_SOURCE: `http://127.0.0.1:${releaseServer.address().port}`,
    BGD_UPDATE_TEST_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
  };
  const oldProcess = spawn(exe, [], { env, stdio: 'ignore' });
  let oldExited = false;
  oldProcess.on('exit', () => { oldExited = true; });

  const health = await waitFor(() => api('/api/health'), 60_000);
  check(health?.version === oldInfo.version, `old version ${oldInfo.version} is running`);

  const status = await api('/api/update/check', 'POST');
  check(status.available && status.latest?.version === newInfo.version, `finds ${newInfo.version}`);
  check(status.canInstall === true, `can install it${status.blocker ? ` (blocker: ${status.blocker})` : ''}`);
  const browse = await fetch(`${base}/api/browse?path=${encodeURIComponent(tmp)}`);
  check(status.required === true && browse.status === 426, 'the update is required: the rest of the app is locked');
  check((await fetch(`${base}/api/settings`)).ok, 'settings still load while locked');

  const started = await api('/api/update/install', 'POST');
  check(started.ok === true, `install starts${started.error ? ` (${started.error})` : ''}`);

  const updated = await waitFor(async () => {
    const h = await api('/api/health');
    return h.version === newInfo.version ? h : null;
  }, UPDATE_TIMEOUT_MS);
  check(Boolean(updated), `the new version ${newInfo.version} answers on the same port`);
  check(Boolean(updated) && updated.pid !== oldProcess.pid, 'it is a new process');
  check(await waitFor(() => oldExited, 30_000), 'the old process exited');
  await sleep(2000); // Windows kills a plain child a moment after its parent exits
  const stillUp = await api('/api/health').catch(() => null);
  check(stillUp?.pid === updated?.pid, 'the new version keeps running after the old one exits');
  check(sha256(exe) === sha256(newArg), 'the program file is the new version');
  check(fs.existsSync(path.join(dataDir, 'update-backups')) && fs.readdirSync(path.join(dataDir, 'update-backups')).length === 1, 'the database was backed up first');

  const after = await api('/api/update/status');
  check(after.outcome?.to === newInfo.version && !after.outcome?.failed, 'the new version reports the update');
  check(after.available === false || after.latest === null, 'no further update is offered');
  check((await fetch(`${base}/api/browse?path=${encodeURIComponent(tmp)}`)).ok, 'the new version is unlocked');

  await api('/api/shutdown', 'POST').catch(() => {});
  const down = await waitFor(async () => {
    try {
      await api('/api/health');
      return false;
    } catch {
      return true;
    }
  }, 20_000);
  check(Boolean(down), 'Quit stops the new version');
  await sleep(1000);
  check(!fs.existsSync(path.join(dataDir, 'instance.json')), 'lock file removed');

  releaseServer.close();
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    // Windows may still hold a file for a moment; the folder is in the temp folder
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll update checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(`\n✖ Update test crashed: ${err.stack || err.message}`);
  process.exit(1);
});
