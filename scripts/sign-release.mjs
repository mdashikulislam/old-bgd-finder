// Release helper used by .github/workflows/release.yml:
//
//   node scripts/sign-release.mjs check-version v1.2.0   fails unless package.json says 1.2.0
//   node scripts/sign-release.mjs sign <folder>          writes SHA256SUMS.txt and its signature
//
// Signing reads the private key (PEM) from the UPDATE_SIGNING_KEY environment
// variable (a GitHub secret) and refuses to sign when it does not belong to the
// public key built into the app, so a wrong secret can never ship.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256File, signSums, isSignedBy } from '../lib/update/verify.js';
import { RELEASE_PUBLIC_KEY, SUMS_FILE, SIGNATURE_FILE } from '../lib/update/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [command, arg] = process.argv.slice(2);

function checkVersion(tag) {
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  if (tag !== `v${version}`) throw new Error(`Tag ${tag} does not match package.json version ${version}.`);
  console.log(`Tag ${tag} matches package.json.`);
}

async function sign(dir) {
  const key = process.env.UPDATE_SIGNING_KEY;
  if (!key) throw new Error('UPDATE_SIGNING_KEY is not set.');
  const names = fs.readdirSync(dir).filter((n) => n !== SUMS_FILE && n !== SIGNATURE_FILE && fs.statSync(path.join(dir, n)).isFile()).sort();
  if (!names.length) throw new Error(`No files to sign in ${dir}.`);
  const lines = [];
  for (const name of names) lines.push(`${await sha256File(path.join(dir, name))}  ${name}`);
  const sums = `${lines.join('\n')}\n`;
  const signature = signSums(sums, key);
  if (!isSignedBy(sums, signature, RELEASE_PUBLIC_KEY)) throw new Error('UPDATE_SIGNING_KEY does not match the public key in lib/update/config.js.');
  fs.writeFileSync(path.join(dir, SUMS_FILE), sums);
  fs.writeFileSync(path.join(dir, SIGNATURE_FILE), `${signature}\n`);
  console.log(sums);
}

const commands = { 'check-version': () => checkVersion(arg), sign: () => sign(arg) };
if (!commands[command]) {
  console.error('Usage: sign-release.mjs check-version <tag> | sign <folder>');
  process.exit(2);
}
Promise.resolve().then(commands[command]).catch((err) => {
  console.error(`✖ ${err.message}`);
  process.exit(1);
});
