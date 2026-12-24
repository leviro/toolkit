import { describe, expect, it } from 'vitest';
import { transformLines } from '../src/lines.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('transformLines — pipeline', () => {
  it('defaults: trim + removeEmpty + dedupe ON, sort/case OFF', () => {
    const input = '  b  \na\nb\n\n   \na';
    expect(transformLines(input)).toBe('b\na');
  });

  it('trim:false keeps surrounding whitespace', () => {
    expect(transformLines('  a  \na', { trim: false, dedupe: false, removeEmpty: false })).toBe(
      '  a  \na',
    );
  });

  it('case folds per line', () => {
    expect(transformLines('Ab\nCD', { case: 'upper', dedupe: false })).toBe('AB\nCD');
    expect(transformLines('Ab\nCD', { case: 'lower', dedupe: false })).toBe('ab\ncd');
  });

  it('sort asc/desc use localeCompare, len sorts by length, reverse mirrors input', () => {
    expect(transformLines('b\na\nc', { sort: 'asc', dedupe: false })).toBe('a\nb\nc');
    expect(transformLines('b\na\nc', { sort: 'desc', dedupe: false })).toBe('c\nb\na');
    expect(transformLines('aaa\nb\ncc', { sort: 'len', dedupe: false })).toBe('b\ncc\naaa');
    expect(transformLines('a\nb\nc', { sort: 'reverse', dedupe: false })).toBe('c\nb\na');
  });

  it('sort runs AFTER dedupe and filters (component order)', () => {
    // 'b\na\nb' → dedupe → [b, a] → asc → [a, b]
    expect(transformLines('b\na\nb', { sort: 'asc' })).toBe('a\nb');
  });

  it('empty input yields empty output', () => {
    expect(transformLines('')).toBe('');
    expect(transformLines('   \n  \n')).toBe('');
  });

  it('a lone \\r stays part of the line (component split parity)', () => {
    expect(transformLines('a\r\nb', { trim: false, dedupe: false, removeEmpty: false })).toBe(
      'a\r\nb',
    );
  });

  it('numberLines prefixes after every other step', () => {
    expect(transformLines('b\na\nb', { sort: 'asc', numberLines: true })).toBe('1. a\n2. b');
    expect(transformLines('x', { numberLines: { start: 10, suffix: ') ' } })).toBe('10) x');
    expect(transformLines('x', { numberLines: false })).toBe('x');
  });
});

describe('transformLines — errors and limits', () => {
  it('rejects unknown, null, or hostile sort/case modes with INVALID_INPUT', () => {
    expect(codeOf(() => transformLines('x', { sort: 'random' as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => transformLines('x', { sort: null as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => transformLines('x', { case: 'Title' as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => transformLines('x', { case: null as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => transformLines('x', { sort: Object.create(null) as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(
      codeOf(() =>
        transformLines('x', { case: JSON.parse('{"toString":{},"valueOf":{}}') as never }),
      ),
    ).toBe('INVALID_INPUT');
  });

  it('rejects negative/NaN/null numberLines.start and non-string/null suffix', () => {
    expect(codeOf(() => transformLines('x', { numberLines: { start: -1 } }))).toBe('INVALID_INPUT');
    expect(codeOf(() => transformLines('x', { numberLines: { start: 1.5 } }))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(() => transformLines('x', { numberLines: { start: null as never } }))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(() => transformLines('x', { numberLines: { suffix: 5 as never } }))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(() => transformLines('x', { numberLines: { suffix: null as never } }))).toBe(
      'INVALID_INPUT',
    );
  });

  it('enforces the line budget with LIMIT_EXCEEDED', () => {
    const many = Array.from({ length: 60 }, (_, i) => `l${i}`).join('\n');
    expect(codeOf(() => transformLines(many, { limits: { maxLines: 50 } }))).toBe('LIMIT_EXCEEDED');
  });

  it('numbering can amplify past the output budget', () => {
    const many = Array.from({ length: 2000 }, () => 'x').join('\n');
    expect(
      codeOf(() =>
        transformLines(many, { dedupe: false, numberLines: true, limits: { maxOutputChars: 100 } }),
      ),
    ).toBe('LIMIT_EXCEEDED');
  });

  it('rejects line-numbering overflow past Number.MAX_SAFE_INTEGER while allowing exact safe boundary', () => {
    expect(
      transformLines('a', {
        dedupe: false,
        numberLines: { start: Number.MAX_SAFE_INTEGER },
      }),
    ).toBe(`${Number.MAX_SAFE_INTEGER}. a`);
    expect(
      transformLines('a\nb', {
        dedupe: false,
        numberLines: { start: Number.MAX_SAFE_INTEGER - 1 },
      }),
    ).toBe(`${Number.MAX_SAFE_INTEGER - 1}. a\n${Number.MAX_SAFE_INTEGER}. b`);
    expect(
      codeOf(() =>
        transformLines('a\nb\nc', {
          dedupe: false,
          numberLines: { start: Number.MAX_SAFE_INTEGER },
        }),
      ),
    ).toBe('LIMIT_EXCEEDED');
  });

  it('rejects non-string input', () => {
    expect(codeOf(() => transformLines(7 as never))).toBe('INVALID_INPUT');
  });

  it('enforces exact maxOutputChars boundary, suffix input limit, and option types', () => {
    expect(
      transformLines('a\nb', { dedupe: false, numberLines: true, limits: { maxOutputChars: 9 } }),
    ).toBe('1. a\n2. b');
    expect(
      codeOf(() =>
        transformLines('a\nb', { dedupe: false, numberLines: true, limits: { maxOutputChars: 8 } }),
      ),
    ).toBe('LIMIT_EXCEEDED');
    expect(
      codeOf(() =>
        transformLines('a', {
          numberLines: { suffix: '.'.repeat(20) },
          limits: { maxInputChars: 10 },
        }),
      ),
    ).toBe('LIMIT_EXCEEDED');
    expect(codeOf(() => transformLines('a', null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => transformLines('a', { trim: 'no' as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => transformLines('a', { removeEmpty: 0 as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => transformLines('a', { dedupe: 'yes' as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => transformLines('a', { numberLines: null as never }))).toBe('INVALID_INPUT');
    expect(codeOf(() => transformLines('a', { numberLines: 123 as never }))).toBe('INVALID_INPUT');
  });
});
