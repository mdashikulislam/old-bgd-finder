import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  downloadUpdate, switchAndRestart, runSelfTest, takeUpdateOutcome, backupDatabase, programFiles, cleanUpOldPrograms, STATE_FILE,
} from '../lib/update/install.js';
import { signSums } from '../lib/update/verify.js';
import { tempDir } from './helpers/temp.js';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const PUB = publicKey.export({ type: 'spki', format: 'pem' });
const PRIV = privateKey.export({ type: 'pkcs8', format: 'pem' });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** A fake release server: program bytes, checksum list and signature. */
function release({ bytes = Buffer.from('NEW PROGRAM'), sums, signature, size } = {}) {
  const name = 'IvacBGDScanner-linux-x64';
  const list = sums ?? `${sha(bytes)}  ${name}\n`;
  const sig = signature ?? signSums(list, PRIV);
  const routes = { 'https://x/program': bytes, 'https://x/sums': list, 'https://x/sig': sig };
  const fetchImpl = async (url) => (url in routes ? new Response(routes[url]) : new Response('missing', { status: 404 }));
  const update = { version: '1.1.0', files: { program: { name, url: 'https://x/program', size: size ?? bytes.length }, sumsUrl: 'https://x/sums', signatureUrl: 'https://x/sig' } };
  return { fetchImpl, update };
}

function program(t) {
  const dir = tempDir(t);
  const exe = path.join(dir, 'IvacBGDScanner');
  fs.writeFileSync(exe, 'OLD PROGRAM');
  return { dir, exe, files: programFiles(exe) };
}

const passingSelfTest = async () => ({ ok: true, version: '1.1.0' });

test('a signed, matching download that passes its self-test is kept as <exe>.new', async (t) => {
  const { exe, files } = program(t);
  const { fetchImpl, update } = release();
  const stages = [];
  const next = await downloadUpdate({ exe, update, fetchImpl, publicKey: PUB, selfTest: passingSelfTest, onStage: (s) => stages.push(s) });
  assert.deepEqual(next, { file: files.next, sha256: sha(Buffer.from('NEW PROGRAM')) });
  assert.equal(fs.readFileSync(files.next, 'utf8'), 'NEW PROGRAM');
  assert.equal(fs.existsSync(files.download), false);
  assert.deepEqual(stages, ['downloading', 'verifying']);
});

for (const [name, opts, expected] of [
  ['an unsigned checksum list', { signature: 'AAAA' }, /not signed/],
  ['a list signed by another key', { signature: crypto.sign(null, Buffer.from('x'), crypto.generateKeyPairSync('ed25519').privateKey).toString('base64') }, /not signed/],
  ['a program missing from the list', { sums: `${'0'.repeat(64)}  other\n` }, /not in the checksum list/],
  ['a changed program', { sums: `${sha(Buffer.from('SOMETHING ELSE'))}  IvacBGDScanner-linux-x64\n` }, /does not match its checksum/],
  ['an incomplete download', { size: 9999 }, /incomplete/],
]) {
  test(`refuses ${name} and leaves nothing behind`, async (t) => {
    const { exe, files } = program(t);
    const { fetchImpl, update } = release(opts);
    await assert.rejects(downloadUpdate({ exe, update, fetchImpl, publicKey: PUB, selfTest: passingSelfTest }), expected);
    assert.equal(fs.existsSync(files.download), false);
    assert.equal(fs.existsSync(files.next), false);
    assert.equal(fs.readFileSync(exe, 'utf8'), 'OLD PROGRAM');
  });
}

test('refuses a download that reports another version or fails its self-test', async (t) => {
  const { exe, files } = program(t);
  const { fetchImpl, update } = release();
  await assert.rejects(downloadUpdate({ exe, update, fetchImpl, publicKey: PUB, selfTest: async () => ({ ok: true, version: '9.9.9' }) }), /reports version 9\.9\.9/);
  await assert.rejects(downloadUpdate({ exe, update, fetchImpl, publicKey: PUB, selfTest: async () => { throw new Error('self-test boom'); } }), /boom/);
  assert.equal(fs.existsSync(files.download), false);
});

test('self-test reads the last JSON line of the program\'s output', async () => {
  const execImpl = (out, err = null) => (_file, _args, _opts, cb) => cb(err, out);
  assert.equal((await runSelfTest('p', { execImpl: execImpl('noise\n{"ok":true,"version":"2.0.0"}\n') })).version, '2.0.0');
  await assert.rejects(runSelfTest('p', { execImpl: execImpl('{"ok":false,"error":"no sqlite"}') }), /no sqlite/);
  await assert.rejects(runSelfTest('p', { execImpl: execImpl('', new Error('ENOENT')) }), /ENOENT/);
});

/** A database stand-in that backs up by copying a file. */
function fakeDb(dir, schema = 4) {
  const file = path.join(dir, 'app.db');
  fs.writeFileSync(file, 'OLD DATA');
  return { file, schemaVersion: () => schema, backupTo: (target) => { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.copyFileSync(file, target); return target; } };
}

function fakeSpawn() {
  const started = [];
  const spawnImpl = (cmd, args) => {
    const child = Object.assign(new EventEmitter(), { kill() { this.killed = true; }, unref() {} });
    started.push({ cmd, args, child });
    return child;
  };
  return { started, spawnImpl };
}

test('switching: backs up, swaps the files and starts the new version on the same port', async (t) => {
  const { dir, exe, files } = program(t);
  fs.writeFileSync(files.next, 'NEW PROGRAM');
  const db = fakeDb(dir);
  const { started, spawnImpl } = fakeSpawn();
  let released = false;
  const result = await switchAndRestart({
    exe, versions: { from: '1.0.0', to: '1.1.0' }, port: 4321, db, dataDir: dir,
    release: async () => { released = true; }, spawnImpl, waitFor: async (port, version) => port === 4321 && version === '1.1.0',
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(released, true);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'NEW PROGRAM');
  assert.equal(fs.readFileSync(files.old, 'utf8'), 'OLD PROGRAM');
  assert.deepEqual(started.map((s) => s.args), [['--port', '4321', '--strict-port']]);
  assert.equal(fs.readdirSync(path.join(dir, 'update-backups')).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8')).to, '1.1.0');
});

test('switching: when the new version never answers, the old program and data come back', async (t) => {
  const { dir, exe, files } = program(t);
  fs.writeFileSync(files.next, 'NEW PROGRAM');
  const db = fakeDb(dir, 4);
  const { started, spawnImpl } = fakeSpawn();
  const result = await switchAndRestart({
    exe, versions: { from: '1.0.0', to: '1.1.0' }, port: 4321, db, dataDir: dir,
    release: async () => fs.writeFileSync(db.file, 'DATA CHANGED BY NEW VERSION'),
    spawnImpl, waitFor: async () => false, readSchema: () => 5, // the new version upgraded the database
  });
  assert.deepEqual(result, { ok: false });
  assert.equal(fs.readFileSync(exe, 'utf8'), 'OLD PROGRAM');
  assert.equal(fs.readFileSync(files.failed, 'utf8'), 'NEW PROGRAM');
  assert.equal(fs.readFileSync(db.file, 'utf8'), 'OLD DATA');
  assert.equal(started[0].child.killed, true);
  assert.equal(started.length, 2); // the new one, then the old one again
  assert.equal(takeUpdateOutcome(dir).failed, true);
  assert.equal(takeUpdateOutcome(dir), null); // shown once
});

test('switching back keeps the data when the new version did not change its format', async (t) => {
  const { dir, exe, files } = program(t);
  fs.writeFileSync(files.next, 'NEW PROGRAM');
  const db = fakeDb(dir, 4);
  await switchAndRestart({
    exe, versions: { from: '1.0.0', to: '1.1.0' }, port: 1, db, dataDir: dir,
    release: async () => fs.writeFileSync(db.file, 'NEWER DATA'), spawnImpl: fakeSpawn().spawnImpl, waitFor: async () => false, readSchema: () => 4,
  });
  assert.equal(fs.readFileSync(db.file, 'utf8'), 'NEWER DATA');
});

test('only the newest three database backups are kept', (t) => {
  const dir = tempDir(t);
  const db = fakeDb(dir);
  const backups = path.join(dir, 'update-backups');
  fs.mkdirSync(backups);
  for (const day of ['01', '02', '03']) fs.writeFileSync(path.join(backups, `app-2020-01-${day}T00-00-00-000Z-v0.9.0.db`), '');
  backupDatabase(db, dir, '1.0.0');
  const left = fs.readdirSync(backups).sort();
  assert.equal(left.length, 3);
  assert.equal(left.includes('app-2020-01-01T00-00-00-000Z-v0.9.0.db'), false); // the oldest went
});

test('file names keep .exe last on Windows', () => {
  const f = programFiles('C:\\Apps\\IvacBGDScanner.exe');
  assert.equal(f.next, 'C:\\Apps\\IvacBGDScanner.new.exe');
  assert.equal(f.download, 'C:\\Apps\\IvacBGDScanner.download.exe');
  assert.equal(programFiles('/opt/IvacBGDScanner').old, '/opt/IvacBGDScanner.old');
});

test('a download larger than announced is stopped', async (t) => {
  const { exe, files } = program(t);
  const { fetchImpl, update } = release({ size: 3 });
  await assert.rejects(downloadUpdate({ exe, update, fetchImpl, publicKey: PUB, selfTest: passingSelfTest }), /larger than expected/);
  assert.equal(fs.existsSync(files.download), false);
});

test('switching stops before changing anything when the checked program was replaced', async (t) => {
  const { dir, exe, files } = program(t);
  fs.writeFileSync(files.next, 'SWAPPED BY SOMEONE');
  await assert.rejects(switchAndRestart({
    exe, versions: { from: '1.0.0', to: '1.1.0' }, port: 1, db: fakeDb(dir), dataDir: dir, expectedSha256: sha(Buffer.from('NEW PROGRAM')),
    release: async () => { throw new Error('must not be called'); }, spawnImpl: fakeSpawn().spawnImpl, waitFor: async () => true,
  }), /changed after it was checked/);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'OLD PROGRAM');
});

test('switching: if the new file cannot be moved into place, the old program stays', async (t) => {
  const { dir, exe, files } = program(t);
  // no .new file: the second rename fails
  await assert.rejects(switchAndRestart({
    exe, versions: { from: '1.0.0', to: '1.1.0' }, port: 1, db: fakeDb(dir), dataDir: dir,
    release: async () => {}, spawnImpl: fakeSpawn().spawnImpl, waitFor: async () => true,
  }));
  assert.equal(fs.readFileSync(exe, 'utf8'), 'OLD PROGRAM');
  assert.equal(fs.existsSync(files.old), false);
});

test('switching: an error after the server stopped still ends with the old program running', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { dir, exe, files } = program(t);
  fs.writeFileSync(files.next, 'NEW PROGRAM');
  const { started, spawnImpl } = fakeSpawn();
  const result = await switchAndRestart({
    exe, versions: { from: '1.0.0', to: '1.1.0' }, port: 7, db: fakeDb(dir), dataDir: dir,
    release: async () => { throw new Error('could not close'); }, spawnImpl, waitFor: async () => true,
  });
  assert.deepEqual(result, { ok: false });
  assert.equal(started.length, 1);
  assert.deepEqual(started[0].args, ['--port', '7']);
  assert.equal(started[0].cmd, exe); // the new program is in place, so it is started (not strict)
});

test('leftovers from the last update are removed at start', (t) => {
  const { exe, files } = program(t);
  for (const f of [files.old, files.failed, files.download]) fs.writeFileSync(f, 'x');
  cleanUpOldPrograms(exe);
  assert.deepEqual([files.old, files.failed, files.download].map((f) => fs.existsSync(f)), [false, false, false]);
  assert.equal(fs.existsSync(exe), true);
});
