/**
 * Markdown → WhatsApp conversion.
 *
 * Ported verbatim from Toolbay's `packages/shared/src/markdown-whatsapp.ts`
 * (see PROVENANCE.md); the only Toolkit addition is the input-size guard in
 * `markdownToWhatsapp` itself. The conversion is a fixed pipeline over the
 * whole document. Order matters and is commented step by step; the two places
 * it is easy to break are the placeholder sentinels (see `BOLD` and friends)
 * and the table step, which is the only step that rewrites across lines.
 *
 * Locale-neutral by contract: the table row heading comes from the caller's
 * `rowLabel`, never from a built-in string, so an Arabic document never gets
 * an English "Item 3" in the middle of it.
 */
import { ToolkitError } from '@leviro/toolkit-core';

/**
 * Placeholder sentinels: U+0001–U+0005, written as escapes.
 *
 * They mark "this span is already decided" so a later step cannot reprocess it
 * — e.g. a heading becomes bold at step 7, and step 9's `**x**` rule must not
 * then see it. They are characters a user cannot type, so a pasted document
 * can never contain one and be mistaken for a marker we placed.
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

/** A delimiter cell: `---`, `:---`, `---:`, `:---:`, down to a single dash. */
const SEPARATOR_CELL = /^:?-+:?$/;

export interface MarkdownToWhatsappOptions {
  /**
   * Heading for each table row's block, given the row's 1-based position —
   * e.g. `(n) => \`Item ${n}\`` or `(n) => \`البند ${n}\``.
   *
   * Required, with no fallback: this string is rendered into the user's own
   * output, a pure package has no locale, and a default would quietly put one
   * language in the middle of a document written in another.
   */
  rowLabel: (index: number) => string;
  /**
   * Reject inputs longer than this many characters before processing.
   * Defaults to 5,000,000 (the toolkit-text input budget). The pipeline is
   * many linear scans plus sentinel splitting; unbounded input on a phone is
   * a frozen tab.
   */
  maxChars?: number;
}

/** Default input budget for toolkit-text functions (PACKAGE-MATRIX §4). */
export const DEFAULT_MAX_CHARS = 5_000_000;

/** Shared input guard: one typed error, one budget, every entry point. */
export function enforceCharLimit(text: string, maxChars: number = DEFAULT_MAX_CHARS): void {
  if (text.length > maxChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Input of ${text.length} characters exceeds the limit of ${maxChars}.`,
      { details: { length: text.length, maxChars } },
    );
  }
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
 *     *Item 1*
 *     - Name: iPhone
 *     - Price: 1000
 *
 * The heading uses the `BOLD` sentinel rather than a literal `*`, so step 14
 * emits the asterisks along with every other bold span. Writing `*Item 1*`
 * here directly would be re-read by step 10's italic rule and shipped as
 * `_Item 1_`.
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
    blocks.push(`${BOLD}${rowLabel(blocks.length + 1)}${BOLD}\n${lines.join('\n')}`);
  }

  return blocks.join('\n\n');
}

/**
 * Replace every Markdown table in the document with its rendered blocks.
 *
 * Scans line by line rather than with one regex: a table is a multi-line
 * structure whose extent is decided by the delimiter row on the *second* line,
 * which is not something a line-wise filter can know.
 */
function convertTables(source: string, rowLabel: (index: number) => string): string {
  const lines = source.split('\n');
  const out: string[] = [];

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
export function markdownToWhatsapp(md: string, options: MarkdownToWhatsappOptions): string {
  const { rowLabel, maxChars } = options;
  if (!md) return '';
  enforceCharLimit(md, maxChars);
  let s = md;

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
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, '');

  // 3. Strip images entirely (WhatsApp can't embed)
  s = s.replace(/!\[[^\]]*]\([^)]*\)/g, '');

  // 4. Links: WhatsApp auto-links bare URLs, so output the URL only
  // (no text/url duplication and no markdown brackets).
  // [text](url) -> url
  s = s.replace(
    /\[([^\]]+)]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (_m: string, _text: string, url: string): string => url,
  );
  // <https://example.com> -> https://example.com
  s = s.replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1');
  // Reference-style [text][ref] - drop the ref bracket and keep the text;
  // bare reference labels [ref]: url at the bottom are stripped.
  s = s.replace(/^\s*\[[^\]]+]:\s*\S+.*$/gm, '');
  s = s.replace(/\[([^\]]+)]\[[^\]]*]/g, '$1');

  // 5. Tables: one labelled block per data row. Runs here — after links and
  // images, before the inline emphasis rules — so a cell's own Markdown is
  // still converted normally once it has been moved into its block.
  s = convertTables(s, rowLabel);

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

  return s;
}
