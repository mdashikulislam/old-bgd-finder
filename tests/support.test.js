// Small helpers: log files, page files in a packaged build, typed paths, the lock check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { log, startLogFile } from '../lib/log.js';
import { staticFiles } from '../lib/static-files.js';
import { cleanPath, assertDir } from '../lib/paths.js';
import { findRunningInstance } from '../lib/instance.js';
import { tempDir } from './helpers/temp.js';

test('log files: messages are written, files older than 14 days removed', (t) => {
  const dir = tempDir(t);
  const logs = path.join(dir, 'logs');
  fs.mkdirSync(logs);
  const old = path.join(logs, 'app-2000-01-01.log');
  fs.writeFileSync(old, 'old');
  fs.utimesSync(old, new Date('2000-01-01'), new Date('2000-01-01'));
  fs.writeFileSync(path.join(logs, 'keep-me.txt'), '');
  startLogFile(dir);
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  log.info('  hello');
  log.warn('careful');
  log.error('broken', new Error('boom'));
  log.error('broken again', 'text');
  const files = fs.readdirSync(logs);
  assert.equal(files.includes('app-2000-01-01.log'), false);
  assert.equal(files.includes('keep-me.txt'), true);
  const today = fs.readFileSync(path.join(logs, files.find((f) => f.startsWith('app-'))), 'utf8');
  assert.match(today, /INFO hello/);
  assert.match(today, /WARN careful/);
  assert.match(today, /ERROR broken Error: boom/);
  assert.match(today, /ERROR broken again text/);
});

test('a packaged build serves the page from its embedded files', async (t) => {
  const files = { 'public/index.html': Buffer.from('<h1>hi</h1>'), 'public/app.js': Buffer.from('1') };
  const app = express();
  app.use(staticFiles({ packaged: true, read: (key) => files[key] || null }));
  app.use((_req, res) => res.status(404).end());
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /html/);
  assert.equal(await home.text(), '<h1>hi</h1>');
  assert.match((await fetch(`${base}/app.js`)).headers.get('content-type'), /javascript/);
  assert.equal((await fetch(`${base}/missing.css`)).status, 404);
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 404);
  assert.equal((await fetch(`${base}/app.js`, { method: 'POST' })).status, 404);
});

test('typed and pasted folder paths are cleaned up', async (t) => {
  assert.equal(cleanPath(''), '');
  assert.equal(cleanPath('  "/tmp/x"  '), path.resolve('/tmp/x'));
  assert.equal(cleanPath('~'), os.homedir());
  assert.equal(cleanPath('~/Documents'), path.join(os.homedir(), 'Documents'));
  assert.equal(cleanPath('file:///tmp/a%20b'), path.resolve('/tmp/a b'));
  if (process.platform !== 'win32') assert.equal(cleanPath('/tmp/My\\ Folder'), '/tmp/My Folder');
  await assertDir(tempDir(t));
  await assert.rejects(assertDir(path.join(tempDir(t), 'missing')), /Folder not found/);
});

test('the lock check asks the running copy over HTTP', async (t) => {
  const dir = tempDir(t);
  const server = http.createServer((_req, res) => res.end(JSON.stringify({ app: 'ivac-bgd-scanner', pid: process.ppid })));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  fs.writeFileSync(path.join(dir, 'instance.json'), JSON.stringify({ pid: process.ppid, port: server.address().port }));
  const found = await findRunningInstance(dir);
  assert.equal(found?.pid, process.ppid);
  fs.writeFileSync(path.join(dir, 'instance.json'), JSON.stringify({ pid: process.ppid, port: 1 }));
  assert.equal(await findRunningInstance(dir), null); // nothing answers on that port
});
