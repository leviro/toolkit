import { describe, expect, it } from 'vitest';
import { findReplace } from '../src/find-replace.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('findReplace — literal semantics (G1-1: no regex, ever)', () => {
  it('replaces every occurrence by default and counts them', () => {
    expect(findReplace('a b a', { find: 'a', replace: 'X' })).toEqual({ text: 'X b X', count: 2 });
  });

  it('replace defaults to ""', () => {
    // 'catalog' minus its leading 'cat' is 'alog' — both occurrences go.
    expect(findReplace('cat catalog', { find: 'cat' })).toEqual({ text: ' alog', count: 2 });
  });

  it('regex metacharacters in find are LITERAL', () => {
    // The pattern '(a+)' exists only as the literal five characters; it does
    // not match inside 'aaa'.
    expect(findReplace('aaa total', { find: '(a+)' })).toEqual({
      text: 'aaa total',
      count: 0,
    });
    expect(findReplace('a.*b', { find: '.*', replace: '-' })).toEqual({
      text: 'a-b',
      count: 1,
    });
  });

  it('$-patterns in replace are LITERAL (no $&, $1, $` expansion)', () => {
    // Under regex semantics '$&' would expand to the match ('$'); literal
    // semantics insert the five characters verbatim.
    expect(findReplace('price 5', { find: '5', replace: '$&' })).toEqual({
      text: 'price $&',
      count: 1,
    });
    expect(findReplace('x', { find: 'x', replace: "$`$'" })).toEqual({
      text: "$`$'",
      count: 1,
    });
  });

  it('case-insensitive by default (component default)', () => {
    expect(findReplace('Hello hello HELLO', { find: 'hello', replace: 'hi' })).toEqual({
      text: 'hi hi hi',
      count: 3,
    });
  });

  it('caseSensitive:true matches exactly', () => {
    expect(findReplace('Hello hello', { find: 'hello', caseSensitive: true })).toEqual({
      text: 'Hello ',
      count: 1,
    });
  });

  it('all:false replaces only the first but still counts all (component status-bar parity)', () => {
    expect(findReplace('a b a a', { find: 'a', replace: 'Z', all: false })).toEqual({
      text: 'Z b a a',
      count: 3,
    });
  });

  it('empty find is a pass-through with count 0', () => {
    expect(findReplace('anything', { find: '' })).toEqual({ text: 'anything', count: 0 });
  });

  it('find longer than text, and no-match cases, are clean', () => {
    expect(findReplace('ab', { find: 'abc' })).toEqual({ text: 'ab', count: 0 });
    expect(findReplace('', { find: 'x' })).toEqual({ text: '', count: 0 });
  });

  it('occurrences are non-overlapping, left-to-right', () => {
    expect(findReplace('aaaa', { find: 'aa', replace: '-' })).toEqual({ text: '--', count: 2 });
  });
});

describe('findReplace — adversarial input', () => {
  it('a ReDoS-shaped find string is inert (indexOf, not RegExp)', () => {
    const evil = '(a+)+$';
    const text = `prefix ${'a'.repeat(100_000)} suffix`;
    const t = performance.now();
    const out = findReplace(text, { find: evil });
    expect(out.count).toBe(0);
    expect(performance.now() - t).toBeLessThan(1000);
  });

  it('a huge text with many matches stays linear', () => {
    const text = 'ab'.repeat(200_000); // 400k chars
    const t = performance.now();
    const out = findReplace(text, { find: 'ab', replace: 'x' });
    expect(out.count).toBe(200_000);
    expect(performance.now() - t).toBeLessThan(3000);
  });
});

describe('findReplace — errors and limits', () => {
  it('rejects non-string text/find/replace with INVALID_INPUT', () => {
    expect(codeOf(() => findReplace(5 as never, { find: 'a' }))).toBe('INVALID_INPUT');
    expect(codeOf(() => findReplace('a', { find: 5 as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => findReplace('a', { find: 'a', replace: 5 as never }))).toBe(
      'INVALID_INPUT',
    );
    // A JSON-parsed options object with a nested object replace value (the
    // prototype-pollution shape) is rejected, not stringified.
    expect(
      codeOf(() => findReplace('a', JSON.parse('{"find":"__proto__","replace":{"toString":{}}}'))),
    ).toBe('INVALID_INPUT');
  });

  it('rejects a missing options object', () => {
    expect(codeOf(() => findReplace('a', undefined as never))).toBe('INVALID_INPUT');
  });

  it('enforces the input budget on text AND find', () => {
    expect(
      codeOf(() => findReplace('x'.repeat(100), { find: 'x', limits: { maxInputChars: 10 } })),
    ).toBe('LIMIT_EXCEEDED');
    expect(
      codeOf(() => findReplace('x', { find: 'y'.repeat(100), limits: { maxInputChars: 10 } })),
    ).toBe('LIMIT_EXCEEDED');
  });
});
