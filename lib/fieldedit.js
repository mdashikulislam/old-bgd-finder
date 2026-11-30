// Changes one applicant field (name, passport, NID, phone, …) printed in a
// visa-application PDF.
//
// On page 1 every value is drawn right after its label, on the same line, e.g.
//   (Passport No.)Tj ET BT … (A07287832)Tj
// so a value is only replaced when it is the text immediately after its label
// AND equals the current value. A blank field (no value text, or "NA") is
// filled on the label's line, in the column its neighbours use. Other places that merely contain the same
// characters (a father's name holding the surname, a hotel phone on page 2)
// are left alone. The name printed under the barcode is not changed, because
// the barcode bars encode it and cannot be regenerated here. The Application
// ID is not editable for the same reason.

import { formatFormDate } from './regdate.js';
import { applyEdits, rewritePageContent, showText, textBlockInfo, textOps } from './pdftext.js';

const MAX_LENGTH = 60;
const PRINTABLE_RE = /^[\x20-\x7E]+$/; // what the form's standard Helvetica (WinAnsi) can draw

const collapse = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const upper = (s) => collapse(s).toUpperCase();

function check(ok, message) {
  if (!ok) throw new Error(message);
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** "03-JUN-1978" -> "1978-06-03"; anything else is returned unchanged. */
function formDateToIso(s) {
  const m = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  const mon = m ? MONTHS.indexOf(m[2].toUpperCase()) : -1;
  if (mon < 0) return s;
  return `${m[3]}-${String(mon + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/**
 * Editable fields. `label` matches the form label printed before the value;
 * `clean` turns user input into the printed form or throws a friendly error;
 * `same` compares a printed value with the current one.
 */
export const EDITABLE_FIELDS = {
  givenName: {
    name: 'Given Name',
    label: /^given name/i,
    clean: (v) => {
      const s = upper(v);
      check(/^[A-Z][A-Z .'-]*$/.test(s), 'Use letters, spaces, dots, apostrophes or hyphens only.');
      return s;
    },
  },
  surname: {
    name: 'Surname',
    label: /^surname/i,
    clean: (v) => {
      const s = upper(v);
      check(/^[A-Z][A-Z .'-]*$/.test(s), 'Use letters, spaces, dots, apostrophes or hyphens only.');
      return s;
    },
  },
  passportNo: {
    name: 'Passport',
    label: /^passport no\.?$/i,
    clean: (v) => {
      const s = upper(v).replace(/\s+/g, '');
      check(/^[A-Z0-9]{6,12}$/.test(s), 'A passport number is 6–12 letters and digits, e.g. A07287832.');
      return s;
    },
  },
  nid: {
    name: 'NID / BRN',
    label: /^citizenship\s*\/\s*national id/i,
    clean: (v) => {
      const s = collapse(v).replace(/[\s-]/g, '');
      check(/^\d{10,17}$/.test(s), 'An NID / birth registration number is 10–17 digits.');
      return s;
    },
    same: (printed, current) => printed.replace(/\D/g, '') === current.replace(/\D/g, ''),
  },
  dob: {
    name: 'Date of Birth',
    label: /^date of birth$/i,
    // From the date picker as YYYY-MM-DD, or copied from another PDF as DD-MON-YYYY.
    clean: (v) => formatFormDate(formDateToIso(collapse(v))),
  },
  phone: {
    name: 'Phone',
    label: /^phone no$/i,
    clean: (v) => {
      const s = collapse(v).replace(/[\s()-]/g, '');
      check(/^\+?\d{6,15}$/.test(s), 'A phone number is 6–15 digits, optionally starting with +.');
      return s;
    },
  },
  mobile: {
    name: 'Mobile',
    label: /^mobile\s*\/\s*cell no$/i,
    clean: (v) => {
      const s = collapse(v).replace(/[\s()-]/g, '');
      check(/^\+?\d{6,15}$/.test(s), 'A mobile number is 6–15 digits, optionally starting with +.');
      return s;
    },
  },
  email: {
    name: 'Email',
    label: /^email address$/i,
    clean: (v) => {
      const s = collapse(v);
      check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s), 'That does not look like an email address.');
      return s;
    },
  },
};

/** Validates and normalises a new value for `field`. Throws a user-facing error. */
export function cleanFieldValue(field, raw) {
  const def = EDITABLE_FIELDS[field];
  check(def, 'This field cannot be edited.');
  const value = def.clean(raw);
  check(value.length > 0, `${def.name} cannot be empty.`);
  check(value.length <= MAX_LENGTH, `${def.name} is too long (max ${MAX_LENGTH} characters).`);
  check(PRINTABLE_RE.test(value), 'Only plain English letters, digits and common symbols can be printed in this form.');
  return value;
}

const SAME_LINE = 2; // points: a label and its value share a baseline
// Printed placeholders that mean "no value" (kept in step with the extractor).
const EMPTY_PRINTED = new Set(['', 'NA', 'N/A', 'NIL', 'NOT APPLICABLE', '-', ',', '.']);
const ALL_LABELS = Object.values(EDITABLE_FIELDS).map((d) => d.label);
const isFieldLabel = (op) => ALL_LABELS.some((re) => re.test(op.text.trim()));

/** The value printed after the label at ops[i]: the next text, if it is on the label's line. */
function valueAfterLabel(content, ops, i) {
  const next = ops[i + 1];
  if (!next) return null;
  const label = textBlockInfo(content, ops[i]);
  const at = textBlockInfo(content, next);
  if (label && at && (Math.abs(label.y - at.y) > SAME_LINE || at.x <= label.x)) return null;
  return next;
}

/**
 * Where to write a value for a label that has none: same line as the label,
 * at the column, font and size used by the nearest field label in the same
 * column that does have a value (e.g. Phone takes its x from Mobile).
 */
function placeForMissingValue(content, ops, labelIdx) {
  const label = textBlockInfo(content, ops[labelIdx]);
  if (!label) return null;
  let best = null;
  ops.forEach((op, j) => {
    if (j === labelIdx || !isFieldLabel(op)) return;
    const pos = textBlockInfo(content, op);
    const value = valueAfterLabel(content, ops, j);
    const valuePos = value && textBlockInfo(content, value);
    if (!pos || !valuePos || Math.abs(pos.x - label.x) > SAME_LINE) return;
    const dy = Math.abs(pos.y - label.y);
    if (!best || dy < best.dy) best = { dy, dx: valuePos.x - pos.x, font: valuePos.font, size: valuePos.size };
  });
  if (!best) return null;
  return { x: +(label.x + best.dx).toFixed(2), y: label.y, font: best.font, size: best.size, insertAt: label.insertAt };
}

/** Edit that fills a blank field on page 1 (replacing an "NA"-style placeholder or adding the text). */
function fillMissing(content, def, value) {
  const ops = textOps(content);
  const labelIdx = ops.findIndex((op) => def.label.test(op.text.trim()));
  if (labelIdx < 0) return null;
  const existing = valueAfterLabel(content, ops, labelIdx);
  if (existing) {
    check(EMPTY_PRINTED.has(upper(existing.text)), `${def.name} already has a value in this PDF; reload and try again.`);
    return { start: existing.start, end: existing.end, text: showText(value) };
  }
  const place = placeForMissingValue(content, ops, labelIdx);
  check(place, `Could not work out where to write ${def.name} in this PDF, so nothing was changed.`);
  return {
    start: place.insertAt,
    end: place.insertAt,
    text: ` BT 0 0 0 rg 1 0 0 1 ${place.x} ${place.y} Tm /${place.font} ${place.size} Tf ${showText(value)} ET`,
  };
}

/**
 * Sets `field`'s value in the PDF: replaces the current value, or fills the
 * field on page 1 when it is blank.
 * @param {Uint8Array} bytes
 * @param {string} field         a key of EDITABLE_FIELDS
 * @param {string} currentValue  the value as read from the PDF now ('' when blank)
 * @param {string} rawValue      the new value (user input or the old file's value)
 * @returns {Promise<{ bytes: Uint8Array, value: string, replaced: number }>}
 */
export async function setFieldValue(bytes, field, currentValue, rawValue) {
  const def = EDITABLE_FIELDS[field];
  const value = cleanFieldValue(field, rawValue);
  const same = def.same || ((printed, current) => collapse(printed).toUpperCase() === collapse(current).toUpperCase());
  if (currentValue) check(!same(value, currentValue), `${def.name} is already ${value}.`);

  let replaced = 0;
  const out = await rewritePageContent(bytes, (content, pageIndex) => {
    if (!currentValue) {
      if (pageIndex !== 0) return content; // applicant particulars live on page 1
      const edit = fillMissing(content, def, value);
      if (!edit) return content;
      replaced++;
      return applyEdits(content, [edit]);
    }
    const ops = textOps(content);
    const edits = [];
    ops.forEach((op, i) => {
      if (!def.label.test(op.text.trim())) return;
      const next = valueAfterLabel(content, ops, i);
      if (!next || !same(next.text, currentValue)) return;
      edits.push({ start: next.start, end: next.end, text: showText(value) });
      replaced++;
    });
    return edits.length ? applyEdits(content, edits) : content;
  });

  check(replaced > 0, `Could not find the ${def.name} field in this PDF, so nothing was changed.`);
  return { bytes: out, value, replaced };
}
