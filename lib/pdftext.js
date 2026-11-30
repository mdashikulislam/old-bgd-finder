// Low-level helpers for rewriting the text printed in a PDF's page content.
//
// Text is drawn by Tj / TJ operators. Files touched by a PDF editor often split
// one value into kerned pieces such as [(25-NOV-)-0.001(2026)]TJ, so operators
// are matched on their joined text and rewritten as a single (…)Tj.

import { PDFArray, PDFDocument, PDFName, decodePDFRawStream } from 'pdf-lib';

// A literal string: ( … ) with backslash escapes.
const STR = String.raw`\((?:\\[\s\S]|[^\\)])*\)`;
const TEXT_OP_RE = new RegExp(String.raw`\[((?:${STR}|[^\]()])*)\]\s*TJ|(${STR})\s*Tj`, 'g');
const STR_RE = new RegExp(STR, 'g');

function unescapePdfString(lit) {
  return lit.slice(1, -1).replace(/\\(\r\n|[\r\n]|[0-7]{1,3}|[\s\S])/g, (_, c) => {
    if (/^[\r\n]/.test(c)) return '';
    if (/^[0-7]/.test(c)) return String.fromCharCode(parseInt(c, 8) & 0xff);
    return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[c] ?? c;
  });
}

/** A PDF literal string for `s`, e.g. "A(B" -> "(A\(B)". */
export const escapePdfString = (s) => `(${s.replace(/[\\()]/g, (c) => '\\' + c)})`;

/** A Tj operator that draws `s`. */
export const showText = (s) => `${escapePdfString(s)}Tj`;

/**
 * Every Tj / TJ operator in a content stream with its joined text.
 * @returns {{ start: number, end: number, text: string }[]}
 */
export function textOps(content) {
  return [...content.matchAll(TEXT_OP_RE)].map((m) => {
    const literals = m[1] !== undefined ? m[1].match(STR_RE) || [] : [m[2]];
    return { start: m.index, end: m.index + m[0].length, text: literals.map(unescapePdfString).join('') };
  });
}

/** Applies { start, end, text } edits to a string (non-overlapping, any order). */
export function applyEdits(content, edits) {
  return [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce((out, e) => out.slice(0, e.start) + e.text + out.slice(e.end), content);
}

/**
 * Where the text operator `op` is drawn: the position and font set in its
 * BT…ET block, plus `insertAt`, the offset just after that block's ET.
 * Works for both `x y Td` and `a b c d x y Tm` positioning.
 * @returns {{ x: number, y: number, font: string, size: string, insertAt: number } | null}
 */
export function textBlockInfo(content, op) {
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

function contentRefs(page) {
  const contents = page.node.get(PDFName.of('Contents'));
  if (!contents) return [];
  return contents instanceof PDFArray ? contents.asArray() : [contents];
}

/**
 * Runs `rewrite(content, pageIndex)` over each page's content (decoded as
 * latin1) and saves the PDF. A page's content may be split over several
 * streams, sometimes between a label and its value, so they are joined first
 * (the PDF spec treats them as one sequence); a changed page is written back
 * as a single stream. Metadata such as ModDate is left untouched.
 * @param {Uint8Array} bytes
 * @param {(content: string, pageIndex: number) => string} rewrite
 * @returns {Promise<Uint8Array>}
 */
export async function rewritePageContent(bytes, rewrite) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  doc.getPages().forEach((page, pageIndex) => {
    const refs = contentRefs(page);
    if (!refs.length) return;
    const content = refs
      .map((ref) => Buffer.from(decodePDFRawStream(doc.context.lookup(ref)).decode()).toString('latin1'))
      .join('\n');
    const next = rewrite(content, pageIndex);
    if (next === content) return;
    const stream = doc.context.flateStream(Buffer.from(next, 'latin1'));
    if (refs.length === 1) doc.context.assign(refs[0], stream);
    else page.node.set(PDFName.of('Contents'), doc.context.register(stream));
  });
  return doc.save({ useObjectStreams: false });
}
