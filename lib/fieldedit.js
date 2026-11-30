// Changes one applicant field (name, passport, NID, phone, …) printed in a
// visa-application PDF.
//
// On page 1 every value is drawn right after its label, e.g.
//   (Passport No.)Tj ET BT … (A07287832)Tj
// so a value is only replaced when it is the text immediately after its label
// AND equals the current value. Other places that merely contain the same
// characters (a father's name holding the surname, a hotel phone on page 2)
// are left alone. The name printed under the barcode is not changed, because
// the barcode bars encode it and cannot be regenerated here. The Application
// ID is not editable for the same reason.

import { formatFormDate } from './regdate.js';
import { applyEdits, rewritePageContent, showText, textOps } from './pdftext.js';

const MAX_LENGTH = 60;
const PRINTABLE_RE = /^[\x20-\x7E]+$/; // what the form's standard Helvetica (WinAnsi) can draw

const collapse = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const upper = (s) => collapse(s).toUpperCase();

function check(ok, message) {
  if (!ok) throw new Error(message);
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
    clean: (v) => formatFormDate(collapse(v)), // input arrives as YYYY-MM-DD from the date picker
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

/**
 * Replaces `field`'s value in the PDF.
 * @param {Uint8Array} bytes
 * @param {string} field         a key of EDITABLE_FIELDS
 * @param {string} currentValue  the value as read from the PDF now
 * @param {string} rawValue      the user's input
 * @returns {Promise<{ bytes: Uint8Array, value: string, replaced: number }>}
 */
export async function setFieldValue(bytes, field, currentValue, rawValue) {
  const def = EDITABLE_FIELDS[field];
  const value = cleanFieldValue(field, rawValue);
  check(currentValue, `This PDF has no ${def.name} to change.`);
  const same = def.same || ((printed, current) => collapse(printed).toUpperCase() === collapse(current).toUpperCase());
  check(!same(value, currentValue), `${def.name} is already ${value}.`);

  let replaced = 0;
  const out = await rewritePageContent(bytes, (content) => {
    const ops = textOps(content);
    const edits = [];
    ops.forEach((op, i) => {
      const next = ops[i + 1];
      if (!next || !def.label.test(op.text.trim()) || !same(next.text, currentValue)) return;
      edits.push({ start: next.start, end: next.end, text: showText(value) });
      replaced++;
    });
    return edits.length ? applyEdits(content, edits) : content;
  });

  check(replaced > 0, `Could not find the ${def.name} value in this PDF, so nothing was changed.`);
  return { bytes: out, value, replaced };
}
