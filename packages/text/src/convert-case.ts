/**
 * Case conversion.
 *
 * The eight conversions are a byte-for-byte port of Toolbay's
 * `CaseConverter.tsx` `conversions` map (see PROVENANCE.md): same
 * `[A-Za-z0-9]+` tokeniser, same `cap` helper, same regexes. The component
 * also offered constant/inverse/reverse/trimSpaces variants; the approved
 * toolkit scope is the eight identifier-and-prose cases listed in
 * TOOL-INVENTORY, so those four were left out.
 *
 * HONEST UNICODE LIMIT (inherited, not fixed): `words()` tokenises on
 * `[A-Za-z0-9]+`, so camel/Pascal/snake/kebab of non-Latin text (Arabic,
 * Chinese, …) produce an EMPTY string or a string made only of the Latin
 * words inside it. This is Toolbay's behaviour and is documented rather than
 * silently changed: a caller who needs Unicode-aware casing needs a different
 * tokeniser, and swapping it in here would change every converted document.
 * `title`/`sentence` use `\b`/`\w` regexes, which are Latin-biased too.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { enforceTextChars, type LimitsInput, requireString, resolveTextLimits } from './limits.js';

/** Component tokeniser, verbatim: ASCII words only. */
function words(s: string): string[] {
  return s.match(/[A-Za-z0-9]+/g) ?? [];
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

export type CaseMode =
  'upper' | 'lower' | 'title' | 'sentence' | 'camel' | 'pascal' | 'snake' | 'kebab';

const CONVERSIONS: Record<CaseMode, (s: string) => string> = {
  upper: (s) => s.toUpperCase(),
  lower: (s) => s.toLowerCase(),
  title: (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()),
  sentence: (s) => s.toLowerCase().replace(/(^\s*\w|[.!?]\s+\w)/g, (c) => c.toUpperCase()),
  camel: (s) =>
    words(s)
      .map((w, i) => (i === 0 ? w.toLowerCase() : cap(w)))
      .join(''),
  pascal: (s) => words(s).map(cap).join(''),
  snake: (s) =>
    words(s)
      .map((w) => w.toLowerCase())
      .join('_'),
  kebab: (s) =>
    words(s)
      .map((w) => w.toLowerCase())
      .join('-'),
};

export const CASE_MODES = Object.keys(CONVERSIONS) as CaseMode[];

export interface ConvertCaseOptions {
  limits?: LimitsInput;
}

/**
 * Convert text to one of eight cases. `mode` is validated against the fixed
 * table above — no caller-supplied pattern ever reaches a regex, so there is
 * no ReDoS surface (the G1-1 decision covers regex tools, and this one has no
 * regex input at all).
 */
export function convertCase(text: string, mode: CaseMode, options?: ConvertCaseOptions): string {
  requireString(text, 'text');
  if (typeof mode !== 'string' || !Object.hasOwn(CONVERSIONS, mode)) {
    throw new ToolkitError('INVALID_INPUT', `Unknown case mode: ${String(mode)}.`, {
      details: { mode, allowed: CASE_MODES },
    });
  }
  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'convertCase input');
  return CONVERSIONS[mode](text);
}
