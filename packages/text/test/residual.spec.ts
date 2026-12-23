/**
 * Residual-finding regressions (second hardening pass):
 * 1. The line-anchored rules (`^\s*…` horizontal rules, headings, blockquotes,
 *    list markers, task checkboxes) were quadratic on whitespace/newline-heavy
 *    input: every line start's greedy `\s*` rescanned the whole remaining
 *    whitespace run before failing. Measured pre-fix: 60k blank lines + 'x'
 *    = 11.4 s, 120k = 46.5 s (×4 per doubling); list rule 9.3 s; blockquote
 *    2.9 s; multiline heading 2.4 s.
 * 2. Output budgets enforced BEFORE the table render and the code-placeholder
 *    expansion allocate.
 *
 * The differential harness below is the pre-fix pipeline verbatim (regex steps
 * 6–13 included), so the scanners must agree with it byte-for-byte.
 */
import { describe, expect, it } from 'vitest';
import { markdownToWhatsapp } from '../src/markdown-whatsapp.js';

const label = (n: number) => `Item ${n}`;
const convert = (md: string) => markdownToWhatsapp(md, { rowLabel: label });

function legacySteps234(md: string): string {
  let s = md;
  // Test-harness only: this mirrors the LEGACY regex verbatim for
  // differential comparison, and its output is WhatsApp plain text, never
  // HTML — a `<script` without `>` survives as literal characters the
  // recipient's chat app renders as text. The production scanner
  // (stripHtmlTags) has the same behaviour, pinned as a quirk in QUIRKS.md.
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, ''); // codeql[js/incomplete-multi-character-sanitization]
  s = s.replace(/!\[[^\]]*]\([^)]*\)/g, '');
  s = s.replace(
    /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (_m: string, _text: string, url: string): string => url,
  );
  s = s.replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1');
  s = s.replace(/^\s*\[[^\]]+]:\s*\S+.*$/gm, '');
  s = s.replace(/\[([^\]]+)\]\[[^\]]*]/g, '$1');
  return s;
}

function legacyMarkdown(md: string, rowLabel: (n: number) => string): string {
  const BOLD = '\u0001',
    ITAL = '\u0002',
    STRIKE = '\u0003',
    CODEI = '\u0004',
    CODEB = '\u0005';
  let s = md;
  const codeBlocks: string[] = [];
  s = s.replace(/```([\s\S]*?)```/g, (_m, body) => {
    codeBlocks.push(body);
    return CODEB + (codeBlocks.length - 1) + CODEB;
  });
  const inlineCodes: string[] = [];
  s = s.replace(/`([^`\n]+)`/g, (_m, body) => {
    inlineCodes.push(body);
    return CODEI + (inlineCodes.length - 1) + CODEI;
  });
  s = legacySteps234(s);

  const splitCells = (line: string): string[] => {
    const t = line.trim();
    const cells: string[] = [];
    let cur = '';
    let endsWithPipe = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (ch === '\\' && t[i + 1] === '|') {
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
    if (t.startsWith('|')) cells.shift();
    if (endsWithPipe) cells.pop();
    return cells.map((c) => c.trim());
  };
  const isTableRow = (line: string): boolean => {
    const t = line.trim();
    if (!t) return false;
    const cells = splitCells(t);
    if (!cells.length) return false;
    return t.startsWith('|') || t.endsWith('|') || cells.length >= 2;
  };
  const isSep = (cells: string[]) => cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
  const lines = s.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i]!;
    const next = lines[i + 1];
    const looks =
      next !== undefined && isTableRow(header) && isTableRow(next) && isSep(splitCells(next));
    if (!looks) {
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
    const blocks: string[] = [];
    for (const cells of rows) {
      const bl: string[] = [];
      for (let ci = 0; ci < cells.length; ci++) {
        const value = cells[ci];
        if (!value) continue;
        const hl = headers[ci] ?? '';
        bl.push(hl ? `- ${hl}: ${value}` : `- ${value}`);
      }
      if (!bl.length) continue;
      blocks.push(`${BOLD}${rowLabel(blocks.length + 1)}${BOLD}\n${bl.join('\n')}`);
    }
    const rendered = blocks.join('\n\n');
    if (rendered) out.push('', rendered, '');
    i = cursor - 1;
  }
  s = out.join('\n');

  // Steps 6–13: the ORIGINAL regexes, quadratic and all.
  s = s.replace(/^\s*(?:---+|\*\*\*+|___+)\s*$/gm, '');
  s = s.replace(
    /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/gm,
    (_m, title) => `${BOLD}${title.trim()}${BOLD}`,
  );
  s = s.replace(/^\s*>\s?/gm, '');
  s = s.replace(/\*\*([^*\n][^*\n]*?)\*\*/g, (_m, body) => `${BOLD}${body}${BOLD}`);
  s = s.replace(/__([^_\n][^_\n]*?)__/g, (_m, body) => `${BOLD}${body}${BOLD}`);
  s = s.replace(
    /(^|[^*\w])\*([^\s*][^*\n]*?[^\s*]|[^\s*])\*(?!\w)/g,
    (_m, pre, body) => `${pre}${ITAL}${body}${ITAL}`,
  );
  s = s.replace(
    /(^|[^_\w])_([^\s_][^_\n]*?[^\s_]|[^\s_])_(?!\w)/g,
    (_m, pre, body) => `${pre}${ITAL}${body}${ITAL}`,
  );
  s = s.replace(/~~([^~\n]+?)~~/g, (_m, body) => `${STRIKE}${body}${STRIKE}`);
  s = s.replace(/^(\s*)[*+]\s+/gm, '$1- ');
  s = s.replace(/^(\s*-\s+)\[\s]\s+/gm, '$1☐ ');
  s = s.replace(/^(\s*-\s+)\[[xX]\]\s+/gm, '$1☑ ');
  s = s
    .split(BOLD)
    .map((p, i) => (i % 2 === 1 ? `*${p}*` : p))
    .join('');
  s = s
    .split(ITAL)
    .map((p, i) => (i % 2 === 1 ? `_${p}_` : p))
    .join('');
  s = s
    .split(STRIKE)
    .map((p, i) => (i % 2 === 1 ? `~${p}~` : p))
    .join('');
  s = s.replace(new RegExp(`${CODEI}(\\d+)${CODEI}`, 'g'), (_m, idx) => `\`${inlineCodes[+idx]}\``);
  s = s.replace(
    new RegExp(`${CODEB}(\\d+)${CODEB}`, 'g'),
    (_m, idx) => `\`\`\`${codeBlocks[+idx]}\`\`\``,
  );
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

describe('markdownToWhatsapp — residual quadratic elimination (whitespace-heavy)', () => {
  it('60k blank lines + text is fast (horizontal-rule rule was 11.4 s)', () => {
    const t = performance.now();
    const out = convert(`${'\n'.repeat(60_000)}x`);
    const ms = performance.now() - t;
    expect(out).toBe('x');
    expect(ms).toBeLessThan(400);
  });

  it('scaling is linear: doubling the input does not quadruple the time', () => {
    const small = `${'\n'.repeat(40_000)}x`;
    const large = `${'\n'.repeat(80_000)}x`;
    convert(small); // warm up
    const t1 = performance.now();
    convert(small);
    const t2 = performance.now();
    convert(large);
    const t3 = performance.now();
    // ×4 would be the old quadratic behaviour; allow ×3.5 for noise. The
    // floor absorbs machine noise on the small input (a slow laptop measured
    // 57ms for the large one against the old 50ms floor); the old quadratic
    // behaviour cost ~5s here, so any floor under a second still catches it.
    expect(t3 - t2).toBeLessThan(Math.max(3.5 * (t2 - t1), 200));
  });

  it('list markers over 60k blank lines (was 9.3 s)', () => {
    const t = performance.now();
    const out = convert(`${'\n'.repeat(60_000)}* a`);
    expect(performance.now() - t).toBeLessThan(400);
    expect(out).toBe('- a');
  });

  it('task checkboxes over 60k blank lines', () => {
    const t = performance.now();
    const out = convert(`${'\n'.repeat(60_000)}- [ ] task`);
    expect(performance.now() - t).toBeLessThan(400);
    // The capture `(\s*-\s+)` includes the dash and its whitespace.
    expect(out).toBe('- ☐ task');
  });

  it('multiline heading whose \\s+ crosses 40k blank lines (was 2.4 s)', () => {
    const t = performance.now();
    const out = convert(`#${'\n '.repeat(20_000)}x`);
    expect(performance.now() - t).toBeLessThan(400);
    expect(out).toBe('*x*');
  });

  it('heading over a 200k-space run', () => {
    const t = performance.now();
    const out = convert(`# ${' '.repeat(200_000)}a b`);
    expect(performance.now() - t).toBeLessThan(400);
    expect(out).toBe('*a b*');
  });

  it('horizontal rules: 10 blocks of blank lines + spaces + dash runs', () => {
    // Every line start in each block resolves to the same distant dash run —
    // the case the precomputed run-end index exists for.
    const doc = `${'\n'.repeat(5_000)}${' '.repeat(5_000)}${'-'.repeat(5_000)}x\n`.repeat(10);
    const t = performance.now();
    convert(doc);
    expect(performance.now() - t).toBeLessThan(600);
  });

  it('a wall of 200k backticks (fence extraction) stays linear', () => {
    const t = performance.now();
    convert('`'.repeat(200_000));
    expect(performance.now() - t).toBeLessThan(600);
  });
});

describe('markdownToWhatsapp — differential equivalence on whitespace-heavy input', () => {
  const corpus = [
    '# a   \n',
    '# a\n\nb',
    '# \n\nx',
    '#a',
    '#   a   #   ',
    '###### deep ###',
    '####### seven',
    '---\nx',
    '---\n\nx',
    '***\n',
    '___  \n',
    '--\nx',
    '--- x',
    '> a\n> b',
    '\n\n> x',
    '>x',
    '* a\n+ b\n- c',
    '*\ta',
    '* \n x',
    '- [ ] task\n- [x] done\n- [X] other',
    '-[ ] nospace',
    '- [ ]\nx',
    '# T\n\n| A |\n|---|\n| 1 |',
    '  # indented heading',
    '\t# tab heading',
    '# trailing ws   \n\ntext',
    '---\r\nx',
    '# a\r# b',
    '> \rx',
    'a\n\n\n---\n\n\nb',
    '# h1\n---\n# h2\n***\n# h3',
    '- a\n- [ ] b\n  - [x] c',
    '   * indented list\n   + plus',
    '# spaced # trailing hashes #',
    '\n# after leading blanks',
  ];

  it('matches the legacy regex pipeline on the whitespace-heavy corpus', () => {
    for (const frag of corpus) {
      expect(convert(frag), JSON.stringify(frag)).toBe(legacyMarkdown(frag, label));
    }
  });

  it('matches on 400 seeded random whitespace-soup documents', () => {
    let seed = 0x51ed270b;
    const rand = (): number => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const alphabet = [
      '[',
      ']',
      '(',
      ')',
      '!',
      '<',
      '>',
      'a',
      ' ',
      '\n',
      '|',
      '-',
      '#',
      '`',
      '*',
      '\\',
      '"',
      ':',
      '\t',
      '\r',
      '_',
      '~',
      '.',
    ];
    for (let doc = 0; doc < 400; doc++) {
      const len = 5 + Math.floor(rand() * 70);
      let s = '';
      for (let i = 0; i < len; i++) s += alphabet[Math.floor(rand() * alphabet.length)];
      expect(convert(s), JSON.stringify(s)).toBe(legacyMarkdown(s, label));
    }
  });
});

describe('markdownToWhatsapp — incremental output budgets', () => {
  it('a table throws before rendering when rows would blow the budget', () => {
    const header = `| ${'H'.repeat(500)} | V |`;
    const rows = Array.from({ length: 400 }, (_, i) => `| v${i} | x |`).join('\n');
    expect(() =>
      markdownToWhatsapp(`${header}\n|---|---|\n${rows}`, {
        rowLabel: label,
        maxOutputChars: 20_000,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
  });

  it('code-placeholder expansion is budget-checked before it allocates', () => {
    // The body leaves `s` at step 1 and returns at step 15; without the
    // pre-expansion check a 100 KB inline code under a 50 KB budget would be
    // fully re-allocated before the final check noticed.
    const doc = `\`x${'y'.repeat(100_000)}\` and text`;
    expect(() => markdownToWhatsapp(doc, { maxOutputChars: 50_000 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    // Same document under a generous budget converts normally: inline code
    // restores with single backticks around the original body.
    const out = markdownToWhatsapp(doc, { maxOutputChars: 200_000 });
    expect(out.startsWith('`x')).toBe(true);
    expect(out).toContain('` and text');
    expect(out.length).toBeGreaterThan(100_000);
  });

  it('fenced-code expansion is budget-checked too', () => {
    const doc = `\`\`\`\nx${'z'.repeat(100_000)}\n\`\`\``;
    expect(() => markdownToWhatsapp(doc, { maxOutputChars: 50_000 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });

  it('counts repeated inline placeholders per occurrence, not once per body', () => {
    // Table conversion repeats the header cell's placeholder once per data
    // row, so `s` holds N occurrences of ONE code body. The budget must see
    // all N: counting each body once under-counts by (N-1) × (body+2) and
    // lets the expansion allocate past the budget before the final length
    // check notices. The discriminating window: the pre-expansion count
    // exceeds the final length by exactly N placeholder-widths (3 chars
    // each here), so a budget inside that window must throw — a per-body
    // count converts the same document without complaint.
    const body = 'K'.repeat(100);
    const rows = Array.from({ length: 2000 }, () => '| a | x |').join('\n');
    const doc = `| \`${body}\` | v |\n|---|---|\n${rows}`;
    const baseline = markdownToWhatsapp(doc, { rowLabel: label, maxOutputChars: 10_000_000 });
    // 2000 occurrences × 3-char placeholders = 6000 chars of window; a
    // budget 3000 above the final length sits inside it.
    const budget = baseline.length + 3_000;
    expect(() => markdownToWhatsapp(doc, { rowLabel: label, maxOutputChars: budget })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    // Sanity: the same document converts under the full expanded cost.
    const out = markdownToWhatsapp(doc, { rowLabel: label, maxOutputChars: budget + 10_000 });
    expect(out).toContain(`\`${body}\``);
  });

  it('counts repeated fenced-code placeholders per occurrence', () => {
    // Same mechanism for CODEB: the fenced block in the header cell is
    // restored once per row, each time at body + 6 backticks.
    const body = 'z'.repeat(100_000);
    const rows = Array.from({ length: 200 }, () => '| a | x |').join('\n');
    const doc = `| \`\`\`${body}\`\`\` | v |\n|---|---|\n${rows}`;
    const baseline = markdownToWhatsapp(doc, { rowLabel: label, maxOutputChars: 50_000_000 });
    // 200 × 3-char placeholders = 600-char window; budget 300 above the
    // final length is inside it.
    const budget = baseline.length + 300;
    expect(() => markdownToWhatsapp(doc, { rowLabel: label, maxOutputChars: budget })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});
