import { describe, expect, it } from 'vitest';
import { FANCY_STYLES, fancyText } from '../src/fancy.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('fancyText', () => {
  it('maps every advertised style', () => {
    expect(FANCY_STYLES).toEqual([
      'bold',
      'italic',
      'bold-italic',
      'script',
      'double-struck',
      'sans-bold',
      'monospace',
      'fullwidth',
      'circled',
      'strikethrough',
      'underline',
    ]);
    expect(fancyText('Hello 42', 'bold')).toBe('𝐇𝐞𝐥𝐥𝐨 𝟒𝟐');
    expect(fancyText('Hello', 'italic')).toBe('𝐻𝑒𝑙𝑙𝑜');
    expect(fancyText('Hi', 'bold-italic')).toBe('𝑯𝒊');
    expect(fancyText('Hi', 'script')).toBe(
      String.fromCodePoint(0x1d4d7) + String.fromCodePoint(0x1d4f2),
    );
    expect(fancyText('Hi', 'double-struck')).toBe('ℍ𝕚');
    expect(fancyText('Hi', 'sans-bold')).toBe('𝗛𝗶');
    expect(fancyText('Hi', 'monospace')).toBe('𝙷𝚒');
    expect(fancyText('AB1', 'fullwidth')).toBe('ＡＢ１');
    expect(fancyText('abc0', 'circled')).toBe('ⓐⓑⓒ⓪');
  });

  it('double-struck keeps the ℂℍℕℙℚℝℤ exceptions', () => {
    const digits = String.fromCodePoint(0x1d7d9, 0x1d7da, 0x1d7db); // 𝟙𝟚𝟛
    expect(fancyText('CHNPQRZ 123', 'double-struck')).toBe(`ℂℍℕℙℚℝℤ ${digits}`);
  });

  it('circled digits use the ⓪ + ①-⑨ special cases', () => {
    expect(fancyText('0123456789', 'circled')).toBe('⓪①②③④⑤⑥⑦⑧⑨');
  });

  it('italic h is the special ℎ', () => {
    expect(fancyText('h', 'italic')).toBe('ℎ');
  });

  it('strikethrough/underline combine onto non-whitespace only', () => {
    expect(fancyText('ab', 'strikethrough')).toBe('a\u0336b\u0336');
    expect(fancyText('a b', 'underline')).toBe('a\u0332 b\u0332');
    // the space itself carries no combining mark
    expect(fancyText('a b', 'underline')).not.toContain(' \u0332');
  });

  it('DOCUMENTED SCOPE: only ASCII letters/digits map — everything else passes through', () => {
    expect(fancyText('مرحبا ١٢٣', 'bold')).toBe('مرحبا ١٢٣');
    // The ASCII letters inside 'café' DO map; the é itself is untouched.
    expect(fancyText('café', 'bold')).toBe('𝐜𝐚𝐟é');
  });

  it('empty input yields empty output', () => {
    for (const style of FANCY_STYLES) expect(fancyText('', style)).toBe('');
  });
});

describe('fancyText — errors and limits', () => {
  it('rejects unknown styles and hostile objects with INVALID_INPUT', () => {
    expect(codeOf(() => fancyText('x', 'cursive' as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => fancyText('x', '' as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => fancyText('x', Object.create(null) as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => fancyText('x', JSON.parse('{"toString":{},"valueOf":{}}') as never))).toBe(
      'INVALID_INPUT',
    );
  });

  it('rejects prototype-chain styles (constructor/toString/__proto__)', () => {
    for (const evil of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(
        codeOf(() => fancyText('x', evil as never)),
        evil,
      ).toBe('INVALID_INPUT');
    }
  });

  it('rejects non-string text', () => {
    expect(codeOf(() => fancyText(42 as never, 'bold'))).toBe('INVALID_INPUT');
  });

  it('enforces the input budget', () => {
    expect(
      codeOf(() => fancyText('x'.repeat(100), 'bold', { limits: { maxInputChars: 10 } })),
    ).toBe('LIMIT_EXCEEDED');
  });

  it('enforces maxOutputChars on surrogate-pair and combining-mark amplification', () => {
    // 'abc' bold -> 6 UTF-16 code units
    expect(fancyText('abc', 'bold', { limits: { maxOutputChars: 6 } })).toBe('𝐚𝐛𝐜');
    expect(codeOf(() => fancyText('abc', 'bold', { limits: { maxOutputChars: 5 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    // 'abc' underline -> 6 UTF-16 code units
    expect(fancyText('abc', 'underline', { limits: { maxOutputChars: 6 } })).toBe(
      'a\u0332b\u0332c\u0332',
    );
    expect(codeOf(() => fancyText('abc', 'underline', { limits: { maxOutputChars: 5 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('rejects malformed options', () => {
    expect(codeOf(() => fancyText('a', 'bold', null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => fancyText('a', 'bold', [] as never))).toBe('INVALID_INPUT');
  });
});
