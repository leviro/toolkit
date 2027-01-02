import { PDFDocument } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { inspectPdf } from '../src/inspect.js';
import { splitPdf, splitPdfMany } from '../src/split.js';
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

  it('tolerant mode: skips junk, errors only on empty selection', async () => {
    const doc = await makeOrderDoc(6);
    const out = await splitPdf(doc, { ranges: 'abc,2-3', tolerant: true });
    expect(await pageWidths(out)).toEqual([320, 340]);
    await expect(splitPdf(doc, { ranges: 'abc', tolerant: true })).rejects.toMatchObject({
      code: 'INVALID_INPUT', // a legacy 400 at the HTTP edge; the toolkit surfaces the empty selection.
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
    // REGRESSION (acceptance): tolerant mode reproduces the mid-range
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

describe('splitPdfMany — range groups (single parse)', () => {
  it('extracts multiple range groups in order, honouring overlaps and duplicates', async () => {
    const doc = await makeOrderDoc(6);
    const parts = await splitPdfMany(doc, { ranges: ['1-2', '5,1,5', '3-4'] });
    expect(parts).toHaveLength(3);
    expect(await pageWidths(parts[0]!)).toEqual([300, 320]);
    expect(await pageWidths(parts[1]!)).toEqual([380, 300, 380]);
    expect(await pageWidths(parts[2]!)).toEqual([340, 360]);
  });

  it('matches splitPdf output for a single group and real fixtures', async () => {
    const ordered = fixture('ordered-pages.pdf');
    const single = await splitPdf(ordered, { ranges: '1-3' });
    const many = await splitPdfMany(ordered, { ranges: ['1-3'] });
    expect(many).toHaveLength(1);
    expect(await pageWidths(many[0]!)).toEqual(await pageWidths(single));

    const arabic = fixture('scanned-arabic.pdf');
    const info = await inspectPdf(arabic);
    const arabicParts = await splitPdfMany(arabic, {
      ranges: ['1', `1-${info.pageCount}`],
    });
    expect(arabicParts).toHaveLength(2);
    expect((await inspectPdf(arabicParts[0]!)).pageCount).toBe(1);
    expect((await inspectPdf(arabicParts[1]!)).pageCount).toBe(info.pageCount);
  });

  it('parses the source document only once across all range groups', async () => {
    const doc = await makeOrderDoc(8);
    const loadSpy = vi.spyOn(PDFDocument, 'load');
    try {
      const parts = await splitPdfMany(doc, { ranges: ['1-2', '3-4', '5-6', '7-8'] });
      expect(parts).toHaveLength(4);
      expect(loadSpy).toHaveBeenCalledTimes(1);
    } finally {
      loadSpy.mockRestore();
    }
  });

  it('validates all groups strictly before creating any output document', async () => {
    const doc = await makeOrderDoc(6);
    const createSpy = vi.spyOn(PDFDocument, 'create');
    try {
      await expect(splitPdfMany(doc, { ranges: ['1-2', '1-99'] })).rejects.toMatchObject({
        code: 'MALFORMED_INPUT',
      });
      await expect(splitPdfMany(doc, { ranges: ['1-2', '4-2'] })).rejects.toMatchObject({
        code: 'MALFORMED_INPUT',
      });
      await expect(splitPdfMany(doc, { ranges: ['1-2', ''] })).rejects.toMatchObject({
        code: 'MALFORMED_INPUT',
      });
      expect(createSpy).not.toHaveBeenCalled();
    } finally {
      createSpy.mockRestore();
    }
  });

  it('tolerant mode skips junk and rejects empty selections with INVALID_INPUT', async () => {
    const doc = await makeOrderDoc(6);
    const parts = await splitPdfMany(doc, {
      ranges: ['abc,2-3', '5,999'],
      tolerant: true,
    });
    expect(parts).toHaveLength(2);
    expect(await pageWidths(parts[0]!)).toEqual([320, 340]);
    expect(await pageWidths(parts[1]!)).toEqual([380]);

    await expect(
      splitPdfMany(doc, { ranges: ['1-2', 'abc'], tolerant: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('rejects missing, empty, or non-string ranges with INVALID_INPUT before parsing', async () => {
    const badPdf = new Uint8Array([0, 1, 2, 3]);
    await expect(splitPdfMany(badPdf, null as never)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(splitPdfMany(badPdf, {} as never)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(splitPdfMany(badPdf, { ranges: [] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(splitPdfMany(badPdf, { ranges: '1-2' as never })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(splitPdfMany(badPdf, { ranges: ['1', 2 as never] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('reports per-part progress and complete', async () => {
    const doc = await makeOrderDoc(6);
    const events: Array<{ phase: string; completed?: number; total?: number; ratio?: number }> = [];
    await splitPdfMany(doc, {
      ranges: ['1-2', '3-4', '5-6'],
      onProgress: (e) => events.push(e),
    });
    expect(events[0]?.phase).toBe('validate');
    const process = events.filter((e) => e.phase === 'process');
    expect(process).toHaveLength(3);
    expect(process[0]).toMatchObject({ completed: 1, total: 3 });
    expect(process[2]).toMatchObject({ completed: 3, total: 3, ratio: 1 });
    expect(events[events.length - 1]?.phase).toBe('complete');
  });
});

describe('splitPdfMany — guard rails and limits', () => {
  it('enforces encrypted and input byte caps before copying', async () => {
    await expect(splitPdfMany(fixture('encrypted.pdf'), { ranges: ['1'] })).rejects.toMatchObject({
      code: 'ENCRYPTED_INPUT',
    });
    await expect(
      splitPdfMany(fixture('native.pdf'), { ranges: ['1'], limits: { maxFileBytes: 10 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('enforces maxPages per output group and cumulatively across groups (strict & tolerant)', async () => {
    const doc = await makeOrderDoc(6);

    // Source page count over budget.
    await expect(
      splitPdfMany(doc, { ranges: ['1'], limits: { maxPages: 5 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // Single group exceeding maxPages (including tolerant off-by-one quirk).
    await expect(
      splitPdfMany(doc, { ranges: ['1-6,6'], tolerant: true, limits: { maxPages: 6 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // Cumulative total across groups exceeding maxPages (strict & tolerant).
    await expect(
      splitPdfMany(doc, { ranges: ['1-4', '3-6'], limits: { maxPages: 6 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    await expect(
      splitPdfMany(doc, { ranges: ['1-4', '3-6'], tolerant: true, limits: { maxPages: 6 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // Exact total budget succeeds in both modes.
    const exactStrict = await splitPdfMany(doc, {
      ranges: ['1-3', '4-6'],
      limits: { maxPages: 6 },
    });
    expect(exactStrict).toHaveLength(2);
    const exactTolerant = await splitPdfMany(doc, {
      ranges: ['1-3', '4-6'],
      tolerant: true,
      limits: { maxPages: 6 },
    });
    expect(exactTolerant).toHaveLength(2);
  });

  it('enforces maxOutputBytes per part and maxTotalOutputBytes cumulatively', async () => {
    const doc = await makeOrderDoc(6);
    const parts = await splitPdfMany(doc, { ranges: ['1-2', '3-4', '5-6'] });
    expect(parts).toHaveLength(3);
    const firstSize = parts[0]!.byteLength;
    const totalSize = parts.reduce((sum, p) => sum + p.byteLength, 0);

    // Per-part budget below one part fails even when total budget is huge.
    await expect(
      splitPdfMany(doc, {
        ranges: ['1-2', '3-4', '5-6'],
        limits: { maxOutputBytes: firstSize - 1, maxTotalOutputBytes: 100 * 1024 * 1024 },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // Cumulative budget below two parts trips before retaining the second part.
    await expect(
      splitPdfMany(doc, {
        ranges: ['1-2', '3-4', '5-6'],
        limits: { maxTotalOutputBytes: firstSize + 1 },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // Exact cumulative budget succeeds.
    const exact = await splitPdfMany(doc, {
      ranges: ['1-2', '3-4', '5-6'],
      limits: { maxTotalOutputBytes: totalSize },
    });
    expect(exact).toHaveLength(3);
  });

  it('honours cancellation before start, mid-loop, and on final part', async () => {
    const doc = await makeOrderDoc(6);

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      splitPdfMany(doc, { ranges: ['1-2', '3-4'], signal: preAborted.signal }),
    ).rejects.toMatchObject({ code: 'ABORTED' });

    const midController = new AbortController();
    await expect(
      splitPdfMany(doc, {
        ranges: ['1-2', '3-4', '5-6'],
        signal: midController.signal,
        onProgress: (e) => {
          if (e.phase === 'process' && e.completed === 1) midController.abort();
        },
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });

    const finalController = new AbortController();
    await expect(
      splitPdfMany(doc, {
        ranges: ['1-2', '3-4'],
        signal: finalController.signal,
        onProgress: (e) => {
          if (e.phase === 'process' && e.completed === 2) finalController.abort();
        },
      }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
  });
});
