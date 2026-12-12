// Proving a download is the real release: the checksum list must be signed with
// the release key, and the file must match its checksum in that list.

import crypto from 'node:crypto';
import fs from 'node:fs';

/** "hash  name" lines (sha256sum format) -> Map(name -> hash). */
export function parseSums(text) {
  const map = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m) map.set(m[2].trim(), m[1].toLowerCase());
  }
  return map;
}

/** True when `signatureBase64` is the release key's ed25519 signature of `sumsText`. */
export function isSignedBy(sumsText, signatureBase64, publicKeyPem) {
  try {
    const signature = Buffer.from(String(signatureBase64).trim(), 'base64');
    return crypto.verify(null, Buffer.from(sumsText), publicKeyPem, signature);
  } catch {
    return false;
  }
}

/** Signs a checksum list (used by the release pipeline). Returns base64. */
export function signSums(sumsText, privateKeyPem) {
  return crypto.sign(null, Buffer.from(sumsText), privateKeyPem).toString('base64');
}

/** SHA-256 of a file, as lowercase hex. */
export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
  });
}
