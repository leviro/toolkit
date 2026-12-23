import { describe, expect, it } from 'vitest';
import {
  assertPixelBudget,
  DEFAULT_MAX_INPUT_BYTES,
  DEFAULT_MAX_PIXELS,
  MAX_IFD_ENTRIES,
  resolvePositiveInt,
} from '../src/limits.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  return 'NO_THROW';
};

describe('resolvePositiveInt', () => {
  it('undefined falls back to the default', () => {
    expect(resolvePositiveInt(undefined, 100, 'x')).toBe(100);
  });

  it('accepts positive safe integers', () => {
    expect(resolvePositiveInt(1, 100, 'x')).toBe(1);
    expect(resolvePositiveInt(Number.MAX_SAFE_INTEGER, 100, 'x')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('everything else is INVALID_INPUT — never "limit disabled"', () => {
    for (const bad of [0, -1, -100, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 2]) {
      expect(codeOf(() => resolvePositiveInt(bad, 100, 'x'))).toBe('INVALID_INPUT');
    }
  });
});

describe('assertPixelBudget', () => {
  it('passes for sizes within the ceiling', () => {
    expect(() => assertPixelBudget(100, 100)).not.toThrow();
    expect(() => assertPixelBudget(1000, 1000, 1_000_000)).not.toThrow();
  });

  it('over the ceiling is PIXEL_LIMIT_EXCEEDED', () => {
    expect(codeOf(() => assertPixelBudget(10_000, 10_000))).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(codeOf(() => assertPixelBudget(100, 101, 10_000))).toBe('PIXEL_LIMIT_EXCEEDED');
  });

  it('invalid dimensions are INVALID_INPUT, not a silent NaN pass', () => {
    // The trap: NaN > maxPixels is false, so an unchecked multiply would pass.
    expect(codeOf(() => assertPixelBudget(NaN, 100))).toBe('INVALID_INPUT');
    expect(codeOf(() => assertPixelBudget(100, Infinity))).toBe('INVALID_INPUT');
    expect(codeOf(() => assertPixelBudget(0, 100))).toBe('INVALID_INPUT');
    expect(codeOf(() => assertPixelBudget(-5, 100))).toBe('INVALID_INPUT');
    expect(codeOf(() => assertPixelBudget(1.5, 100))).toBe('INVALID_INPUT');
  });
});

describe('default budgets', () => {
  it('match the package matrix and the TIFF spec cap', () => {
    expect(DEFAULT_MAX_INPUT_BYTES).toBe(25_000_000);
    expect(DEFAULT_MAX_PIXELS).toBe(40_000_000);
    expect(MAX_IFD_ENTRIES).toBe(256);
  });
});
