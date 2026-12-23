import { describe, expect, it } from 'vitest';
import { parsePageRanges } from '../src/ranges.js';

describe('parsePageRanges — strict (default): accurate validation', () => {
  it('parses singletons, ranges, and both separators', () => {
    expect(parsePageRanges('2', { pageCount: 10 })).toEqual([1]);
    expect(parsePageRanges('1,3-5,8', { pageCount: 10 })).toEqual([0, 2, 3, 4, 7]);
    expect(parsePageRanges('1:3', { pageCount: 10 })).toEqual([0, 1, 2]);
    expect(parsePageRanges(' 2 - 4 ', { pageCount: 10 })).toEqual([1, 2, 3]);
    expect(parsePageRanges('2,2', { pageCount: 10 })).toEqual([1, 1]); // duplicates honoured
  });

  it('accepts the boundary pages', () => {
    expect(parsePageRanges('1,10', { pageCount: 10 })).toEqual([0, 9]);
    expect(parsePageRanges('1-10', { pageCount: 10 })).toHaveLength(10);
  });

  it('rejects an empty spec', () => {
    expect(() => parsePageRanges('', { pageCount: 10 })).toThrow(/empty/i);
    expect(() => parsePageRanges('   ', { pageCount: 10 })).toThrow(/empty/i);
    expect(() => parsePageRanges(',', { pageCount: 10 })).toThrow(/chunk/i);
  });

  it('rejects out-of-page numbers', () => {
    expect(() => parsePageRanges('0', { pageCount: 10 })).toThrow(/outside 1\.\.10/);
    expect(() => parsePageRanges('11', { pageCount: 10 })).toThrow(/outside 1\.\.10/);
    expect(() => parsePageRanges('2-11', { pageCount: 10 })).toThrow(/outside 1\.\.10/);
    expect(() => parsePageRanges('-1', { pageCount: 10 })).toThrow(/chunk/i); // sign is not a digit
  });

  it('rejects reversed ranges', () => {
    expect(() => parsePageRanges('3-1', { pageCount: 10 })).toThrow(/reversed/i);
  });

  it('rejects prefix numbers and words (no parseInt tolerance)', () => {
    expect(() => parsePageRanges('3abc', { pageCount: 10 })).toThrow(/chunk/i);
    expect(() => parsePageRanges('abc', { pageCount: 10 })).toThrow(/chunk/i);
    expect(() => parsePageRanges('1-2-3', { pageCount: 10 })).toThrow(/chunk/i);
    expect(() => parsePageRanges('1..3', { pageCount: 10 })).toThrow(/chunk/i);
  });

  it('rejects a non-integer pageCount', () => {
    expect(() => parsePageRanges('1', { pageCount: 1.5 })).toThrow(/pageCount/);
    expect(() => parsePageRanges('1', { pageCount: -1 })).toThrow(/pageCount/);
  });

  it('enforces maxIndices as a typed error, not a truncation', () => {
    expect(() => parsePageRanges('1-100', { pageCount: 100, maxIndices: 10 })).toThrow(
      /more than 10/,
    );
    // Exactly at the cap is fine.
    expect(parsePageRanges('1-10', { pageCount: 10, maxIndices: 10 })).toHaveLength(10);
  });

  it('non-string spec is INVALID_INPUT', () => {
    expect(() => parsePageRanges(42 as unknown as string, { pageCount: 5 })).toThrow(/string/);
  });
});

describe('parsePageRanges — tolerant: Toolbay byte-parity (quirks pinned)', () => {
  const t = { strict: false } as const;

  it('matches Toolbay on well-formed specs', () => {
    expect(parsePageRanges('1,3-5,8', { pageCount: 10, ...t })).toEqual([0, 2, 3, 4, 7]);
    expect(parsePageRanges('1:3', { pageCount: 10, ...t })).toEqual([0, 1, 2]);
  });

  it('QUIRK: parseInt prefix behaviour — "3abc" is 3', () => {
    expect(parsePageRanges('3abc', { pageCount: 10, ...t })).toEqual([2]);
    expect(parsePageRanges(' 4 ', { pageCount: 10, ...t })).toEqual([3]);
  });

  it('QUIRK: invalid chunks are silently skipped, never an error', () => {
    expect(parsePageRanges('abc,2', { pageCount: 10, ...t })).toEqual([1]);
    expect(parsePageRanges('0,11', { pageCount: 10, ...t })).toEqual([]);
    expect(parsePageRanges('', { pageCount: 10, ...t })).toEqual([]);
  });

  it('QUIRK: reversed ranges and multi-part chunks are dropped', () => {
    expect(parsePageRanges('3-1', { pageCount: 10, ...t })).toEqual([]);
    expect(parsePageRanges('1-2-3', { pageCount: 10, ...t })).toEqual([]);
  });

  it('QUIRK: maxIndices truncates mid-range and may return maxIndices+1 entries', () => {
    // Toolbay's check is `> limit`, so a range that crosses the cap yields
    // limit+1 indices. Reproduced deliberately; strict mode does not have it.
    const result = parsePageRanges('1-100', { pageCount: 100, maxIndices: 10, ...t });
    expect(result.length).toBe(11);
    expect(result[10]).toBe(10);
  });

  it("a mixed spec keeps Toolbay's skip-and-continue flow", () => {
    expect(parsePageRanges('2,abc,4-6,99', { pageCount: 10, ...t })).toEqual([1, 3, 4, 5]);
  });
});

describe('parsePageRanges — safe-integer validation (acceptance regression)', () => {
  const t = { strict: false } as const;

  it('rejects unsafe-integer pageCount in BOTH modes', () => {
    for (const options of [{}, t]) {
      expect(() =>
        parsePageRanges('1', { pageCount: Number.MAX_SAFE_INTEGER + 2, ...options }),
      ).toThrow(/safe integer/);
      expect(() => parsePageRanges('1', { pageCount: Infinity, ...options })).toThrow(
        /safe integer/,
      );
      expect(() => parsePageRanges('1', { pageCount: NaN, ...options })).toThrow(/safe integer/);
    }
    // The largest safe integer is accepted (a spec that large simply yields
    // nothing for small pageCount bounds).
    expect(() => parsePageRanges('1', { pageCount: Number.MAX_SAFE_INTEGER, ...t })).not.toThrow();
  });

  it('rejects invalid maxIndices in BOTH modes', () => {
    for (const bad of [1.5, -1, Number.MAX_SAFE_INTEGER + 2, Infinity, NaN]) {
      expect(() => parsePageRanges('1-3', { pageCount: 10, maxIndices: bad })).toThrow(
        /maxIndices/,
      );
      expect(() => parsePageRanges('1-3', { pageCount: 10, maxIndices: bad, ...t })).toThrow(
        /maxIndices/,
      );
    }
    // 0 is a VALID maxIndices (not INVALID_INPUT): strict then rejects any
    // expansion as LIMIT_EXCEEDED, exactly like any other cap.
    expect(() => parsePageRanges('1', { pageCount: 10, maxIndices: 0 })).toThrow(/more than 0/);
  });
});
