import { describe, expect, it } from 'vitest';
import { countTextStats, DEFAULT_READING_WPM } from '../src/stats.js';

/**
 * Counting semantics: the word/sentence/paragraph rules are pinned here so
 * a change to any of them is a deliberate, visible diff.
 */

describe('countTextStats', () => {
  it('counts an English sample exactly', () => {
    const stats = countTextStats('Hello world. This is a test!\n\nSecond paragraph here.');
    expect(stats.words).toBe(9);
    expect(stats.characters).toBe('Hello world. This is a test!\n\nSecond paragraph here.'.length);
    expect(stats.sentences).toBe(3);
    expect(stats.paragraphs).toBe(2);
  });

  it('counts Arabic text — whitespace words, not [a-zA-Z] tokens', () => {
    const stats = countTextStats('مرحبا بالعالم\n\nكيف حالك اليوم؟');
    expect(stats.words).toBe(5);
    expect(stats.sentences).toBe(1);
    expect(stats.paragraphs).toBe(2);
  });

  it('treats Arabic question mark (؟) as a sentence terminator', () => {
    expect(countTextStats('من هنا؟ أنا هنا.').sentences).toBe(2);
    expect(countTextStats('كيف حالك؟ بخير! وأنت؟').sentences).toBe(3);
    expect(countTextStats('من هنا؟؟؟ أنا هنا.').sentences).toBe(2);
  });

  it('counts mixed-script text in one pass', () => {
    const stats = countTextStats('عملت في React لمدة ٥ سنوات.');
    expect(stats.words).toBe(6);
    expect(stats.sentences).toBe(1);
  });

  it('empty and whitespace-only input is all zeros', () => {
    expect(countTextStats('')).toEqual({
      words: 0,
      characters: 0,
      sentences: 0,
      paragraphs: 0,
      readingTimeSec: 0,
    });
    expect(countTextStats('   \n\n  ').words).toBe(0);
  });

  it('leading/trailing whitespace does not create phantom words', () => {
    expect(countTextStats('  one   two  ').words).toBe(2);
  });

  it('estimates reading time at 200 wpm by default', () => {
    const stats = countTextStats('a b c d e f g h i j k l m n o p q r s t u v w x y z'); // 26 words
    expect(stats.readingTimeSec).toBe(Math.ceil((26 / DEFAULT_READING_WPM) * 60)); // 8
  });

  it('honours a custom reading rate (including fractional positive rates)', () => {
    const stats = countTextStats('one two three four', { readingWpm: 60 });
    expect(stats.readingTimeSec).toBe(4);
    expect(countTextStats('one', { readingWpm: 0.5 }).readingTimeSec).toBe(120);
  });

  it('rejects non-positive, null, NaN, and infinite readingWpm fail-closed with INVALID_INPUT', () => {
    for (const bad of [
      0,
      -10,
      null,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      'fast',
    ]) {
      expect(() => countTextStats('one two', { readingWpm: bad as never })).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
  });

  it('enforces the input limit', () => {
    expect(() => countTextStats('x'.repeat(1000), { maxChars: 500 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });

  it('rejects non-string input and invalid option types with INVALID_INPUT', () => {
    expect(() => countTextStats(42 as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => countTextStats('one', null as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => countTextStats('one', { readingWpm: 'fast' as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => countTextStats('one', { readingWpm: Number.NaN })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => countTextStats('x'.repeat(20), { limits: { maxInputChars: 10 } })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});
