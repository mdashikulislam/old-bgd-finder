import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseSums, isSignedBy, signSums, sha256File } from '../lib/update/verify.js';
import { RELEASE_PUBLIC_KEY } from '../lib/update/config.js';
import { tempDir } from './helpers/temp.js';

const keys = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ type: 'spki', format: 'pem' }), priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
};

test('reads sha256sum lines, with or without the binary marker', () => {
  const a = 'a'.repeat(64);
  const b = 'B'.repeat(64);
  const map = parseSums(`${a}  IvacBGDScanner-win-x64.exe\r\n${b} *IvacBGDScanner-linux-x64\njunk line\n`);
  assert.equal(map.get('IvacBGDScanner-win-x64.exe'), a);
  assert.equal(map.get('IvacBGDScanner-linux-x64'), 'b'.repeat(64));
  assert.equal(map.size, 2);
});

test('a signed list verifies; a changed list, another key or garbage does not', () => {
  const { pub, priv } = keys();
  const sums = `${'c'.repeat(64)}  file\n`;
  const sig = signSums(sums, priv);
  assert.equal(isSignedBy(sums, sig, pub), true);
  assert.equal(isSignedBy(sums.replace('c', 'd'), sig, pub), false);
  assert.equal(isSignedBy(sums, sig, keys().pub), false);
  assert.equal(isSignedBy(sums, 'not base64!!', pub), false);
  assert.equal(isSignedBy(sums, sig, 'not a key'), false);
});

test('the built-in release key is a valid ed25519 public key', () => {
  assert.equal(crypto.createPublicKey(RELEASE_PUBLIC_KEY).asymmetricKeyType, 'ed25519');
});

test('file checksums', async (t) => {
  const file = path.join(tempDir(t), 'f');
  fs.writeFileSync(file, 'hello');
  assert.equal(await sha256File(file), crypto.createHash('sha256').update('hello').digest('hex'));
});
