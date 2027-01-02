import { describe, expect, it } from 'vitest';
import { countUnicodeEscapes, decodeUnicodeEscapes, hasUnicodeEscapes } from '../src/unicode.js';

/**
 * Behaviour pinned as the toolkit's contract for `\uXXXX` decoding:
 * `input.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))`
 * plus the Toolkit additions (limit guard, count/has helpers).
 */

describe('decodeUnicodeEscapes', () => {
  it('decodes the JSON payload example', () => {
    expect(
      decodeUnicodeEscapes(
        '"name": "\\u0627\\u0633\\u0627\\u0645\\u0629 \\u0645\\u0627\\u0636\\u064a"',
      ),
    ).toBe('"name": "اسامة ماضي"');
  });

  it('decodes mixed Arabic and Latin escapes', () => {
    expect(decodeUnicodeEscapes('\\u0645\\u0631\\u062d\\u0628\\u0627 React')).toBe('مرحبا React');
  });

  it('is case-insensitive on hex digits', () => {
    expect(decodeUnicodeEscapes('\\u00e9\\u00E9')).toBe('éé');
  });

  it('combines surrogate pairs into astral characters', () => {
    expect(decodeUnicodeEscapes('\\ud83d\\ude00')).toBe('😀');
  });

  it('keeps lone surrogates lone instead of throwing', () => {
    const out = decodeUnicodeEscapes('\\ud83d');
    expect(out).toHaveLength(1);
    expect(out.codePointAt(0)).toBe(0xd83d);
  });

  it('leaves malformed and other escape forms untouched', () => {
    expect(decodeUnicodeEscapes('\\u06 \\uZZZZ \\u{627} \\x41')).toBe(
      '\\u06 \\uZZZZ \\u{627} \\x41',
    );
  });

  it('has no escape-level concept: the tail of \\\\uXXXX decodes', () => {
    // Inherited verbatim — the regex finds a the regex finds a
    // backslash followed by u + four hex digits wherever it occurs, so a
    // doubled backslash still decodes at its second slash. Pinned, not fixed.
    expect(decodeUnicodeEscapes('\\\\u0041\\u0042')).toBe('\\AB');
  });

  it('is a no-op when there are no escapes', () => {
    const plain = 'Hello مرحبا 123 !@#';
    expect(decodeUnicodeEscapes(plain)).toBe(plain);
  });

  it('handles empty input', () => {
    expect(decodeUnicodeEscapes('')).toBe('');
  });

  it('does not choke on a wall of escapes (linear scan)', () => {
    const wall = '\\u0627'.repeat(200_000); // 1 MB of escapes
    const t = performance.now();
    const out = decodeUnicodeEscapes(wall);
    expect(out).toBe('ا'.repeat(200_000));
    // Absolute-ms budget: calibrated on a fast machine, and the full verify
    // runs package suites in parallel (measured 520ms under that load). The
    // point is linearity — a quadratic scan of 200k escapes takes minutes —
    // so the budget stays far below that while surviving a loaded laptop.
    expect(performance.now() - t).toBeLessThan(1500);
  });

  it('enforces the input limit', () => {
    expect(() => decodeUnicodeEscapes('\\u0627'.repeat(600), { maxChars: 100 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });

  it('enforces maxOutputChars and rejects non-string input with INVALID_INPUT', () => {
    expect(decodeUnicodeEscapes('\\u0041\\u0042', { limits: { maxOutputChars: 2 } })).toBe('AB');
    expect(() =>
      decodeUnicodeEscapes('\\u0041\\u0042', { limits: { maxOutputChars: 1 } }),
    ).toThrowError(expect.objectContaining({ code: 'LIMIT_EXCEEDED' }));
    expect(() => decodeUnicodeEscapes('plain', { limits: { maxOutputChars: 4 } })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
    expect(() => decodeUnicodeEscapes(42 as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('decodes JS/JSON escapes when jsEscapes: true is enabled', () => {
    expect(
      decodeUnicodeEscapes('\\u0627\\u0644\\x20\\n\\t\\r\\/\\"\\\'\\\\', { jsEscapes: true }),
    ).toBe('ال \n\t/"\'\\');
    expect(decodeUnicodeEscapes('\\ud83d\\ude00\\/', { jsEscapes: true })).toBe('😀/');
    expect(decodeUnicodeEscapes('plain text', { jsEscapes: true })).toBe('plain text');
    expect(() => decodeUnicodeEscapes('a', { jsEscapes: 'yes' as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});

describe('countUnicodeEscapes / hasUnicodeEscapes', () => {
  it('counts well-formed escapes only', () => {
    expect(countUnicodeEscapes('\\u0627\\u0628 \\u06 \\uZZZZ')).toBe(2);
    expect(countUnicodeEscapes('no escapes here')).toBe(0);
  });

  it('is repeatable (no lastIndex leakage on the shared regex)', () => {
    const s = '\\u0627\\u0628';
    expect(hasUnicodeEscapes(s)).toBe(true);
    expect(hasUnicodeEscapes('plain')).toBe(false);
    expect(countUnicodeEscapes(s)).toBe(2);
    expect(countUnicodeEscapes(s)).toBe(2);
  });

  it('detects presence', () => {
    expect(hasUnicodeEscapes('a\\u0627b')).toBe(true);
    // Naive semantics, pinned: the regex matches at the second backslash.
    expect(hasUnicodeEscapes('a\\\\u0627b')).toBe(true);
    expect(hasUnicodeEscapes('plain')).toBe(false);
  });

  it('countUnicodeEscapes and hasUnicodeEscapes reject non-string input and enforce limits', () => {
    expect(() => countUnicodeEscapes(null as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => hasUnicodeEscapes(null as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => hasUnicodeEscapes('a'.repeat(100), { maxChars: 10 })).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});
