// "Expected Date of Journey": read from whichever page it is on, and editable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extractPdf } from '../lib/extractor.js';
import { setFieldValue } from '../lib/fieldedit.js';
import { makeFormPdf, PAGE_1, visaRows } from './helpers/form-pdf.js';
import { tempDir } from './helpers/temp.js';

function reader(t) {
  const file = path.join(tempDir(t), 'form.pdf');
  return async (bytes) => {
    fs.writeFileSync(file, bytes);
    return extractPdf(file);
  };
}

test('reads the journey date from page 2 without taking other page 2 values', async (t) => {
  const data = await reader(t)(await makeFormPdf([PAGE_1, visaRows('30-NOV-2026')]));
  assert.equal(data.journeyDate, '30-NOV-2026');
  assert.equal(data.passportNo, 'A00000001');
  assert.equal(data.phone, undefined, "the hotel's phone on page 2 is not the applicant's");
  assert.equal(data.visaType, undefined);
});

test('reads the journey date when it is on page 1', async (t) => {
  const data = await reader(t)(await makeFormPdf([[...PAGE_1, ['Expected Date of Journey', '30-NOV-2026']]]));
  assert.equal(data.journeyDate, '30-NOV-2026');
});

test('a blank journey date is left out, not guessed from its neighbours', async (t) => {
  const data = await reader(t)(await makeFormPdf([PAGE_1, visaRows('')]));
  assert.equal(data.journeyDate, undefined);
  assert.equal(data.fullName, 'TEST PERSON SAMPLE');
});

test('changes the journey date and nothing else', async (t) => {
  const read = reader(t);
  const original = await makeFormPdf([PAGE_1, visaRows('30-NOV-2026')]);
  const before = await read(original);
  const result = await setFieldValue(original, 'journeyDate', before.journeyDate, '2027-01-15');
  assert.equal(result.value, '15-JAN-2027');
  assert.equal(result.replaced, 1);
  assert.deepEqual(await read(result.bytes), { ...before, journeyDate: '15-JAN-2027' });
});

test('fills a blank journey date on page 2, in the column of its neighbours', async (t) => {
  const read = reader(t);
  const original = await makeFormPdf([PAGE_1, visaRows('')]);
  const before = await read(original);
  const result = await setFieldValue(original, 'journeyDate', undefined, '2027-01-15');
  assert.equal(result.replaced, 1);
  assert.deepEqual(await read(result.bytes), { ...before, journeyDate: '15-JAN-2027' });
});

test('a blank phone is still filled on page 1 only', async (t) => {
  const read = reader(t);
  const result = await setFieldValue(await makeFormPdf([PAGE_1, visaRows('30-NOV-2026')]), 'phone', undefined, '01700000000');
  assert.equal(result.replaced, 1);
  assert.equal((await read(result.bytes)).phone, '01700000000');
});

test('refuses dates that do not exist, the same date, and a form without the field', async () => {
  const form = await makeFormPdf([PAGE_1, visaRows('30-NOV-2026')]);
  await assert.rejects(setFieldValue(form, 'journeyDate', '30-NOV-2026', '2027-02-30'), /does not exist/);
  await assert.rejects(setFieldValue(form, 'journeyDate', '30-NOV-2026', '2026-11-30'), /already 30-NOV-2026/);
  await assert.rejects(setFieldValue(await makeFormPdf([PAGE_1]), 'journeyDate', undefined, '2027-01-15'), /Could not find the Date of Journey field/);
});
