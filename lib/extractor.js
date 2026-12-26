// Extracts applicant data from visa-application style PDFs.
//
// The forms lay out "Label  Value" pairs on the same text line, so we group
// text items by their Y position, sort each line by X, and read the item that
// follows a known label. A regex pass over the full text acts as a fallback
// for PDFs that don't follow the form layout.

import fs from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
// pdfjs runs its parser in-process in Node ("fake worker") and would load it with a
// dynamic import of a file path, which a one-file build does not have. Handing it
// the module up front works everywhere.
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';

globalThis.pdfjsWorker = pdfjsWorker;

// label (normalized) -> field key
const LABELS = [
  [/^application id\s*:?\s*/i, 'applicationId', { inline: true }],
  [/^web registration date\s*:?\s*/i, 'registrationDate', { inline: true }],
  [/^surname/i, 'surname'],
  [/^given name/i, 'givenName'],
  [/^previous\/other name/i, 'previousName'],
  [/^gender$/i, 'gender'],
  [/^marital status$/i, 'maritalStatus'],
  [/^date of birth$/i, 'dob'],
  [/^religion$/i, 'religion'],
  [/^place of birth/i, 'placeOfBirth'],
  [/^country of birth$/i, 'countryOfBirth'],
  [/^citizenship\s*\/\s*national id/i, 'nid'],
  [/^passport no\.?$/i, 'passportNo'],
  [/^date of issue \(/i, 'passportIssueDate'],
  [/^date of expiry/i, 'passportExpiryDate'],
  [/^place of issue$/i, 'passportIssuePlace'],
  [/^phone no$/i, 'phone'],
  [/^mobile\s*\/\s*cell no$/i, 'mobile'],
  [/^email address$/i, 'email'],
  [/^father'?s$/i, 'fatherName'],
  [/^mother'?s$/i, 'motherName'],
  [/^type of visa required$/i, 'visaType'],
  [/^expected date of journey$/i, 'journeyDate'],
];

const ALL_LABEL_RES = [
  ...LABELS.map(([re]) => re),
  /^nationality/i, /^educational qualification/i, /^visible identification/i,
  /^current nationality/i, /^any other/i, /^address$/i, /^present$/i, /^permanent$/i,
  /^relation$/i, /^name$/i, /^prev\. nationality/i, /^place\/country of birth/i,
  /^no of entries/i, /^period of visa/i, /^port of/i, /^country of issue/i,
  /^passport\/ic no/i, /^naturalization$/i, /^signature$/i,
];

// The visa details ("Expected Date of Journey") may be on a page after the applicant's own.
const LAST_FORM_PAGE = 3;
const hasApplicant = (data) => Boolean(data.passportNo && (data.surname || data.givenName));

const isLabel = (s) => ALL_LABEL_RES.some((re) => re.test(s.trim()));
const EMPTY_VALUES = new Set(['', 'NA', 'N/A', 'NIL', 'NOT APPLICABLE', '-', ',', '.']);

function groupLines(items) {
  const lines = [];
  for (const it of items) {
    const str = it.str.trim();
    if (!str) continue;
    const x = it.transform[4];
    const y = it.transform[5];
    let line = lines.find((l) => Math.abs(l.y - y) < 2.5);
    if (!line) lines.push((line = { y, items: [] }));
    line.items.push({ x, y, str });
  }
  lines.sort((a, b) => b.y - a.y);
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines;
}

// A value too wide for its cell is wrapped by the form generator into lines
// 8pt apart, centred on the label: line 1 sits up to 8pt ABOVE the label's
// baseline. So a value is every line of text in the label's value column
// within this band around the label, stacked at that spacing.
const WRAP_ABOVE = 12;
const WRAP_BELOW = 10;
const WRAP_STEP = { min: 6.5, max: 9.5 };
const SAME_COLUMN = 1.5;
// Fields whose wrapped pieces are glued back together without a space.
const NO_SPACE_JOIN = new Set(['email', 'phone', 'mobile', 'passportNo', 'nid', 'applicationId']);

/** The (possibly wrapped) value printed for `label`, or null. */
function valueFor(label, line, allItems, key) {
  const rightLabel = line.items.find((it) => it.x > label.x + SAME_COLUMN && isLabel(it.str));
  const maxX = rightLabel ? rightLabel.x - SAME_COLUMN : Infinity;
  const near = allItems.filter((it) => it !== label && it.x > label.x + SAME_COLUMN && it.x < maxX
    && it.y <= label.y + WRAP_ABOVE && it.y >= label.y - WRAP_BELOW && !isLabel(it.str));
  if (!near.length) return null;
  const colX = Math.min(...near.map((it) => it.x));
  const column = near.filter((it) => Math.abs(it.x - colX) < SAME_COLUMN).sort((a, b) => b.y - a.y);
  // Keep the run of lines stacked at the wrap spacing that reaches the label's line (or starts just above it).
  const runs = [];
  for (const it of column) {
    const run = runs.at(-1);
    const gap = run ? run.at(-1).y - it.y : null;
    if (run && gap >= WRAP_STEP.min && gap <= WRAP_STEP.max) run.push(it);
    else runs.push([it]);
  }
  const touches = (run) => run.some((it) => Math.abs(it.y - label.y) < 2.5) || run[0].y > label.y;
  const run = runs.find(touches);
  if (!run) return null;
  return run.map((it) => it.str.trim()).join(NO_SPACE_JOIN.has(key) ? '' : ' ');
}

function parseLines(lines, data) {
  const allItems = lines.flatMap((l) => l.items);
  for (const line of lines) {
    const { items } = line;
    for (let i = 0; i < items.length; i++) {
      const text = items[i].str;
      for (const [re, key, opts] of LABELS) {
        if (!re.test(text) || data[key]) continue;
        if (opts?.inline) {
          const v = text.replace(re, '').trim();
          if (v) data[key] = v;
          break;
        }
        const v = valueFor(items[i], line, allItems, key);
        if (v) data[key] = v;
        break;
      }
    }
  }
}

function regexFallback(text, data) {
  const flat = text.replace(/\s+/g, ' ');
  if (!data.passportNo) {
    const m = flat.match(/passport\s*(?:no|number)\.?\s*:?\s*([A-Z]{1,2}\d{7,8})/i)
      || flat.match(/\b([A-Z]{1,2}\d{7})\b/);
    if (m) data.passportNo = m[1];
  }
  if (!data.nid) {
    const m = flat.match(/(?:national id|nid|birth reg(?:istration)?)[^0-9]{0,30}(\d{10}|\d{13}|\d{17})\b/i);
    if (m) data.nid = m[1];
  }
  if (!data.applicationId) {
    const m = flat.match(/\b(BGD[A-Z]{2}\d{6,}[A-Z0-9]*)\b/);
    if (m) data.applicationId = m[1];
  }
}

function clean(data) {
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    const val = String(v).replace(/\s+/g, ' ').trim();
    if (!EMPTY_VALUES.has(val.toUpperCase())) out[k] = val;
  }
  if (out.passportNo) out.passportNo = out.passportNo.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (out.nid) out.nid = out.nid.replace(/\D/g, '');
  if (out.givenName || out.surname) {
    out.fullName = [out.givenName, out.surname].filter(Boolean).join(' ');
  }
  return out;
}

export async function extractPdf(filePath) {
  const buf = await fs.readFile(filePath);
  const doc = await getDocument({
    data: new Uint8Array(buf),
    verbosity: 0,
    isEvalSupported: false,
    useSystemFonts: false,
  }).promise;

  const data = {};
  let fullText = '';
  try {
    // Personal particulars live on page 1; only read further pages if needed. Once the
    // applicant is known, later pages only give the journey date: they also hold other
    // people's details (hotel, references) that must not fill the applicant's blanks.
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const lines = groupLines(content.items);
      page.cleanup();
      if (hasApplicant(data)) {
        const visa = {};
        parseLines(lines, visa);
        if (visa.journeyDate) data.journeyDate = visa.journeyDate;
      } else {
        parseLines(lines, data);
        fullText += lines.map((l) => l.items.map((i) => i.str).join(' ')).join('\n') + '\n';
      }
      if (hasApplicant(data) && (data.journeyDate || p >= LAST_FORM_PAGE)) break;
    }
  } finally {
    await doc.destroy();
  }

  regexFallback(fullText, data);
  const result = clean(data);
  result.hasText = fullText.trim().length > 0;
  return result;
}
