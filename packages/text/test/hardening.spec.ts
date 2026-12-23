import { describe, expect, it } from 'vitest';
import { defaultRowLabel, markdownToWhatsapp } from '../src/markdown-whatsapp.js';

const label = (n: number) => `Item ${n}`;
const convert = (md: string) => markdownToWhatsapp(md, { rowLabel: label });

/**
 * The pre-hardening pipeline, verbatim, as the differential reference.
 * Steps 2–4 of the old implementation were regexes whose terminator scans
 * backtrack quadratically; the new scanners must agree with them on every
 * input, and the timing tests below prove they no longer cost O(n²).
 */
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
    /\[([^\]]+)]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    (_m: string, _text: string, url: string): string => url,
  );
  s = s.replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1');
  s = s.replace(/^\s*\[[^\]]+]:\s*\S+.*$/gm, '');
  s = s.replace(/\[([^\]]+)\]\[[^\]]*]/g, '$1');
  return s;
}

/** Full legacy pipeline for end-to-end differential comparison. */
function legacyMarkdown(md: string, rowLabel: (n: number) => string): string {
  // Mirrors the old markdownToWhatsapp: code extraction, legacy steps 2–4,
  // tables, the rest of the pipeline. Only steps 2–4 differ structurally.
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

  // Tables (same algorithm as shipped).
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

describe('markdownToWhatsapp — linear scanners (quadratic elimination)', () => {
  /**
   * Best-of-`runs` wall time after a warm-up call: single measurements on a
   * loaded CI box are dominated by GC/JIT noise (the absolute-250 ms budgets
   * this replaces flaked at ~306 ms under parallel load on a machine where
   * the same scan costs ~40 ms idle).
   */
  const bestOf = (build: () => unknown, runs = 3): number => {
    build(); // warm-up: JIT before measuring
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < runs; i++) {
      const t = performance.now();
      build();
      best = Math.min(best, performance.now() - t);
    }
    return best;
  };

  /**
   * Asymptotic linearity: time t(N) and t(4N) and require the growth ratio
   * to stay well below the quadratic signature (linear ⇒ ~4, quadratic ⇒ ~16;
   * the bar is 8), plus a generous absolute ceiling so a pathological constant
   * factor cannot hide behind a small denominator.
   *
   * Two noise defenses, each learned from a CI failure:
   * - best-of-runs (above) kills single measurement spikes;
   * - the whole t(N)/t(4N) cycle repeats `trials` times and the MINIMUM ratio
   *   is asserted. A single cycle is not enough on a contended runner: the
   *   pipeline holds several full-length intermediate strings, so the large
   *   sample's GC pauses inflate `large` far beyond the linear factor (a
   *   measured 12.8 on 2.4M chars where the same code runs ratio ~4 idle).
   *   Contention is one-sided noise — it can only ADD time — so the minimum
   *   over trials approaches the uncontended ratio, while a true O(n²)
   *   regression shows up in every trial (16x is nowhere near 8 even with a
   *   generous noise allowance).
   */
  const expectLinear = (
    build: (n: number) => () => unknown,
    n: number,
    ceilingMs: number,
    trials = 3,
  ): void => {
    let bestRatio = Number.POSITIVE_INFINITY;
    let bestLarge = Number.POSITIVE_INFINITY;
    let detail = '';
    for (let trial = 0; trial < trials; trial++) {
      const small = bestOf(build(n));
      const large = bestOf(build(n * 4), 5);
      const ratio = large / Math.max(small, 0.25);
      if (ratio < bestRatio) {
        bestRatio = ratio;
        detail = `small=${small.toFixed(2)}ms, large=${large.toFixed(2)}ms`;
      }
      bestLarge = Math.min(bestLarge, large);
    }
    expect(
      bestRatio,
      `t(4N)/t(N) = ${bestRatio.toFixed(2)} over ${trials} trials (${detail})`,
    ).toBeLessThan(8);
    expect(bestLarge).toBeLessThan(ceilingMs);
  };

  it('HTML strip with no closing ">" is linear', () => {
    // 150k → 300k → 1.2M chars flaked on CI (GC on the 1.2M sample); 75k
    // keeps the large sample at 600k chars where a quadratic regression is
    // still unmistakable (16x) but GC noise stays proportionally small.
    expectLinear((n) => () => convert('<a'.repeat(n)), 75_000, 3000);
  });

  it('image strip with no ")" is linear', () => {
    expectLinear((n) => () => convert('![x'.repeat(n)), 75_000, 3000);
  });

  it('inline links with no ")" are linear', () => {
    const build = (n: number) => () => {
      const tail = '[c](d'.repeat(Math.floor(n / 3));
      convert(`[a](${'b'.repeat(n)}${tail})`);
    };
    expectLinear(build, 15_000, 3000);
  });

  it('angle-bracket autolinks (stripped as HTML by step 2) are linear', () => {
    // The old pipeline's autolink regex scanned to end-of-input per start
    // position: 115 s on this input. The rule is dead code after the HTML
    // strip (documented in QUIRKS.md); the scan must still be linear.
    // 4.1 MB on one line: the line-indexed rules build their Int32Arrays per
    // pass, so the budget is generous — the point is linearity, not speed.
    // Absolute-ms budgets are machine-dependent (a loaded laptop measured
    // 1276ms against the original 1200ms); quadratic behavior on this input
    // would take minutes, so 3000ms still proves linearity everywhere.
    const s = `<https:${'a'.repeat(200)}[q]`.repeat(20_000);
    const t = performance.now();
    convert(s);
    expect(performance.now() - t).toBeLessThan(3000);
  });

  it('reference definitions on a wall of "[" lines are linear', () => {
    expectLinear((n) => () => convert(`${'[ref'.repeat(n)}\n[last]: http://x\n`), 50_000, 3000);
  });
});

describe('markdownToWhatsapp — differential equivalence with the legacy pipeline', () => {
  const corpus = [
    '<div class="x">kept</div>',
    'a < b > c',
    '<br/>text',
    '![alt](img.png) before',
    '![no-paren',
    '![empty]()',
    '![]()',
    '[text](https://x.com)',
    '[text](https://x.com "Title")',
    '[text](url with space)',
    '[](empty-alt)',
    '[nested [brackets]](u)',
    '[ref]: https://example.com\n\ntext [ref] here',
    '[a][b][c]',
    '[unclosed',
    'multi\n\n[x]: u1\n[y]: u2\n\nbody',
    '<https://example.com/a>',
    '<mailto:a@b.c>',
    '```\n<div>[x](y)\n```',
    '`<div>` and ![x](y) inline',
    '| A | B |\n|---|---|\n| [l](u) | <b> |',
    'trailing [ref]: \n',
    '[x]:\n[x]: u',
    '![a](b ![c](d))',
    '[a](b)c[d](e)',
    '  [indented]: http://x  \nbody',
    '[multi\nline]: http://x',
    '<div\nmulti\nline>text</div>',
    '![![nested](a)](b)',
  ];

  it('matches the legacy pipeline on the curated corpus', () => {
    for (const frag of corpus) {
      expect(convert(frag), JSON.stringify(frag)).toBe(legacyMarkdown(frag, label));
    }
  });

  it('matches on 300 seeded random bracket-soup documents', () => {
    // Deterministic PRNG (mulberry32) so a failure is reproducible.
    let seed = 0x9e3779b9;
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
    ];
    for (let doc = 0; doc < 300; doc++) {
      const len = 5 + Math.floor(rand() * 55);
      let s = '';
      for (let i = 0; i < len; i++) s += alphabet[Math.floor(rand() * alphabet.length)];
      // No sentinel-range control chars: the new pipeline strips them by design.
      expect(convert(s), JSON.stringify(s)).toBe(legacyMarkdown(s, label));
    }
  });
});

describe('markdownToWhatsapp — sentinel collision', () => {
  it('strips U+0001–U+0005 from input instead of flipping placeholder parity', () => {
    const out = convert('plain\u0001text\u0002here');
    expect(out).toBe('plaintexthere');
    expect(out).not.toContain('*');
    expect(out).not.toContain('_');
  });

  it('a pasted sentinel between bold markers does not corrupt the conversion', () => {
    // Legacy: the stray \u0003 made the strike splitter pair the wrong spans.
    const out = convert('**bold\u0003with-strike-inside**');
    expect(out).toBe('*boldwith-strike-inside*');
  });
});

describe('markdownToWhatsapp — output budget', () => {
  it('throws LIMIT_EXCEEDED when table rendering amplifies past the budget', () => {
    const header = `| ${'H'.repeat(500)} | V |`;
    const rows = Array.from({ length: 400 }, (_, i) => `| v${i} | x |`).join('\n');
    expect(() =>
      markdownToWhatsapp(`${header}\n|---|---|\n${rows}`, {
        rowLabel: label,
        maxOutputChars: 20_000,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
  });

  it('a normal document is unaffected by the default budget', () => {
    // The heading's trailing `\s*` eats the following blank line — the
    // pinned Toolbay heading quirk (see QUIRKS.md), identical in both pipelines.
    const out = convert('# T\n\n| A |\n|---|\n| 1 |');
    expect(out).toBe('*T*\n*Item 1*\n- A: 1');
    expect(out).toBe(legacyMarkdown('# T\n\n| A |\n|---|\n| 1 |', label));
  });
});

describe('markdownToWhatsapp — option validation', () => {
  it('rejects a non-function rowLabel', () => {
    expect(() =>
      markdownToWhatsapp('x', { rowLabel: 'Item' as unknown as (n: number) => string }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('rejects a rowLabel that does not return a string', () => {
    expect(() =>
      markdownToWhatsapp('| A |\n|---|\n| 1 |', {
        rowLabel: (() => 42) as unknown as (n: number) => string,
      }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('rejects invalid numeric limits instead of treating them as unlimited', () => {
    for (const bad of [NaN, Infinity, -1, 0]) {
      expect(() => markdownToWhatsapp('x', { maxChars: bad }), String(bad)).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
      expect(() => markdownToWhatsapp('x', { maxOutputChars: bad }), String(bad)).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
  });
});

describe('markdownToWhatsapp — locale-neutral default rowLabel', () => {
  it('defaults to a bare number when rowLabel is omitted', () => {
    const out = markdownToWhatsapp('| A |\n|---|\n| 1 |\n| 2 |');
    expect(out).toBe('*#1*\n- A: 1\n\n*#2*\n- A: 2');
  });

  it('defaultRowLabel is digits-only', () => {
    expect(defaultRowLabel(7)).toBe('#7');
    expect(defaultRowLabel(7)).toMatch(/^#\d+$/);
  });
});
