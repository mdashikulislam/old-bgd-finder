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

function contentRefs(page) {
  const contents = page.node.get(PDFName.of('Contents'));
  if (!contents) return [];
  return contents instanceof PDFArray ? contents.asArray() : [contents];
}

/**
 * Runs `rewrite(content, pageIndex)` over every page content stream (decoded
 * as latin1) and saves the PDF. Metadata such as ModDate is left untouched.
 * @param {Uint8Array} bytes
 * @param {(content: string, pageIndex: number) => string} rewrite
 * @returns {Promise<Uint8Array>}
 */
export async function rewritePageContent(bytes, rewrite) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  doc.getPages().forEach((page, pageIndex) => {
    for (const ref of contentRefs(page)) {
      const content = Buffer.from(decodePDFRawStream(doc.context.lookup(ref)).decode()).toString('latin1');
      const next = rewrite(content, pageIndex);
      if (next !== content) doc.context.assign(ref, doc.context.flateStream(Buffer.from(next, 'latin1')));
    }
  });
  return doc.save({ useObjectStreams: false });
}
