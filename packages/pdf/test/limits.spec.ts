/**
 * Limits regression tests (acceptance pass): positive-safe-integer
 * validation applied uniformly across every operation, and the cumulative
 * chunked-split output budget.
 */
import { describe, expect, it } from 'vitest';
import { inspectPdf } from '../src/inspect.js';
import { DEFAULT_PDF_LIMITS, resolveLimits } from '../src/limits.js';
import { mergePdf } from '../src/merge.js';
import { organizePdf } from '../src/organize.js';
import { splitPdf, splitPdfMany } from '../src/split.js';
import { makeOrderDoc } from './helpers.js';

const LIMIT_KEYS = Object.keys(DEFAULT_PDF_LIMITS) as Array<keyof typeof DEFAULT_PDF_LIMITS>;

const BAD_VALUES: Array<[string, number]> = [
  ['fractional', 1.5],
  ['unsafe integer', Number.MAX_SAFE_INTEGER + 2],
  ['Infinity', Infinity],
  ['-Infinity', -Infinity],
  ['NaN', NaN],
  ['zero', 0],
  ['negative', -1],
];

describe('resolveLimits — positive safe integers, uniformly', () => {
  it('rejects every junk class for every limit key', () => {
    for (const key of LIMIT_KEYS) {
      for (const [label, value] of BAD_VALUES) {
        expect(() => resolveLimits({ [key]: value }), `${key} = ${label} must be rejected`).toThrow(
          /positive safe integer/,
        );
      }
    }
  });

  it('accepts the defaults and valid overrides', () => {
    expect(resolveLimits()).toEqual(DEFAULT_PDF_LIMITS);
    expect(resolveLimits({ maxPages: 1 }).maxPages).toBe(1);
    expect(
      resolveLimits({ maxTotalOutputBytes: Number.MAX_SAFE_INTEGER }).maxTotalOutputBytes,
    ).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('applies the validation through EVERY operation, not just the resolver', async () => {
    const doc = await makeOrderDoc(2);
    // Every operation resolves its limits as its FIRST act, so a junk
    // limit is INVALID_INPUT before any parsing — including for encrypted
    // input, whose verdict path must never swallow a bad budget.
    for (const key of LIMIT_KEYS) {
      for (const [label, value] of BAD_VALUES) {
        const limits = { [key]: value };
        const calls: Array<[string, Promise<unknown>]> = [
          ['mergePdf', mergePdf([doc], { limits })],
          ['splitPdf(ranges)', splitPdf(doc, { ranges: '1', limits })],
          ['splitPdf(chunks)', splitPdf(doc, { chunkPages: 1, limits })],
          ['splitPdfMany', splitPdfMany(doc, { ranges: ['1'], limits })],
          ['organizePdf', organizePdf(doc, { order: [0] }, { limits })],
          ['inspectPdf', inspectPdf(doc, { limits })],
        ];
        for (const [op, promise] of calls) {
          await expect(promise, `${op} ${key} = ${label}`).rejects.toMatchObject({
            code: 'INVALID_INPUT',
          });
        }
      }
    }
  });
});

describe('splitPdf — cumulative output budget (maxTotalOutputBytes)', () => {
  it('enforces the cumulative cap across parts, before retention', async () => {
    // 6 pages → 3 parts of 2. Measure one part, then place the cumulative
    // budget below two parts (must trip) and at/above the full sum (must pass).
    const doc = await makeOrderDoc(6);
    const parts = await splitPdf(doc, {
      chunkPages: 2,
      limits: { maxTotalOutputBytes: 10 * 1024 * 1024 },
    });
    expect(parts).toHaveLength(3);
    const partSize = parts[0]?.byteLength ?? 0;
    expect(partSize).toBeGreaterThan(0);
    // Parts differ in size; measure the real total for the exact-fit case.
    const total = parts.reduce((sum, p) => sum + p.byteLength, 0);

    // Cumulative budget below two parts: the second part trips it.
    await expect(
      splitPdf(doc, {
        chunkPages: 2,
        limits: { maxTotalOutputBytes: partSize + 1 },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // Exactly the total fits (the check is `>`, matching every other budget).
    const all = await splitPdf(doc, {
      chunkPages: 2,
      limits: { maxTotalOutputBytes: total },
    });
    expect(all).toHaveLength(3);
  });

  it('keeps maxOutputBytes as the PER-PART limit', async () => {
    const doc = await makeOrderDoc(4);
    const parts = await splitPdf(doc, { chunkPages: 2 });
    const partSize = parts[0]?.byteLength ?? 0;
    expect(partSize).toBeGreaterThan(0);
    // A per-part budget below one part fails even with a huge cumulative one.
    await expect(
      splitPdf(doc, {
        chunkPages: 2,
        limits: { maxOutputBytes: partSize - 1, maxTotalOutputBytes: 100 * 1024 * 1024 },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('defaults are coherent: cumulative is at least the per-part budget', () => {
    expect(DEFAULT_PDF_LIMITS.maxTotalOutputBytes).toBeGreaterThanOrEqual(
      DEFAULT_PDF_LIMITS.maxOutputBytes,
    );
  });

  it('rejects null options/plans and invalid rotation keys with typed INVALID_INPUT', async () => {
    const doc = await makeOrderDoc(2);
    const { parsePageRanges } = await import('../src/ranges.js');
    expect(() => parsePageRanges('1', null as never)).toThrow(/options/);
    await expect(splitPdf(doc, null as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(splitPdfMany(doc, null as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(mergePdf([doc], null as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(organizePdf(doc, { order: [0] }, null as never)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(inspectPdf(doc, null as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      organizePdf(doc, { order: [0], rotations: { '': 90 } as never }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    const { resolveLimits } = await import('../src/limits.js');
    const { extractPdfText } = await import('../src/text-extract.js');
    expect(() => resolveLimits(null as never)).toThrow(/limits must be an object/);
    expect(() => resolveLimits('bad' as never)).toThrow(/limits must be an object/);
    await expect(mergePdf([doc], { limits: null as never })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(extractPdfText(doc, { limits: 'bad' as never })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
