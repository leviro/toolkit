/**
 * Markdown → WhatsApp conversion.
 *
 * Additions over a naive pipeline: input/output budgets,
 * option validation, sentinel sanitisation, and linear scanners that
 * replace the pipeline's quadratic regexes. The conversion is a fixed
 * pipeline over the whole document. Order matters and is commented step by
 * step; the two places it is easy to break are the placeholder sentinels
 * (see `BOLD` and friends) and the table step, which is the only step that
 * rewrites across lines.
 *
 * Linearity note: the structural rules (HTML tags, images, links, reference
 * definitions) used to be regexes whose "scan to the terminator" quantifiers
 * backtrack over long unterminated runs — `<a` repeated 60k times took 4.5 s,
 * and the autolink rule took 115 s on 4 MB. Each is now a single-pass scanner
 * with a `DelimiterIndex` for monotonic terminator lookup, so pathological
 * input costs O(n) instead of O(n²). The line-anchored rules (horizontal
 * rules, headings, blockquotes, list markers, task checkboxes) were quadratic
 * in a second way: every line start's greedy `\s*` rescanned the whole
 * remaining whitespace run (60k blank lines: 11.4 s, 120k: 46.5 s). They are
 * scanners over precomputed line indexes now — O(1) per line start. The
 * emphasis rules stay regexes: their body classes exclude the terminator, so
 * their scans are bounded by the distance to the next `*`/`_`/newline and
 * cannot blow up.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  formatInvalidValue,
  type LimitsInput,
  requireString,
  resolveLegacyLimits,
} from './limits.js';

/**
 * Placeholder sentinels: U+0001–U+0005, written as escapes.
 *
 * They mark "this span is already decided" so a later step cannot reprocess it
 * — e.g. a heading becomes bold at step 7, and step 9's `**x**` rule must not
 * then see it. They are characters a user cannot type, so a pasted document
 * cannot collide with them — except that "cannot type" was a claim, not a
 * filter: U+0001 arrives fine through a clipboard, a JSON payload, or a
 * serial port, and a stray one flipped the bold sentinels' odd/even parity and
 * corrupted the output (`plain\u0001text` came out as `plain*text*_`). Step 0
 * now strips the whole range from the input before anything else runs.
 *
 * Written as `\u0001` and not as the literal byte on purpose. Literal control
 * characters render as *nothing* in diffs, editors and code review, so the
 * declarations read as `BOLD = ''` and look like a bug worth fixing. Deleting
 * them really is one: an empty `BOLD` makes `split(BOLD)` split between every
 * character, and nothing in lint, typecheck or build can see it, because an
 * empty string is a perfectly good string.
 */
const BOLD = '\u0001',
  ITAL = '\u0002',
  STRIKE = '\u0003',
  CODEI = '\u0004',
  CODEB = '\u0005';

/** Every sentinel, for stripping them from user input before the pipeline. */
const SENTINELS = /[\u0001-\u0005]/g;

/** A delimiter cell: `---`, `:---`, `---:`, `:---:`, down to a single dash. */
const SEPARATOR_CELL = /^:?-+:?$/;

const WS = /\s/;

/** Default input budget for toolkit-text functions. */
export const DEFAULT_MAX_CHARS = 5_000_000;

/**
 * Default output budget. The pipeline's one amplification point is the table
 * step, which repeats every column header once per data row: a 1 KB header
 * over 100k rows is a 100 MB document. Callers that render the result get a
 * hard ceiling instead of an OOM.
 */
export const DEFAULT_MAX_OUTPUT_CHARS = 25_000_000;

/**
 * Default table-row heading: a bare `#1`, `#2`, … Digits are the one thing
 * every locale reads the same way, which is why the default is not "Item" or
 * any other word. Pass `rowLabel` for a language-specific heading.
 */
export const defaultRowLabel = (index: number): string => `#${index}`;

export type MarkdownWhatsappMode = 'default' | 'chat';
export type MarkdownWhatsappTableStyle = 'blocks' | 'cards';

export interface MarkdownToWhatsappOptions {
  /**
   * Heading for each table row's block, given the row's 1-based position —
   * e.g. `(n) => \`Item ${n}\`` or `(n) => \`البند ${n}\``.
   * In `'cards'` tables, used as the fallback title when the first column is empty.
   *
   * Optional; the default `defaultRowLabel` is locale-neutral (`#1`). Any
   * value is rendered into the user's own output, so a pure package ships no
   * language of its own.
   */
  rowLabel?: (index: number) => string;
  /**
   * Fallback label for table cells beyond the header column count, given the
   * 1-based column number (used when `tableStyle` is `'cards'`).
   * Optional; defaults to `defaultRowLabel` (`#N`).
   */
  columnLabel?: (index: number) => string;
  /**
   * Conversion dialect:
   * - `'default'` (default): existing pipeline, unchanged.
   * - `'chat'`: idempotent display-boundary mode — shields bare URLs,
   *   backslash escapes, `~~~`/unclosed fences and double-backtick spans;
   *   keeps native WhatsApp `*bold*`/`_italic_`/`~strike~`, `> ` quotes and
   *   blank lines; converts `***`/`___`, word-bounded `__`, Setext headings,
   *   `label: url` links/images (with balanced parentheses), `• ` bullets,
   *   `1)` → `1. `, horizontal rules, and card tables (`tableStyle: 'cards'`
   *   by default).
   */
  mode?: MarkdownWhatsappMode;
  /**
   * Table layout: `'blocks'` (default in `'default'` mode) or `'cards'`
   * (default in `'chat'` mode).
   */
  tableStyle?: MarkdownWhatsappTableStyle;
  /** Replacement string for horizontal rules in `'chat'` mode. Default `'──────────'`. */
  horizontalRule?: string;
  /** Prefix before card-table row titles. Default `'📋 '`. */
  cardPrefix?: string;
  /** Placeholder for empty/missing cells in `'cards'` tables. Default `'—'`. */
  emptyCell?: string;
  /**
   * Reject inputs longer than this many characters before processing.
   * Defaults to `DEFAULT_MAX_CHARS`. Must be a positive finite number.
   */
  maxChars?: number;
  /**
   * Reject outputs longer than this many characters. Defaults to
   * `DEFAULT_MAX_OUTPUT_CHARS`. Checked as the table step renders (before the
   * bulk of the allocation, not after) and once more at the end.
   */
  maxOutputChars?: number;
  /** Shared resource budgets (merged via `Math.min` when legacy limits are also given). */
  limits?: LimitsInput;
}

/** Shared input guard: one typed error, one budget, every entry point. */
export function enforceCharLimit(text: string, maxChars: number = DEFAULT_MAX_CHARS): void {
  requireString(text, 'text');
  validatePositive('maxChars', maxChars);
  if (text.length > maxChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Input of ${text.length} characters exceeds the limit of ${maxChars}.`,
      { details: { length: text.length, maxChars } },
    );
  }
}

function validatePositive(name: string, value: number): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${name} must be a positive safe integer, got ${formatInvalidValue(value)}.`,
      { details: { [name]: value } },
    );
  }
}

/**
 * Monotonic terminator lookup.
 *
 * Every structural scanner asks "first `]`/`)`/`>` at or after position p"
 * many times with broadly increasing p. A plain `indexOf` re-scans the whole
 * remainder each time — which is exactly the quadratic behaviour being
 * removed. Positions are collected once; `next` is a binary search that walks
 * forward, so the whole scan is O(n + q log n).
 */
class DelimiterIndex {
  private readonly positions: number[] = [];
  private cursor = 0;

  constructor(text: string, isDelimiter: (ch: string) => boolean) {
    for (let i = 0; i < text.length; i++) {
      if (isDelimiter(text[i]!)) this.positions.push(i);
    }
  }

  /** First delimiter position at or after `from`, or -1. */
  next(from: number): number {
    let lo = this.cursor;
    let hi = this.positions.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.positions[mid]! < from) lo = mid + 1;
      else hi = mid;
    }
    this.cursor = lo;
    return lo < this.positions.length ? this.positions[lo]! : -1;
  }
}

function isAsciiLetter(ch: string | undefined): boolean {
  return ch !== undefined && ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z'));
}

/**
 * Unwrap angle-bracket autolinks `<http://...>`, `<https://...>`, `<mailto:...>`.
 *
 * Runs right after step 1 (code spans/fences already pulled out) and before
 * step 2 (`stripHtmlTags`), otherwise the HTML tag stripper deletes them
 * because they start with `<` + ASCII letter.
 *
 * Linear O(n): mirrors `/<((?:https?|mailto):[^>\s]+)>/g` without backtracking.
 * When a scan from `<scheme:` stops at whitespace `j`, no `<` in `(lt, j)` can
 * close before the same whitespace either, so advancing `i = j + 1` skips no
 * valid autolink; hitting EOF proves no `>` remains anywhere in the tail.
 */
function unwrapAutolinks(s: string): string {
  if (!s.includes('<') || !s.includes('>') || !s.includes(':')) return s;
  let out: string[] | null = null;
  let last = 0;
  let i = 0;

  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) break;
    const ch = s.charCodeAt(lt + 1);
    let schemeEnd = -1;
    if (ch === 104 /* h */) {
      if (s.startsWith('https:', lt + 1)) schemeEnd = lt + 7;
      else if (s.startsWith('http:', lt + 1)) schemeEnd = lt + 6;
    } else if (ch === 109 /* m */ && s.startsWith('mailto:', lt + 1)) {
      schemeEnd = lt + 8;
    }

    if (schemeEnd !== -1) {
      let j = schemeEnd;
      while (j < s.length && s[j] !== '>' && !WS.test(s[j]!)) j++;
      if (j === s.length) {
        // No `>` anywhere after `schemeEnd`; no later `<` can close either.
        break;
      }
      if (s[j] === '>' && j > schemeEnd) {
        if (!out) out = [];
        out.push(s.slice(last, lt), s.slice(lt + 1, j));
        last = j + 1;
        i = j + 1;
        continue;
      }
      // Stopped at whitespace (or empty body `<https:>`): no `<` inside
      // `[lt, j]` can reach a `>` before `s[j]`.
      i = j + 1;
      continue;
    }

    i = lt + 1;
  }
  if (!out) return s;
  out.push(s.slice(last));
  return out.join('');
}

/**
 * Strip HTML tags: `<tag attrs>` and `</tag>`, attribute span allowed to run
 * across newlines (the old regex's `[^>]*` did too).
 *
 * Linear: a tag consumes its text monotonically, and once a scan to the end
 * of the input finds no `>`, no later tag can ever close either — so the
 * search is abandoned instead of repeated per `<`.
 */
function stripHtmlTags(s: string): string {
  if (!s.includes('<')) return s;
  const out: string[] = [];
  let i = 0;
  let noMoreGt = false;

  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) {
      out.push(s.slice(i));
      break;
    }
    const after = s[lt + 1] === '/' ? lt + 2 : lt + 1;
    if (!noMoreGt && isAsciiLetter(s[after])) {
      const gt = s.indexOf('>', after);
      if (gt !== -1) {
        out.push(s.slice(i, lt));
        i = gt + 1;
        continue;
      }
      // No `>` after `after`; every later tag start is at or after it too.
      noMoreGt = true;
    }
    out.push(s.slice(i, lt + 1));
    i = lt + 1;
  }
  return out.join('');
}

/**
 * Remove images `![alt](url)` entirely — WhatsApp cannot embed them.
 *
 * Mirrors `!\[[^\]]*]\([^)]*\)`: alt text is everything to the first `]`
 * (empty allowed), the url is everything to the first `)` (empty allowed),
 * and a failed attempt advances past `![` since `[` alone can never start a
 * match.
 */
function stripImages(s: string): string {
  // Gate: with no "![" anywhere, no image construct can exist.
  if (!s.includes('![')) return s;
  const closes = new DelimiterIndex(s, (ch) => ch === ']');
  const parens = new DelimiterIndex(s, (ch) => ch === ')');
  const out: string[] = [];
  let i = 0;

  while (i < s.length) {
    if (s[i] === '!' && s[i + 1] === '[') {
      const j = closes.next(i + 2);
      if (j === -1) {
        out.push(s.slice(i));
        break;
      }
      if (s[j + 1] === '(') {
        const k = parens.next(j + 2);
        if (k !== -1) {
          i = k + 1;
          continue;
        }
      }
      out.push('![');
      i += 2;
      continue;
    }
    out.push(s[i]!);
    i++;
  }
  return out.join('');
}

/**
 * Inline links `[text](url)` and `[text](url "title")` collapse to the bare
 * url — WhatsApp auto-links it. Mirrors
 * `\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)`.
 */
function convertInlineLinks(s: string): string {
  if (!s.includes('](')) return s;
  const closes = new DelimiterIndex(s, (ch) => ch === ']');
  const parens = new DelimiterIndex(s, (ch) => ch === ')');
  const spaces = new DelimiterIndex(s, (ch) => WS.test(ch));
  const out: string[] = [];
  let i = 0;

  while (i < s.length) {
    if (s[i] === '[') {
      const j = closes.next(i + 1);
      if (j === -1) {
        out.push(s.slice(i));
        break;
      }
      if (j > i + 1 && s[j + 1] === '(') {
        // url: [^)\s]+ — at least one char, ending at the first ")" or
        // whitespace, whichever comes first. Validated with indices only (no
        // slice on failure): a failed attempt over a long shared tail must
        // not copy the tail, or 20k starts × one tail is quadratic in
        // allocation even when the scan itself is not.
        const kParen = parens.next(j + 2);
        if (kParen !== -1 && kParen > j + 2) {
          const sp = spaces.next(j + 2);
          const urlEnd = sp !== -1 && sp < kParen ? sp : kParen;
          if (urlEnd > j + 2) {
            let end = urlEnd;
            // Optional title: \s+"[^"]*" — greedy in the regex, so tried
            // first; if it cannot complete, the group matches empty and ")"
            // must sit right after the url.
            if (end < kParen) {
              let w = end;
              while (w < s.length && WS.test(s[w]!)) w++;
              if (s[w] === '"') {
                let q = w + 1;
                while (q < s.length && s[q] !== '"') q++;
                if (q < s.length) end = q + 1;
              }
            }
            if (s[end] === ')') {
              out.push(s.slice(j + 2, urlEnd));
              i = end + 1;
              continue;
            }
          }
        }
      }
      out.push('[');
      i += 1;
      continue;
    }
    out.push(s[i]!);
    i++;
  }
  return out.join('');
}

/**
 * Delete reference-style link definitions (`[ref]: https://…`) — the lines at
 * the bottom of a document that only the renderer used.
 *
 * Mirrors `/^\s*\[[^\]]+]:\s*\S+.*$/gm`, including its two quirks: the `\s*`
 * after `^` may cross newlines (so a match can start on an earlier blank
 * line), and the url run `\S+` may also cross them. The label is everything
 * to the first `]` and must be non-empty; a `:` must follow it.
 *
 * The whitespace-run lookup is the precomputed `f` index: scanning the run
 * from scratch at every line start was quadratic on a wall of blank lines
 * (60k of them cost 28 s here alone — the run gets rescanned once per line).
 */
function stripReferenceDefinitions(s: string): string {
  if (!s.includes('[') || !s.includes(']')) return s;
  const idx = buildLineIndexes(s);
  const closes = new DelimiterIndex(s, (ch) => ch === ']');
  return rewriteAtLineStarts(s, idx, (i) => {
    const w = idx.f[i]!;
    if (s[w] !== '[') return null;
    const j = closes.next(w + 1);
    if (j === -1 || j === w + 1) return null; // label must be non-empty
    if (s[j + 1] !== ':') return null;
    // `\s*\S+`: whitespace (may cross newlines), then at least one
    // non-whitespace character.
    const u = idx.f[j + 2]!;
    if (u >= s.length || isWsChar(s[u])) return null;
    // `.*$`: the match ends at the first line terminator at or after the url
    // run — `.` excludes \n, \r, \u2028 and \u2029 just like the regex.
    let e = u;
    while (e < s.length && !isLineTerminator(s[e])) e++;
    return { end: e, replace: '' };
  });
}

/**
 * Reference-style links `[text][ref]` keep their text and drop the ref
 * bracket. Mirrors `\[([^\]]+)\]\[[^\]]*]`.
 */
function convertReferenceLinks(s: string): string {
  if (!s.includes('][')) return s;
  const closes = new DelimiterIndex(s, (ch) => ch === ']');
  const out: string[] = [];
  let i = 0;

  while (i < s.length) {
    if (s[i] === '[') {
      const j = closes.next(i + 1);
      if (j === -1) {
        out.push(s.slice(i));
        break;
      }
      if (j > i + 1 && s[j + 1] === '[') {
        const j2 = closes.next(j + 2);
        if (j2 !== -1) {
          out.push(s.slice(i + 1, j));
          i = j2 + 1;
          continue;
        }
      }
      out.push('[');
      i += 1;
      continue;
    }
    out.push(s[i]!);
    i++;
  }
  return out.join('');
}

/**
 * Split one table line into trimmed cells.
 *
 * `\|` is an escaped pipe and stays a literal `|` inside the cell — without
 * this a URL or a code span containing a pipe silently splits a row into two.
 * The optional outer pipes produce an empty cell at each end; exactly those are
 * dropped, which is why the leading/trailing checks look at the pipe rather
 * than at the emptiness (a genuinely empty first column must survive).
 */
function splitCells(line: string): string[] {
  const s = line.trim();
  const cells: string[] = [];
  let cur = '';
  let endsWithPipe = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
      endsWithPipe = false;
      continue;
    }
    if (ch === '|') {
      cells.push(cur);
      cur = '';
      endsWithPipe = true;
      continue;
    }
    cur += ch;
    endsWithPipe = false;
  }
  cells.push(cur);

  if (s.startsWith('|')) cells.shift();
  if (endsWithPipe) cells.pop();
  return cells.map((cell) => cell.trim());
}

/**
 * Is this line shaped like a table row?
 *
 * Either it carries the outer pipes, or it has at least two cells. The second
 * form is what GFM allows; the first is what stops a lone `---` (a horizontal
 * rule, or a setext heading's underline) from being read as a one-column
 * delimiter row and swallowing the paragraph above it.
 */
function isTableRow(line: string): boolean {
  const s = line.trim();
  if (!s) return false;
  const cells = splitCells(s);
  if (!cells.length) return false;
  return s.startsWith('|') || s.endsWith('|') || cells.length >= 2;
}

/** Every cell is `---` / `:---` / `---:` / `:---:` — an alignment row. */
function isSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => SEPARATOR_CELL.test(cell));
}

/** JS line boundaries: `^`/`$` in multiline mode and `.` all treat these as line breaks. */
function isLineTerminator(ch: string | undefined): boolean {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

function isWsChar(ch: string | undefined): boolean {
  return ch !== undefined && WS.test(ch);
}

/**
 * Per-pass line indexes, each O(n) to build and O(1) to query.
 *
 * The line-anchored rules (`^…$` with the `m` flag) were quadratic on
 * whitespace-heavy input: `^\s*(?:---+|…)\s*$` retried at every line start,
 * and each attempt's greedy `\s*` rescanned the whole remaining whitespace run
 * before failing — 60k blank lines cost 11 s, 120k cost 46 s (a clean ×4 per
 * doubling). With these indexes every attempt is O(1): the whitespace run end,
 * the same-character run end, and the largest terminator position at or below
 * any index are all precomputed.
 */
interface LineIndexes {
  /** f[i]: first position ≥ i that is not whitespace (n if none). */
  f: Int32Array;
  /** runEnd[i]: end of the run of the character at i, repeated. */
  runEnd: Int32Array;
  /** termMax[i]: greatest line-terminator position ≤ i, or -1. */
  termMax: Int32Array;
  /** Every position where `^` can match: 0 and just after each terminator. */
  starts: Int32Array;
}

function buildLineIndexes(s: string): LineIndexes {
  const n = s.length;
  const f = new Int32Array(n + 1);
  const runEnd = new Int32Array(n);
  const termMax = new Int32Array(n + 1);
  f[n] = n;
  for (let i = n - 1; i >= 0; i--) f[i] = isWsChar(s[i]) ? f[i + 1]! : i;
  // Runs computed forward so the total is O(n), not O(Σ run²).
  let i = 0;
  while (i < n) {
    const ch = s[i]!;
    let j = i + 1;
    while (j < n && s[j] === ch) j++;
    for (let k = i; k < j; k++) runEnd[k] = j;
    i = j;
  }
  termMax[0] = -1;
  for (let k = 0; k < n; k++) termMax[k + 1] = isLineTerminator(s[k]) ? k : termMax[k]!;
  const starts: number[] = [0];
  for (let k = 0; k < n; k++) if (isLineTerminator(s[k]) && k + 1 < n) starts.push(k + 1);
  return { f, runEnd, termMax, starts: Int32Array.from(starts) };
}

/**
 * Run a line-anchored rewrite with the exact semantics of the global
 * multiline regex engine: attempts happen at every `^` position in order;
 * after a match ending at p, the next attempt is the first line start ≥ p.
 */
function rewriteAtLineStarts(
  s: string,
  idx: LineIndexes,
  tryMatch: (i: number) => { end: number; replace: string } | null,
): string {
  const out: string[] = [];
  let last = 0;
  for (let k = 0; k < idx.starts.length; k++) {
    const i = idx.starts[k]!;
    if (i < last) continue; // consumed by the previous match
    const m = tryMatch(i);
    if (m) {
      out.push(s.slice(last, i), m.replace);
      last = m.end;
    }
  }
  out.push(s.slice(last));
  return out.join('');
}

/**
 * Step 6 — horizontal rules `---` / `***` / `___` (3+ identical chars on a
 * line of their own) are deleted. Mirrors `/^\s*(?:---+|\*\*\*+|___+)\s*$/gm`
 * including its cross-line `\s*`: the rule's leading whitespace run may span
 * blank lines, and the trailing one stops at the greatest line-end position
 * before the record ends (a `$` in multiline mode).
 */
function stripHorizontalRules(s: string): string {
  if (!/[-*_]/.test(s)) return s;
  const idx = buildLineIndexes(s);
  return rewriteAtLineStarts(s, idx, (i) => {
    const w = idx.f[i]!;
    if (w >= s.length) return null;
    const c = s[w]!;
    if (c !== '-' && c !== '*' && c !== '_') return null;
    const r = idx.runEnd[w]!;
    if (r - w < 3) return null;
    // Trailing `\s*$`: the run ends at f[r]; the match ends at the greatest
    // line-end position within [r, f[r]] — f[r] itself when it is a line end
    // or the string end, else the greatest terminator inside the run.
    const e0 = idx.f[r]!;
    if (e0 === s.length) return { end: e0, replace: '' };
    const p = idx.termMax[e0]!;
    return p >= r ? { end: p, replace: '' } : null;
  });
}

/**
 * Step 7 — headings `# Title` become bold. Mirrors
 * `/^\s{0,3}#{1,6}\s+(.*?)\s*#\s*$/gm` with its backtracking order:
 *
 * - at most 3 leading whitespace chars, then 1–6 `#` (a run longer than 6,
 *   or one not followed by whitespace, fails the rule);
 * - `\s+` is greedy and may cross newlines, giving back one char at a time;
 * - the title is lazy, so the shortest title whose tail matches wins;
 * - the tail `\s*#\s*$` reaches the greatest line-end position obtainable by
 *   whitespace, an optional `#` run, then whitespace — which is what eats the
 *   blank line after a heading (the pinned quirk, QUIRKS.md #2).
 */
function convertHeadings(s: string): string {
  if (!s.includes('#')) return s;
  const idx = buildLineIndexes(s);
  return rewriteAtLineStarts(s, idx, (i) => {
    const wsEnd = idx.f[i]!;
    const maxC = Math.min(3, wsEnd - i);
    let h0 = -1;
    for (let c = maxC; c >= 0; c--) {
      if (s[i + c] === '#') {
        h0 = i + c;
        break;
      }
    }
    if (h0 === -1) return null;
    const hashesEnd = idx.runEnd[h0]!;
    if (hashesEnd - h0 > 6) return null;
    if (!isWsChar(s[hashesEnd])) return null; // `\s+` needs ≥1 whitespace
    const titleStartMax = idx.f[hashesEnd]!; // greedy `\s+` consumed to here
    for (let j = titleStartMax; j >= hashesEnd + 1; j--) {
      // `.` excludes line terminators, so the title ends at the first one.
      let e = j;
      while (e < s.length && !isLineTerminator(s[e])) e++;
      for (let t = j; t <= e; t++) {
        const p = headingTailEnd(s, idx, t);
        if (p !== -1) {
          const title = s.slice(j, t).trim();
          return { end: p, replace: `${BOLD}${title}${BOLD}` };
        }
      }
    }
    return null;
  });
}

/** `\s*#\s*$` from q: the greatest reachable line-end position, or -1. */
function headingTailEnd(s: string, idx: LineIndexes, q: number): number {
  let p = idx.f[q]!; // \s*
  if (s[p] === '#') p = idx.runEnd[p]!; // #*
  p = idx.f[p]!; // \s*
  if (p === s.length) return p;
  const term = idx.termMax[p]!;
  return term >= q ? term : -1;
}

/**
 * Step 8 — blockquote markers unwrap. Mirrors `/^\s*>\s?/gm`: the leading
 * whitespace run may span blank lines, and one optional whitespace follows
 * the `>`.
 */
function unwrapBlockquotes(s: string): string {
  if (!s.includes('>')) return s;
  const idx = buildLineIndexes(s);
  return rewriteAtLineStarts(s, idx, (i) => {
    const w = idx.f[i]!;
    if (s[w] !== '>') return null;
    let end = w + 1;
    if (isWsChar(s[end])) end++;
    return { end, replace: '' };
  });
}

/**
 * Step 12 — `*`/`+` list markers become `- `. Mirrors `/^(\s*)[*+]\s+/gm`:
 * the captured indent is the (possibly multi-line) whitespace run, and the
 * marker's trailing `\s+` runs greedily to the next non-whitespace.
 */
function normalizeListMarkers(s: string): string {
  if (!s.includes('*') && !s.includes('+')) return s;
  const idx = buildLineIndexes(s);
  return rewriteAtLineStarts(s, idx, (i) => {
    const w = idx.f[i]!;
    const c = s[w];
    if (c !== '*' && c !== '+') return null;
    if (!isWsChar(s[w + 1])) return null; // `\s+` needs ≥1
    const end = idx.f[w + 1]!;
    return { end, replace: `${s.slice(i, w)}- ` };
  });
}

/**
 * Step 13 — task checkboxes become ☐/☑. Mirrors `/^(\s*-\s+)\[\s]\s+/gm` and
 * `/^(\s*-\s+)\[[xX]\]\s+/gm`, run in that order over the same input.
 */
function convertTaskCheckboxes(s: string, checked: boolean): string {
  if (!s.includes('[')) return s;
  const idx = buildLineIndexes(s);
  return rewriteAtLineStarts(s, idx, (i) => {
    const w = idx.f[i]!;
    if (s[w] !== '-') return null;
    if (!isWsChar(s[w + 1])) return null; // `(\s*-\s+)` needs ≥1 whitespace
    const w2 = idx.f[w + 1]!;
    if (s[w2] !== '[') return null;
    if (checked) {
      const x = s[w2 + 1];
      if ((x !== 'x' && x !== 'X') || s[w2 + 2] !== ']') return null;
    } else if (!isWsChar(s[w2 + 1]) || s[w2 + 2] !== ']') {
      return null;
    }
    if (!isWsChar(s[w2 + 3])) return null; // trailing `\s+` needs ≥1
    const end = idx.f[w2 + 3]!;
    return { end, replace: `${s.slice(i, w2)}${checked ? '☑' : '☐'} ` };
  });
}

/**
 * Turn one table into a block per data row.
 *
 * WhatsApp has no table rendering and no monospace column alignment, so a
 * pasted table arrives as a wall of pipes that wraps at the phone's width and
 * loses which number belonged to which column. Restating each row as its own
 * labelled block is the only form that survives the paste:
 *
 *     *#1*
 *     - Name: iPhone
 *     - Price: 1000
 *
 * The heading uses the `BOLD` sentinel rather than a literal `*`, so step 14
 * emits the asterisks along with every other bold span. Writing `*#1*` here
 * directly would be re-read by step 10's italic rule and shipped as `_#1_`.
 */
function renderTable(
  headers: string[],
  rows: string[][],
  rowLabel: (index: number) => string,
  maxOutputChars: number,
  startChars: number,
  boldDelim: string = BOLD,
): string {
  const blocks: string[] = [];
  let chars = startChars;

  for (const cells of rows) {
    const lines: string[] = [];
    for (let i = 0; i < cells.length; i++) {
      const value = cells[i];
      // An empty cell contributes no line: "- Stock:" with nothing after it
      // reads as missing data rather than as absent data, and a table with a
      // sparse column would otherwise produce a block of blank labels.
      if (!value) continue;
      const label = headers[i] ?? '';
      lines.push(label ? `- ${label}: ${value}` : `- ${value}`);
    }
    // A row whose cells are all empty is a spacer, not a record. It takes no
    // block and no number, so the numbering counts records the reader can see.
    if (!lines.length) continue;
    const heading = rowLabel(blocks.length + 1);
    if (typeof heading !== 'string') {
      throw new ToolkitError(
        'INVALID_INPUT',
        `rowLabel must return a string, got ${typeof heading}.`,
      );
    }
    // The budget is enforced per row, BEFORE the block is assembled: this is
    // the pipeline's amplification point (every column header is repeated
    // once per data row), so a 1 KB header over 100k rows is a 100 MB
    // document and the check must land before the allocation, not after.
    let rowChars = heading.length + 1; // heading + its newline
    for (const line of lines) rowChars += line.length + 1;
    chars += rowChars;
    if (chars > maxOutputChars) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Converted output exceeds the limit of ${maxOutputChars} characters.`,
        { details: { outputChars: chars, maxOutputChars } },
      );
    }
    blocks.push(`${boldDelim}${heading}${boldDelim}\n${lines.join('\n')}`);
  }

  return blocks.join('\n\n');
}

/**
 * Replace every Markdown table in the document with its rendered blocks.
 *
 * Scans line by line rather than with one regex: a table is a multi-line
 * structure whose extent is decided by the delimiter row on the *second* line,
 * which is not something a line-wise filter can know.
 *
 * The output budget is enforced here, per rendered table, because this is the
 * pipeline's only amplification point: every column header is repeated once
 * per data row, so a wide header over many rows is where the output can run
 * away from the input.
 */
function convertTables(
  source: string,
  rowLabel: (index: number) => string,
  maxOutputChars: number,
  boldDelim: string = BOLD,
): string {
  const lines = source.split('\n');
  const out: string[] = [];
  let renderedChars = 0;

  for (let i = 0; i < lines.length; i++) {
    const header = lines[i]!;
    const next = lines[i + 1];

    const looksLikeTable =
      next !== undefined &&
      isTableRow(header) &&
      isTableRow(next) &&
      isSeparatorRow(splitCells(next));

    if (!looksLikeTable) {
      out.push(header);
      continue;
    }

    const headers = splitCells(header);
    const rows: string[][] = [];
    let cursor = i + 2;
    while (cursor < lines.length && isTableRow(lines[cursor]!)) {
      rows.push(splitCells(lines[cursor]!));
      cursor++;
    }

    const rendered = renderTable(headers, rows, rowLabel, maxOutputChars, renderedChars, boldDelim);
    renderedChars += rendered.length;
    if (renderedChars > maxOutputChars) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Converted output exceeds the limit of ${maxOutputChars} characters.`,
        { details: { outputChars: renderedChars, maxOutputChars } },
      );
    }
    // A header-and-delimiter with no data rows carries no information a reader
    // can use, so it leaves nothing behind rather than an empty heading.
    if (rendered) {
      // Blank lines around the blocks so the first heading does not glue itself
      // to the paragraph above; step 16 collapses any excess.
      out.push('', rendered, '');
    }
    i = cursor - 1;
  }

  return out.join('\n');
}

const CARD_SEPARATOR_CELL = /^:?-{3,}:?$/;
const URL_END_MARKERS = ['***', '**', '__', '~~', '*', '_'] as const;

function splitCardCells(line: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let ticks = 0;
  const text = line.trim();
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\\' && text[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (ch === '`') {
      let end = i + 1;
      while (text[end] === '`') end++;
      const run = end - i;
      if (!ticks) ticks = run;
      else if (ticks === run) ticks = 0;
      cell += text.slice(i, end);
      i = end - 1;
    } else if (ch === '|' && !ticks) {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += ch;
    }
  }
  cells.push(cell.trim());
  if (text.startsWith('|')) cells.shift();
  if (text.endsWith('|') && !text.endsWith('\\|')) cells.pop();
  return cells;
}

function parseCardTableHeader(
  line0: string | undefined,
  line1: string | undefined,
): string[] | null {
  if (!line0 || !line1 || !line0.includes('|')) return null;
  const headers = splitCardCells(line0);
  const separators = splitCardCells(line1);
  if (
    headers.length === 0 ||
    headers.length !== separators.length ||
    !separators.every((cell) => CARD_SEPARATOR_CELL.test(cell))
  ) {
    return null;
  }
  return headers;
}

function wrapBoldChat(value: string, delim: string): string {
  // Flatten inner bold spans so headings/labels never emit doubled asterisks.
  const text = value.trim().replace(/\*([^*\n]+)\*/g, '$1');
  return `${delim}${text}${delim}`;
}

function callLabelFn(fn: (index: number) => string, index: number, name: string): string {
  const out = fn(index);
  if (typeof out !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `${name} must return a string, got ${typeof out}.`);
  }
  return out;
}

function checkOutputBudget(chars: number, maxOutputChars: number): void {
  if (chars > maxOutputChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Converted output exceeds the limit of ${maxOutputChars} characters.`,
      { details: { outputChars: chars, maxOutputChars } },
    );
  }
}

interface CardTableConfig {
  rowLabel: (index: number) => string;
  columnLabel: (index: number) => string;
  cardPrefix: string;
  emptyCell: string;
  boldDelim: string;
  maxOutputChars: number;
}

function convertCardTables(source: string, cfg: CardTableConfig): string {
  const lines = source.split('\n');
  const output: string[] = [];
  let chars = 0;

  for (let i = 0; i < lines.length; i++) {
    const headers = parseCardTableHeader(lines[i], lines[i + 1]);
    if (!headers) {
      output.push(lines[i]!);
      continue;
    }
    const rows: string[][] = [];
    i += 2;
    while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|')) {
      // A second header/delimiter pair starts a separate table.
      if (parseCardTableHeader(lines[i], lines[i + 1])) break;
      rows.push(splitCardCells(lines[i++]!));
    }
    i--;

    let rendered: string;
    if (rows.length === 0) {
      rendered = headers.map((h) => wrapBoldChat(h, cfg.boldDelim)).join(' · ');
      chars += rendered.length;
      checkOutputBudget(chars, cfg.maxOutputChars);
    } else if (headers.length === 1 && rows.every((row) => row.length <= 1)) {
      const items: string[] = [wrapBoldChat(headers[0]!, cfg.boldDelim)];
      chars += items[0]!.length;
      for (const row of rows) {
        const line = `• ${row[0] || cfg.emptyCell}`;
        chars += line.length + 1;
        checkOutputBudget(chars, cfg.maxOutputChars);
        items.push(line);
      }
      rendered = items.join('\n');
    } else {
      const blocks: string[] = [];
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!;
        const title = row[0] || callLabelFn(cfg.rowLabel, index + 1, 'rowLabel');
        const heading = `${cfg.cardPrefix}${wrapBoldChat(title, cfg.boldDelim)}`;
        const fields: string[] = [];
        let blockChars = heading.length;
        const colCount = Math.max(headers.length, row.length);
        for (let c = 1; c < colCount; c++) {
          const header = headers[c] || callLabelFn(cfg.columnLabel, c + 1, 'columnLabel');
          const label = header.replace(/^\*([^*]+)\*$/, '$1');
          const value = (row[c] || cfg.emptyCell)
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/\n/g, '\n    ');
          const field = `  • ${wrapBoldChat(`${label}:`, cfg.boldDelim)} ${value}`;
          blockChars += field.length + 1;
          checkOutputBudget(chars + blockChars, cfg.maxOutputChars);
          fields.push(field);
        }
        chars += blockChars + (blocks.length > 0 ? 2 : 0);
        checkOutputBudget(chars, cfg.maxOutputChars);
        blocks.push(fields.length ? `${heading}\n${fields.join('\n')}` : heading);
      }
      rendered = blocks.join('\n\n');
    }
    output.push(rendered);
  }
  return output.join('\n');
}

function findClosingFence(
  text: string,
  from: number,
  fenceChar: string,
  minLen: number,
): { index: number; end: number } | null {
  let pos = from;
  while (pos <= text.length) {
    const nl = text.indexOf('\n', pos);
    const lineEnd = nl < 0 ? text.length : nl;
    let i = pos;
    let spaces = 0;
    while (i < lineEnd && text[i] === ' ' && spaces < 3) {
      i++;
      spaces++;
    }
    let count = 0;
    while (i < lineEnd && text[i] === fenceChar) {
      i++;
      count++;
    }
    if (count >= minLen) {
      while (i < lineEnd && (text[i] === ' ' || text[i] === '\t')) i++;
      if (i === lineEnd) return { index: pos, end: lineEnd };
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  return null;
}

function findClosingBackticks(text: string, from: number, len: number): number {
  let pos = from;
  while (pos < text.length) {
    const idx = text.indexOf('`', pos);
    if (idx < 0) return -1;
    let end = idx + 1;
    while (end < text.length && text[end] === '`') end++;
    if (end - idx === len) return idx;
    pos = end;
  }
  return -1;
}

function shieldCodeChat(text: string, store: (value: string) => string): string {
  const runs = /`+|~{3,}/g;
  const unclosedInline = new Set<number>();
  let output = '';
  let cursor = 0;
  for (let match = runs.exec(text); match !== null; match = runs.exec(text)) {
    const marker = match[0];
    const start = match.index;
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const lineEnd = text.indexOf('\n', runs.lastIndex);
    const info = lineEnd < 0 ? '' : text.slice(runs.lastIndex, lineEnd);
    const fenced =
      marker.length >= 3 &&
      lineEnd >= 0 &&
      /^ {0,3}$/.test(text.slice(lineStart, start)) &&
      !info.includes(marker[0]!);
    let rendered: string;
    let end: number;
    if (fenced) {
      const ending = findClosingFence(text, lineEnd + 1, marker[0]!, marker.length);
      let body = text.slice(lineEnd + 1, ending ? ending.index : text.length);
      if (ending && body.endsWith('\n')) body = body.slice(0, -1);
      rendered = `\`\`\`\n${body}\n\`\`\``;
      end = ending ? ending.end : text.length;
    } else {
      if (marker[0] !== '`' || unclosedInline.has(marker.length)) continue;
      const close = findClosingBackticks(text, runs.lastIndex, marker.length);
      if (close < 0) {
        unclosedInline.add(marker.length);
        continue;
      }
      end = close + marker.length;
      rendered =
        marker.length === 2
          ? `\`\`\`${text.slice(runs.lastIndex, close)}\`\`\``
          : text.slice(start, end);
    }
    output += text.slice(cursor, start) + store(rendered);
    cursor = end;
    runs.lastIndex = end;
  }
  return output + text.slice(cursor);
}

function parseLinkDestination(raw: string): string | null {
  let sp = -1;
  for (let i = 0; i < raw.length; i++) {
    if (WS.test(raw[i]!)) {
      sp = i;
      break;
    }
  }
  let dest = sp < 0 ? raw : raw.slice(0, sp);
  if (!dest) return null;
  if (sp >= 0) {
    let t = sp;
    while (t < raw.length && (raw[t] === ' ' || raw[t] === '\t')) t++;
    const title = raw.slice(t);
    if (
      title.length < 2 ||
      (title[0] !== '"' && title[0] !== "'") ||
      (title[title.length - 1] !== '"' && title[title.length - 1] !== "'")
    ) {
      return null;
    }
  }
  if (dest.startsWith('<')) dest = dest.slice(1);
  if (dest.endsWith('>')) dest = dest.slice(0, -1);
  return dest || null;
}

function shieldLinksChat(text: string, store: (value: string) => string): string {
  if (!text.includes('](')) return text;
  let output = '';
  let cursor = 0;
  let skipUntil = 0;
  for (const match of text.matchAll(/!?\[([^[\]\n]*)\]\(/g)) {
    const idx = match.index;
    if (idx < cursor || idx < skipUntil) continue;
    const start = idx + match[0].length;
    let depth = 1;
    let end = start;
    for (; end < text.length && text[end] !== '\n'; end++) {
      if (text[end] === '\\') {
        end++;
        continue;
      }
      if (text[end] === '(') depth++;
      if (text[end] === ')' && --depth === 0) break;
    }
    if (depth !== 0) {
      skipUntil = end;
      continue;
    }
    const destination = parseLinkDestination(text.slice(start, end));
    if (!destination) continue;
    const name = match[1]!.trim();
    output +=
      text.slice(cursor, idx) +
      (name && name !== destination ? `${name}: ` : '') +
      store(destination);
    cursor = end + 1;
  }
  return output + text.slice(cursor);
}

function isChatHorizontalRule(line: string): boolean {
  let i = 0;
  while (i < line.length && i < 3 && line[i] === ' ') i++;
  const ch = line[i];
  if (ch !== '*' && ch !== '-' && ch !== '_') return false;
  let count = 0;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === ch) count++;
    else if (c !== ' ' && c !== '\t') return false;
  }
  return count >= 3;
}

function restoreShielded(
  text: string,
  prefix: string,
  saved: string[],
  maxOutputChars: number,
): string {
  if (saved.length === 0) {
    checkOutputBudget(text.length, maxOutputChars);
    return text;
  }
  const tokenRe = new RegExp(`${prefix}(\\d+)\x00`, 'g');
  // Resolve saved entries in creation order: a later entry (e.g. a link) can
  // only embed earlier tokens (e.g. code), so a single bottom-up pass resolves
  // inside-out without recursion and enforces maxOutputChars before expansion.
  const resolved = new Array<string>(saved.length);
  for (let i = 0; i < saved.length; i++) {
    const raw = saved[i]!;
    resolved[i] = raw.includes(prefix)
      ? raw.replace(tokenRe, (whole, id: string) => resolved[Number(id)] ?? whole)
      : raw;
  }
  let expandedLen = 0;
  let cursor = 0;
  tokenRe.lastIndex = 0;
  for (let m = tokenRe.exec(text); m !== null; m = tokenRe.exec(text)) {
    expandedLen += m.index - cursor + (resolved[Number(m[1])]?.length ?? m[0].length);
    checkOutputBudget(expandedLen, maxOutputChars);
    cursor = m.index + m[0].length;
  }
  expandedLen += text.length - cursor;
  checkOutputBudget(expandedLen, maxOutputChars);
  return text.replace(tokenRe, (whole, id: string) => resolved[Number(id)] ?? whole);
}

function convertChatMode(
  md: string,
  options: {
    rowLabel: (index: number) => string;
    columnLabel: (index: number) => string;
    tableStyle: MarkdownWhatsappTableStyle;
    horizontalRule: string;
    cardPrefix: string;
    emptyCell: string;
    maxOutputChars: number;
  },
): string {
  const normalized = md.replace(/\r\n?/g, '\n');
  // Pick an unused sentinel namespace in one linear scan so user text like
  // "\x00WA0\x00" is never stripped or corrupted.
  let maxX = -1;
  for (
    let pos = normalized.indexOf('\x00WA');
    pos !== -1;
    pos = normalized.indexOf('\x00WA', pos + 3)
  ) {
    let x = 0;
    while (normalized.charCodeAt(pos + 3 + x) === 88) x++;
    if (x > maxX) maxX = x;
  }
  const prefix = maxX < 0 ? '\x00WA' : `\x00WA${'X'.repeat(maxX + 1)}`;
  const saved: string[] = [];
  const store = (value: string): string => `${prefix}${saved.push(value) - 1}\x00`;

  let text = shieldCodeChat(normalized, store);
  text = shieldLinksChat(text, store);
  text = text.replace(
    /(?:https?:\/\/|www\.)[^\s<>\x00]+/gi,
    (url, offset: number, source: string) => {
      for (const marker of URL_END_MARKERS) {
        if (
          offset >= marker.length &&
          source.startsWith(marker, offset - marker.length) &&
          url.endsWith(marker)
        ) {
          return store(url.slice(0, -marker.length)) + marker;
        }
      }
      return store(url);
    },
  );
  text = text.replace(/\\([\\`*{}[\]()#+.!_>~|-])/g, (_m, literal: string) => store(literal));
  text = text
    .replace(/\*\*\*([^*\n]+)\*\*\*/g, '*_$1_*')
    .replace(/(?<![\p{L}\p{N}_])___([^_\n]+)___(?![\p{L}\p{N}_])/gu, '*_$1_*')
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/(?<![\p{L}\p{N}_])__([^_\n]+)__(?![\p{L}\p{N}_])/gu, '_$1_')
    .replace(/~~([^~\n]+)~~/g, '~$1~');

  text =
    options.tableStyle === 'cards'
      ? convertCardTables(text, {
          rowLabel: options.rowLabel,
          columnLabel: options.columnLabel,
          cardPrefix: options.cardPrefix,
          emptyCell: options.emptyCell,
          boldDelim: '*',
          maxOutputChars: options.maxOutputChars,
        })
      : convertTables(text, options.rowLabel, options.maxOutputChars, '*');

  const lines = text.split('\n');
  const output: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    const heading = headingText(line);
    if (heading) {
      line = wrapBoldChat(heading, '*');
    } else if (
      line.trim() &&
      !line.includes(prefix) &&
      /^ {0,3}(?:={3,}|-{3,})[ \t]*$/.test(lines[i + 1] ?? '')
    ) {
      line = wrapBoldChat(line, '*');
      i++;
    } else if (isChatHorizontalRule(line)) {
      line = options.horizontalRule;
    } else {
      line = line
        .replace(
          /^(\s*)[-+*][ \t]+\[([ xX])\][ \t]+/,
          (_m, indent: string, check: string) => `${indent}${check === ' ' ? '☐' : '☑'} `,
        )
        .replace(/^(\s*)[-+*][ \t]+/, '$1• ')
        .replace(/^(\s*)(\d+)\)[ \t]+/, '$1$2. ')
        .replace(/^ {0,3}(?:>[ \t]*)+/, '> ');
    }
    output.push(trimBlanksEnd(line));
  }

  return restoreShielded(output.join('\n'), prefix, saved, options.maxOutputChars);
}

const isBlank = (char: string | undefined): boolean => char === ' ' || char === '\t';

// A loop instead of /[ \t]+$/, which backtracks quadratically on long blank runs.
function trimBlanksEnd(line: string): string {
  let end = line.length;
  while (end > 0 && isBlank(line[end - 1])) end--;
  return line.slice(0, end);
}

// The text of an ATX heading without its optional closing `#` run, or ''.
function headingText(line: string): string {
  const open = /^ {0,3}#{1,6}[ \t]/.exec(line);
  if (!open) return '';
  let start = open[0].length;
  while (isBlank(line[start])) start++;
  const body = trimBlanksEnd(line.slice(start));
  let cut = body.length;
  while (body[cut - 1] === '#') cut--;
  return cut < body.length && isBlank(body[cut - 1]) ? trimBlanksEnd(body.slice(0, cut)) : body;
}

function collapsedNewlineLength(s: string, from: number, to: number): number {
  let len = 0;
  let nlRun = 0;
  for (let i = from; i < to; i++) {
    if (s.charCodeAt(i) === 10) {
      nlRun++;
      if (nlRun <= 2) len++;
    } else {
      nlRun = 0;
      len++;
    }
  }
  return len;
}

/** Convert a Markdown document to WhatsApp-flavoured text. */
export function markdownToWhatsapp(md: string, options?: MarkdownToWhatsappOptions): string {
  requireString(md, 'md');
  const limits = resolveLegacyLimits(options, 'markdownToWhatsapp');
  const rowLabel = options?.rowLabel === undefined ? defaultRowLabel : options.rowLabel;
  if (typeof rowLabel !== 'function') {
    throw new ToolkitError('INVALID_INPUT', `rowLabel must be a function, got ${typeof rowLabel}.`);
  }
  const columnLabel = options?.columnLabel === undefined ? defaultRowLabel : options.columnLabel;
  if (typeof columnLabel !== 'function') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `columnLabel must be a function, got ${typeof columnLabel}.`,
    );
  }
  const mode: MarkdownWhatsappMode = options?.mode === undefined ? 'default' : options.mode;
  if (mode !== 'default' && mode !== 'chat') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `mode must be "default" or "chat", got ${formatInvalidValue(mode)}.`,
    );
  }
  const tableStyle: MarkdownWhatsappTableStyle =
    options?.tableStyle === undefined ? (mode === 'chat' ? 'cards' : 'blocks') : options.tableStyle;
  if (tableStyle !== 'blocks' && tableStyle !== 'cards') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `tableStyle must be "blocks" or "cards", got ${formatInvalidValue(tableStyle)}.`,
    );
  }
  const horizontalRule =
    options?.horizontalRule === undefined ? '──────────' : options.horizontalRule;
  if (typeof horizontalRule !== 'string') {
    throw new ToolkitError('INVALID_INPUT', 'horizontalRule must be a string.');
  }
  const cardPrefix = options?.cardPrefix === undefined ? '📋 ' : options.cardPrefix;
  if (typeof cardPrefix !== 'string') {
    throw new ToolkitError('INVALID_INPUT', 'cardPrefix must be a string.');
  }
  const emptyCell = options?.emptyCell === undefined ? '—' : options.emptyCell;
  if (typeof emptyCell !== 'string') {
    throw new ToolkitError('INVALID_INPUT', 'emptyCell must be a string.');
  }
  if (options?.maxOutputChars !== undefined) {
    validatePositive('maxOutputChars', options.maxOutputChars);
  }
  const outputBudget =
    options?.maxOutputChars !== undefined
      ? options.limits?.maxOutputChars !== undefined
        ? Math.min(limits.maxOutputChars, options.maxOutputChars)
        : options.maxOutputChars
      : limits.maxOutputChars;

  if (!md) return '';
  enforceCharLimit(md, limits.maxInputChars);

  if (mode === 'chat') {
    return convertChatMode(md, {
      rowLabel,
      columnLabel,
      tableStyle,
      horizontalRule,
      cardPrefix,
      emptyCell,
      maxOutputChars: outputBudget,
    });
  }

  // 0. Strip sentinel-range control characters from the input so a pasted
  // U+0001–U+0005 cannot flip the parity of the placeholders below.
  let s = md.replace(SENTINELS, '');

  // 1. Pull out fenced and inline code so we don't transform their contents
  const codeBlocks: string[] = [];
  s = s.replace(/```([\s\S]*?)```/g, (_m: string, body: string): string => {
    codeBlocks.push(body);
    return CODEB + (codeBlocks.length - 1) + CODEB;
  });
  const inlineCodes: string[] = [];
  s = s.replace(/`([^`\n]+)`/g, (_m: string, body: string): string => {
    inlineCodes.push(body);
    return CODEI + (inlineCodes.length - 1) + CODEI;
  });

  // 1b. Autolinks are angle-bracket links, not HTML tags. Unwrap them before
  // HTML stripping (code spans/fences were already pulled out above), or
  // `<https://example.com>` is deleted by the tag rule below.
  s = unwrapAutolinks(s);

  // 2. Strip HTML tags (divs, spans, etc.) - keep their text content
  s = stripHtmlTags(s);

  // 3. Strip images entirely (WhatsApp can't embed)
  s = stripImages(s);

  // 4. Links: WhatsApp auto-links bare URLs, so output the URL only
  // (no text/url duplication and no markdown brackets).
  // [text](url) -> url
  s = convertInlineLinks(s);
  // Reference-style [text][ref] - drop the ref bracket and keep the text;
  // bare reference labels [ref]: url at the bottom are stripped.
  s = stripReferenceDefinitions(s);
  s = convertReferenceLinks(s);

  // 5. Tables: one labelled block per data row (or card layout when opted in).
  // Runs here — after links and images, before the inline emphasis rules — so
  // a cell's own Markdown is still converted normally once it has been moved
  // into its block.
  s =
    tableStyle === 'cards'
      ? convertCardTables(s, {
          rowLabel,
          columnLabel,
          cardPrefix,
          emptyCell,
          boldDelim: BOLD,
          maxOutputChars: outputBudget,
        })
      : convertTables(s, rowLabel, outputBudget);

  // 6. Strip horizontal rules
  s = stripHorizontalRules(s);

  // 7. Headings: '# Title' -> '*Title*' (bold). Use placeholder for safety.
  s = convertHeadings(s);

  // 8. Blockquotes: '> text' -> '> text' (WhatsApp shows it as plain text)
  // Leave as-is; just unwrap leading '> ' so it reads naturally
  s = unwrapBlockquotes(s);

  // 9. Bold: **x** or __x__ -> placeholder so we don't double-process
  s = s.replace(
    /\*\*([^*\n][^*\n]*?)\*\*/g,
    (_m: string, body: string): string => `${BOLD}${body}${BOLD}`,
  );
  s = s.replace(
    /__([^_\n][^_\n]*?)__/g,
    (_m: string, body: string): string => `${BOLD}${body}${BOLD}`,
  );

  // 10. Italic: *x* or _x_ -> placeholder.
  // Note: avoid matching across newlines or empty bodies; require non-space adjacency.
  s = s.replace(
    /(^|[^*\w])\*([^\s*][^*\n]*?[^\s*]|[^\s*])\*(?!\w)/g,
    (_m: string, pre: string, body: string): string => `${pre}${ITAL}${body}${ITAL}`,
  );
  s = s.replace(
    /(^|[^_\w])_([^\s_][^_\n]*?[^\s_]|[^\s_])_(?!\w)/g,
    (_m: string, pre: string, body: string): string => `${pre}${ITAL}${body}${ITAL}`,
  );

  // 11. Strikethrough: ~~text~~ -> placeholder (WA uses single ~)
  s = s.replace(
    /~~([^~\n]+?)~~/g,
    (_m: string, body: string): string => `${STRIKE}${body}${STRIKE}`,
  );

  // 12. Ordered lists: keep "1. " etc. WhatsApp keeps them as plain text.
  // Unordered lists with *, + -> '- ' (WhatsApp accepts '- ')
  s = normalizeListMarkers(s);

  // 13. Task list checkboxes [ ] / [x] -> Unicode boxes
  s = convertTaskCheckboxes(s, false);
  // Toolkit fix: the original was `\[xX]\s+` — `xX`
  // are two literal characters, not a class, and there is no closing bracket,
  // so the rule only ever matched the literal line "- [xX] ..." and real
  // "- [x] done" shipped untouched. The scanner below requires the closing
  // bracket, which is the documented divergence (QUIRKS.md #5).
  s = convertTaskCheckboxes(s, true);

  // 14. Convert placeholders back to WhatsApp markers
  s = s
    .split(BOLD)
    .map((part: string, i: number): string => (i % 2 === 1 ? `*${part}*` : part))
    .join('');
  s = s
    .split(ITAL)
    .map((part: string, i: number): string => (i % 2 === 1 ? `_${part}_` : part))
    .join('');
  s = s
    .split(STRIKE)
    .map((part: string, i: number): string => (i % 2 === 1 ? `~${part}~` : part))
    .join('');

  // 15. Restore code. The budget is checked BEFORE the expansion allocates:
  // every placeholder is about to be replaced by its body plus backticks, and
  // the bodies were pulled out of `s` at step 1 — the restored document can be
  // far larger than the string being replaced into. The count is over the
  // ACTUAL placeholder occurrences in `s` (reconciling placeholder removal and
  // Step 16's trim + newline collapse so exact-budget valid outputs never
  // false-fail while amplifying expansions still abort before allocation).
  let trimStart = 0;
  while (trimStart < s.length && WS.test(s[trimStart] ?? '')) trimStart++;
  let trimEnd = s.length;
  while (trimEnd > trimStart && WS.test(s[trimEnd - 1] ?? '')) trimEnd--;
  if (trimStart === trimEnd) return '';

  const inlineRe = new RegExp(`${CODEI}(\\d+)${CODEI}`, 'g');
  const blockRe = new RegExp(`${CODEB}(\\d+)${CODEB}`, 'g');
  const codeRe = new RegExp(`${CODEI}(\\d+)${CODEI}|${CODEB}(\\d+)${CODEB}`, 'g');
  codeRe.lastIndex = trimStart;
  let cursor = trimStart;
  let expansionChars = 0;
  const throwBudgetExceeded = (chars: number): never => {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Converted output exceeds the limit of ${outputBudget} characters.`,
      { details: { outputChars: chars, maxOutputChars: outputBudget } },
    );
  };
  for (
    let match = codeRe.exec(s);
    match !== null && match.index < trimEnd;
    match = codeRe.exec(s)
  ) {
    expansionChars += collapsedNewlineLength(s, cursor, match.index);
    if (expansionChars > outputBudget) throwBudgetExceeded(expansionChars);
    if (match[1] !== undefined) {
      const body = inlineCodes[Number(match[1])] ?? 'undefined';
      expansionChars +=
        2 + (body.includes('\n\n\n') ? collapsedNewlineLength(body, 0, body.length) : body.length);
    } else {
      const body = codeBlocks[Number(match[2])] ?? 'undefined';
      expansionChars +=
        6 + (body.includes('\n\n\n') ? collapsedNewlineLength(body, 0, body.length) : body.length);
    }
    if (expansionChars > outputBudget) throwBudgetExceeded(expansionChars);
    cursor = match.index + match[0].length;
  }
  expansionChars += collapsedNewlineLength(s, cursor, trimEnd);
  if (expansionChars > outputBudget) throwBudgetExceeded(expansionChars);
  s = s.replace(inlineRe, (_m: string, idx: string): string => `\`${inlineCodes[+idx]}\``);
  s = s.replace(blockRe, (_m: string, idx: string): string => `\`\`\`${codeBlocks[+idx]}\`\`\``);

  // 16. Collapse 3+ blank lines into 2
  s = s.replace(/\n{3,}/g, '\n\n').trim();

  if (s.length > outputBudget) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Converted output exceeds the limit of ${outputBudget} characters.`,
      { details: { outputChars: s.length, maxOutputChars: outputBudget } },
    );
  }

  return s;
}
