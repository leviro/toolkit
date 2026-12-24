import { describe, expect, it } from 'vitest';
import { morseDecode, morseEncode } from '../src/morse.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('morseEncode', () => {
  it('encodes letters and digits', () => {
    expect(morseEncode('SOS')).toBe('... --- ...');
    expect(morseEncode('Hello World')).toBe('.... . .-.. .-.. --- / .-- --- .-. .-.. -..');
  });

  it('encodes the punctuation set', () => {
    expect(morseEncode('!')).toBe('-.-.--');
    expect(morseEncode('123')).toBe('.---- ..--- ...--');
  });

  it('DROPS unsupported characters silently (component behaviour)', () => {
    expect(morseEncode('abcé')).toBe('.- -... -.-.');
    expect(morseEncode('مرحبا')).toBe(''); // no Morse representation
  });

  it('whitespace-only input yields ""', () => {
    expect(morseEncode('')).toBe('');
    expect(morseEncode('   \n ')).toBe('');
  });
});

describe('morseDecode', () => {
  it('decodes letters, digits and word separators', () => {
    expect(morseDecode('... --- ...')).toBe('SOS');
    expect(morseDecode('.... . .-.. .-.. --- / .-- --- .-. .-.. -..')).toBe('HELLO WORLD');
  });

  it('drops unknown codes silently (component behaviour)', () => {
    // Codes are whitespace-separated within a word; an unmapped token decodes
    // to nothing.
    expect(morseDecode('... ...zzz ...')).toBe('SS');
  });

  it('whitespace-only input yields ""', () => {
    expect(morseDecode('')).toBe('');
    expect(morseDecode('... / ...')).toBe('S S');
  });

  it('round-trips the mapped character set', () => {
    const src = 'The QUICK 0987 fox! (ok)';
    // Only characters present in BOTH directions survive the round trip:
    // encode drops nothing here, decode maps every code back.
    expect(morseDecode(morseEncode(src))).toBe(src.toUpperCase().replace(/\s+/g, ' '));
  });
});

describe('morse — errors and limits', () => {
  it('rejects non-string input', () => {
    expect(codeOf(() => morseEncode(5 as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => morseDecode(null as never))).toBe('INVALID_INPUT');
  });

  it('enforces the input budget in both directions', () => {
    expect(codeOf(() => morseEncode('a'.repeat(100), { limits: { maxInputChars: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(codeOf(() => morseDecode('.-'.repeat(100), { limits: { maxInputChars: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('enforces maxOutputChars on amplification and exact boundaries', () => {
    // '$$' -> '...-..- ...-..-' (15 chars)
    expect(morseEncode('$$', { limits: { maxOutputChars: 15 } })).toBe('...-..- ...-..-');
    expect(codeOf(() => morseEncode('$$', { limits: { maxOutputChars: 14 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    // '... --- ...' -> 'SOS' (3 chars)
    expect(morseDecode('... --- ...', { limits: { maxOutputChars: 3 } })).toBe('SOS');
    expect(codeOf(() => morseDecode('... --- ...', { limits: { maxOutputChars: 2 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('rejects malformed options', () => {
    expect(codeOf(() => morseEncode('a', null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => morseDecode('.-', [] as never))).toBe('INVALID_INPUT');
  });
});
