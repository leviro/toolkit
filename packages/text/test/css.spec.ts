import { describe, expect, it } from 'vitest';
import { beautifyCss, minifyCss } from '../src/css.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('minifyCss', () => {
  it('strips comments, collapses whitespace, tightens punctuation', () => {
    expect(minifyCss('a {\n  color: red;\n}\n')).toBe('a{color:red}');
    expect(minifyCss('/* head */ h1 , h2 { margin: 0 auto; }')).toBe('h1,h2{margin:0 auto}');
  });

  it('DOCUMENTED QUIRK: strings are not string-aware (component regex chain)', () => {
    // Inherited behaviour, documented in the module header — pinned so a
    // future "fix" is a conscious change.
    expect(minifyCss('a{content:"x;y"}')).toBe('a{content:"x;y"}'); // ; not adjacent to }
    expect(minifyCss('a{content:";}"}')).toBe('a{content:"}"}'); // ";}" eaten — the known trap
  });

  it('keeps unterminated comments (lazy regex needs a terminator)', () => {
    expect(minifyCss('a{color:red} /* open')).toBe('a{color:red}/* open');
  });

  it('empty input yields ""', () => {
    expect(minifyCss('')).toBe('');
    expect(minifyCss('   \n ')).toBe('');
  });
});

describe('beautifyCss', () => {
  it('indents two spaces per brace level, one declaration per line', () => {
    expect(beautifyCss('a{color:red;}')).toBe('a {\n  color:red;\n}');
    expect(beautifyCss('a{b{color:red;}}')).toBe('a {\n  b {\n    color:red;\n  }\n}');
  });

  it('blank line between top-level blocks', () => {
    expect(beautifyCss('a{color:red}b{color:blue}')).toBe(
      'a {\n  color:red\n}\n\nb {\n  color:blue\n}',
    );
  });

  it('unbalanced braces never indent below zero and never throw', () => {
    const out = beautifyCss('}{ a { x:y }');
    expect(out).toContain('x:y');
    expect(() => beautifyCss('}'.repeat(1000))).not.toThrow();
    expect(beautifyCss('}'.repeat(10))).not.toMatch(/^\s*-/);
  });

  it('empty input yields ""', () => {
    expect(beautifyCss('')).toBe('');
    expect(beautifyCss('   ')).toBe('');
  });

  it('beautify output re-minifies to the same CSS (round trip)', () => {
    const css = 'h1,h2{margin:0 auto;color:#111}.box{padding:4px}';
    expect(minifyCss(beautifyCss(css))).toBe(css);
  });
});

describe('css — errors and limits', () => {
  it('rejects non-string input', () => {
    expect(codeOf(() => minifyCss(42 as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => beautifyCss(undefined as never))).toBe('INVALID_INPUT');
  });

  it('enforces input and output budgets', () => {
    expect(codeOf(() => minifyCss('a'.repeat(100), { limits: { maxInputChars: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(codeOf(() => beautifyCss('a{b:c}', { limits: { maxOutputChars: 3 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('adversarial: a huge brace wall stays linear (quadratic trim was removed)', () => {
    const css = `${'a{b:c;}'.repeat(50_000)}`;
    const t = performance.now();
    const out = beautifyCss(css);
    expect(out.length).toBeGreaterThan(0);
    expect(performance.now() - t).toBeLessThan(3000);
  });

  it('adversarial: repeated opening braces stay linear (<50ms) and enforce incremental budget before indent allocation', () => {
    const braces = '{'.repeat(25_000);
    beautifyCss('{'); // warm-up
    const t = performance.now();
    const out = beautifyCss(braces);
    const ms = performance.now() - t;
    expect(out.length).toBe(49_999);
    expect(ms).toBeLessThan(50);

    // Budget checked before materializing large pending indent on first content char.
    let caught: { code?: string; details?: Record<string, unknown> } | undefined;
    try {
      beautifyCss(`${'{'.repeat(1_000)}a`, { limits: { maxOutputChars: 2_500 } });
    } catch (err) {
      caught = err as { code?: string; details?: Record<string, unknown> };
    }
    expect(caught?.code).toBe('LIMIT_EXCEEDED');
    expect(caught?.details?.outputChars).toBeGreaterThan(2_500);
    expect(caught?.details?.outputChars).toBeLessThan(5_000);
  });

  it('enforces exact maxOutputChars boundaries and rejects quadratic brace amplification', () => {
    // 'a{b:c;}' -> 'a {\n  b:c;\n}' (12 chars)
    expect(beautifyCss('a{b:c;}', { limits: { maxOutputChars: 12 } })).toBe('a {\n  b:c;\n}');
    expect(codeOf(() => beautifyCss('a{b:c;}', { limits: { maxOutputChars: 11 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    // Trailing whitespace trimmed by .trim(): 'a{' -> 'a {' (3 chars)
    expect(beautifyCss('a{', { limits: { maxOutputChars: 3 } })).toBe('a {');
    expect(codeOf(() => beautifyCss('a{', { limits: { maxOutputChars: 2 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    // Deep brace nesting amplifies quadratically; rejected incrementally
    expect(
      codeOf(() => beautifyCss('{a'.repeat(5_000), { limits: { maxOutputChars: 1_000 } })),
    ).toBe('LIMIT_EXCEEDED');
    expect(codeOf(() => minifyCss('a{b:c}', null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => beautifyCss('a{b:c}', [] as never))).toBe('INVALID_INPUT');
  });
});
