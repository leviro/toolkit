import { describe, expect, it } from 'vitest';
import { CASE_MODES, convertCase } from '../src/convert-case.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('convertCase — happy paths', () => {
  it('upper / lower', () => {
    expect(convertCase('Hello World', 'upper')).toBe('HELLO WORLD');
    expect(convertCase('Hello World', 'lower')).toBe('hello world');
  });

  it('title', () => {
    expect(convertCase('hello world', 'title')).toBe('Hello World');
    expect(convertCase('HELLO WORLD', 'title')).toBe('Hello World');
  });

  it('sentence', () => {
    expect(convertCase('hello world. how are you', 'sentence')).toBe('Hello world. How are you');
  });

  it('camel', () => {
    expect(convertCase('hello world foo_bar', 'camel')).toBe('helloWorldFooBar');
  });

  it('pascal', () => {
    expect(convertCase('hello world foo_bar', 'pascal')).toBe('HelloWorldFooBar');
  });

  it('snake', () => {
    // Component tokeniser is [A-Za-z0-9]+ — it does NOT split camelCase, so
    // 'helloWorld' is ONE token lowercased.
    expect(convertCase('helloWorld again!', 'snake')).toBe('helloworld_again');
    expect(convertCase('hello world foo_bar', 'snake')).toBe('hello_world_foo_bar');
  });

  it('kebab', () => {
    expect(convertCase('helloWorld again!', 'kebab')).toBe('helloworld-again');
  });

  it('CASE_MODES lists exactly the eight modes', () => {
    expect(CASE_MODES).toEqual([
      'upper',
      'lower',
      'title',
      'sentence',
      'camel',
      'pascal',
      'snake',
      'kebab',
    ]);
  });

  it('DOCUMENTED QUIRK: identifier cases are ASCII-tokenised — Arabic yields ""', () => {
    // Documented in the module header: the
    // tokeniser is [A-Za-z0-9]+ so non-Latin text converts to nothing.
    expect(convertCase('مرحبا بالعالم', 'snake')).toBe('');
    expect(convertCase('مرحبا React 2026', 'kebab')).toBe('react-2026');
  });
});

describe('convertCase — errors', () => {
  it('rejects unknown modes and hostile objects with INVALID_INPUT', () => {
    expect(codeOf(() => convertCase('x', 'CONSTANT' as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => convertCase('x', '' as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => convertCase('x', 5 as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => convertCase('x', Object.create(null) as never))).toBe('INVALID_INPUT');
    expect(
      codeOf(() => convertCase('x', JSON.parse('{"toString":{},"valueOf":{}}') as never)),
    ).toBe('INVALID_INPUT');
    expect(
      codeOf(() =>
        convertCase('x', {
          get toString(): never {
            throw new TypeError('hostile');
          },
        } as never),
      ),
    ).toBe('INVALID_INPUT');
  });

  it('rejects prototype-chain "modes" (constructor/toString/__proto__) — no inherited lookup', () => {
    for (const evil of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(
        codeOf(() => convertCase('x', evil as never)),
        evil,
      ).toBe('INVALID_INPUT');
    }
  });

  it('rejects non-string text with INVALID_INPUT', () => {
    expect(codeOf(() => convertCase(42 as never, 'upper'))).toBe('INVALID_INPUT');
    expect(codeOf(() => convertCase(null as never, 'upper'))).toBe('INVALID_INPUT');
  });

  it('enforces the input budget with LIMIT_EXCEEDED', () => {
    expect(
      codeOf(() => convertCase('x'.repeat(100), 'upper', { limits: { maxInputChars: 50 } })),
    ).toBe('LIMIT_EXCEEDED');
  });

  it('rejects invalid limits with INVALID_INPUT', () => {
    expect(codeOf(() => convertCase('x', 'upper', { limits: { maxInputChars: 0 } }))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(() => convertCase('x', 'upper', null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => convertCase('x', 'upper', [] as never))).toBe('INVALID_INPUT');
  });

  it('enforces maxOutputChars on Unicode case amplification and exact boundaries', () => {
    // Turkish dotted I lowercases to 'i\u0307' (2x expansion)
    expect(convertCase('İİİ', 'lower', { limits: { maxOutputChars: 6 } })).toBe(
      'i\u0307'.repeat(3),
    );
    expect(codeOf(() => convertCase('İİİ', 'lower', { limits: { maxOutputChars: 5 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    // Sharp S uppercases to 'SS' (2x), ligature ffi uppercases to 'FFI' (3x)
    expect(convertCase('ßß', 'upper', { limits: { maxOutputChars: 4 } })).toBe('SSSS');
    expect(codeOf(() => convertCase('ßß', 'upper', { limits: { maxOutputChars: 3 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(convertCase('ﬃﬃ', 'upper', { limits: { maxOutputChars: 6 } })).toBe('FFIFFI');
    expect(codeOf(() => convertCase('ﬃﬃ', 'upper', { limits: { maxOutputChars: 5 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    // Title / sentence / identifier cases when maxOutputChars < maxInputChars
    expect(convertCase('hello world', 'snake', { limits: { maxOutputChars: 11 } })).toBe(
      'hello_world',
    );
    expect(
      codeOf(() => convertCase('hello world', 'snake', { limits: { maxOutputChars: 10 } })),
    ).toBe('LIMIT_EXCEEDED');
    expect(codeOf(() => convertCase('İİ', 'title', { limits: { maxOutputChars: 3 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(codeOf(() => convertCase('İİ', 'sentence', { limits: { maxOutputChars: 3 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });
});
