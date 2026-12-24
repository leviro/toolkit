/**
 * Case conversion.
 *
 * The eight conversions share one `[A-Za-z0-9]+` tokeniser, one `cap`
 * helper, and one regex set.
 *
 * HONEST UNICODE LIMIT (known, not fixed): `words()` tokenises on
 * `[A-Za-z0-9]+`, so camel/Pascal/snake/kebab of non-Latin text (Arabic,
 * Chinese, …) produce an EMPTY string or a string made only of the Latin
 * words inside it. Documented rather than silently changed: a caller who
 * needs Unicode-aware casing needs a different tokeniser, and swapping it in
 * here would change every converted document.
 * `title`/`sentence` use `\b`/`\w` regexes, which are Latin-biased too.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceOutputChars,
  enforceTextChars,
  formatInvalidValue,
  type LimitsInput,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
  type TextLimits,
} from './limits.js';

/** ASCII words only. */
function words(s: string): string[] {
  return s.match(/[A-Za-z0-9]+/g) ?? [];
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

export type CaseMode =
  'upper' | 'lower' | 'title' | 'sentence' | 'camel' | 'pascal' | 'snake' | 'kebab';

const CASE_CHUNK = 16_384;

function isSafeCaseSplit(text: string, idx: number): boolean {
  if (idx <= 0 || idx >= text.length) return true;
  const prev = text.charCodeAt(idx - 1);
  const curr = text.charCodeAt(idx);
  // Never split a surrogate pair or a Greek word (final sigma depends on following letter).
  if (prev >= 0xd800 && prev <= 0xdbff) return false;
  if (prev >= 0x0370 && prev <= 0x03ff && curr >= 0x0370 && curr <= 0x03ff) return false;
  return true;
}

function mapCaseBounded(text: string, fn: (chunk: string) => string, limits: TextLimits): string {
  // Neither toUpperCase nor toLowerCase ever shrinks UTF-16 length.
  enforceOutputChars(text.length, limits, 'convertCase output');
  if (text.length * 3 <= limits.maxOutputChars) {
    const out = fn(text);
    enforceOutputChars(out.length, limits, 'convertCase output');
    return out;
  }
  const chunks: string[] = [];
  let outChars = 0;
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + CASE_CHUNK);
    while (end < text.length && !isSafeCaseSplit(text, end)) end++;
    const converted = fn(text.slice(i, end));
    outChars += converted.length;
    enforceOutputChars(outChars, limits, 'convertCase output');
    chunks.push(converted);
    i = end;
  }
  return chunks.join('');
}

function joinWordsBounded(
  tokens: string[],
  sep: string,
  transform: (word: string, index: number) => string,
  limits: TextLimits,
): string {
  const chunks: string[] = [];
  let outChars = 0;
  for (let i = 0; i < tokens.length; i++) {
    const piece = transform(tokens[i] as string, i);
    const needed = (i > 0 ? sep.length : 0) + piece.length;
    outChars += needed;
    enforceOutputChars(outChars, limits, 'convertCase output');
    if (i > 0 && sep.length > 0) chunks.push(sep);
    chunks.push(piece);
  }
  return chunks.join('');
}

const CONVERSIONS: Record<CaseMode, (s: string, limits: TextLimits) => string> = {
  upper: (s, limits) => mapCaseBounded(s, (c) => c.toUpperCase(), limits),
  lower: (s, limits) => mapCaseBounded(s, (c) => c.toLowerCase(), limits),
  title: (s, limits) => {
    const lowered = mapCaseBounded(s, (c) => c.toLowerCase(), limits);
    const out = lowered.replace(/\b\w/g, (c) => c.toUpperCase());
    enforceOutputChars(out.length, limits, 'convertCase output');
    return out;
  },
  sentence: (s, limits) => {
    const lowered = mapCaseBounded(s, (c) => c.toLowerCase(), limits);
    const out = lowered.replace(/(^\s*\w|[.!?]\s+\w)/g, (c) => c.toUpperCase());
    enforceOutputChars(out.length, limits, 'convertCase output');
    return out;
  },
  camel: (s, limits) =>
    joinWordsBounded(words(s), '', (w, i) => (i === 0 ? w.toLowerCase() : cap(w)), limits),
  pascal: (s, limits) => joinWordsBounded(words(s), '', (w) => cap(w), limits),
  snake: (s, limits) => joinWordsBounded(words(s), '_', (w) => w.toLowerCase(), limits),
  kebab: (s, limits) => joinWordsBounded(words(s), '-', (w) => w.toLowerCase(), limits),
};

export const CASE_MODES = Object.keys(CONVERSIONS) as CaseMode[];

export interface ConvertCaseOptions {
  limits?: LimitsInput;
}

/**
 * Convert text to one of eight cases. `mode` is validated against the fixed
 * table above — no caller-supplied pattern ever reaches a regex, so there is
 * no ReDoS surface.
 */
export function convertCase(text: string, mode: CaseMode, options?: ConvertCaseOptions): string {
  requireString(text, 'text');
  requireOptionsObject(options, 'convertCase');
  if (typeof mode !== 'string' || !Object.hasOwn(CONVERSIONS, mode)) {
    throw new ToolkitError('INVALID_INPUT', `Unknown case mode: ${formatInvalidValue(mode)}.`, {
      details: { mode, allowed: CASE_MODES },
    });
  }
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'convertCase input');
  return CONVERSIONS[mode](text, limits);
}
