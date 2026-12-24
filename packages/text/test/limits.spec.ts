import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TEXT_LIMITS,
  enforceOutputChars,
  enforceTextChars,
  requireString,
  resolveLegacyLimits,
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

  it('rejects hostile objects (null-prototype, broken toString/valueOf, throwing getters) with INVALID_INPUT', () => {
    const brokenProto = JSON.parse('{"toString":{},"valueOf":{}}');
    const throwingToString = {
      get toString(): never {
        throw new TypeError('hostile getter');
      },
    };
    const throwingProp = {};
    Object.defineProperty(throwingProp, 'maxInputChars', {
      enumerable: true,
      get() {
        throw new Error('getter boom');
      },
    });

    for (const bad of [Object.create(null), brokenProto, throwingToString, Symbol('x'), 1n]) {
      expect(codeOf(() => resolveTextLimits({ maxInputChars: bad as never }))).toBe(
        'INVALID_INPUT',
      );
      expect(codeOf(() => resolveLegacyLimits({ maxChars: bad as never }, 'fn'))).toBe(
        'INVALID_INPUT',
      );
    }
    expect(codeOf(() => resolveTextLimits(throwingProp as never))).toBe('INVALID_INPUT');
  });
});

describe('enforceTextChars', () => {
  it('passes at exactly the limit and throws above it', () => {
    const limits = resolveTextLimits({ maxInputChars: 10 });
    expect(() => enforceTextChars('0123456789', limits, 'x')).not.toThrow();
    expect(codeOf(() => enforceTextChars('0123456789a', limits, 'x'))).toBe('LIMIT_EXCEEDED');
  });

  it('fails closed on invalid arguments and non-positive/NaN/null limits', () => {
    expect(codeOf(() => enforceTextChars(null as never, DEFAULT_TEXT_LIMITS, 'x'))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(() => enforceTextChars('abc', null as never, 'x'))).toBe('INVALID_INPUT');
    expect(codeOf(() => enforceTextChars('abc', DEFAULT_TEXT_LIMITS, null as never))).toBe(
      'INVALID_INPUT',
    );
    for (const bad of [NaN, 0, -1, Infinity, 1.5, Object.create(null)]) {
      expect(
        codeOf(() =>
          enforceTextChars('abc', { ...DEFAULT_TEXT_LIMITS, maxInputChars: bad as never }, 'x'),
        ),
      ).toBe('INVALID_INPUT');
    }
  });
});

describe('enforceOutputChars', () => {
  it('passes at exactly the limit and throws above it', () => {
    const limits = resolveTextLimits({ maxOutputChars: 10 });
    expect(() => enforceOutputChars(10, limits, 'x')).not.toThrow();
    expect(codeOf(() => enforceOutputChars(11, limits, 'x'))).toBe('LIMIT_EXCEEDED');
  });

  it('fails closed on null limits, NaN/negative/non-integer counts, and invalid limits', () => {
    expect(codeOf(() => enforceOutputChars(5, null as never, 'x'))).toBe('INVALID_INPUT');
    expect(codeOf(() => enforceOutputChars(5, DEFAULT_TEXT_LIMITS, null as never))).toBe(
      'INVALID_INPUT',
    );
    for (const badCount of [NaN, -1, Infinity, 1.5, '5', Object.create(null)]) {
      expect(codeOf(() => enforceOutputChars(badCount as never, DEFAULT_TEXT_LIMITS, 'x'))).toBe(
        'INVALID_INPUT',
      );
    }
    for (const badLimit of [NaN, 0, -1, Infinity, 1.5, Object.create(null)]) {
      expect(
        codeOf(() =>
          enforceOutputChars(5, { ...DEFAULT_TEXT_LIMITS, maxOutputChars: badLimit as never }, 'x'),
        ),
      ).toBe('INVALID_INPUT');
    }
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
