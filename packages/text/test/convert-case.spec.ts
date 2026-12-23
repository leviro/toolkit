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

describe('convertCase — happy paths (Toolbay CaseConverter parity)', () => {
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
    // 'helloWorld' is ONE token lowercased (Toolbay parity, see module note).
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
    // Inherited Toolbay behaviour, documented in the module header: the
    // tokeniser is [A-Za-z0-9]+ so non-Latin text converts to nothing.
    expect(convertCase('مرحبا بالعالم', 'snake')).toBe('');
    expect(convertCase('مرحبا React 2026', 'kebab')).toBe('react-2026');
  });
});

describe('convertCase — errors', () => {
  it('rejects unknown modes with INVALID_INPUT', () => {
    expect(codeOf(() => convertCase('x', 'CONSTANT' as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => convertCase('x', '' as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => convertCase('x', 5 as never))).toBe('INVALID_INPUT');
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
  });
});
