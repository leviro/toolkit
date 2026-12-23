/**
 * URL slug generation.
 *
 * Core behaviour ported from Toolbay's `SlugGenerator.tsx` `slugify` (see
 * PROVENANCE.md): NFKD normalise, strip Latin combining marks (U+0300–U+036F),
 * optional lowercase, keep either `[a-zA-Z0-9]` or (optionally) the Arabic
 * block `[\u0600-\u06FF]`, replace runs of anything else with the separator,
 * collapse repeated separators, trim separators from the ends.
 *
 * Toolkit transformations vs the component:
 * - NO `RegExp` is built from caller input. The component escaped the
 *   separator before interpolating it into a pattern (safe, but one refactor
 *   away from unsafe); the toolkit collapses runs with string logic instead,
 *   so there is no regex-compiler surface at all (the G1-1 posture).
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
import { enforceTextChars, type LimitsInput, requireString, resolveTextLimits } from './limits.js';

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

export function slugify(text: string, options?: SlugifyOptions): string {
  requireString(text, 'text');
  const separator = options?.separator ?? '-';
  if (typeof separator !== 'string' || separator.length === 0) {
    throw new ToolkitError('INVALID_INPUT', 'slugify separator must be a non-empty string.', {
      details: { separator },
    });
  }
  const lower = options?.lower ?? true;
  const keepArabic = options?.keepArabic ?? false;
  const transliterate = options?.transliterate ?? false;

  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'slugify input');

  let s = text.normalize('NFKD').replace(COMBINING, '');
  if (lower) s = s.toLowerCase();
  if (transliterate) {
    let mapped = '';
    for (const ch of s) mapped += TRANSLIT.get(ch) ?? ch;
    s = mapped;
  }

  // Component semantics: every run of disallowed characters becomes ONE
  // separator (its `+` quantifier), which is equivalent to "append the
  // separator unless the output already ends with one, then skip the run".
  let out = '';
  let inRun = false;
  for (const ch of s) {
    if (isAllowed(ch, keepArabic)) {
      out += ch;
      inRun = false;
    } else if (!inRun) {
      if (out.length > 0) out += separator;
      inRun = true;
    }
  }
  // Trim separators from both ends (component: `^sep|sep$` removal).
  while (out.startsWith(separator)) out = out.slice(separator.length);
  while (out.endsWith(separator)) out = out.slice(0, -separator.length);
  return out;
}
