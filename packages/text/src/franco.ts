/**
 * Franco-Arab (Arabizi) ↔ Arabic transliteration.
 *
 * the
 * same digram table, the same single-character table, the same Arabic→Franco
 * map and the same tashkeel strip. This is a HEURISTIC transliterator, not a
 * transliteration engine — it maps the chat-code conventions Egyptian/Levantine
 * speakers use ("3ayza" → "عايزة"-ish), and it cannot know the intended word
 * ("slaam" vs "silim" both start "s"). Accuracy limits are the tool's nature,
 * documented rather than hidden.
 *
 * Toolkit transformations vs the component:
 * - `substr(i, 2)` → `slice(i, i + 2)` (substr is deprecated; identical here).
 * - Table lookups go through `Map` instead of bare object indexing. Single-
 *   character and two-character keys cannot hit `Object.prototype` members,
 *   so behaviour is identical — the Map just makes the safety structural.
 * - `maxChars` input guard (`LIMIT_EXCEEDED`).
 */
import {
  enforceOutputChars,
  enforceTextChars,
  type LimitsInput,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
} from './limits.js';

const DIGRAMS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    sh: 'ش',
    ch: 'ش',
    th: 'ث',
    dh: 'ذ',
    kh: 'خ',
    gh: 'غ',
    "7'": 'خ',
    "3'": 'غ',
    aa: 'ا',
    ee: 'ي',
    ii: 'ي',
    oo: 'و',
    ou: 'و',
  }),
);

const SINGLES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    2: 'ء',
    3: 'ع',
    5: 'خ',
    6: 'ط',
    7: 'ح',
    8: 'غ',
    9: 'ق',
    a: 'ا',
    b: 'ب',
    c: 'ك',
    d: 'د',
    e: 'ي',
    f: 'ف',
    g: 'ج',
    h: 'ه',
    i: 'ي',
    j: 'ج',
    k: 'ك',
    l: 'ل',
    m: 'م',
    n: 'ن',
    o: 'و',
    p: 'ب',
    q: 'ق',
    r: 'ر',
    s: 'س',
    t: 'ت',
    u: 'و',
    v: 'ف',
    w: 'و',
    x: 'كس',
    y: 'ي',
    z: 'ز',
  }),
);

const AR_TO_FRANCO: ReadonlyMap<string, string> = new Map(
  Object.entries({
    ا: 'a',
    أ: 'a',
    إ: 'e',
    آ: 'aa',
    ء: '2',
    ؤ: '2',
    ئ: '2',
    ب: 'b',
    ت: 't',
    ث: 'th',
    ج: 'j',
    ح: '7',
    خ: '5',
    د: 'd',
    ذ: 'dh',
    ر: 'r',
    ز: 'z',
    س: 's',
    ش: 'sh',
    ص: 's',
    ض: 'd',
    ط: 't',
    ظ: 'z',
    ع: '3',
    غ: 'gh',
    ف: 'f',
    ق: 'q',
    ك: 'k',
    ل: 'l',
    م: 'm',
    ن: 'n',
    ه: 'h',
    ة: 'a',
    و: 'w',
    ي: 'y',
    ى: 'a',
  }),
);

// Same tashkeel strip range as the component: harakat + superscript alif and
// the Quranic annotation marks (U+06D6–U+06ED).
const TASHEEL = /[ً-ٰۖ-ۭ]/g;

export interface FrancoOptions {
  limits?: LimitsInput;
}

/**
 * Franco (Latin chat code) → Arabic: "3ayza" → "عايزة"-class output,
 * "elzmag" style input maps digram-first, then single characters; anything
 * outside both tables passes through unchanged.
 */
export function francoToArabic(text: string, options?: FrancoOptions): string {
  requireString(text, 'text');
  requireOptionsObject(options, 'francoToArabic');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'francoToArabic input');
  const chunks: string[] = [];
  let outChars = 0;
  for (let i = 0; i < text.length; ) {
    const two = text.slice(i, i + 2).toLowerCase();
    const digram = DIGRAMS.get(two);
    if (digram) {
      outChars += digram.length;
      enforceOutputChars(outChars, limits, 'francoToArabic output');
      chunks.push(digram);
      i += 2;
      continue;
    }
    const one = text[i]?.toLowerCase() ?? '';
    const single = SINGLES.get(one);
    const piece = single ?? (text[i] as string);
    outChars += piece.length;
    enforceOutputChars(outChars, limits, 'francoToArabic output');
    chunks.push(piece);
    i += 1;
  }
  return chunks.join('');
}

/**
 * Arabic → Franco: tashkeel is stripped first, then each character maps
 * through AR_TO_FRANCO; unmapped characters (including non-Arabic scripts)
 * pass through unchanged.
 */
export function arabicToFranco(text: string, options?: FrancoOptions): string {
  requireString(text, 'text');
  requireOptionsObject(options, 'arabicToFranco');
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'arabicToFranco input');
  const noTashkeel = text.replace(TASHEEL, '');
  const chunks: string[] = [];
  let outChars = 0;
  for (const ch of noTashkeel) {
    const piece = AR_TO_FRANCO.get(ch) ?? ch;
    outChars += piece.length;
    enforceOutputChars(outChars, limits, 'arabicToFranco output');
    chunks.push(piece);
  }
  return chunks.join('');
}
