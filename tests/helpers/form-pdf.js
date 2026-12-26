// A made-up two-page application form drawn the way the real form generator does
// it (one "BT … (text)Tj ET" block per text), so editing can be tested without
// real applicant documents. lib/sample-pdf.js is simpler but its text is
// hex-encoded by pdf-lib, which the editor does not rewrite.
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';

const LABEL_X = 40;
const VALUE_X = 200;
const TOP_Y = 780;
const ROW = 13.2;
const SIZE = 8;

export const PAGE_1 = [
  ['Surname (as in Passport)', 'SAMPLE'],
  ['Given Name (as in Passport)', 'TEST PERSON'],
  ['Date of Birth', '01-JAN-1990'],
  ['Passport No.', 'A00000001'],
  ['Phone No', ''],
  ['Email Address', 'test@example.com'],
];

/** Page 2; `journeyDate` '' leaves the value blank. The phone belongs to a hotel, not the applicant. */
export const visaRows = (journeyDate) => [
  ['Type of Visa Required', 'MEDICAL VISA'],
  ['No of Entries', 'MULTIPLE'],
  ['Expected Date of Journey', journeyDate],
  ['Port of Entry', 'BY ROAD HARIDASPUR'],
  ['Phone No', '0331234567'],
];

/** @param {[string, string][][]} pages rows of [label, value] per page */
export async function makeFormPdf(pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const rows of pages) {
    const page = doc.addPage([595, 842]);
    page.node.setFontDictionary(PDFName.of('F1'), font.ref);
    const text = (s, x, y) => `BT 1 0 0 1 ${x} ${y.toFixed(2)} Tm /F1 ${SIZE} Tf (${s})Tj ET`;
    const content = rows.flatMap(([label, value], i) => {
      const y = TOP_Y - i * ROW;
      return [text(label, LABEL_X, y), ...(value ? [text(value, VALUE_X, y)] : [])];
    }).join('\n');
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(content)));
  }
  return doc.save({ useObjectStreams: false });
}
