// Makes small made-up application PDFs laid out like the real forms ("Label  Value"
// on one line), so the self-test, the tests and the build checks never need real
// applicant documents.

import { PDFDocument, StandardFonts } from 'pdf-lib';

const LABEL_X = 50;
const VALUE_X = 230;
const TOP_Y = 780;
const LINE_GAP = 22;
const FONT_SIZE = 10;

export const SAMPLE_APPLICANT = Object.freeze({
  applicationId: 'BGDDV00000001',
  surname: 'SAMPLE',
  givenName: 'TEST PERSON',
  gender: 'MALE',
  dob: '01/01/1990',
  passportNo: 'A00000001',
  nid: '1234567890',
  email: 'test@example.com',
});

/**
 * A PDF with the given applicant fields, as bytes.
 * @param {Partial<typeof SAMPLE_APPLICANT>} fields
 * @returns {Promise<Uint8Array>}
 */
export async function makeSamplePdf(fields = SAMPLE_APPLICANT) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const rows = [
    ['Surname', fields.surname],
    ['Given Name', fields.givenName],
    ['Gender', fields.gender],
    ['Date of Birth', fields.dob],
    ['Citizenship / National Id No.', fields.nid],
    ['Passport No.', fields.passportNo],
    ['Email Address', fields.email],
  ].filter(([, value]) => value);
  const draw = (text, x, y) => page.drawText(text, { x, y, size: FONT_SIZE, font });
  if (fields.applicationId) draw(`Application ID : ${fields.applicationId}`, LABEL_X, TOP_Y + LINE_GAP);
  rows.forEach(([label, value], i) => {
    const y = TOP_Y - i * LINE_GAP;
    draw(label, LABEL_X, y);
    draw(value, VALUE_X, y);
  });
  return doc.save();
}
