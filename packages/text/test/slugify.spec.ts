import { describe, expect, it } from 'vitest';
import { slugify } from '../src/slugify.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('slugify — happy paths', () => {
  it('lowercases and replaces disallowed runs with ONE separator', () => {
    expect(slugify('Hello World!')).toBe('hello-world');
    expect(slugify('a   b!!!c')).toBe('a-b-c');
  });

  it('strips Latin combining marks after NFKD (accents)', () => {
    expect(slugify('Café Müller')).toBe('cafe-muller');
  });

  it('keeps digits, drops other punctuation runs', () => {
    expect(slugify('Top 10 — 2026??')).toBe('top-10-2026');
  });

  it('trims separators from both ends', () => {
    expect(slugify('---hello---')).toBe('hello');
  });

  it('lower:false preserves case', () => {
    expect(slugify('Hello World', { lower: false })).toBe('Hello-World');
  });

  it('custom separator', () => {
    expect(slugify('a b', { separator: '_' })).toBe('a_b');
  });

  it('keepArabic keeps the Arabic block', () => {
    expect(slugify('مرحبا React 2026', { keepArabic: true })).toBe('مرحبا-react-2026');
  });

  it('default drops Arabic', () => {
    expect(slugify('مرحبا React')).toBe('react');
  });

  it('transliterate maps Arabic letters to documented ASCII (takes precedence over keepArabic)', () => {
    expect(slugify('مرحبا', { transliterate: true })).toBe('mrhba');
    expect(slugify('مرحبا React', { transliterate: true, keepArabic: true })).toBe('mrhba-react');
    // glottal stops map to nothing: عبدالله = ''+b+d+a+l+l+h
    expect(slugify('عبدالله', { transliterate: true })).toBe('bdallh');
  });

  it('empty and punctuation-only input yield ""', () => {
    expect(slugify('')).toBe('');
    expect(slugify('!!! ???')).toBe('');
  });
});

describe('slugify — no user regex, ever', () => {
  it('a regex-metacharacter separator is literal string logic, not a pattern', () => {
    // The component interpolated the separator into a RegExp; the toolkit
    // collapses runs with string logic, so these are inert. (Component
    // parity: allowed characters INSIDE the disallowed run still count —
    // 'a(b)c' with separator '***' yields three parts, exactly like the
    // component's `+`-quantifier replacement.)
    expect(slugify('a$$b', { separator: '$$' })).toBe('a$$b');
    expect(slugify('a(b)c', { separator: '***' })).toBe('a***b***c');
    expect(slugify('a\\b', { separator: '\\' })).toBe('a\\b');
  });

  it('ReDoS-shaped input on a long disallowed run stays fast and simple', () => {
    const s = `${'a'.repeat(50_000)}${'!'.repeat(50_000)}b`;
    const t = performance.now();
    expect(slugify(s)).toBe(`${'a'.repeat(50_000)}-b`);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe('slugify — errors and limits', () => {
  it('rejects an empty, null, or non-string separator with INVALID_INPUT', () => {
    expect(codeOf(() => slugify('x', { separator: '' }))).toBe('INVALID_INPUT');
    expect(codeOf(() => slugify('x', { separator: null as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => slugify('x', { separator: 5 as never }))).toBe('INVALID_INPUT');
  });

  it('rejects non-string input', () => {
    expect(codeOf(() => slugify(42 as never))).toBe('INVALID_INPUT');
  });

  it('enforces the input budget', () => {
    expect(codeOf(() => slugify('a'.repeat(100), { limits: { maxInputChars: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(
      codeOf(() => slugify('a b', { separator: '-'.repeat(20), limits: { maxInputChars: 10 } })),
    ).toBe('LIMIT_EXCEEDED');
  });

  it('enforces maxOutputChars on separator, transliterate, and NFKD amplification', () => {
    // Separator amplification: 'a b c' with '---' -> 'a---b---c' (9 chars)
    expect(slugify('a b c', { separator: '---', limits: { maxOutputChars: 9 } })).toBe('a---b---c');
    expect(
      codeOf(() => slugify('a b c', { separator: '---', limits: { maxOutputChars: 8 } })),
    ).toBe('LIMIT_EXCEEDED');
    // Transliterate amplification: 'ششش' -> 'shshsh' (6 chars)
    expect(slugify('ششش', { transliterate: true, limits: { maxOutputChars: 6 } })).toBe('shshsh');
    expect(
      codeOf(() => slugify('ششش', { transliterate: true, limits: { maxOutputChars: 5 } })),
    ).toBe('LIMIT_EXCEEDED');
    // NFKD amplification: 'ﬃﬃ' -> 'ffiffi' (6 chars)
    expect(slugify('ﬃﬃ', { limits: { maxOutputChars: 6 } })).toBe('ffiffi');
    expect(codeOf(() => slugify('ﬃﬃ', { limits: { maxOutputChars: 5 } }))).toBe('LIMIT_EXCEEDED');
  });

  it('enforces maxOutputChars incrementally when separator contains allowed chars and bounds NFKD expansion', () => {
    let caughtSep: { code?: string; details?: Record<string, unknown> } | undefined;
    try {
      slugify('a '.repeat(100_000), {
        separator: 'x'.repeat(500),
        limits: { maxOutputChars: 100 },
      });
    } catch (err) {
      caughtSep = err as { code?: string; details?: Record<string, unknown> };
    }
    expect(caughtSep?.code).toBe('LIMIT_EXCEEDED');
    expect(caughtSep?.details?.outputChars).toBeLessThan(2_000);

    // Trailing separator is trimmed before exact output check.
    expect(slugify('a ', { separator: 'x'.repeat(500), limits: { maxOutputChars: 100 } })).toBe(
      'a',
    );
    expect(
      codeOf(() => slugify('a b', { separator: 'x'.repeat(500), limits: { maxOutputChars: 100 } })),
    ).toBe('LIMIT_EXCEEDED');

    // Leading and trailing separator runs when separator itself uses allowed chars
    // must not false-reject valid short outputs.
    expect(slugify('xxa', { separator: 'x', limits: { maxOutputChars: 1 } })).toBe('a');
    expect(slugify('xxxxx', { separator: 'x', limits: { maxOutputChars: 1 } })).toBe('');
    expect(slugify('ax ', { separator: 'x', limits: { maxOutputChars: 1 } })).toBe('a');
    expect(slugify('x a x', { separator: 'x', limits: { maxOutputChars: 1 } })).toBe('a');
    expect(slugify('zababa', { separator: 'aba', limits: { maxOutputChars: 3 } })).toBe('zab');
    expect(slugify('za ', { separator: 'aba', limits: { maxOutputChars: 2 } })).toBe('za');
    expect(codeOf(() => slugify('ax b', { separator: 'x', limits: { maxOutputChars: 3 } }))).toBe(
      'LIMIT_EXCEEDED',
    );

    // Periodic separators (and separator copies overlapping partial prefixes)
    // trim trailing separator repeats correctly and stay exact at the limit.
    expect(slugify('baaa', { separator: 'aa' })).toBe('ba');
    expect(slugify('baaa', { separator: 'aa', limits: { maxOutputChars: 2 } })).toBe('ba');
    expect(codeOf(() => slugify('baaa', { separator: 'aa', limits: { maxOutputChars: 1 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(slugify('ba!a', { separator: 'aa' })).toBe('b');
    expect(slugify('ba!a', { separator: 'aa', limits: { maxOutputChars: 1 } })).toBe('b');
    expect(slugify('x!ab', { separator: 'abab' })).toBe('xab');
    expect(slugify('x!ab', { separator: 'abab', limits: { maxOutputChars: 3 } })).toBe('xab');
    expect(
      codeOf(() => slugify('x!ab', { separator: 'abab', limits: { maxOutputChars: 2 } })),
    ).toBe('LIMIT_EXCEEDED');
    expect(slugify('x!abab', { separator: 'abab' })).toBe('x');
    expect(slugify('xababab', { separator: 'abab' })).toBe('xab');
    expect(slugify(`b${'a'.repeat(999)}`, { separator: 'aa', limits: { maxOutputChars: 2 } })).toBe(
      'ba',
    );
    expect(
      codeOf(() =>
        slugify(`b${'a'.repeat(999)}`, { separator: 'aa', limits: { maxOutputChars: 1 } }),
      ),
    ).toBe('LIMIT_EXCEEDED');

    // Separators mixing allowed and disallowed characters still trim and
    // enforce exact output limits across separator boundaries.
    expect(slugify('a a', { separator: 'a-a', limits: { maxOutputChars: 5 } })).toBe('aa-aa');
    expect(codeOf(() => slugify('a a', { separator: 'a-a', limits: { maxOutputChars: 4 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(slugify('a!b', { separator: 'a-', limits: { maxOutputChars: 4 } })).toBe('aa-b');
    expect(slugify('a ', { separator: '-a', limits: { maxOutputChars: 1 } })).toBe('a');
    expect(slugify('ab!ab!', { separator: 'ab-ab', limits: { maxOutputChars: 9 } })).toBe(
      'abab-abab',
    );

    // Long periodic separators must not cause quadratic scanning; these stay
    // linear and return exact trimmed outputs with tight output budgets.
    const longCases: Array<[string, string, string]> = [
      [`b${'a!'.repeat(20_000)}`, 'a'.repeat(20_000), 'b'],
      [`x${'ab!'.repeat(10_000)}`, 'ab'.repeat(10_000), 'x'],
      ['a'.repeat(50_000), 'a'.repeat(50_000), ''],
      ['a!'.repeat(20_000), 'a'.repeat(20_000), ''],
    ];
    for (const [text, separator, expected] of longCases) {
      const start = performance.now();
      expect(slugify(text, { separator, limits: { maxOutputChars: 10 } })).toBe(expected);
      expect(performance.now() - start).toBeLessThan(500);
    }

    // High-expansion NFKD runs (ligatures like U+FDFA / U+FB03) chunk cleanly and abort near limit.
    let caughtNfkd: { code?: string; details?: Record<string, unknown> } | undefined;
    try {
      slugify('\ufdfa'.repeat(10_000), { keepArabic: true, limits: { maxOutputChars: 100 } });
    } catch (err) {
      caughtNfkd = err as { code?: string; details?: Record<string, unknown> };
    }
    expect(caughtNfkd?.code).toBe('LIMIT_EXCEEDED');
    expect(caughtNfkd?.details?.outputChars).toBe(101);

    expect(
      codeOf(() =>
        slugify('\ufdfa'.repeat(20_000), { transliterate: true, limits: { maxOutputChars: 100 } }),
      ),
    ).toBe('LIMIT_EXCEEDED');
    expect(codeOf(() => slugify('ﬃ'.repeat(20_000), { limits: { maxOutputChars: 100 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('rejects malformed options and non-boolean flags', () => {
    expect(codeOf(() => slugify('a', null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => slugify('a', { lower: 'yes' as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => slugify('a', { keepArabic: 1 as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => slugify('a', { transliterate: 'no' as never }))).toBe('INVALID_INPUT');
  });
});
