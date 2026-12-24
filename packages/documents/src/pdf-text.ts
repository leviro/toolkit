/**
 * Unicode-capable PDF text generation with caller-provided font bytes.
 *
 * Instead of bundling font files on disk, the caller supplies TTF bytes so no
 * font-licensing obligations travel with this package and consumers pick their
 * own typeface:
 *
 * - Standard fonts stay the default: a document with nothing outside WinAnsi
 *   draws with Helvetica — no font bytes needed and no heavier output when
 *   Unicode is unused.
 * - Non-WinAnsi text (Arabic, Hebrew, Cyrillic, CJK, emoji, smart quotes)
 *   requires an embedded Unicode font. Fails loudly (`ENGINE_MISSING`) when
 *   generated without font bytes instead of degrading to `?`.
 * - Text is drawn in logical order per directional run: `fontkit` applies the
 *   font's OpenType shaping and lays RTL runs out right-to-left, while inline
 *   LTR and numeric runs are split and ordered visually (UAX #9 run-level
 *   reordering) so Latin words and numbers are not reversed and embedded RTL
 *   runs inside LTR lines are properly shaped. Hand-rolled Arabic glyph
 *   reshaping is never used (would double-shape).
 *
 * Known limitations (stated rather than hidden):
 * - Directional run reordering covers common mixed Arabic/Hebrew + Latin +
 *   numeric text, but explicit Unicode bidi isolates/embeddings, bracket
 *   mirroring, and right-aligned RTL paragraph layout are not implemented.
 * - `maxOutputBytes` is enforced after `pdf.save()`, which serializes the
 *   PDF document atomically in memory (bounded beforehand by `maxTextChars`,
 *   `maxTextBlocks`, `maxOutputPages`, and `maxFileBytes`).
 * - Verification is structural (embedded font part present, document re-parses,
 *   content-stream operators and ToUnicode CMaps inspected); the package ships
 *   no rasteriser for pixel-ink verification.
 */
import { type BinaryInput, ToolkitError, throwIfAborted, toUint8Array } from '@leviro/toolkit-core';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, type PDFFont, StandardFonts } from 'pdf-lib';
import { type LimitsInput, resolveLimits } from './limits.js';

/** Printable WinAnsi subset plus tab, CR, and LF (excludes DEL/C1 controls 0x7F-0x9F). */
const WINANSI_SAFE = /^[\t\n\r\x20-\x7E\xA0-\xFF]*$/;

/** Quick check for characters requiring bidi run handling (RTL letters, marks, RTL-script digits). */
const HAS_RTL_RE =
  /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u07BF\u07C0-\u07FF\u0870-\u08FF\u200F\uFB50-\uFDFF\uFE70-\uFEFF\u{1E900}-\u{1E95F}]/u;

const MAX_WIDTH_CACHE_ENTRIES = 8_192;

const GRAPHEME_SEGMENTER =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

const COMBINING_OR_EXTEND_RE = /^(?:\p{Mark}|[\uFE00-\uFE0F\u{E0100}-\u{E01EF}])$/u;
const MARK_RE = /^\p{Mark}$/u;
const UNICODE_PUNCT_OR_SYMBOL_RE = /^(?:\p{P}|\p{S})$/u;
const UNICODE_WS_RE = /^\p{White_Space}$/u;
const FORMAT_BN_RE = /^\p{Cf}$/u;

/** True when a string needs a real Unicode font (Arabic, Cyrillic, CJK, …). */
export function needsUnicodeFont(text: string | undefined | null): boolean {
  return !WINANSI_SAFE.test(text ?? '');
}

/** True when any of these strings needs one. A document picks one font family. */
export function documentNeedsUnicodeFont(texts: Iterable<string | undefined | null>): boolean {
  for (const text of texts) if (needsUnicodeFont(text)) return true;
  return false;
}

export interface PdfTextBlock {
  text: string;
  /** Draw with the bold face. Default false. */
  bold?: boolean;
  /** Point size override. Default: the document's fontSize. */
  size?: number;
}

export interface GeneratePdfTextOptions {
  /** Paragraph(s) to draw. A plain string is split on blank lines into paragraphs. */
  blocks: string | ReadonlyArray<string | PdfTextBlock>;
  /** Optional document title, drawn bold above the body. */
  title?: string;
  /**
   * Caller-provided TTF bytes for Unicode text. Required (ENGINE_MISSING)
   * only when the document contains non-WinAnsi characters; ignored for
   * WinAnsi-only documents, which use Helvetica (the standard fonts stay
   * the default). `bold` falls back to `regular` when absent.
   */
  fonts?: { regular?: Uint8Array; bold?: Uint8Array };
  pageSize?: 'a4' | 'letter';
  /** Body point size. Default 12. */
  fontSize?: number;
  /** Page margin in points. Default 48. */
  margin?: number;
  limits?: LimitsInput;
  signal?: AbortSignal;
}

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] } as const;

interface NormalisedBlock {
  text: string;
  bold: boolean;
  size: number;
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

function segmentGraphemes(text: string): string[] {
  if (GRAPHEME_SEGMENTER !== null) {
    const out: string[] = [];
    for (const seg of GRAPHEME_SEGMENTER.segment(text)) out.push(seg.segment);
    return out;
  }
  const codePoints = Array.from(text);
  const out: string[] = [];
  for (let i = 0; i < codePoints.length; i++) {
    const cp = codePoints[i] as string;
    if (cp === '\u200D' && out.length > 0 && i + 1 < codePoints.length) {
      out[out.length - 1] += cp + (codePoints[++i] as string);
    } else if (out.length > 0 && COMBINING_OR_EXTEND_RE.test(cp)) {
      out[out.length - 1] += cp;
    } else {
      out.push(cp);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Lightweight directional run segmentation & UAX #9 L2 reordering
 * ------------------------------------------------------------------ */

type BidiClass = 'L' | 'R' | 'AL' | 'EN' | 'AN' | 'ES' | 'CS' | 'ET' | 'NSM' | 'ON' | 'WS';

function isArabicLetterRange(cp: number): boolean {
  return (
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x0870 && cp <= 0x08ff) ||
    (cp >= 0xfb50 && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff)
  );
}

function isRtlOtherRange(cp: number): boolean {
  return (
    (cp >= 0x0590 && cp <= 0x05ff) ||
    (cp >= 0x0700 && cp <= 0x074f) ||
    (cp >= 0x0780 && cp <= 0x07ff) ||
    (cp >= 0x1e900 && cp <= 0x1e95f)
  );
}

// Exact RTL-script codepoint ranges detected by @pdf-lib/fontkit v1.1.1
// (excludes Common/Inherited characters such as 0x060C, 0x061B, 0x061F, 0x0640,
// 0x064B..0x0655, 0x0670, 0x06DD, 0x061C, 0x200F).
const FONTKIT_RTL_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0591, 0x05c7],
  [0x05d0, 0x05ea],
  [0x05f0, 0x05f4],
  [0x0600, 0x0604],
  [0x0606, 0x060b],
  [0x060d, 0x061a],
  [0x061e, 0x061e],
  [0x0620, 0x063f],
  [0x0641, 0x064a],
  [0x0656, 0x066f],
  [0x0671, 0x06dc],
  [0x06de, 0x070d],
  [0x070f, 0x074a],
  [0x074d, 0x07b1],
  [0x07c0, 0x07fa],
  [0x0800, 0x082d],
  [0x0830, 0x083e],
  [0x0840, 0x085b],
  [0x085e, 0x085e],
  [0x08a0, 0x08b4],
  [0x08e3, 0x08ff],
  [0xfb1d, 0xfb36],
  [0xfb38, 0xfb3c],
  [0xfb3e, 0xfb3e],
  [0xfb40, 0xfb41],
  [0xfb43, 0xfb44],
  [0xfb46, 0xfbc1],
  [0xfbd3, 0xfd3d],
  [0xfd50, 0xfd8f],
  [0xfd92, 0xfdc7],
  [0xfdf0, 0xfdfd],
  [0xfe70, 0xfe74],
  [0xfe76, 0xfefc],
  [0x10800, 0x10805],
  [0x10808, 0x10808],
  [0x1080a, 0x10835],
  [0x10837, 0x10838],
  [0x1083c, 0x1083c],
  [0x1083f, 0x10855],
  [0x10857, 0x1089e],
  [0x108a7, 0x108af],
  [0x10900, 0x1091b],
  [0x1091f, 0x10939],
  [0x1093f, 0x1093f],
  [0x10980, 0x109b7],
  [0x109bc, 0x109cf],
  [0x109d2, 0x10a03],
  [0x10a05, 0x10a06],
  [0x10a0c, 0x10a13],
  [0x10a15, 0x10a17],
  [0x10a19, 0x10a33],
  [0x10a38, 0x10a3a],
  [0x10a3f, 0x10a47],
  [0x10a50, 0x10a58],
  [0x10a60, 0x10a9f],
  [0x10ac0, 0x10ae6],
  [0x10aeb, 0x10af6],
  [0x10b00, 0x10b35],
  [0x10b39, 0x10b55],
  [0x10b58, 0x10b72],
  [0x10b78, 0x10b91],
  [0x10b99, 0x10b9c],
  [0x10ba9, 0x10baf],
  [0x10c00, 0x10c48],
  [0x10e60, 0x10e7e],
  [0x1e800, 0x1e8c4],
  [0x1e8c7, 0x1e8d6],
  [0x1ee00, 0x1ee03],
  [0x1ee05, 0x1ee1f],
  [0x1ee21, 0x1ee22],
  [0x1ee24, 0x1ee24],
  [0x1ee27, 0x1ee27],
  [0x1ee29, 0x1ee32],
  [0x1ee34, 0x1ee37],
  [0x1ee39, 0x1ee39],
  [0x1ee3b, 0x1ee3b],
  [0x1ee42, 0x1ee42],
  [0x1ee47, 0x1ee47],
  [0x1ee49, 0x1ee49],
  [0x1ee4b, 0x1ee4b],
  [0x1ee4d, 0x1ee4f],
  [0x1ee51, 0x1ee52],
  [0x1ee54, 0x1ee54],
  [0x1ee57, 0x1ee57],
  [0x1ee59, 0x1ee59],
  [0x1ee5b, 0x1ee5b],
  [0x1ee5d, 0x1ee5d],
  [0x1ee5f, 0x1ee5f],
  [0x1ee61, 0x1ee62],
  [0x1ee64, 0x1ee64],
  [0x1ee67, 0x1ee6a],
  [0x1ee6c, 0x1ee72],
  [0x1ee74, 0x1ee77],
  [0x1ee79, 0x1ee7c],
  [0x1ee7e, 0x1ee7e],
  [0x1ee80, 0x1ee89],
  [0x1ee8b, 0x1ee9b],
  [0x1eea1, 0x1eea3],
  [0x1eea5, 0x1eea9],
  [0x1eeab, 0x1eebb],
  [0x1eef0, 0x1eef1],
];

function isFontkitRtlCodePoint(cp: number): boolean {
  if (cp < 0x0591) return false;
  let lo = 0;
  let hi = FONTKIT_RTL_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const range = FONTKIT_RTL_RANGES[mid]!;
    if (cp < range[0]) hi = mid - 1;
    else if (cp > range[1]) lo = mid + 1;
    else return true;
  }
  return false;
}

function hasFontkitRtlChar(text: string): boolean {
  for (const ch of text) {
    if (isFontkitRtlCodePoint(ch.codePointAt(0) as number)) return true;
  }
  return false;
}

function classifyCodePoint(cp: number, ch: string): BidiClass {
  if (cp === 0x0020 || cp === 0x0009) return 'WS';
  if (cp === 0x200e) return 'L';
  if (cp === 0x200f) return 'R';
  if (cp === 0x061c) return 'AL';
  if (cp >= 0x0030 && cp <= 0x0039) return 'EN';
  if (cp >= 0x06f0 && cp <= 0x06f9) return 'EN';
  if (
    (cp >= 0x0660 && cp <= 0x0669) ||
    (cp >= 0x0600 && cp <= 0x0605) ||
    cp === 0x066b ||
    cp === 0x066c ||
    cp === 0x06dd
  ) {
    return 'AN';
  }
  if (cp === 0x002b || cp === 0x002d || cp === 0x2212) return 'ES';
  if (
    cp === 0x002c ||
    cp === 0x002e ||
    cp === 0x002f ||
    cp === 0x003a ||
    cp === 0x00a0 ||
    cp === 0x060c ||
    cp === 0x202f ||
    cp === 0x2044
  ) {
    return 'CS';
  }
  if (
    cp === 0x0023 ||
    cp === 0x0024 ||
    cp === 0x0025 ||
    cp === 0x00b0 ||
    (cp >= 0x00a2 && cp <= 0x00a5) ||
    cp === 0x0609 ||
    cp === 0x060a ||
    cp === 0x066a ||
    cp === 0x2030 ||
    cp === 0x2031 ||
    cp === 0x20ac
  ) {
    return 'ET';
  }
  if (MARK_RE.test(ch) || FORMAT_BN_RE.test(ch)) return 'NSM';
  if (cp === 0x061b || cp === 0x061f || cp === 0x066d || cp === 0x06d4) return 'ON';
  if (isArabicLetterRange(cp)) return 'AL';
  if (isRtlOtherRange(cp)) return 'R';
  if (UNICODE_PUNCT_OR_SYMBOL_RE.test(ch)) return 'ON';
  if (UNICODE_WS_RE.test(ch)) return 'WS';
  return 'L';
}

function detectBaseRtl(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    const cls = classifyCodePoint(cp, ch);
    if (cls === 'R' || cls === 'AL') return true;
    if (cls === 'L') return false;
  }
  return false;
}

interface BidiRun {
  text: string;
  level: number;
}

/**
 * Split a logical line into visual left-to-right runs without reshaping Arabic
 * glyphs. Each run keeps logical character order so `fontkit` handles shaping
 * and RTL glyph reversal on homogeneous RTL runs, while LTR/numeric runs stay
 * left-to-right.
 */
function layoutBidiRuns(line: string, baseRtl: boolean): BidiRun[] {
  if (!baseRtl && !HAS_RTL_RE.test(line) && !hasFontkitRtlChar(line)) {
    return line === '' ? [] : [{ text: line, level: 0 }];
  }

  const chars = Array.from(line);
  const n = chars.length;
  if (n === 0) return [];

  const origClasses: BidiClass[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const ch = chars[i] as string;
    const cp = ch.codePointAt(0) as number;
    origClasses[i] = classifyCodePoint(cp, ch);
  }

  const types: BidiClass[] = [...origClasses];
  const baseDir: 'L' | 'R' = baseRtl ? 'R' : 'L';

  // W1: NSM/BN takes previous resolved type (or embedding direction at start).
  for (let i = 0; i < n; i++) {
    if (types[i] === 'NSM') {
      types[i] = i === 0 ? baseDir : (types[i - 1] as BidiClass);
    }
  }

  // W2: EN preceded by AL (with no intervening L/R) becomes AN.
  let prevStrongW2: 'L' | 'R' | 'AL' = baseDir;
  for (let i = 0; i < n; i++) {
    const t = types[i] as BidiClass;
    if (t === 'L' || t === 'R' || t === 'AL') {
      prevStrongW2 = t;
    } else if (t === 'EN' && prevStrongW2 === 'AL') {
      types[i] = 'AN';
    }
  }

  // W3: AL -> R
  for (let i = 0; i < n; i++) {
    if (types[i] === 'AL') types[i] = 'R';
  }

  // W4: single ES between ENs -> EN; single CS between same number types -> that type.
  for (let i = 1; i < n - 1; i++) {
    const t = types[i];
    const prev = types[i - 1];
    const next = types[i + 1];
    if (t === 'ES' && prev === 'EN' && next === 'EN') {
      types[i] = 'EN';
    } else if (
      t === 'CS' &&
      ((prev === 'EN' && next === 'EN') || (prev === 'AN' && next === 'AN'))
    ) {
      types[i] = prev;
    }
  }

  // W5: ET adjacent to EN -> EN.
  for (let i = 0; i < n; i++) {
    if (types[i] !== 'ET') continue;
    let j = i;
    while (j + 1 < n && types[j + 1] === 'ET') j++;
    const adjEn = (i > 0 && types[i - 1] === 'EN') || (j + 1 < n && types[j + 1] === 'EN');
    if (adjEn) {
      for (let k = i; k <= j; k++) types[k] = 'EN';
    }
    i = j;
  }

  // W6: remaining separators/terminators become neutral ON.
  for (let i = 0; i < n; i++) {
    const t = types[i];
    if (t === 'ES' || t === 'ET' || t === 'CS') types[i] = 'ON';
  }

  // W7: EN preceded by L (post-W3/W5) becomes L so terminators like % stay with Latin numbers.
  let prevStrongW7: 'L' | 'R' = baseDir;
  for (let i = 0; i < n; i++) {
    const t = types[i] as BidiClass;
    if (t === 'L' || t === 'R') {
      prevStrongW7 = t;
    } else if (t === 'EN' && prevStrongW7 === 'L') {
      types[i] = 'L';
    }
  }

  // N1 & N2: resolve sequences of neutrals (ON / WS).
  for (let i = 0; i < n; i++) {
    const t = types[i];
    if (t !== 'ON' && t !== 'WS') continue;
    let j = i;
    while (j + 1 < n && (types[j + 1] === 'ON' || types[j + 1] === 'WS')) j++;
    const leftRaw = i === 0 ? baseDir : types[i - 1];
    const rightRaw = j + 1 >= n ? baseDir : types[j + 1];
    const leftDir = leftRaw === 'L' ? 'L' : 'R';
    const rightDir = rightRaw === 'L' ? 'L' : 'R';
    const resolved = leftDir === rightDir ? leftDir : baseDir;
    for (let k = i; k <= j; k++) types[k] = resolved;
    i = j;
  }

  // I1 & I2: resolve levels.
  const baseLevel = baseRtl ? 1 : 0;
  const levels: number[] = new Array(n);
  let maxLevel = baseLevel;
  for (let i = 0; i < n; i++) {
    const t = types[i];
    let lvl = baseLevel;
    if (baseLevel === 0) {
      if (t === 'R') lvl = 1;
      else if (t === 'EN' || t === 'AN') lvl = 2;
    } else {
      if (t === 'L' || t === 'EN' || t === 'AN') lvl = 2;
    }
    levels[i] = lvl;
    if (lvl > maxLevel) maxLevel = lvl;
  }

  // Group into contiguous level runs (preserving logical run boundaries for L2).
  interface RawRun {
    text: string;
    level: number;
  }
  const runs: RawRun[] = [];
  let start = 0;
  while (start < n) {
    const lvl = levels[start] as number;
    let end = start + 1;
    while (end < n && levels[end] === lvl) end++;
    let chunk = chars.slice(start, end).join('');
    // If an odd-level (RTL) run has no characters that fontkit detects as RTL
    // script (e.g. pure neutrals / Arabic Common punctuation ، ؛ ؟), reverse
    // grapheme clusters so visual order matches RTL.
    if (lvl % 2 === 1 && !hasFontkitRtlChar(chunk) && chunk.length > 1) {
      chunk = segmentGraphemes(chunk).reverse().join('');
    }
    runs.push({ text: chunk, level: lvl });
    start = end;
  }

  // L2: reverse contiguous run slices at each level >= lvl from maxLevel down to 1.
  for (let lvl = maxLevel; lvl >= 1; lvl--) {
    let i = 0;
    while (i < runs.length) {
      if ((runs[i] as RawRun).level < lvl) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < runs.length && (runs[j + 1] as RawRun).level >= lvl) j++;
      if (j > i) {
        const slice = runs.slice(i, j + 1).reverse();
        runs.splice(i, slice.length, ...slice);
      }
      i = j + 1;
    }
  }

  // fontkit chooses direction='rtl' for an entire drawText call from the first
  // non-Common/Inherited/Unknown character. On even-level (LTR) runs, isolate
  // every fontkit-RTL code point (with any trailing combining marks) into its
  // own run so fontkit never reverses adjacent numbers or Latin words. Odd-level
  // runs stay unsplit to preserve Arabic shaping and ligatures.
  const out: BidiRun[] = [];
  for (const run of runs) {
    if (run.level % 2 === 1) {
      out.push(run);
      continue;
    }
    const runChars = Array.from(run.text);
    let idx = 0;
    while (idx < runChars.length) {
      const cp = (runChars[idx] as string).codePointAt(0) as number;
      if (isFontkitRtlCodePoint(cp)) {
        let end = idx + 1;
        while (end < runChars.length && MARK_RE.test(runChars[end] as string)) end++;
        out.push({ text: runChars.slice(idx, end).join(''), level: run.level });
        idx = end;
        continue;
      }
      let end = idx + 1;
      while (end < runChars.length) {
        const nextCp = (runChars[end] as string).codePointAt(0) as number;
        if (isFontkitRtlCodePoint(nextCp)) break;
        end++;
      }
      out.push({ text: runChars.slice(idx, end).join(''), level: run.level });
      idx = end;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Input validation & normalization
 * ------------------------------------------------------------------ */

function isBinaryInputLike(value: unknown): boolean {
  return (
    value instanceof Uint8Array ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value) ||
    (typeof Blob !== 'undefined' && value instanceof Blob)
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePlainStringParagraphs(raw: string, maxBlocks: number): NormalisedBlock[] {
  const normalized = normalizeLineEndings(raw);
  const lines = normalized.split('\n');
  const paragraphs: NormalisedBlock[] = [];
  let current: string[] = [];

  const flushParagraph = (): void => {
    if (current.length === 0) return;
    if (paragraphs.length >= maxBlocks) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Document exceeds the block limit of ${maxBlocks}.`,
        { details: { blocks: paragraphs.length + 1, maxTextBlocks: maxBlocks } },
      );
    }
    paragraphs.push({ text: current.join('\n'), bold: false, size: 0 });
    current = [];
  };

  for (const line of lines) {
    if (/^[ \t]*$/.test(line)) {
      flushParagraph();
    } else {
      current.push(line);
    }
  }
  flushParagraph();
  return paragraphs;
}

async function loadFontBytes(
  input: Uint8Array | undefined,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (input === undefined) return input as never;
  // Accept any BinaryInput for convenience, but bytes must be plain TTF.
  return toUint8Array(input, { maxBytes, signal });
}

/**
 * Generate a PDF document of flowing text with automatic wrapping and page
 * breaks. Returns the document bytes; every failure is a typed ToolkitError.
 */
export async function generatePdfText(options: GeneratePdfTextOptions): Promise<Uint8Array> {
  try {
    if (!isPlainObject(options)) {
      throw new ToolkitError('INVALID_INPUT', 'options must be an object.');
    }
    if (
      options.signal !== undefined &&
      (typeof options.signal !== 'object' ||
        options.signal === null ||
        typeof options.signal.aborted !== 'boolean')
    ) {
      throw new ToolkitError('INVALID_INPUT', 'signal must be an AbortSignal.');
    }
    throwIfAborted(options.signal);

    if (options.limits !== undefined && !isPlainObject(options.limits)) {
      throw new ToolkitError('INVALID_INPUT', 'limits must be an object.');
    }
    const limits = resolveLimits(options.limits);

    if (options.title !== undefined && typeof options.title !== 'string') {
      throw new ToolkitError('INVALID_INPUT', 'title must be a string.');
    }

    const pageSizeKey = options.pageSize ?? 'a4';
    if (pageSizeKey !== 'a4' && pageSizeKey !== 'letter') {
      throw new ToolkitError(
        'INVALID_INPUT',
        `pageSize must be "a4" or "letter", got ${String(options.pageSize)}.`,
      );
    }

    const fontSize = options.fontSize ?? 12;
    if (
      typeof fontSize !== 'number' ||
      !Number.isFinite(fontSize) ||
      fontSize <= 0 ||
      fontSize > 72
    ) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `fontSize must be in (0, 72], got ${String(fontSize)}.`,
      );
    }
    const margin = options.margin ?? 48;
    if (typeof margin !== 'number' || !Number.isFinite(margin) || margin < 0 || margin > 200) {
      throw new ToolkitError('INVALID_INPUT', `margin must be in [0, 200], got ${String(margin)}.`);
    }

    if (options.fonts !== undefined) {
      if (!isPlainObject(options.fonts)) {
        throw new ToolkitError('INVALID_INPUT', 'fonts must be an object.');
      }
      if (options.fonts.regular !== undefined && !isBinaryInputLike(options.fonts.regular)) {
        throw new ToolkitError(
          'INVALID_INPUT',
          'fonts.regular must be a Uint8Array, ArrayBuffer, ArrayBufferView, or Blob.',
        );
      }
      if (options.fonts.bold !== undefined && !isBinaryInputLike(options.fonts.bold)) {
        throw new ToolkitError(
          'INVALID_INPUT',
          'fonts.bold must be a Uint8Array, ArrayBuffer, ArrayBufferView, or Blob.',
        );
      }
    }

    if (typeof options.blocks !== 'string' && !Array.isArray(options.blocks)) {
      throw new ToolkitError('INVALID_INPUT', 'blocks must be a string or an array of blocks.');
    }

    // Count raw caller input characters BEFORE normalization or allocation.
    let rawChars = options.title?.length ?? 0;
    if (rawChars > limits.maxTextChars) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Document exceeds the text limit of ${limits.maxTextChars} characters.`,
        { details: { chars: rawChars, maxTextChars: limits.maxTextChars } },
      );
    }

    let blocks: NormalisedBlock[];
    if (typeof options.blocks === 'string') {
      rawChars += options.blocks.length;
      if (rawChars > limits.maxTextChars) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Document exceeds the text limit of ${limits.maxTextChars} characters.`,
          { details: { chars: rawChars, maxTextChars: limits.maxTextChars } },
        );
      }
      blocks = parsePlainStringParagraphs(options.blocks, limits.maxTextBlocks);
      for (const b of blocks) b.size = fontSize;
    } else {
      if (options.blocks.length > limits.maxTextBlocks) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Document exceeds the block limit of ${limits.maxTextBlocks}.`,
          { details: { blocks: options.blocks.length, maxTextBlocks: limits.maxTextBlocks } },
        );
      }
      // Pre-pass: validate all entry shapes and sum raw lengths BEFORE allocating or normalizing.
      const validated: Array<{ text: string; bold: boolean; size: number }> = new Array(
        options.blocks.length,
      );
      for (let i = 0; i < options.blocks.length; i++) {
        const entry = options.blocks[i] as unknown;
        let text: string;
        let bold = false;
        let size = fontSize;
        if (typeof entry === 'string') {
          text = entry;
        } else if (isPlainObject(entry)) {
          if (typeof entry.text !== 'string') {
            throw new ToolkitError('INVALID_INPUT', `Block ${i}: text must be a string.`);
          }
          if (entry.bold !== undefined && typeof entry.bold !== 'boolean') {
            throw new ToolkitError('INVALID_INPUT', `Block ${i}: bold must be a boolean.`);
          }
          if (entry.size !== undefined) {
            if (
              typeof entry.size !== 'number' ||
              !Number.isFinite(entry.size) ||
              entry.size <= 0 ||
              entry.size > 72
            ) {
              throw new ToolkitError(
                'INVALID_INPUT',
                `Block ${i}: size must be in (0, 72], got ${String(entry.size)}.`,
              );
            }
            size = entry.size;
          }
          text = entry.text;
          bold = entry.bold ?? false;
        } else {
          throw new ToolkitError(
            'INVALID_INPUT',
            `Block ${i} must be a string or PdfTextBlock object.`,
          );
        }

        rawChars += text.length;
        if (rawChars > limits.maxTextChars) {
          throw new ToolkitError(
            'LIMIT_EXCEEDED',
            `Document exceeds the text limit of ${limits.maxTextChars} characters.`,
            { details: { chars: rawChars, maxTextChars: limits.maxTextChars } },
          );
        }
        validated[i] = { text, bold, size };
      }

      blocks = validated.map((v) => ({
        text: normalizeLineEndings(v.text),
        bold: v.bold,
        size: v.size,
      }));
    }

    const title = options.title !== undefined ? normalizeLineEndings(options.title) : undefined;
    const allTexts = [...blocks.map((b) => b.text), ...(title !== undefined ? [title] : [])];
    const needsUnicode = documentNeedsUnicodeFont(allTexts);

    throwIfAborted(options.signal);
    const pdf = await PDFDocument.create();
    throwIfAborted(options.signal);

    let regularFont: PDFFont;
    let boldFont: PDFFont;
    if (!needsUnicode) {
      // Standard fonts stay the default; no font bytes are needed for WinAnsi-only content.
      regularFont = await pdf.embedFont(StandardFonts.Helvetica);
      throwIfAborted(options.signal);
      boldFont = await pdf.embedFont(StandardFonts.HelveticaBold);
      throwIfAborted(options.signal);
    } else {
      throwIfAborted(options.signal);
      const regularBytes = await loadFontBytes(
        options.fonts?.regular,
        limits.maxFileBytes,
        options.signal,
      );
      throwIfAborted(options.signal);
      if (regularBytes === undefined) {
        throw new ToolkitError(
          'ENGINE_MISSING',
          'This document contains characters outside WinAnsi (Arabic, Cyrillic, CJK, …). Provide caller font bytes via options.fonts.regular (a TTF with the needed glyphs).',
        );
      }
      const boldBytes =
        options.fonts?.bold !== undefined
          ? await loadFontBytes(options.fonts.bold, limits.maxFileBytes, options.signal)
          : regularBytes;
      throwIfAborted(options.signal);
      try {
        pdf.registerFontkit(fontkit);
        regularFont = await pdf.embedFont(regularBytes, { subset: true });
        throwIfAborted(options.signal);
        boldFont =
          boldBytes === regularBytes
            ? regularFont
            : await pdf.embedFont(boldBytes, { subset: true });
        throwIfAborted(options.signal);
      } catch (error) {
        if (error instanceof ToolkitError) throw error;
        throwIfAborted(options.signal);
        throw new ToolkitError(
          'MALFORMED_INPUT',
          `The provided font bytes could not be embedded (expected a TTF with the needed glyphs): ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    }

    const [pageWidth, pageHeight] = PAGE_SIZES[pageSizeKey];
    const maxWidth = pageWidth - margin * 2;
    const lineHeight = (size: number): number => size * 1.5;

    let page: ReturnType<PDFDocument['addPage']>;
    let y = 0;

    const addPage = (): void => {
      throwIfAborted(options.signal);
      const currentPages = pdf.getPageCount();
      if (currentPages >= limits.maxOutputPages) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Generated PDF exceeds the page limit of ${limits.maxOutputPages} pages.`,
          { details: { pages: currentPages + 1, maxOutputPages: limits.maxOutputPages } },
        );
      }
      page = pdf.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
    };

    addPage();

    const widthCache = new Map<PDFFont, Map<number, Map<string, number>>>();
    const measureTextWidth = (font: PDFFont, size: number, text: string): number => {
      if (text === '') return 0;
      let bySize = widthCache.get(font);
      if (!bySize) {
        bySize = new Map();
        widthCache.set(font, bySize);
      }
      let cache = bySize.get(size);
      if (!cache) {
        cache = new Map();
        bySize.set(size, cache);
      }
      const hit = cache.get(text);
      if (hit !== undefined) return hit;
      const width = font.widthOfTextAtSize(text, size);
      if (!Number.isFinite(width) || width < 0) {
        throw new ToolkitError(
          'MALFORMED_INPUT',
          `Font produced an invalid glyph width (${String(width)}) for size ${size}.`,
          { details: { width, size } },
        );
      }
      if (cache.size >= MAX_WIDTH_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(text, width);
      return width;
    };

    const measureLineWidth = (
      line: string,
      font: PDFFont,
      size: number,
      baseRtl: boolean,
    ): number => {
      if (!baseRtl && !HAS_RTL_RE.test(line) && !hasFontkitRtlChar(line)) {
        return measureTextWidth(font, size, line);
      }
      let total = 0;
      for (const run of layoutBidiRuns(line, baseRtl)) {
        total += measureTextWidth(font, size, run.text);
      }
      return total;
    };

    const ensureRoom = (needed: number): void => {
      if (y - needed < margin) {
        addPage();
      }
    };

    let renderedChars = 0;
    const drawLine = (text: string, font: PDFFont, size: number, baseRtl: boolean): void => {
      throwIfAborted(options.signal);
      renderedChars += text.length;
      if (renderedChars > limits.maxTextChars) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Document exceeds the text limit of ${limits.maxTextChars} characters.`,
          { details: { chars: renderedChars, maxTextChars: limits.maxTextChars } },
        );
      }
      const runs = layoutBidiRuns(text, baseRtl);
      let cursorX = margin;
      for (const run of runs) {
        throwIfAborted(options.signal);
        page.drawText(run.text, { x: cursorX, y, size, font, lineHeight: lineHeight(size) });
        if (runs.length > 1) {
          cursorX += measureTextWidth(font, size, run.text);
        }
      }
      y -= lineHeight(size);
    };

    const drawWrappedText = (text: string, font: PDFFont, size: number): void => {
      if (text === '') return;
      const logicalLines = text.split('\n');
      for (const logicalLine of logicalLines) {
        throwIfAborted(options.signal);
        if (/^[ \t]*$/.test(logicalLine)) {
          ensureRoom(lineHeight(size));
          y -= lineHeight(size);
          continue;
        }
        const baseRtl = detectBaseRtl(logicalLine);
        const words = logicalLine.split(/[ \t]+/).filter((w) => w !== '');
        let line = '';
        const flushLine = (): void => {
          if (line === '') return;
          ensureRoom(lineHeight(size));
          drawLine(line, font, size, baseRtl);
          line = '';
        };

        for (const word of words) {
          throwIfAborted(options.signal);
          const candidate = line === '' ? word : `${line} ${word}`;
          if (measureLineWidth(candidate, font, size, baseRtl) <= maxWidth) {
            line = candidate;
            continue;
          }
          flushLine();
          if (measureLineWidth(word, font, size, baseRtl) <= maxWidth) {
            line = word;
            continue;
          }

          // Hard-split over-long words at grapheme boundaries. Exponential
          // galloping + binary search avoids O(n^2) tail re-measurements.
          const clusters = segmentGraphemes(word);
          let start = 0;
          let hint = 0;
          while (start < clusters.length) {
            throwIfAborted(options.signal);
            const remaining = clusters.length - start;
            if (remaining === 1) {
              line = clusters[start] as string;
              break;
            }

            let lo = 1;
            let hi = Math.min(remaining, 2);
            let exceedFound = false;
            if (hint > 1 && hint < remaining) {
              const probeText = clusters.slice(start, start + hint).join('');
              if (measureLineWidth(probeText, font, size, baseRtl) <= maxWidth) {
                lo = hint;
                hi = Math.min(remaining, hint * 2);
              } else {
                hi = hint;
                exceedFound = true;
              }
            }

            if (!exceedFound) {
              while (hi < remaining) {
                const probeText = clusters.slice(start, start + hi).join('');
                if (measureLineWidth(probeText, font, size, baseRtl) > maxWidth) {
                  exceedFound = true;
                  break;
                }
                lo = hi;
                hi = Math.min(remaining, hi * 2);
              }
            }

            if (!exceedFound && hi === remaining) {
              const restText = clusters.slice(start).join('');
              if (measureLineWidth(restText, font, size, baseRtl) <= maxWidth) {
                line = restText;
                break;
              }
            }

            let bLo = lo;
            let bHi = hi - 1;
            while (bLo < bHi) {
              const mid = Math.ceil((bLo + bHi) / 2);
              const prefix = clusters.slice(start, start + mid).join('');
              if (measureLineWidth(prefix, font, size, baseRtl) <= maxWidth) {
                bLo = mid;
              } else {
                bHi = mid - 1;
              }
            }

            // bLo >= 1 guarantees progress even if a single grapheme > maxWidth.
            line = clusters.slice(start, start + bLo).join('');
            flushLine();
            hint = bLo;
            start += bLo;
          }
        }
        flushLine();
      }
    };

    if (title !== undefined && title !== '') {
      const titleSize = fontSize + 4;
      drawWrappedText(title, boldFont, titleSize);
      y -= fontSize * 0.5;
    }

    for (let i = 0; i < blocks.length; i++) {
      throwIfAborted(options.signal);
      const block = blocks[i] as NormalisedBlock;
      const font = block.bold ? boldFont : regularFont;
      drawWrappedText(block.text, font, block.size);
      y -= fontSize * 0.5; // paragraph gap
    }

    throwIfAborted(options.signal);
    if (pdf.getPageCount() > limits.maxOutputPages) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Generated PDF exceeds the page limit of ${limits.maxOutputPages} pages.`,
        { details: { pages: pdf.getPageCount(), maxOutputPages: limits.maxOutputPages } },
      );
    }

    // pdf-lib serializes atomically in memory; maxOutputBytes is checked on the
    // resulting buffer immediately after save.
    const saved = await pdf.save();
    throwIfAborted(options.signal);
    if (saved.byteLength > limits.maxOutputBytes) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Generated PDF exceeds the output limit of ${limits.maxOutputBytes} bytes.`,
        { details: { bytes: saved.byteLength, maxOutputBytes: limits.maxOutputBytes } },
      );
    }
    return saved;
  } catch (error) {
    if (error instanceof ToolkitError) throw error;
    throwIfAborted(options.signal);
    throw new ToolkitError(
      'PROCESSING_FAILED',
      `PDF generation failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export type { BinaryInput };
