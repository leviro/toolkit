import { describe, expect, it } from 'vitest';
import { arabicToFranco, francoToArabic } from '../src/franco.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('francoToArabic', () => {
  it('maps numerals for pharyngeals', () => {
    expect(francoToArabic('3ayza')).toBe('عايزا'); // ع ا ي ز ا
    expect(francoToArabic('7ar')).toBe('حار'); // 7→ح, a→ا, r→ر
  });

  it('prefers digrams over singles', () => {
    expect(francoToArabic('shams')).toBe('شامس'); // sh → ش, not s+ه
    expect(francoToArabic('khobar')).toBe('خوبار'); // kh → خ
  });

  it('passes characters outside both tables through unchanged', () => {
    expect(francoToArabic('abc!')).toBe('ابك!'); // ! passes through
  });

  it('is case-insensitive on input', () => {
    expect(francoToArabic('SHAMS')).toBe(francoToArabic('shams'));
  });

  it('empty input yields empty output', () => {
    expect(francoToArabic('')).toBe('');
  });
});

describe('arabicToFranco', () => {
  it('maps letters back — ح follows the Franco numeral convention (7)', () => {
    expect(arabicToFranco('شمس')).toBe('shms');
    expect(arabicToFranco('مرحبا')).toBe('mr7ba'); // ح→7 in the Franco table
  });

  it('strips tashkeel before mapping', () => {
    expect(arabicToFranco('سَلَام')).toBe('slam');
  });

  it('passes non-Arabic characters through unchanged', () => {
    expect(arabicToFranco('React 2026')).toBe('React 2026');
  });

  it('empty input yields empty output', () => {
    expect(arabicToFranco('')).toBe('');
  });
});

describe('franco — table safety and limits', () => {
  it('prototype keys cannot inject through the lookup tables (Map-based)', () => {
    // Single-char and digram keys can never reach Object.prototype members;
    // '__proto__'-style INPUT maps character-by-character and unknown chars
    // pass through — no expansion, no injection.
    const out = francoToArabic('__proto__ constructor');
    expect(out).not.toContain('[object');
    expect(out).not.toContain('function');
    expect(out.length).toBeGreaterThan(0);
  });

  it('rejects non-string input', () => {
    expect(codeOf(() => francoToArabic(5 as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => arabicToFranco(null as never))).toBe('INVALID_INPUT');
  });

  it('enforces the input budget', () => {
    expect(codeOf(() => francoToArabic('a'.repeat(100), { limits: { maxInputChars: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(codeOf(() => arabicToFranco('ا'.repeat(100), { limits: { maxInputChars: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('enforces maxOutputChars on amplification in both directions', () => {
    // 'x' -> 'كس' (2x)
    expect(francoToArabic('xxx', { limits: { maxOutputChars: 6 } })).toBe('كسكسكس');
    expect(codeOf(() => francoToArabic('xxx', { limits: { maxOutputChars: 5 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    // 'ش' -> 'sh' (2x)
    expect(arabicToFranco('ششش', { limits: { maxOutputChars: 6 } })).toBe('shshsh');
    expect(codeOf(() => arabicToFranco('ششش', { limits: { maxOutputChars: 5 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('rejects malformed options', () => {
    expect(codeOf(() => francoToArabic('a', null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => arabicToFranco('ا', 'bad' as never))).toBe('INVALID_INPUT');
  });
});
