import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findRunningInstance, claimInstance, writeInstance, releaseInstance } from '../lib/instance.js';
import { createLifecycle } from '../lib/lifecycle.js';
import { tempDir } from './helpers/temp.js';

const lock = (dir, info) => fs.writeFileSync(path.join(dir, 'instance.json'), JSON.stringify(info));
const healthy = (pid) => async () => ({ app: 'ivac-bgd-scanner', pid });

test('no lock file: nothing running', async (t) => {
  assert.equal(await findRunningInstance(tempDir(t)), null);
});

test('a live copy that answers is found', async (t) => {
  const dir = tempDir(t);
  lock(dir, { pid: 999999, port: 4321, version: '1.0.0' });
  const found = await findRunningInstance(dir, { isAlive: () => true, probe: healthy(999999) });
  assert.equal(found.url, 'http://localhost:4321');
});

test('a lock left by a crash is ignored (dead process, other app on the port, garbage)', async (t) => {
  const dir = tempDir(t);
  lock(dir, { pid: 999999, port: 4321 });
  assert.equal(await findRunningInstance(dir, { isAlive: () => false, probe: healthy(999999) }), null);
  assert.equal(await findRunningInstance(dir, { isAlive: () => true, probe: async () => ({ app: 'something-else' }) }), null);
  assert.equal(await findRunningInstance(dir, { isAlive: () => true, probe: healthy(123) }), null); // a newer copy reused the port
  fs.writeFileSync(path.join(dir, 'instance.json'), '{not json');
  assert.equal(await findRunningInstance(dir, { isAlive: () => true, probe: healthy(999999) }), null);
});

test('this process writes and releases its own lock only', (t) => {
  const dir = tempDir(t);
  writeInstance(dir, { port: 4321, version: '1.0.0' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'instance.json'), 'utf8')).pid, process.pid);
  releaseInstance(dir);
  assert.equal(fs.existsSync(path.join(dir, 'instance.json')), false);
  lock(dir, { pid: process.pid + 1, port: 1 });
  releaseInstance(dir);
  assert.equal(fs.existsSync(path.join(dir, 'instance.json')), true);
  releaseInstance(tempDir(t)); // nothing there: fine
});

test('stopping runs every step once, newest first, even when one fails', async () => {
  const order = [];
  let exitCode = null;
  const lifecycle = createLifecycle({ exit: (code) => { exitCode = code; } });
  lifecycle.onStop(() => order.push('db'));
  lifecycle.onStop(() => { throw new Error('boom'); });
  lifecycle.onStop(async () => order.push('server'));
  await Promise.all([lifecycle.stop(0), lifecycle.stop(0)]);
  assert.deepEqual(order, ['server', 'db']);
  assert.equal(exitCode, 0);
});

test('claiming: the first start takes the lock, a second one finds the running copy', async (t) => {
  const dir = tempDir(t);
  assert.deepEqual(await claimInstance(dir), { ok: true });
  const lockInfo = JSON.parse(fs.readFileSync(path.join(dir, 'instance.json'), 'utf8'));
  assert.equal(lockInfo.starting, true);
  lock(dir, { pid: 999999, port: 4321 });
  const second = await claimInstance(dir, { isAlive: () => true, probe: healthy(999999) });
  assert.equal(second.ok, false);
  assert.equal(second.running.port, 4321);
});

test('claiming: a copy that is still starting is waited for, a dead one is replaced', async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'instance.json'), JSON.stringify({ pid: 999999, starting: true }));
  assert.deepEqual(await claimInstance(dir, { isAlive: () => true, probe: async () => null, waitMs: 0 }), { ok: false, running: null });
  assert.deepEqual(await claimInstance(dir, { isAlive: () => false, probe: async () => null }), { ok: true });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'instance.json'), 'utf8')).pid, process.pid);
});
