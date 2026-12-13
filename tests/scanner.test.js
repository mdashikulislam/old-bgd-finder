import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extractAll, findPdfs } from '../lib/scanner.js';
import { extractPdf } from '../lib/extractor.js';
import { makeSamplePdf, SAMPLE_APPLICANT } from '../lib/sample-pdf.js';
import { selfTest } from '../lib/self-test.js';
import { tempDir } from './helpers/temp.js';

test('reads the applicant fields of a form-like PDF', async (t) => {
  const file = path.join(tempDir(t), 'a.pdf');
  fs.writeFileSync(file, await makeSamplePdf());
  const data = await extractPdf(file);
  assert.equal(data.passportNo, SAMPLE_APPLICANT.passportNo);
  assert.equal(data.nid, SAMPLE_APPLICANT.nid);
  assert.equal(data.fullName, `${SAMPLE_APPLICANT.givenName} ${SAMPLE_APPLICANT.surname}`);
  assert.equal(data.applicationId, SAMPLE_APPLICANT.applicationId);
  assert.equal(data.hasText, true);
});

test('finds PDFs in sub-folders, skipping hidden and system folders', async (t) => {
  const dir = tempDir(t);
  for (const rel of ['a.pdf', 'sub/b.PDF', '.hidden/c.pdf', 'node_modules/d.pdf', 'notes.txt']) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), 'x');
  }
  const found = (await findPdfs(dir)).map((f) => path.relative(dir, f).split(path.sep).join('/'));
  assert.deepEqual(found, ['a.pdf', 'sub/b.PDF']);
});

test('the worker pool reads many files and reports broken ones', async (t) => {
  const dir = tempDir(t);
  const files = [];
  for (let i = 0; i < 6; i++) {
    const file = path.join(dir, `p${i}.pdf`);
    fs.writeFileSync(file, await makeSamplePdf({ ...SAMPLE_APPLICANT, passportNo: `A0000000${i}` }));
    files.push(file);
  }
  const broken = path.join(dir, 'broken.pdf');
  fs.writeFileSync(broken, 'not a pdf');
  files.push(broken);
  const seen = [];
  const recs = await extractAll(files, { rootDir: dir, onItem: (r) => seen.push(r.name) });
  assert.equal(recs.length, 7);
  assert.equal(seen.length, 7);
  assert.deepEqual(recs.slice(0, 6).map((r) => r.data.passportNo), ['A00000000', 'A00000001', 'A00000002', 'A00000003', 'A00000004', 'A00000005']);
  assert.ok(recs[6].error);
  assert.equal(recs[0].relFolder, '.');
});

test('self-test passes in development', async () => {
  const report = await selfTest();
  assert.equal(report.ok, true);
  assert.equal(report.packaged, false);
});
