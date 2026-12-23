import { describe, expect, it } from 'vitest';
import { inspectPdf } from '../src/inspect.js';
import { mergePdf } from '../src/merge.js';
import { fixture, makeOrderDoc, pageWidths } from './helpers.js';

describe('mergePdf', () => {
  it('preserves page order with unique per-page geometries', async () => {
    const a = await makeOrderDoc(3);
    const b = await makeOrderDoc(2);
    const out = await mergePdf([a, b]);
    // Order is the contract: a's 3 pages then b's 2, widths 300,320,340 | 300,320.
    expect(await pageWidths(out)).toEqual([300, 320, 340, 300, 320]);
  });

  it('merges the same document three times (18 pages, repeating pattern)', async () => {
    const doc = await makeOrderDoc(6);
    const out = await mergePdf([doc, doc, doc]);
    const widths = await pageWidths(out);
    expect(widths).toHaveLength(18);
    const pattern = [300, 320, 340, 360, 380, 400];
    for (let i = 0; i < 18; i++) expect(widths[i]).toBe(pattern[i % 6]);
  });

  it('merges real fixtures including the Arabic scan', async () => {
    const parts = ['native.pdf', 'ordered-pages.pdf', 'scanned-arabic.pdf'] as const;
    const expected = (await Promise.all(parts.map((name) => inspectPdf(fixture(name))))).map(
      (info) => info.pageCount ?? 0,
    );
    const out = await mergePdf(parts.map((name) => fixture(name)));
    const info = await inspectPdf(out);
    expect(info.encrypted).toBe(false);
    expect(info.pageCount).toBe(expected.reduce((a, b) => a + b, 0));
  });

  it('accepts ArrayBuffer and Blob-style inputs', async () => {
    const doc = await makeOrderDoc(2);
    const buffer = doc.buffer.slice(0) as ArrayBuffer;
    const out = await mergePdf([buffer, new Uint8Array(doc)]);
    expect(await pageWidths(out)).toEqual([300, 320, 300, 320]);
  });

  it('rejects an empty input list', async () => {
    await expect(mergePdf([])).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('enforces the file-count limit', async () => {
    const doc = await makeOrderDoc(1);
    await expect(mergePdf([doc, doc], { limits: { maxFiles: 1 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
  });

  it('enforces the per-file and total byte limits BEFORE parsing', async () => {
    const doc = await makeOrderDoc(2);
    await expect(mergePdf([doc], { limits: { maxFileBytes: 10 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: expect.objectContaining({ maxBytes: 10 }),
    });
    await expect(
      mergePdf([doc, doc], { limits: { maxTotalBytes: doc.byteLength + 1 } }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
  });

  it('enforces the page budget before copying', async () => {
    const a = await makeOrderDoc(4);
    const b = await makeOrderDoc(4);
    await expect(mergePdf([a, b], { limits: { maxPages: 6 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
    const out = await mergePdf([a, b], { limits: { maxPages: 8 } });
    expect(await pageWidths(out)).toHaveLength(8);
  });

  it('enforces the output byte budget', async () => {
    const doc = await makeOrderDoc(2);
    await expect(mergePdf([doc], { limits: { maxOutputBytes: 100 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
  });

  it('reports ordered progress ending in complete', async () => {
    const a = await makeOrderDoc(2);
    const b = await makeOrderDoc(3);
    const events: Array<{ phase: string; ratio?: number }> = [];
    await mergePdf([a, b], { onProgress: (e) => events.push(e) });
    const phases = events.map((e) => e.phase);
    expect(phases[0]).toBe('validate');
    expect(phases).toContain('decode');
    expect(phases).toContain('process');
    expect(phases).toContain('encode');
    expect(phases[phases.length - 1]).toBe('complete');
    const process = events.filter((e) => e.phase === 'process');
    expect(process).toHaveLength(5);
    // Honest ratios: strictly increasing, ending at 1.
    for (let i = 1; i < process.length; i++) {
      expect(process[i]!.ratio!).toBeGreaterThan(process[i - 1]!.ratio!);
    }
    expect(process[process.length - 1]?.ratio).toBe(1);
  });

  it('cancellation between pages yields ABORTED, not a partial document', async () => {
    const doc = await makeOrderDoc(10);
    const controller = new AbortController();
    let seen = 0;
    const promise = mergePdf([doc], {
      signal: controller.signal,
      onProgress: (e) => {
        if (e.phase === 'process' && ++seen === 3) controller.abort();
      },
    });
    await expect(promise).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('timeout maps to TIMEOUT', async () => {
    // 300 pages of copying takes tens of ms; a 1 ms timeout fires mid-copy.
    const doc = await makeOrderDoc(300);
    await expect(mergePdf([doc], { timeoutMs: 1 })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  });

  it('encrypted input is ENCRYPTED_INPUT with a typed code', async () => {
    await expect(mergePdf([fixture('encrypted.pdf')])).rejects.toMatchObject({
      code: 'ENCRYPTED_INPUT',
    });
  });

  it('malformed input is MALFORMED_INPUT', async () => {
    await expect(mergePdf([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])])).rejects.toMatchObject({
      code: 'MALFORMED_INPUT',
    });
  });

  it('cancels AFTER the atomic save, before the document is returned', async () => {
    // REGRESSION (acceptance): aborting during the 'encode' phase (fired
    // right before save) must still end in ABORTED via the post-save check —
    // save itself cannot be interrupted, but its result is never returned
    // to a caller that already cancelled.
    const doc = await makeOrderDoc(3);
    const controller = new AbortController();
    const promise = mergePdf([doc], {
      signal: controller.signal,
      onProgress: (e) => {
        if (e.phase === 'encode') controller.abort();
      },
    });
    await expect(promise).rejects.toMatchObject({ code: 'ABORTED' });
  });
});
