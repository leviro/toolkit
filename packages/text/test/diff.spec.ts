import { describe, expect, it } from 'vitest';
import { diffLines } from '../src/diff.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

describe('diffLines — LCS edit script', () => {
  it('identical texts are all "same"', () => {
    expect(diffLines('a\nb\nc', 'a\nb\nc')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'same', text: 'b' },
      { type: 'same', text: 'c' },
    ]);
  });

  it('a changed middle line is remove + add around the common lines', () => {
    // Deterministic tie-break (component parity): REMOVE is preferred on ties.
    expect(diffLines('a\nb\nc', 'a\nx\nc')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'remove', text: 'b' },
      { type: 'add', text: 'x' },
      { type: 'same', text: 'c' },
    ]);
  });

  it('pure insertion and pure deletion', () => {
    expect(diffLines('a\nc', 'a\nb\nc')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'add', text: 'b' },
      { type: 'same', text: 'c' },
    ]);
    expect(diffLines('a\nb\nc', 'a\nc')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'remove', text: 'b' },
      { type: 'same', text: 'c' },
    ]);
  });

  it('empty vs non-empty: "" splits to one empty line (component parity)', () => {
    // ''.split('\n') is [''] — the empty document is ONE empty line, so the
    // diff reports that line as removed and the new line as added.
    expect(diffLines('', 'x')).toEqual([
      { type: 'remove', text: '' },
      { type: 'add', text: 'x' },
    ]);
    expect(diffLines('x', '')).toEqual([
      { type: 'remove', text: 'x' },
      { type: 'add', text: '' },
    ]);
    expect(diffLines('', '')).toEqual([{ type: 'same', text: '' }]);
  });

  it('the "same" rows are exactly a subsequence of both sides (LCS invariant)', () => {
    const left = 'one\ntwo\nthree\nfour\n';
    const right = 'one\n2\nthree\nfour\nfive\n';
    const rows = diffLines(left, right);
    const same = rows.filter((r) => r.type === 'same').map((r) => r.text);
    // same rows appear in order on both sides
    let li = 0;
    let ri = 0;
    const l = left.split('\n');
    const r = right.split('\n');
    for (const text of same) {
      while (li < l.length && l[li] !== text) li++;
      while (ri < r.length && r[ri] !== text) ri++;
      expect(li < l.length && ri < r.length).toBe(true);
      li++;
      ri++;
    }
    // The LCS length is optimal for this pair: one\ntwo|2\nthree\nfour\n
    expect(same).toEqual(['one', 'three', 'four', '']);
  });

  it('keeps \\r on lines (component split parity, documented quirk)', () => {
    const rows = diffLines('a\r\nb', 'a\r\nc');
    expect(rows.map((r) => r.text)).toContain('a\r');
  });
});

describe('diffLines — limits and errors', () => {
  it('rejects per-side line overflows with LIMIT_EXCEEDED', () => {
    const many = Array.from({ length: 60 }, (_, i) => `l${i}`).join('\n');
    expect(codeOf(() => diffLines(many, 'x', { limits: { maxLinesPerSide: 50 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(codeOf(() => diffLines('x', many, { limits: { maxLinesPerSide: 50 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('reports the counts in details', () => {
    const many = 'a\n'.repeat(51);
    try {
      diffLines(many, 'x', { limits: { maxLinesPerSide: 50 } });
      throw new Error('unreachable');
    } catch (err) {
      const details = (err as { details?: Record<string, unknown> }).details;
      expect(details?.lines).toBe(52);
      expect(details?.maxLinesPerSide).toBe(50);
      expect(details?.side).toBe('left');
    }
  });

  it('enforces the per-string character budget', () => {
    expect(codeOf(() => diffLines('a'.repeat(100), 'b', { limits: { maxInputChars: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('rejects non-string sides', () => {
    expect(codeOf(() => diffLines(1 as never, 'x'))).toBe('INVALID_INPUT');
    expect(codeOf(() => diffLines('x', undefined as never))).toBe('INVALID_INPUT');
  });

  it('rejects invalid limits', () => {
    expect(codeOf(() => diffLines('x', 'y', { limits: { maxLinesPerSide: -5 } }))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(() => diffLines('x', 'y', null as never))).toBe('INVALID_INPUT');
  });

  it('allows exact maxLinesPerSide and enforces maxOutputChars', () => {
    const exact = Array.from({ length: 50 }, (_, i) => `l${i}`).join('\n');
    expect(diffLines(exact, exact, { limits: { maxLinesPerSide: 50 } })).toHaveLength(50);
    expect(diffLines('ab', 'c', { limits: { maxOutputChars: 3 } })).toEqual([
      { type: 'remove', text: 'ab' },
      { type: 'add', text: 'c' },
    ]);
    expect(codeOf(() => diffLines('ab', 'c', { limits: { maxOutputChars: 2 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });
});
