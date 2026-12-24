import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TEXT_LIMITS,
  enforceTextChars,
  requireString,
  resolveTextLimits,
} from '../src/limits.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('resolveTextLimits', () => {
  it('returns the defaults when no limits are given', () => {
    expect(resolveTextLimits()).toEqual(DEFAULT_TEXT_LIMITS);
    expect(resolveTextLimits({})).toEqual(DEFAULT_TEXT_LIMITS);
  });

  it('merges caller values over the defaults', () => {
    const r = resolveTextLimits({ maxInputChars: 10 });
    expect(r.maxInputChars).toBe(10);
    expect(r.maxOutputChars).toBe(DEFAULT_TEXT_LIMITS.maxOutputChars);
  });

  it('rejects non-positive, non-integer, NaN and infinite limits with INVALID_INPUT', () => {
    for (const key of Object.keys(DEFAULT_TEXT_LIMITS) as Array<keyof typeof DEFAULT_TEXT_LIMITS>) {
      for (const bad of [0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 2]) {
        expect(
          codeOf(() => resolveTextLimits({ [key]: bad })),
          `${key}=${bad}`,
        ).toBe('INVALID_INPUT');
      }
    }
  });

  it('rejects non-number limit values', () => {
    expect(codeOf(() => resolveTextLimits({ maxInputChars: '100' as unknown as number }))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(() => resolveTextLimits({ maxLines: null as unknown as number }))).toBe(
      'INVALID_INPUT',
    );
  });

  it('rejects non-object limits containers with INVALID_INPUT', () => {
    for (const bad of [null, '100', 42, true, []]) {
      expect(
        codeOf(() => resolveTextLimits(bad as never)),
        String(bad),
      ).toBe('INVALID_INPUT');
    }
  });

  it('ignores unknown keys (a polluted options object cannot widen a budget)', () => {
    const polluted = JSON.parse('{"maxInputChars": 5, "__proto__": {"maxLines": 1}}');
    const r = resolveTextLimits(polluted);
    expect(r.maxInputChars).toBe(5);
    expect(r.maxLines).toBe(DEFAULT_TEXT_LIMITS.maxLines);
  });
});

describe('enforceTextChars', () => {
  it('passes at exactly the limit and throws above it', () => {
    const limits = resolveTextLimits({ maxInputChars: 10 });
    expect(() => enforceTextChars('0123456789', limits, 'x')).not.toThrow();
    expect(codeOf(() => enforceTextChars('0123456789a', limits, 'x'))).toBe('LIMIT_EXCEEDED');
  });
});

describe('requireString', () => {
  it('returns strings unchanged and rejects everything else with INVALID_INPUT', () => {
    expect(requireString('ok', 'v')).toBe('ok');
    for (const bad of [null, undefined, 42, {}, [], () => {}, Symbol('s')]) {
      expect(codeOf(() => requireString(bad, 'v'))).toBe('INVALID_INPUT');
    }
  });
});
