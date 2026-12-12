// The whole web app on a random port, with a throw-away database and made-up PDFs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../lib/app.js';
import { openDatabase } from '../lib/db.js';
import { createUpdater } from '../lib/update/updater.js';
import { makeSamplePdf, SAMPLE_APPLICANT } from '../lib/sample-pdf.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ivac-app-'));
const location = { dataDir: path.join(root, 'data'), legacyDir: null, fallback: false };
const newDir = path.join(root, 'new');
const oldDir = path.join(root, 'old');
let db;
let server;
let base;
let stopped = 0;
let releases = [];

const fakeFetch = async (url) => {
  if (String(url).includes('ivac-slot-date')) return new Response(JSON.stringify(['2026-12-17', 'bad', '2027-01-05']));
  if (String(url).includes('api.github.com')) return new Response(JSON.stringify(releases));
  return new Response('nope', { status: 404 });
};

const json = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const get = (p) => fetch(base + p);
const post = (p, body) => fetch(base + p, json(body));

async function scan(route, query) {
  const text = await (await get(`${route}?${new URLSearchParams(query)}`)).text();
  const blocks = text.split('\n\n').filter(Boolean).map((b) => ({ event: b.match(/^event: (.+)$/m)?.[1], data: JSON.parse(b.match(/^data: (.+)$/m)?.[1] || 'null') }));
  const end = blocks.find((b) => b.event === 'done' || b.event === 'fail');
  return { ...end, events: blocks.map((b) => b.event) };
}

before(async () => {
  fs.mkdirSync(newDir, { recursive: true });
  fs.mkdirSync(oldDir, { recursive: true });
  fs.writeFileSync(path.join(newDir, 'new-a.pdf'), await makeSamplePdf());
  fs.writeFileSync(path.join(newDir, 'new-b.pdf'), await makeSamplePdf({ ...SAMPLE_APPLICANT, passportNo: 'C00000009', nid: '5555555555', givenName: 'NOBODY' }));
  fs.writeFileSync(path.join(oldDir, 'old-a.pdf'), await makeSamplePdf({ ...SAMPLE_APPLICANT, applicationId: 'BGDDV00000077' }));
  fs.writeFileSync(path.join(oldDir, 'old-copy.pdf'), await makeSamplePdf({ ...SAMPLE_APPLICANT, applicationId: 'BGDDV00000078' }));
  db = openDatabase(location);
  const lifecycle = { onStop() {}, stop: async () => {} };
  const updater = createUpdater({ db, location, lifecycle, enabled: false, fetchImpl: fakeFetch, exit: () => {} });
  const { app } = createApp({ db, location, stop: () => { stopped++; }, updates: updater.routes, fetchImpl: fakeFetch });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  db?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('health and info describe this copy', async () => {
  const health = await (await get('/api/health')).json();
  assert.equal(health.app, 'ivac-bgd-scanner');
  const info = await (await get('/api/info')).json();
  assert.equal(info.dataDir, location.dataDir);
  assert.equal(info.packaged, false);
  assert.ok(info.rules.length && info.searchFields.length && info.dupFields.length);
});

test('every answer carries security headers; the page may not be framed by others', async () => {
  const page = await get('/');
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'(;|$)/);
  assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(page.headers.get('x-powered-by'), null);
});

test('the page and its scripts are served', async () => {
  for (const p of ['/', '/app.js', '/updates.js', '/styles.css', '/updates.css']) assert.equal((await get(p)).status, 200, p);
  assert.equal((await get('/nope.js')).status, 404);
});

test('settings: valid values are saved, anything else is refused as a whole', async () => {
  assert.equal((await post('/api/settings', { theme: 'dark', primaryMark: '--main', updateCheck: false })).status, 200);
  assert.equal((await post('/api/settings', { theme: 'blue' })).status, 400);
  assert.equal((await post('/api/settings', { unknown: 1 })).status, 400);
  assert.equal((await post('/api/settings', { primaryMark: 'a/b' })).status, 400);
  assert.equal((await post('/api/settings', [1])).status, 400);
  const saved = await (await get('/api/settings')).json();
  assert.deepEqual(saved, { theme: 'dark', primaryMark: '--main', updateCheck: false });
  const boot = await (await get('/boot.js')).text();
  assert.match(boot, /^window\.__BOOT__ = /);
  assert.match(boot, /--main/);
});

test('slot dates: valid dates from the download are stored', async () => {
  const slots = await (await get('/api/slot-dates')).json();
  assert.deepEqual(slots, { dates: ['2026-12-17', '2027-01-05'], source: 'live' });
});

test('folder browser lists folders and PDF counts', async () => {
  const listing = await (await get(`/api/browse?path=${encodeURIComponent(root)}`)).json();
  assert.deepEqual(listing.dirs.map((d) => d.name).sort(), ['data', 'new', 'old']);
  const inNew = await (await get(`/api/browse?path=${encodeURIComponent(newDir)}`)).json();
  assert.equal(inNew.pdfCount, 2);
  assert.equal((await get(`/api/browse?path=${encodeURIComponent(path.join(root, 'missing'))}`)).status, 400);
});

test('compare finds the applicant in the old archive', async () => {
  const r = await scan('/api/compare', { newPath: newDir, oldPath: oldDir, rules: 'passport,nid' });
  assert.equal(r.event, 'done', r.data?.message);
  assert.equal(r.data.stats.newCount, 2);
  assert.equal(r.data.stats.matched, 1);
  assert.ok(r.events.includes('progress'));
});

test('search, analyze and duplicates', async () => {
  const s = await scan('/api/search', { path: oldDir, field: 'passport', q: `${SAMPLE_APPLICANT.passportNo}\nZZ0000000` });
  assert.equal(s.data.stats.found, 2);
  assert.deepEqual(s.data.notFound, ['ZZ0000000']);
  const a = await scan('/api/analyze', { path: newDir });
  assert.equal(a.data.stats.readable, 2);
  const d = await scan('/api/duplicates', { path: oldDir, field: 'passport' });
  assert.equal(d.data.stats.groups, 1);
});

test('scans explain missing input', async () => {
  assert.match((await scan('/api/compare', {})).data.message, /choose both folders/);
  assert.match((await scan('/api/search', { path: oldDir })).data.message, /type something/);
  assert.match((await scan('/api/analyze', {})).data.message, /choose a folder/);
  assert.match((await scan('/api/analyze', { path: path.join(root, 'data') })).data.message, /No PDF files/);
});

test('only scanned files can be opened, shown or renamed', async () => {
  const outside = path.join(root, 'secret.pdf');
  fs.writeFileSync(outside, 'x');
  assert.equal((await get(`/api/file?path=${encodeURIComponent(outside)}`)).status, 403);
  assert.equal((await post('/api/reveal', { path: outside })).status, 403);
  assert.equal((await post('/api/make-primary', { path: outside })).status, 403);
  const scanned = path.join(newDir, 'new-a.pdf');
  const res = await get(`/api/file?path=${encodeURIComponent(scanned)}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
});

test('Make Primary adds the saved mark and never overwrites', async () => {
  const file = path.join(newDir, 'new-b.pdf');
  const r = await (await post('/api/make-primary', { path: file })).json();
  assert.equal(r.name, 'new-b--main.pdf');
  assert.ok(fs.existsSync(r.path));
  const again = await post('/api/make-primary', { path: r.path });
  assert.equal(again.status, 400);
  assert.equal((await post('/api/edit-field', { path: r.path, field: 'notAField', value: 'x' })).status, 400);
});

test('compare-fields checks its input', async () => {
  assert.equal((await post('/api/compare-fields', { pairs: 'x' })).status, 400);
  const ok = await (await post('/api/compare-fields', { pairs: [{ a: { passportNo: 'A1' }, b: { passportNo: 'A1' } }] })).json();
  assert.equal(ok.results.length, 1);
});

test('updates: a newer release is reported; a project copy cannot install it', async () => {
  releases = [{ tag_name: 'v99.0.0', draft: false, prerelease: false, html_url: 'https://gh/v99', body: 'Notes', assets: [] }];
  const s = await (await post('/api/update/check', {})).json();
  assert.equal(s.available, true);
  assert.equal(s.latest.version, '99.0.0');
  assert.equal(s.canInstall, false);
  assert.match(s.blocker, /git pull/);
  assert.equal(s.automatic, false);
  const install = await post('/api/update/install', {});
  assert.equal(install.status, 409);
  assert.equal((await post('/api/update/dismiss', {})).status, 200);
});

test('Quit asks the app to stop', async () => {
  assert.equal((await post('/api/shutdown', {})).status, 200);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(stopped, 1);
});
