// Rewrites the web registration date printed in a visa-application PDF.
//
// The date appears in two places:
//   1. the vertical margin line "Web Registration Date : 25-OCT-2026  Application Id : …" (page 1)
//   2. the "Date :" line above the applicant's signature (last page)
// Original iText forms leave (2) blank (just dots); files touched by a PDF
// editor have it filled in. Both layouts are handled (see pdftext.js).

import { applyEdits, escapePdfString, rewritePageContent, showText, textOps } from './pdftext.js';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEB_REG_RE = /(Web\s+Registration\s+Date\s*:\s*)(\d{1,2}-[A-Za-z]{3}-\d{4})/i;
const LONE_DATE_RE = /^\s*\d{1,2}-[A-Za-z]{3}-\d{4}\s*$/;
// How many text operators after "Date :" may hold the signature date.
const SIGNATURE_DATE_WINDOW = 6;
// Where the signature date sits relative to the "Date :" label in edited files.
const SIGNATURE_DATE_DX = 31.55;
const SIGNATURE_DATE_DY = 12.5;
const SIGNATURE_DATE_TOLERANCE = { x: 20, y: 6 };

/** "2026-11-30" -> "30-NOV-2026"; throws on anything that is not a real calendar date. */
export function formatFormDate(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error('Date must be in YYYY-MM-DD format.');
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new Error('That date does not exist.');
  }
  return `${String(d).padStart(2, '0')}-${MONTHS[mo - 1]}-${y}`;
}

/** Position, font and end of the BT…ET block that holds the operator at `op`. */
function textBlockInfo(content, op) {
  const bt = content.lastIndexOf('BT', op.start);
  const block = content.slice(bt, op.start);
  const num = String.raw`(-?[\d.]+)`;
  const tm = [...block.matchAll(new RegExp(String.raw`${num}\s+${num}\s+${num}\s+${num}\s+${num}\s+${num}\s+Tm`, 'g'))].pop();
  const td = [...block.matchAll(new RegExp(String.raw`${num}\s+${num}\s+Td`, 'g'))].pop();
  const tf = [...block.matchAll(new RegExp(String.raw`/(\S+)\s+${num}\s+Tf`, 'g'))].pop();
  const pos = td ? [td[1], td[2]] : tm ? [tm[5], tm[6]] : null;
  const et = content.indexOf('ET', op.end);
  if (!pos || !tf || et < 0) return null;
  return { x: Number(pos[0]), y: Number(pos[1]), font: tf[1], size: tf[2], insertAt: et + 2 };
}

/**
 * The existing signature date for the "Date :" label at ops[labelIdx], if any.
 * Matched by position (just above the label's dotted line) wherever it sits in
 * the stream; when the label's position is unknown, the next few operators are tried.
 */
function findSignatureDate(content, ops, labelIdx, labelInfo) {
  const lone = ops.filter((o) => LONE_DATE_RE.test(o.text));
  if (labelInfo) {
    const wantX = labelInfo.x + SIGNATURE_DATE_DX;
    const wantY = labelInfo.y + SIGNATURE_DATE_DY;
    return lone.find((o) => {
      const at = textBlockInfo(content, o);
      return at && Math.abs(at.x - wantX) <= SIGNATURE_DATE_TOLERANCE.x && Math.abs(at.y - wantY) <= SIGNATURE_DATE_TOLERANCE.y;
    });
  }
  return ops.slice(labelIdx + 1, labelIdx + 1 + SIGNATURE_DATE_WINDOW).find((o) => LONE_DATE_RE.test(o.text));
}

/**
 * Rewrites one decoded content stream. `state` carries over between the
 * streams of a document so counts add up. Returns the new content string.
 */
function rewriteContent(content, formDate, state) {
  const ops = textOps(content);
  const edits = []; // { start, end, text }

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (WEB_REG_RE.test(op.text)) {
      edits.push({ start: op.start, end: op.end, text: showText(op.text.replace(WEB_REG_RE, `$1${formDate}`)) });
      state.webRegistration++;
      continue;
    }
    if (op.text.trim() !== 'Date :') continue;

    const info = textBlockInfo(content, op);
    const dateOp = findSignatureDate(content, ops, i, info);
    if (dateOp) {
      edits.push({ start: dateOp.start, end: dateOp.end, text: showText(formDate) });
      state.signatureDate = 'updated';
      continue;
    }
    if (!info) continue;
    const x = +(info.x + SIGNATURE_DATE_DX).toFixed(2);
    const y = +(info.y + SIGNATURE_DATE_DY).toFixed(2);
    edits.push({
      start: info.insertAt,
      end: info.insertAt,
      text: ` BT 0 0 0 rg ${x} ${y} Td /${info.font} ${info.size} Tf ${escapePdfString(formDate)}Tj ET`,
    });
    state.signatureDate = 'added';
  }

  return applyEdits(content, edits);
}

/**
 * Sets the web registration date in a PDF.
 * @param {Uint8Array} bytes  the original PDF
 * @param {string} isoDate    "YYYY-MM-DD"
 * @returns {Promise<{ bytes: Uint8Array, formDate: string, webRegistration: number, signatureDate: 'updated'|'added'|'missing' }>}
 */
export async function setRegistrationDate(bytes, isoDate) {
  const formDate = formatFormDate(isoDate);
  const state = { webRegistration: 0, signatureDate: 'missing' };
  const out = await rewritePageContent(bytes, (content) => rewriteContent(content, formDate, state));
  if (!state.webRegistration) {
    throw new Error('Could not find the "Web Registration Date" text in this PDF, so nothing was changed.');
  }
  return { bytes: out, formDate, ...state };
}
