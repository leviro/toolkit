import { describe, expect, it } from 'vitest';
import {
  arabicLetterRatio,
  detectScript,
  normalizeArabic,
  normalizeDigits,
  normalizeForMatching,
  removeTashkeel,
  tokenize,
} from '../src/arabic.js';

describe('normalizeForMatching (0.2.0)', () => {
  it('is normalizeArabic(normalizeDigits(text)).toLowerCase() in one pass', () => {
    const text = 'الإدارة ١٢٣ ABC';
    expect(normalizeForMatching(text)).toBe(normalizeArabic(normalizeDigits(text)).toLowerCase());
    expect(normalizeForMatching(text)).toBe('الاداره 123 abc');
  });

  it('empty input yields empty output', () => {
    expect(normalizeForMatching('')).toBe('');
  });
});

describe('tokenize (0.2.0)', () => {
  it('does not assume an alphabet — Arabic tokens survive', () => {
    expect(tokenize('مرحبا React')).toEqual(['مرحبا', 'react']);
  });

  it('keeps + # . inside tokens (hashtags, tech terms) and trims them at edges', () => {
    expect(tokenize('Hello, Node.js! C++ #OpenSource v1.2.')).toEqual([
      'hello',
      'node.js',
      'c++',
      '#opensource',
      'v1.2',
    ]);
  });

  it('punctuation-only input yields no tokens', () => {
    expect(tokenize('... !!! ,;')).toEqual([]);
    expect(tokenize('')).toEqual([]);
  });

  it('normalizes before splitting (matching-ready output)', () => {
    expect(tokenize('الإدارة ٢٠٢١')).toEqual(['الاداره', '2021']);
  });
});

describe('detectScript', () => {
  it('detects pure Arabic', () => {
    expect(detectScript('مرحبا بالعالم هذا نص عربي')).toBe('ar');
  });

  it('detects pure English', () => {
    expect(detectScript('Hello world, this is plain English text')).toBe('en');
  });

  it('detects mixed Arabic prose over Latin technology names', () => {
    // The Gulf-market CV case: Arabic sentences dotted with Latin tech names.
    expect(detectScript('استخدمت React و TypeScript و AWS في تطوير الـ dashboard بالكامل')).toBe(
      'mixed',
    );
  });

  it('returns unknown when there are no letters at all', () => {
    expect(detectScript('12345 !!! --- ٢٠٢٦')).toBe('unknown');
    expect(detectScript('')).toBe('unknown');
  });

  it('digits and punctuation do not count toward the ratio', () => {
    // A table of numbers is not a language.
    expect(arabicLetterRatio('١٢٣ ٤٥٦ !!! ---')).toBeNull();
    expect(detectScript('1000 2000 3000')).toBe('unknown');
  });

  it('respects the ratio thresholds at the boundaries', () => {
    // 7/10 Arabic letters → ar (>= 0.7).
    expect(detectScript('ععععععععabd')).toBe('ar');
    // 1/10 Arabic letters → en (<= 0.15).
    expect(detectScript('abcdefghijع')).toBe('en');
    // 5/10 → mixed.
    expect(detectScript('عععععabcde')).toBe('mixed');
  });

  it('enforces the input limit', () => {
    expect(() => detectScript('ن'.repeat(100), { maxChars: 50 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});

describe('normalizeDigits', () => {
  it('rewrites Arabic-Indic digits as ASCII', () => {
    expect(normalizeDigits('السنة ٢٠٢١')).toBe('السنة 2021');
  });

  it('rewrites Extended (Persian) digits as ASCII too', () => {
    expect(normalizeDigits('۱۲۳۴۵۶۷۸۹۰')).toBe('1234567890');
  });

  it('mixes both ranges and leaves ASCII untouched', () => {
    expect(normalizeDigits('٢٠٢٦-2021۱')).toBe('2026-20211');
  });

  it('is a no-op on digit-free text', () => {
    expect(normalizeDigits('مرحبا React!')).toBe('مرحبا React!');
  });
});

describe('normalizeArabic', () => {
  it('strips tashkeel and tatweel', () => {
    expect(normalizeArabic('السَّلَامُ')).toBe('السلام');
    expect(normalizeArabic('عــربـي')).toBe('عربي');
  });

  it('folds alef variants, alef maqsura, and ta marbuta', () => {
    expect(normalizeArabic('أحمد إبراهيم آيةٱ')).toBe('احمد ابراهيم ايهٱ'.replace('ٱ', 'ا'));
    expect(normalizeArabic('مصطفى')).toBe('مصطفي');
    expect(normalizeArabic('الإدارة')).toBe('الاداره');
    expect(normalizeArabic('الادارة')).toBe('الاداره');
  });

  it('makes OCR variants match', () => {
    expect(normalizeArabic('مستشفي')).toBe(normalizeArabic('مستشفى'));
    expect(normalizeArabic('محمد')).toBe(normalizeArabic('مُحَمَّد'));
  });

  it('leaves Latin and digits alone', () => {
    expect(normalizeArabic('React 2026')).toBe('React 2026');
  });
});

describe('removeTashkeel', () => {
  it('strips harakat, tanwin, shadda, sukun', () => {
    expect(removeTashkeel('السَّلَامُ عَلَيْكُمْ')).toBe('السلام عليكم');
    expect(removeTashkeel('مُحَمَّدٌ')).toBe('محمد');
  });

  it('keeps tatweel by default (opt-in toggle)', () => {
    expect(removeTashkeel('عــربـي')).toBe('عــربـي');
  });

  it('strips tatweel on request', () => {
    expect(removeTashkeel('عــربـي', { tatweel: true })).toBe('عربي');
  });

  it('does not fold letter variants — that is normalizeArabic’s job', () => {
    expect(removeTashkeel('الإدارة')).toBe('الإدارة');
    expect(removeTashkeel('مصطفى')).toBe('مصطفى');
  });

  it('is a no-op on Latin text and empty input', () => {
    expect(removeTashkeel('Hello World')).toBe('Hello World');
    expect(removeTashkeel('')).toBe('');
  });
});

describe('arabic — type validation and bounded output', () => {
  it('rejects non-string input across all helpers with INVALID_INPUT', () => {
    for (const fn of [
      () => arabicLetterRatio(42 as never),
      () => detectScript(42 as never),
      () => normalizeDigits(42 as never),
      () => normalizeArabic(42 as never),
      () => normalizeForMatching(42 as never),
      () => tokenize(42 as never),
      () => removeTashkeel(42 as never),
    ]) {
      expect(fn).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));
    }
    expect(() => removeTashkeel('abc', { tatweel: 'yes' as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('enforces input limits on arabicLetterRatio and output limits on normalizeForMatching', () => {
    expect(() => arabicLetterRatio('ن'.repeat(100), { maxChars: 10 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    // Turkish dotted I expands 2x on toLowerCase()
    expect(normalizeForMatching('İİ', { limits: { maxOutputChars: 4 } })).toBe('i\u0307i\u0307');
    expect(() => normalizeForMatching('İİ', { limits: { maxOutputChars: 3 } })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    expect(() => normalizeDigits('12345', { limits: { maxOutputChars: 4 } })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    // Tashkeel/tatweel stripping reduces output length below raw input length:
    // exact output boundary must pass for both normalizeForMatching and tokenize.
    expect(normalizeForMatching('السَّلَامُ', { limits: { maxOutputChars: 6 } })).toBe('السلام');
    expect(() => normalizeForMatching('السَّلَامُ', { limits: { maxOutputChars: 5 } })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    expect(tokenize('السَّلَامُ', { limits: { maxOutputChars: 6 } })).toEqual(['السلام']);
    expect(() => tokenize('السَّلَامُ', { limits: { maxOutputChars: 5 } })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});
