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
// ID is not editable for the same reason. The journey date is the one field that
// may be printed on a later page.

import { formatFormDate } from './regdate.js';
import { PDFDocument, StandardFonts } from 'pdf-lib';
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
 * `same` compares a printed value with the current one; `anyPage` fields are
 * filled where their label is, others only on page 1.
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
  journeyDate: {
    name: 'Date of Journey',
    label: /^expected date of journey$/i,
    anyPage: true,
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
// A value too wide for its cell is wrapped by the form generator into lines one
// font-size apart (8pt), centred on the label: with 2 lines, line 1 sits 8pt
// above the label and line 2 on it. These mirror the extractor's rules.
const WRAP_ABOVE = 12;
const WRAP_STEP = { min: 6.5, max: 9.5 };
const SAME_COLUMN = 1.5;
const MAX_LINES = 3;
// Right edge of the form's table: wrapped values break before reaching it.
const TABLE_RIGHT = 556.25;
const WRAP_PADDING = 1;
// Wrapping needs a row the generator made taller: from the label's baseline to
// the nearest text above there must be room for the extra lines plus a normal
// row (13.2pt). Otherwise the value stays on one line in a slightly smaller font.
const NORMAL_ROW = 12;
const MIN_FONT_SIZE = 6;
// Printed placeholders that mean "no value" (kept in step with the extractor).
const EMPTY_PRINTED = new Set(['', 'NA', 'N/A', 'NIL', 'NOT APPLICABLE', '-', ',', '.']);
// The rows printed around the journey date: not editable, but their values show which column a blank one belongs in.
const VISA_ROW_LABELS = [/^type of visa required$/i, /^no\.? of entries/i, /^period of visa/i, /^port of/i];
const ALL_LABELS = [...Object.values(EDITABLE_FIELDS).map((d) => d.label), ...VISA_ROW_LABELS];
const isFieldLabel = (op) => ALL_LABELS.some((re) => re.test(op.text.trim()));

/**
 * The value printed for the label at ops[i]: the text right after it (on the
 * label's line, or up to 12pt above when wrapped) plus any wrapped lines
 * that follow in the same column at the wrap spacing. Empty when none.
 */
function valueLines(content, ops, i) {
  const label = textBlockInfo(content, ops[i]);
  const first = ops[i + 1];
  const at = first && textBlockInfo(content, first);
  if (!first || isFieldLabel(first)) return [];
  if (label && at) {
    const dy = at.y - label.y;
    if (at.x <= label.x || dy < -SAME_LINE || dy > WRAP_ABOVE) return [];
  }
  const lines = [first];
  for (let j = i + 2; j < ops.length && lines.length < MAX_LINES + 2; j++) {
    const prev = textBlockInfo(content, lines.at(-1));
    const pos = textBlockInfo(content, ops[j]);
    if (!prev || !pos || Math.abs(pos.x - prev.x) > SAME_COLUMN) break;
    const gap = prev.y - pos.y;
    if (gap < WRAP_STEP.min || gap > WRAP_STEP.max) break;
    lines.push(ops[j]);
  }
  return lines;
}

const joinedText = (lines) => lines.map((op) => op.text.trim()).join('');
const squash = (s) => String(s ?? '').replace(/\s+/g, '').toUpperCase();

let helveticaPromise = null;
/** Width of `text` in the form's Helvetica at `size` points. */
async function textMeasurer() {
  helveticaPromise ||= PDFDocument.create().then((d) => d.embedFont(StandardFonts.Helvetica));
  const font = await helveticaPromise;
  return (text, size) => font.widthOfTextAtSize(text, size);
}

/** Splits `value` into lines no wider than `maxWidth` (by words, then by characters for long words like emails). */
function wrapText(value, maxWidth, size, measure) {
  if (measure(value, size) <= maxWidth) return [value];
  const lines = [];
  let line = '';
  const push = (word) => {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate, size) <= maxWidth) { line = candidate; return; }
    if (line) lines.push(line);
    line = '';
    for (const ch of word) { // a single word wider than the cell: break it by characters
      if (line && measure(line + ch, size) > maxWidth) { lines.push(line); line = ''; }
      line += ch;
    }
  };
  value.split(' ').forEach(push);
  if (line) lines.push(line);
  return lines;
}

/** Room for a value starting at `x` on the label's row: up to the next text to its right, or the table edge. */
function availableWidth(content, ops, labelIdx, x) {
  const label = textBlockInfo(content, ops[labelIdx]);
  let right = TABLE_RIGHT;
  for (const op of ops) {
    const pos = textBlockInfo(content, op);
    if (pos && label && Math.abs(pos.y - label.y) <= SAME_LINE && pos.x > x + SAME_COLUMN && pos.x < right) right = pos.x;
  }
  return right - x - WRAP_PADDING;
}

/** Whether `extraLines` more lines fit above the label without touching the text above (ignoring `own` ops). */
function hasRoomAbove(content, ops, labelIdx, size, extraLines, own) {
  const label = textBlockInfo(content, ops[labelIdx]);
  if (!label) return false;
  const top = label.y + size * extraLines;
  let nearest = Infinity;
  for (const op of ops) {
    if (own.has(op)) continue;
    const pos = textBlockInfo(content, op);
    if (pos && pos.x >= label.x - SAME_COLUMN && pos.y > label.y + SAME_LINE) nearest = Math.min(nearest, pos.y);
  }
  return nearest - top >= NORMAL_ROW;
}

/**
 * How to print `value` starting at x: as is when it fits; wrapped like the
 * generator when the row has room for it; otherwise on one line in the
 * largest font size (down to 6pt) that fits the cell.
 * @returns {{ lines: string[], size: number }}
 */
function layoutValue(content, ops, labelIdx, x, size, value, measure, own = new Set()) {
  const width = availableWidth(content, ops, labelIdx, x);
  const lines = wrapText(value, width, size, measure);
  if (lines.length === 1) return { lines, size };
  if (lines.length <= MAX_LINES && hasRoomAbove(content, ops, labelIdx, size, lines.length - 1, own)) return { lines, size };
  const fitted = Math.floor((size * width / measure(value, size)) * 10) / 10;
  check(fitted >= MIN_FONT_SIZE, 'That value is too long to fit in this field.');
  return { lines: [value], size: fitted };
}

/** A BT…ET block drawing `lines` at x, centred on the label the way the form generator does. */
function wrappedBlock(lines, x, labelY, font, size, step = Number(size)) {
  const top = labelY + step * (lines.length - 1);
  const shows = lines.map((l, k) => `1 0 0 1 ${+x.toFixed(2)} ${+(top - step * k).toFixed(2)} Tm ${showText(l)}`).join(' ');
  return ` BT 0 0 0 rg /${font} ${size} Tf ${shows} ET`;
}

/**
 * Edits that put `value` where `oldLines` (the current value's text) are.
 * A one-line value replacing a one-line value on the label's line is changed
 * in place; otherwise the old lines are blanked and the value is redrawn,
 * wrapped and centred like the generator does.
 */
function replaceValueEdits(content, ops, labelIdx, oldLines, value, measure) {
  const label = textBlockInfo(content, ops[labelIdx]);
  const first = textBlockInfo(content, oldLines[0]);
  if (!first || !label) { // position unknown: plain in-place swap is the only safe edit
    check(oldLines.length === 1, 'Could not work out where to write this value, so nothing was changed.');
    return [{ start: oldLines[0].start, end: oldLines[0].end, text: showText(value) }];
  }
  const origSize = Number(first.size);
  const { lines, size } = layoutValue(content, ops, labelIdx, first.x, origSize, value, measure, new Set(oldLines));
  const onLabelLine = Math.abs(first.y - label.y) <= SAME_LINE;
  if (lines.length === 1 && size === origSize && oldLines.length === 1 && onLabelLine) {
    return [{ start: oldLines[0].start, end: oldLines[0].end, text: showText(value) }];
  }
  return [
    ...oldLines.map((op) => ({ start: op.start, end: op.end, text: showText('') })),
    { start: label.insertAt, end: label.insertAt, text: wrappedBlock(lines, first.x, label.y, first.font, size, origSize) },
  ];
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
    const value = valueLines(content, ops, j)[0];
    const valuePos = value && textBlockInfo(content, value);
    if (!pos || !valuePos || Math.abs(pos.x - label.x) > SAME_LINE) return;
    const dy = Math.abs(pos.y - label.y);
    if (!best || dy < best.dy) best = { dy, dx: valuePos.x - pos.x, font: valuePos.font, size: valuePos.size };
  });
  if (!best) return null;
  return { x: +(label.x + best.dx).toFixed(2), y: label.y, font: best.font, size: best.size, insertAt: label.insertAt };
}

/** Edits that fill a blank field on this page, or null when its label is not here (replacing an "NA"-style placeholder or adding the text). */
function fillMissing(content, def, value, measure) {
  const ops = textOps(content);
  const labelIdx = ops.findIndex((op) => def.label.test(op.text.trim()));
  if (labelIdx < 0) return null;
  const existing = valueLines(content, ops, labelIdx);
  if (existing.length) {
    check(EMPTY_PRINTED.has(upper(joinedText(existing))), `${def.name} already has a value in this PDF; reload and try again.`);
    return replaceValueEdits(content, ops, labelIdx, existing, value, measure);
  }
  const place = placeForMissingValue(content, ops, labelIdx);
  check(place, `Could not work out where to write ${def.name} in this PDF, so nothing was changed.`);
  const { lines, size } = layoutValue(content, ops, labelIdx, place.x, Number(place.size), value, measure);
  return [{ start: place.insertAt, end: place.insertAt, text: wrappedBlock(lines, place.x, place.y, place.font, size, Number(place.size)) }];
}

/**
 * Sets `field`'s value in the PDF: replaces the current value, or fills the
 * field when it is blank (on page 1, or for `anyPage` fields where the label is).
 * @param {Uint8Array} bytes
 * @param {string} field         a key of EDITABLE_FIELDS
 * @param {string} currentValue  the value as read from the PDF now ('' when blank)
 * @param {string} rawValue      the new value (user input or the old file's value)
 * @returns {Promise<{ bytes: Uint8Array, value: string, replaced: number }>}
 */
export async function setFieldValue(bytes, field, currentValue, rawValue) {
  const def = EDITABLE_FIELDS[field];
  const value = cleanFieldValue(field, rawValue);
  // Wrapped values are read back without the line breaks, so compare ignoring spaces.
  const same = def.same || ((printed, current) => squash(printed) === squash(current));
  if (currentValue) check(!same(value, currentValue), `${def.name} is already ${value}.`);
  const measure = await textMeasurer();

  let replaced = 0;
  const out = await rewritePageContent(bytes, (content, pageIndex) => {
    if (!currentValue) {
      if (replaced || (pageIndex !== 0 && !def.anyPage)) return content; // applicant particulars live on page 1
      const edits = fillMissing(content, def, value, measure);
      if (!edits) return content;
      replaced++;
      return applyEdits(content, edits);
    }
    const ops = textOps(content);
    const edits = [];
    ops.forEach((op, i) => {
      if (!def.label.test(op.text.trim())) return;
      const lines = valueLines(content, ops, i);
      if (!lines.length || !same(joinedText(lines), currentValue)) return;
      edits.push(...replaceValueEdits(content, ops, i, lines, value, measure));
      replaced++;
    });
    return edits.length ? applyEdits(content, edits) : content;
  });

  check(replaced > 0, `Could not find the ${def.name} field in this PDF, so nothing was changed.`);
  return { bytes: out, value, replaced };
}
