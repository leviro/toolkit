/**
 * Arabic script and digit handling.
 *
 * Ported from Toolbay's `packages/shared/src/text-script.ts` and the
 * `TashkeelRemover` tool (see PROVENANCE.md): same regexes, same thresholds,
 * same semantics. The `removeTatweel` option mirrors the Toolbay component's
 * toggle (default off, as there).
 *
 * Most "supports Arabic" bugs are not translation bugs. They were regexes:
 * `[a-z0-9]` as a word character, `\d` as a digit. Arabic text run through
 * those scores as though it contained no words, no dates, and no quantified
 * achievements — a confident, specific, entirely wrong number.
 */
import { enforceCharLimit } from './markdown-whatsapp.js';

const LETTER = /\p{L}/u;
const ARABIC = /\p{Script=Arabic}/u;

/** Arabic-Indic (٠-٩) and Extended Arabic-Indic (۰-۹) digit ranges. */
const ARABIC_INDIC_START = 0x0660;
const EXTENDED_INDIC_START = 0x06f0;

/**
 * Share of the letters in `text` written in Arabic script, or `null` when
 * there are no letters to judge.
 *
 * Only letters count. Digits and punctuation are script-neutral, and counting
 * them would make a table of numbers look like a language.
 */
export function arabicLetterRatio(text: string): number | null {
  let arabic = 0;
  let other = 0;
  for (const ch of text) {
    if (!LETTER.test(ch)) continue;
    if (ARABIC.test(ch)) arabic++;
    else other++;
  }
  const total = arabic + other;
  return total === 0 ? null : arabic / total;
}

export type TextScript = 'ar' | 'en' | 'mixed' | 'unknown';

/**
 * Which script a document is written in.
 *
 * `mixed` is a real answer here, not a hedge: Gulf-market CVs routinely run
 * Arabic prose over Latin technology names, and treating that as either
 * language alone gives the wrong heuristics.
 */
export function detectScript(text: string, options?: { maxChars?: number }): TextScript {
  enforceCharLimit(text, options?.maxChars);
  const ratio = arabicLetterRatio(text);
  if (ratio === null) return 'unknown';
  if (ratio >= 0.7) return 'ar';
  if (ratio <= 0.15) return 'en';
  return 'mixed';
}

/**
 * Rewrite Arabic-Indic digits as ASCII.
 *
 * `٢٠٢١` and `2021` are the same year. Any check that counts dates, measures
 * quantities, or compares numbers between a source and a translation has to
 * see them that way, or Arabic content silently fails checks English passes.
 * Covers both Arabic-Indic (٠-٩) and Extended/Persian (۰-۹) digits.
 */
export function normalizeDigits(text: string, options?: { maxChars?: number }): string {
  enforceCharLimit(text, options?.maxChars);
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code >= ARABIC_INDIC_START && code <= ARABIC_INDIC_START + 9) {
      out += String(code - ARABIC_INDIC_START);
    } else if (code >= EXTENDED_INDIC_START && code <= EXTENDED_INDIC_START + 9) {
      out += String(code - EXTENDED_INDIC_START);
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Strip Arabic diacritics (tashkeel) and normalise the alef/ya/ta-marbuta
 * variants that carry no meaning for matching.
 *
 * Without this, "الإدارة" and "الادارة" are different strings, so a keyword
 * search misses a word that is plainly present — and OCR output is full of
 * exactly these variations.
 *
 * Variant folding: أإآٱ → ا, ى → ي, ة → ه. Tatweel (ـ) is removed here
 * because this function exists for matching, where a stretching dash is noise.
 */
export function normalizeArabic(text: string, options?: { maxChars?: number }): string {
  enforceCharLimit(text, options?.maxChars);
  return text
    .replace(/[ً-ْٰـ]/g, '') // tashkeel and tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
}

// Arabic diacritics: harakat, tanwin, shadda, sukun, superscript alif, Quranic
// marks. Same range as Toolbay's TashkeelRemover, which is broader than
// normalizeArabic's tashkeel strip on purpose: the remover's job is a clean
// visual result, not just match equivalence.
const TASHKEEL = /[ً-ٰٟۖ-ۭ]/g;
const TATWEEL = /ـ/g;

/**
 * Everything a cross-script comparison needs, in one pass.
 *
 * Ported verbatim from Toolbay's `packages/shared/src/text-script.ts`
 * (normalizeArabic(normalizeDigits(text)).toLowerCase()) — the Phase-1 deferral
 * is closed; this completes the helper set that file promised.
 */
export function normalizeForMatching(text: string, options?: { maxChars?: number }): string {
  enforceCharLimit(text, options?.maxChars);
  return normalizeArabic(normalizeDigits(text)).toLowerCase();
}

/**
 * Split text into words in a way that does not assume an alphabet.
 *
 * Verbatim port from Toolbay's `text-script.ts`. The tokeniser this replaced
 * in Toolbay used `[^a-z0-9+#.]+` as its separator, which discards every
 * Arabic character in the input — so an Arabic job description produced zero
 * keywords. `+`, `#` and `.` are kept inside tokens (hashtags, tech terms,
 * dotted identifiers) and only stripped from token edges.
 */
/**
 * Strip leading/trailing dots from a token — the linear replacement for
 * `w.replace(/^[.]+|[.]+$/g, '')`, which CodeQL correctly flags as slow:
 * `[.]+$` re-scans the dot run to the end from every start position, so a
 * token like `a..........` (dots ARE token-internal here) costs O(k²).
 * Same output, single forward scan per edge.
 */
function stripEdgeDots(w: string): string {
  let start = 0;
  let end = w.length;
  while (start < end && w[start] === '.') start += 1;
  while (end > start && w[end - 1] === '.') end -= 1;
  return start === 0 && end === w.length ? w : w.slice(start, end);
}

export function tokenize(text: string, options?: { maxChars?: number }): string[] {
  enforceCharLimit(text, options?.maxChars);
  return normalizeForMatching(text, options)
    .split(/[^\p{L}\p{N}+#.]+/u)
    .map(stripEdgeDots)
    .filter((w) => w.length > 0);
}

export interface RemoveTashkeelOptions {
  /** Also strip the tatweel/kashida stretching dash (ـ). Default false. */
  tatweel?: boolean;
  maxChars?: number;
}

/**
 * Remove Arabic diacritics for display: "السَّلَامُ عَلَيْكُمْ" → "السلام عليكم".
 *
 * Distinct from `normalizeArabic`: this only strips marks and (optionally)
 * tatweel, it does not fold alef/ya/ta-marbuta variants, so the visual form
 * of the words is preserved.
 */
export function removeTashkeel(text: string, options?: RemoveTashkeelOptions): string {
  enforceCharLimit(text, options?.maxChars);
  let out = text.replace(TASHKEEL, '');
  if (options?.tatweel) out = out.replace(TATWEEL, '');
  return out;
}
