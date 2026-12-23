import { describe, expect, it } from 'vitest';
import { inspectPdf } from '../src/inspect.js';
import { splitPdf } from '../src/split.js';
import { fixture, makeOrderDoc, pageWidths } from './helpers.js';

describe('splitPdf — ranges (extract)', () => {
  it('extracts a range into one document, in spec order', async () => {
    const doc = await makeOrderDoc(6);
    const out = await splitPdf(doc, { ranges: '2-4' });
    expect(await pageWidths(out)).toEqual([320, 340, 360]);
  });

  it('honours spec order and duplicates', async () => {
    const doc = await makeOrderDoc(6);
    // Page 5 = index 4 = width 300 + 4*20 = 380.
    const out = await splitPdf(doc, { ranges: '5,1,5' });
    expect(await pageWidths(out)).toEqual([380, 300, 380]);
  });

  it('validates strictly by default', async () => {
    const doc = await makeOrderDoc(6);
    await expect(splitPdf(doc, { ranges: '1-99' })).rejects.toMatchObject({
      code: 'MALFORMED_INPUT',
    });
    await expect(splitPdf(doc, { ranges: '3-1' })).rejects.toMatchObject({
      code: 'MALFORMED_INPUT',
    });
  });

  it('tolerant mode reproduces Toolbay: skips junk, errors only on empty selection', async () => {
    const doc = await makeOrderDoc(6);
    const out = await splitPdf(doc, { ranges: 'abc,2-3', tolerant: true });
    expect(await pageWidths(out)).toEqual([320, 340]);
    await expect(splitPdf(doc, { ranges: 'abc', tolerant: true })).rejects.toMatchObject({
      code: 'INVALID_INPUT', // Toolbay 400s at the edge; the toolkit surfaces the empty selection.
    });
  });

  it('splits a real fixture and preserves content (re-inspectable output)', async () => {
    const out = await splitPdf(fixture('ordered-pages.pdf'), { ranges: '1-3' });
    const info = await inspectPdf(out);
    expect(info.pageCount).toBe(3);
    expect(info.encrypted).toBe(false);
  });

  it('splits the Arabic fixture', async () => {
    const info = await inspectPdf(fixture('scanned-arabic.pdf'));
    const out = await splitPdf(fixture('scanned-arabic.pdf'), { ranges: `1-${info.pageCount}` });
    const outInfo = await inspectPdf(out);
    expect(outInfo.pageCount).toBe(info.pageCount);
  });
});

describe('splitPdf — chunks (burst)', () => {
  it('splits into ordered parts of at most chunkPages', async () => {
    const doc = await makeOrderDoc(7);
    const parts = await splitPdf(doc, { chunkPages: 3 });
    expect(parts).toHaveLength(3);
    expect(await pageWidths(parts[0]!)).toEqual([300, 320, 340]);
    expect(await pageWidths(parts[1]!)).toEqual([360, 380, 400]);
    expect(await pageWidths(parts[2]!)).toEqual([420]);
  });

  it('chunkPages larger than the document yields one part', async () => {
    const doc = await makeOrderDoc(2);
    const parts = await splitPdf(doc, { chunkPages: 10 });
    expect(parts).toHaveLength(1);
  });

  it('rejects invalid chunk sizes', async () => {
    const doc = await makeOrderDoc(2);
    await expect(splitPdf(doc, { chunkPages: 0 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(splitPdf(doc, { chunkPages: 1.5 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('reports per-part progress', async () => {
    const doc = await makeOrderDoc(6);
    const events: Array<{ phase: string; completed?: number; total?: number }> = [];
    await splitPdf(doc, { chunkPages: 2, onProgress: (e) => events.push(e) });
    const process = events.filter((e) => e.phase === 'process');
    expect(process).toHaveLength(3);
    expect(process[2]).toMatchObject({ completed: 3, total: 3 });
    expect(events[events.length - 1]?.phase).toBe('complete');
  });
});

describe('splitPdf — guard rails', () => {
  it('encrypted input is ENCRYPTED_INPUT', async () => {
    await expect(splitPdf(fixture('encrypted.pdf'), { ranges: '1' })).rejects.toMatchObject({
      code: 'ENCRYPTED_INPUT',
    });
  });

  it('byte limit is enforced before parsing', async () => {
    await expect(
      splitPdf(fixture('native.pdf'), { ranges: '1', limits: { maxFileBytes: 10 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('enforces the hard page budget even when tolerant truncation would exceed it', async () => {
    // REGRESSION (acceptance): tolerant mode reproduces Toolbay's mid-range
    // truncation quirk, which can return maxIndices + 1 indices. splitPdf
    // passes limits.maxPages as maxIndices, so an overlapping spec whose
    // expansion crosses the cap (10 pages + 1 duplicate = 11) would hand the
    // output 11 pages against a 10-page budget. The hard enforcePages check
    // after parsing rejects that instead — the quirk stays a parsing
    // curiosity of parsePageRanges, never a budget exemption here.
    const doc = await makeOrderDoc(10);
    await expect(
      splitPdf(doc, { ranges: '1-10,10', tolerant: true, limits: { maxPages: 10 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    // At exactly the budget it succeeds (no off-by-one on the accepted side).
    const exact = await splitPdf(doc, {
      ranges: '1-10',
      tolerant: true,
      limits: { maxPages: 10 },
    });
    expect((await inspectPdf(exact)).pageCount).toBe(10);
  });

  it('rejects a non-safe-integer chunkPages', async () => {
    const doc = await makeOrderDoc(4);
    await expect(splitPdf(doc, { chunkPages: 1.5 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(splitPdf(doc, { chunkPages: Number.MAX_SAFE_INTEGER + 2 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('cancels AFTER the atomic save, before the result is returned', async () => {
    // REGRESSION (acceptance): the ranges branch has no other check point
    // between the pre-save 'process' event and the return. Aborting there
    // must still end in ABORTED via the post-save check — a document saved
    // after cancellation is never handed back.
    const doc = await makeOrderDoc(4);
    const controller = new AbortController();
    const promise = splitPdf(doc, {
      ranges: '1-2',
      signal: controller.signal,
      onProgress: (e) => {
        if (e.phase === 'process') controller.abort();
      },
    });
    await expect(promise).rejects.toMatchObject({ code: 'ABORTED' });
  });
});
