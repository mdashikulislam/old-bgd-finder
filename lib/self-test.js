// `IvacBGDScanner --self-test`: proves a build works on this computer without
// starting the server. The release pipeline runs it on every build, and the
// updater runs it on a downloaded version before switching to it.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractAll } from './scanner.js';
import { makeSamplePdf, SAMPLE_APPLICANT } from './sample-pdf.js';
import { APP_VERSION, IS_PACKAGED, platformTag, readAsset } from './runtime.js';

/** @returns {Promise<{ ok: true, version: string, build: string, packaged: boolean }>} */
export async function selfTest() {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE t (x TEXT); INSERT INTO t VALUES (\'ok\')');
  const row = db.prepare('SELECT x FROM t').get();
  db.close();
  if (row?.x !== 'ok') throw new Error('The database engine does not work.');

  if (IS_PACKAGED && !readAsset('public/index.html')) throw new Error('The page files are missing from this build.');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ivac-selftest-'));
  try {
    const file = path.join(dir, 'sample.pdf');
    fs.writeFileSync(file, await makeSamplePdf());
    const [rec] = await extractAll([file]);
    if (rec?.data?.passportNo !== SAMPLE_APPLICANT.passportNo) {
      throw new Error(`The PDF reader does not work: ${rec?.error || 'wrong result'}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { ok: true, version: APP_VERSION, build: platformTag(), packaged: IS_PACKAGED };
}
