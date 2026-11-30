// Low-level helpers for rewriting the text printed in a PDF's page content.
//
// Text is drawn by Tj / TJ operators. Files touched by a PDF editor often split
// one value into kerned pieces such as [(25-NOV-)-0.001(2026)]TJ, so operators
// are matched on their joined text and rewritten as a single (…)Tj.

import { PDFArray, PDFDocument, PDFName, decodePDFRawStream } from 'pdf-lib';

// A literal string: ( … ) with backslash escapes.
const STR = String.raw`\((?:\\[\s\S]|[^\\)])*\)`;
const STR_RE = new RegExp(STR, 'g');
const NUM = String.raw`(-?(?:\d+\.?\d*|\.\d+))`;
const WS = String.raw`\s+`;
const OP_END = String.raw`(?![A-Za-z*'"])`;
// One pass over the operators that matter for where text lands, in stream order.
// Strings are matched as part of the show operators, so "Td" inside a string is never seen as an operator.
const TOKEN_RE = new RegExp([
  String.raw`\[((?:${STR}|[^\]()])*)\]\s*TJ${OP_END}`, // 1: TJ array
  String.raw`(${STR})\s*Tj${OP_END}`, // 2: Tj string
  String.raw`(${STR})\s*'`, // 3: ' (next line, then show)
  String.raw`(?<![A-Za-z])BT${OP_END}`,
  String.raw`(?<![A-Za-z])ET${OP_END}`,
  String.raw`${NUM}${WS}${NUM}${WS}${NUM}${WS}${NUM}${WS}${NUM}${WS}${NUM}${WS}Tm${OP_END}`, // 4-9
  String.raw`${NUM}${WS}${NUM}${WS}(T[dD])${OP_END}`, // 10-12
  String.raw`(?<![A-Za-z])T\*`,
  String.raw`${NUM}${WS}TL${OP_END}`, // 13
  String.raw`/([^\s/\[\]()<>]+)${WS}${NUM}${WS}Tf${OP_END}`, // 14-15
].join('|'), 'g');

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
 * Every text-showing operator (Tj, TJ, ') in a content stream, with its joined
 * text and where it is drawn. Position is tracked the way a PDF reader does:
 * BT resets it, Tm sets it, Td / TD move relative to the current line start,
 * T* and ' move down by the leading. This covers absolute layouts (one
 * BT…Tm…ET per value), Foxit's (one BT…Td…ET per value) and long relative
 * chains (one BT with many "dx dy Td" moves). `insertAt` is the offset just
 * after the op's ET, where a new BT…ET block can be added.
 * @returns {{ start: number, end: number, text: string, x: number, y: number,
 *             font: string|null, size: string|null, insertAt: number }[]}
 */
export function textOps(content) {
  const ops = [];
  let x = 0, y = 0, leading = 0, font = null, size = null;
  let open = []; // ops of the current BT block, waiting for its ET
  const show = (m, literals) => {
    const op = { start: m.index, end: m.index + m[0].length, text: literals.map(unescapePdfString).join(''), x, y, font, size, insertAt: -1 };
    ops.push(op);
    open.push(op);
  };
  for (const m of content.matchAll(TOKEN_RE)) {
    const tok = m[0];
    if (m[1] !== undefined) show(m, m[1].match(STR_RE) || []);
    else if (m[2] !== undefined) show(m, [m[2]]);
    else if (m[3] !== undefined) { y -= leading; show(m, [m[3]]); }
    else if (tok === 'BT') { x = 0; y = 0; open = []; }
    else if (tok === 'ET') { for (const op of open) op.insertAt = m.index + 2; open = []; }
    else if (m[4] !== undefined) { x = Number(m[8]); y = Number(m[9]); }
    else if (m[12] !== undefined) {
      x += Number(m[10]); y += Number(m[11]);
      if (m[12] === 'TD') leading = -Number(m[11]);
    } else if (tok === 'T*') y -= leading;
    else if (m[13] !== undefined) leading = Number(m[13]);
    else if (m[14] !== undefined) { font = m[14]; size = m[15]; }
  }
  return ops;
}

/** Applies { start, end, text } edits to a string (non-overlapping, any order). */
export function applyEdits(content, edits) {
  return [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce((out, e) => out.slice(0, e.start) + e.text + out.slice(e.end), content);
}

/**
 * Where the text operator `op` (from textOps) is drawn, its font, and
 * `insertAt`, the offset just after its block's ET. Null when unknown.
 * @returns {{ x: number, y: number, font: string, size: string, insertAt: number } | null}
 */
export function textBlockInfo(_content, op) {
  if (!op || !op.font || op.insertAt < 0) return null;
  return { x: op.x, y: op.y, font: op.font, size: op.size, insertAt: op.insertAt };
}

function contentRefs(page) {
  const contents = page.node.get(PDFName.of('Contents'));
  if (!contents) return [];
  return contents instanceof PDFArray ? contents.asArray() : [contents];
}

const HEADER_RE = /^%PDF-(\d\.\d)/;

/**
 * pdf-lib always writes "%PDF-1.7". Put the original version back so the file
 * declares exactly what it did before. Both are 8 bytes, so no offsets move;
 * everything pdf-lib writes here (plain xref table, Flate streams) is PDF 1.4.
 */
function restoreHeaderVersion(original, out) {
  const head = (b) => Buffer.from(b.subarray(0, 8)).toString('latin1');
  const want = head(original).match(HEADER_RE)?.[1];
  const got = head(out).match(HEADER_RE)?.[1];
  if (!want || !got || want === got) return out;
  const fixed = new Uint8Array(out);
  fixed.set(Buffer.from(`%PDF-${want}`, 'latin1'), 0);
  return fixed;
}

/**
 * Runs `rewrite(content, pageIndex)` over each page's content (decoded as
 * latin1) and saves the PDF. A page's content may be split over several
 * streams, sometimes between a label and its value, so they are joined first
 * (the PDF spec treats them as one sequence); a changed page is written back
 * as a single stream and its old streams are dropped. Everything else (fonts,
 * images, metadata such as ModDate, the header version) is kept as it was.
 * @param {Uint8Array} bytes
 * @param {(content: string, pageIndex: number) => string} rewrite
 * @returns {Promise<Uint8Array>}
 */
export async function rewritePageContent(bytes, rewrite) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPages();
  const replaced = [];
  pages.forEach((page, pageIndex) => {
    const refs = contentRefs(page);
    if (!refs.length) return;
    const content = refs
      .map((ref) => Buffer.from(decodePDFRawStream(doc.context.lookup(ref)).decode()).toString('latin1'))
      .join('\n');
    const next = rewrite(content, pageIndex);
    if (next === content) return;
    const stream = doc.context.flateStream(Buffer.from(next, 'latin1'));
    if (refs.length === 1) {
      doc.context.assign(refs[0], stream);
      return;
    }
    page.node.set(PDFName.of('Contents'), doc.context.register(stream));
    replaced.push(...refs);
  });
  // Drop merged-away streams unless another page still uses them.
  const stillUsed = new Set(pages.flatMap((p) => contentRefs(p)).map(String));
  for (const ref of replaced) if (!stillUsed.has(String(ref))) doc.context.delete(ref);
  return restoreHeaderVersion(bytes, await doc.save({ useObjectStreams: false }));
}
