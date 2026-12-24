/**
 * URL slug generation.
 *
 * Core behaviour: NFKD normalise, strip Latin combining marks (U+0300–U+036F),
 * optional lowercase, keep either `[a-zA-Z0-9]` or (optionally) the Arabic
 * block `[\u0600-\u06FF]`, replace runs of anything else with the separator,
 * collapse repeated separators, trim separators from the ends.
 *
 * Toolkit transformations vs the component:
 * - NO `RegExp` is built from caller input. The separator is collapsed
 *   with string logic instead, so there is no regex-compiler surface at all.
 * - `transliterate` option (new): map Arabic letters to a documented ASCII
 *   approximation BEFORE the allowed-character pass. Off by default; the
 *   component only offered keep/drop.
 * - `limits` budgets and typed errors.
 *
 * The transliteration table is heuristic and letters-only on purpose: Franco
 * numerals (3/5/7/2) would land in the slug as digits, which is never what a
 * URL wants. ع and ء (glottal stops) map to nothing, following common practice.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceOutputChars,
  enforceTextChars,
  type LimitsInput,
  requireBooleanOption,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
} from './limits.js';

/** Latin combining diacritics stripped after NFKD (component: [̀-ͯ]). */
const COMBINING = /[̀-ͯ]/g;

/** Arabic letters → ASCII approximation for slug transliteration (Toolkit-new). */
const TRANSLIT: ReadonlyMap<string, string> = new Map(
  Object.entries({
    ا: 'a',
    أ: 'a',
    إ: 'e',
    آ: 'aa',
    ٱ: 'a',
    ء: '',
    ؤ: 'w',
    ئ: 'y',
    ب: 'b',
    ت: 't',
    ث: 'th',
    ج: 'g',
    ح: 'h',
    خ: 'kh',
    د: 'd',
    ذ: 'th',
    ر: 'r',
    ز: 'z',
    س: 's',
    ش: 'sh',
    ص: 's',
    ض: 'd',
    ط: 't',
    ظ: 'z',
    ع: '',
    غ: 'gh',
    ف: 'f',
    ق: 'q',
    ك: 'k',
    ل: 'l',
    م: 'm',
    ن: 'n',
    ه: 'h',
    ة: 'h',
    و: 'w',
    ى: 'a',
    ي: 'y',
    '؍': '',
    ـ: '', // tatweel — U+0640 is quoted for safety: not every consumer's grammar treats it as an identifier
  }),
);

export interface SlugifyOptions {
  /** Separator substituted for disallowed runs. Default `'-'`. */
  separator?: string;
  /** Lowercase the result. Default `true` (component default). */
  lower?: boolean;
  /** Keep Arabic letters `[\u0600-\u06FF]` in the slug. Default `false`. */
  keepArabic?: boolean;
  /**
   * Transliterate Arabic letters to an ASCII approximation before the
   * allowed-character pass. Takes precedence over `keepArabic`. Default
   * `false`. Toolkit-new; heuristic (see module note).
   */
  transliterate?: boolean;
  limits?: LimitsInput;
}

function isAllowed(ch: string, keepArabic: boolean): boolean {
  const c = ch.codePointAt(0) ?? 0;
  if ((c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39)) {
    return true;
  }
  return keepArabic && c >= 0x0600 && c <= 0x06ff;
}

const SLUG_CHUNK = 16_384;
const MAX_NFKD_LOOKAHEAD = 1024;
const COMBINING_MARK = /^\p{M}/u;

function isSafeNfkdSplit(text: string, idx: number): boolean {
  if (idx <= 0 || idx >= text.length) return true;
  const code = text.charCodeAt(idx);
  if (code < 0x0300) return true;
  // Never split inside a UTF-16 surrogate pair.
  if (code >= 0xdc00 && code <= 0xdfff) return false;
  // Never split before Hangul Jamo conjoining/compat characters.
  if (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0xa960 && code <= 0xa97f) ||
    (code >= 0xd7b0 && code <= 0xd7ff)
  ) {
    return false;
  }
  return !COMBINING_MARK.test(text.slice(idx, idx + 2));
}

export function slugify(text: string, options?: SlugifyOptions): string {
  requireString(text, 'text');
  requireOptionsObject(options, 'slugify');
  const separator = options?.separator === undefined ? '-' : options.separator;
  if (typeof separator !== 'string' || separator.length === 0) {
    throw new ToolkitError('INVALID_INPUT', 'slugify separator must be a non-empty string.', {
      details: { separator },
    });
  }
  const lower = requireBooleanOption(options?.lower, 'lower', true);
  const keepArabic = requireBooleanOption(options?.keepArabic, 'keepArabic', false);
  const transliterate = requireBooleanOption(options?.transliterate, 'transliterate', false);

  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'slugify input');
  enforceTextChars(separator, limits, 'slugify separator');

  const sepHasAllowed = [...separator].some((c) => isAllowed(c, keepArabic));
  // One trailing separator may be trimmed after joining; allow up to
  // maxOutputChars + separator.length before cutting off amplification.
  const sepOutputCeiling = limits.maxOutputChars + separator.length;
  const chunks: string[] = [];
  let outChars = 0;
  let inRun = false;
  let pendingSep = false;

  for (let i = 0; i < text.length; ) {
    let end = Math.min(text.length, i + SLUG_CHUNK);
    const maxEnd = Math.min(text.length, end + MAX_NFKD_LOOKAHEAD);
    while (end < maxEnd && !isSafeNfkdSplit(text, end)) end++;
    if (end < text.length) {
      const code = text.charCodeAt(end);
      if (code >= 0xdc00 && code <= 0xdfff) end++;
    }
    let s = text.slice(i, end).normalize('NFKD').replace(COMBINING, '');
    if (lower) s = s.toLowerCase();
    i = end;

    for (const rawCh of s) {
      const piece = transliterate ? (TRANSLIT.get(rawCh) ?? rawCh) : rawCh;
      for (const ch of piece) {
        if (isAllowed(ch, keepArabic)) {
          if (sepHasAllowed) {
            outChars += ch.length;
            if (outChars > sepOutputCeiling) {
              enforceOutputChars(outChars, limits, 'slugify output');
            }
            chunks.push(ch);
          } else {
            const prefix = pendingSep ? separator : '';
            outChars += prefix.length + ch.length;
            enforceOutputChars(outChars, limits, 'slugify output');
            if (pendingSep) {
              chunks.push(separator);
              pendingSep = false;
            }
            chunks.push(ch);
          }
          inRun = false;
        } else if (!inRun) {
          if (sepHasAllowed) {
            if (outChars > 0) {
              outChars += separator.length;
              if (outChars > sepOutputCeiling) {
                enforceOutputChars(outChars, limits, 'slugify output');
              }
              chunks.push(separator);
            }
          } else if (outChars > 0) {
            pendingSep = true;
          }
          inRun = true;
        }
      }
    }
  }

  let out = chunks.join('');
  if (sepHasAllowed) {
    while (out.startsWith(separator)) out = out.slice(separator.length);
    while (out.endsWith(separator)) out = out.slice(0, -separator.length);
    enforceOutputChars(out.length, limits, 'slugify output');
  }
  return out;
}
