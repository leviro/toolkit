/**
 * Markdown → WhatsApp conversion.
 *
 * Ported from Toolbay's `packages/shared/src/markdown-whatsapp.ts`
 * (see PROVENANCE.md); the Toolkit additions are the input/output budgets,
 * the option validation, sentinel sanitisation, and the linear scanners that
 * replaced the pipeline's four quadratic regexes. The conversion is a fixed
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
 * input costs O(n) instead of O(n²). The emphasis rules stay regexes: their
 * body classes exclude the terminator, so their scans are bounded by the
 * distance to the next `*`/`_`/newline and cannot blow up.
 */
import { ToolkitError } from '@leviro/toolkit-core';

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

/** Default input budget for toolkit-text functions (PACKAGE-MATRIX §4). */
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

export interface MarkdownToWhatsappOptions {
  /**
   * Heading for each table row's block, given the row's 1-based position —
   * e.g. `(n) => \`Item ${n}\`` or `(n) => \`البند ${n}\``.
   *
   * Optional; the default `defaultRowLabel` is locale-neutral (`#1`). Any
   * value is rendered into the user's own output, so a pure package ships no
   * language of its own.
   */
  rowLabel?: (index: number) => string;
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
}

/** Shared input guard: one typed error, one budget, every entry point. */
export function enforceCharLimit(text: string, maxChars: number = DEFAULT_MAX_CHARS): void {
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
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${name} must be a positive finite number, got ${String(value)}.`,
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
 */
function stripReferenceDefinitions(s: string): string {
  if (!s.includes('[') || !s.includes(']')) return s;
  const closes = new DelimiterIndex(s, (ch) => ch === ']');
  const out: string[] = [];
  let i = 0;

  while (i < s.length) {
    // i is a line start; the regex's ^ matches there (or at string start).
    let w = i;
    while (w < s.length && WS.test(s[w]!)) w++;

    let matched = false;
    if (w < s.length && s[w] === '[') {
      const j = closes.next(w + 1);
      if (j !== -1 && j > w + 1 && s[j + 1] === ':') {
        let u = j + 2;
        while (u < s.length && WS.test(s[u]!)) u++;
        if (u < s.length && !WS.test(s[u]!)) {
          let e = u;
          while (e < s.length && s[e] !== '\n') e++;
          // The match — leading whitespace run included — is deleted.
          i = e;
          matched = true;
        }
      }
    }
    if (matched) continue;

    // No match on this line start: emit the line, newline included.
    let e = i;
    while (e < s.length && s[e] !== '\n') e++;
    if (e < s.length) {
      out.push(s.slice(i, e + 1));
      i = e + 1;
    } else {
      out.push(s.slice(i));
      break;
    }
  }
  return out.join('');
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
): string {
  const blocks: string[] = [];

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
    blocks.push(`${BOLD}${heading}${BOLD}\n${lines.join('\n')}`);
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

    const rendered = renderTable(headers, rows, rowLabel);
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

/** Convert a Markdown document to WhatsApp-flavoured text. */
export function markdownToWhatsapp(md: string, options?: MarkdownToWhatsappOptions): string {
  const { rowLabel = defaultRowLabel, maxChars, maxOutputChars } = options ?? {};
  if (typeof rowLabel !== 'function') {
    throw new ToolkitError('INVALID_INPUT', `rowLabel must be a function, got ${typeof rowLabel}.`);
  }
  validatePositive('maxChars', maxChars ?? DEFAULT_MAX_CHARS);
  const outputBudget = maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
  validatePositive('maxOutputChars', outputBudget);

  if (!md) return '';
  enforceCharLimit(md, maxChars);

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

  // 5. Tables: one labelled block per data row. Runs here — after links and
  // images, before the inline emphasis rules — so a cell's own Markdown is
  // still converted normally once it has been moved into its block.
  s = convertTables(s, rowLabel, outputBudget);

  // 6. Strip horizontal rules
  s = s.replace(/^\s*(?:---+|\*\*\*+|___+)\s*$/gm, '');

  // 7. Headings: '# Title' -> '*Title*' (bold). Use placeholder for safety.
  s = s.replace(
    /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/gm,
    (_m: string, title: string): string => `${BOLD}${title.trim()}${BOLD}`,
  );

  // 8. Blockquotes: '> text' -> '> text' (WhatsApp shows it as plain text)
  // Leave as-is; just unwrap leading '> ' so it reads naturally
  s = s.replace(/^\s*>\s?/gm, '');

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
  s = s.replace(/^(\s*)[*+]\s+/gm, '$1- ');

  // 13. Task list checkboxes [ ] / [x] -> Unicode boxes
  s = s.replace(/^(\s*-\s+)\[\s]\s+/gm, '$1☐ ');
  // Toolkit fix during extraction: Toolbay's original was `\[xX]\s+` — `xX`
  // are two literal characters, not a class, and there is no closing bracket,
  // so the rule only ever matched the literal line "- [xX] ..." and real
  // "- [x] done" shipped untouched. `\[\s]` above works by accident because
  // the class there happens to contain the closing bracket.
  s = s.replace(/^(\s*-\s+)\[[xX]\]\s+/gm, '$1☑ ');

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

  // 15. Restore code
  s = s.replace(
    new RegExp(`${CODEI}(\\d+)${CODEI}`, 'g'),
    (_m: string, idx: string): string => `\`${inlineCodes[+idx]}\``,
  );
  s = s.replace(
    new RegExp(`${CODEB}(\\d+)${CODEB}`, 'g'),
    (_m: string, idx: string): string => `\`\`\`${codeBlocks[+idx]}\`\`\``,
  );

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
