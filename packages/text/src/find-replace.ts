/**
 * Plain-text find & replace.
 *
 * LITERAL mode only — this is the G1-1 decision made concrete. Toolbay's
 * `FindReplace.tsx` offered a regex mode; `new RegExp(userPattern)` is a
 * ReDoS DoS vector on any server, so `regexTester` and regex mode are
 * EXCLUDED from the toolkit (DECISIONS.md G1-1). There is no option here that
 * turns a pattern into a regex: `find` is always a literal string, and
 * `replace` is always a literal string (`$&`, `$1`, `` $` `` are NOT
 * expanded — that expansion is regex semantics and dies with regex mode).
 *
 * Ported semantics from the component's literal path: case-insensitive by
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
import { enforceTextChars, type LimitsInput, requireString, resolveTextLimits } from './limits.js';

export interface FindReplaceOptions {
  /** Literal search string. Empty → pass-through (count 0). */
  find: string;
  /** Literal replacement. Default `''`. Never pattern-expanded. */
  replace?: string;
  /** Case-sensitive matching. Default `false` (component default). */
  caseSensitive?: boolean;
  /** Replace every occurrence (default, component `global` default) or only
   * the first — the count still reports all occurrences, as the component's
   * status bar did. */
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
 * order `String#replaceAll` and the component's global regex scan use.
 */
export function findReplace(text: string, options: FindReplaceOptions): FindReplaceResult {
  requireString(text, 'text');
  requireString(options?.find, 'find');
  const replace = options?.replace ?? '';
  requireString(replace, 'replace');
  const caseSensitive = options?.caseSensitive ?? false;
  const all = options?.all ?? true;

  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'findReplace text');
  enforceTextChars(options.find, limits, 'findReplace find');

  const find = options.find;
  if (find === '') return { text, count: 0 };

  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? find : find.toLowerCase();

  let count = 0;
  let out = '';
  let last = 0;
  for (let at = hay.indexOf(needle, 0); at !== -1; at = hay.indexOf(needle, at + needle.length)) {
    count += 1;
    if (all || count === 1) {
      out += text.slice(last, at) + replace;
      // `last` advances ONLY when a span was appended. Advancing it on a
      // skipped occurrence (all:false, count>1) would silently DELETE
      // everything between the first replacement and the next appended span.
      last = at + needle.length;
    }
  }
  out += text.slice(last);
  return { text: out, count };
}
