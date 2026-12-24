/**
 * Plain-text find & replace.
 *
 * LITERAL mode only. A regex mode would mean `new RegExp(userPattern)` — a
 * ReDoS DoS vector on any server — so regex input is
 * EXCLUDED from the toolkit. There is no option here that
 * turns a pattern into a regex: `find` is always a literal string, and
 * `replace` is always a literal string (`$&`, `$1`, `` $` `` are NOT
 * expanded — that expansion is regex semantics and dies with regex mode).
 *
 * Semantics: case-insensitive by
 * default (`ci` default false), replace-all by default (`global` default
 * true), empty `find` is a pass-through with count 0, and the match COUNT
 * always reports every occurrence even when only the first is replaced.
 *
 * HONEST UNICODE CAVEAT (case-insensitive mode): matching is done on
 * lowercased copies. For scripts where `toLowerCase` changes string length
 * (Turkish `İ`, some ligatures) the copy's indices can drift from the
 * original's, so the replaced span may be off by a code unit. Use
 * `caseSensitive: true` when exact positions matter. Case-sensitive mode
 * (indexOf) has no such caveat.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceOutputChars,
  enforceTextChars,
  type LimitsInput,
  requireBooleanOption,
  requireString,
  resolveTextLimits,
} from './limits.js';

export interface FindReplaceOptions {
  /** Literal search string. Empty → pass-through (count 0). */
  find: string;
  /** Literal replacement. Default `''`. Never pattern-expanded. */
  replace?: string;
  /** Case-sensitive matching. Default `false`. */
  caseSensitive?: boolean;
  /** Replace every occurrence (default) or only
   * the first — the count still reports all occurrences. */
  all?: boolean;
  limits?: LimitsInput;
}

export interface FindReplaceResult {
  /** The transformed text. */
  text: string;
  /** Total occurrences found (independent of `all`). */
  count: number;
}

/**
 * Replace literal occurrences of `find` with `replace`.
 *
 * Occurrences are counted left-to-right, non-overlapping — the same scan
 * order `String#replaceAll` uses.
 */
export function findReplace(text: string, options: FindReplaceOptions): FindReplaceResult {
  requireString(text, 'text');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new ToolkitError('INVALID_INPUT', 'findReplace requires an options object.', {
      details: { type: typeof options },
    });
  }
  requireString(options.find, 'find');
  const replace = options.replace === undefined ? '' : options.replace;
  requireString(replace, 'replace');
  const caseSensitive = requireBooleanOption(options.caseSensitive, 'caseSensitive', false);
  const all = requireBooleanOption(options.all, 'all', true);

  const limits = resolveTextLimits(options.limits);
  enforceTextChars(text, limits, 'findReplace text');
  enforceTextChars(options.find, limits, 'findReplace find');
  enforceTextChars(replace, limits, 'findReplace replace');

  const find = options.find;
  if (find === '') {
    enforceOutputChars(text.length, limits, 'findReplace output');
    return { text, count: 0 };
  }

  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? find : find.toLowerCase();

  let count = 0;
  const chunks: string[] = [];
  let outChars = 0;
  let last = 0;
  for (let at = hay.indexOf(needle, 0); at !== -1; at = hay.indexOf(needle, at + needle.length)) {
    count += 1;
    if (all || count === 1) {
      const sliceStart = Math.min(last, text.length);
      const sliceEnd = Math.min(at, text.length);
      const prefixLen = Math.max(0, sliceEnd - sliceStart);
      if (prefixLen > 0) {
        outChars += prefixLen;
        enforceOutputChars(outChars, limits, 'findReplace output');
        chunks.push(text.slice(sliceStart, sliceEnd));
      }
      if (replace.length > 0) {
        outChars += replace.length;
        enforceOutputChars(outChars, limits, 'findReplace output');
        chunks.push(replace);
      }
      // `last` advances ONLY when a span was appended. Advancing it on a
      // skipped occurrence (all:false, count>1) would silently DELETE
      // everything between the first replacement and the next appended span.
      last = at + needle.length;
    }
  }
  const tailStart = Math.min(last, text.length);
  const tailLen = text.length - tailStart;
  if (tailLen > 0) {
    outChars += tailLen;
    enforceOutputChars(outChars, limits, 'findReplace output');
    chunks.push(text.slice(tailStart));
  }
  return { text: chunks.join(''), count };
}
