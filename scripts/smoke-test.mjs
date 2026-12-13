// Starts a built program the way a user would and checks it end to end, with a
// throw-away data folder and made-up PDFs (never real applicant files):
//
//   node scripts/smoke-test.mjs dist/release/IvacBGDScanner-macos-arm64
//
// Checks: the page and API answer, other websites are refused, Analyze and
// Duplicate Finder read the PDFs, a second start finds the first, Quit stops it
// cleanly (database closed, lock removed).

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { makeSamplePdf, SAMPLE_APPLICANT } from '../lib/sample-pdf.js';

const program = path.resolve(process.argv[2] || '');
if (!fs.existsSync(program)) {
  console.error('Usage: node scripts/smoke-test.mjs <program>');
  process.exit(2);
}
const port = 4500 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivac-smoke-'));
const dataDir = path.join(tmp, 'data');
const pdfDir = path.join(tmp, 'pdfs');
const env = { ...process.env, BGD_DATA_DIR: dataDir, PORT: String(port), NO_OPEN: '1', BGD_NO_UPDATE_CHECK: '1' };

let failures = 0;
const check = (ok, text) => {
  console.log(`${ok ? '  ✔' : '  ✖'} ${text}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHealth(timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return res.json();
    } catch {
      // not up yet
    }
    await sleep(300);
  }
  return null;
}

/** GET with a chosen Host header (fetch does not allow setting Host). Resolves the status. */
function statusWithHost(urlPath, host) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath, headers: { Host: host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
}

/** Runs one scan and returns its "done" (or "fail") payload. */
async function scan(route, query) {
  const res = await fetch(`${base}${route}?${new URLSearchParams(query)}`);
  const text = await res.text();
  const events = text.split('\n\n').map((block) => ({
    event: block.match(/^event: (.+)$/m)?.[1],
    data: block.match(/^data: (.+)$/m)?.[1],
  }));
  const end = events.find((e) => e.event === 'done' || e.event === 'fail');
  return end ? { event: end.event, ...JSON.parse(end.data) } : { event: 'none' };
}

async function main() {
  fs.mkdirSync(pdfDir, { recursive: true });
  fs.writeFileSync(path.join(pdfDir, 'one.pdf'), await makeSamplePdf());
  fs.writeFileSync(path.join(pdfDir, 'two.pdf'), await makeSamplePdf({ ...SAMPLE_APPLICANT, applicationId: 'BGDDV00000002', email: 'two@example.com' }));
  fs.writeFileSync(path.join(pdfDir, 'three.pdf'), await makeSamplePdf({ ...SAMPLE_APPLICANT, givenName: 'OTHER', passportNo: 'B00000003', nid: '9876543210', applicationId: 'BGDDV00000003', email: 'three@example.com' }));

  console.log(`Smoke test: ${path.basename(program)} on port ${port}`);
  const selfTest = JSON.parse(execFileSync(program, ['--self-test'], { encoding: 'utf8', timeout: 120_000 }).trim().split(/\r?\n/).pop());
  check(selfTest.ok === true, `self-test passes (${selfTest.version}, ${selfTest.build})`);

  const app = spawn(program, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  app.stdout.on('data', (d) => { output += d; });
  app.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((resolve) => app.once('exit', resolve));

  const health = await waitForHealth(60_000);
  check(health?.app === 'ivac-bgd-scanner', 'starts and answers /api/health');
  if (!health) throw new Error(`the program did not start:\n${output}`);

  for (const file of ['/', '/styles.css', '/app.js', '/boot.js', '/api/info', '/api/settings']) {
    const res = await fetch(`${base}${file}`);
    check(res.status === 200, `GET ${file} → ${res.status}`);
  }
  const saved = await fetch(`${base}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: 'dark' }) });
  check(saved.status === 200, 'saves a setting');
  const rebinding = await statusWithHost('/api/info', 'evil.example');
  check(rebinding === 421, `refuses a foreign Host header → ${rebinding}`);
  const crossSite = await fetch(`${base}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' });
  check(crossSite.status === 403, `refuses a request from another website → ${crossSite.status}`);

  const analyzed = await scan('/api/analyze', { path: pdfDir });
  check(analyzed.event === 'done' && analyzed.stats.readable === 3, `Analyze reads 3 PDFs (${analyzed.stats?.readable ?? analyzed.message})`);
  const dups = await scan('/api/duplicates', { path: pdfDir, field: 'passport' });
  check(dups.event === 'done' && dups.stats.groups === 1, `Duplicate Finder finds 1 group (${dups.stats?.groups ?? dups.message})`);

  const second = execFileSync(program, [], { env, encoding: 'utf8', timeout: 30_000 });
  check(/already running/i.test(second), 'a second start finds the running copy and exits');

  await fetch(`${base}/api/shutdown`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  const code = await Promise.race([exited, sleep(15_000).then(() => 'timeout')]);
  check(code === 0, `Quit stops it (exit ${code})`);
  check(fs.existsSync(path.join(dataDir, 'app.db')), 'database file exists');
  check(!fs.existsSync(path.join(dataDir, 'app.db-wal')) || fs.statSync(path.join(dataDir, 'app.db-wal')).size === 0, 'database closed cleanly (no pending -wal)');
  check(!fs.existsSync(path.join(dataDir, 'instance.json')), 'lock file removed');
  if (code === 'timeout') app.kill();
}

main()
  .catch((err) => {
    console.error(`  ✖ ${err.message}`);
    failures++;
  })
  .finally(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
    process.exit(failures ? 1 : 0);
  });
