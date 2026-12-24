import { describe, expect, it } from 'vitest';
import { inspectPdf } from '../src/inspect.js';
import { fixture, makeOrderDoc } from './helpers.js';

describe('inspectPdf', () => {
  it('inspects a real born-digital fixture', async () => {
    const info = await inspectPdf(fixture('native.pdf'));
    expect(info.encrypted).toBe(false);
    expect(info.pageCount).toBe(1);
    expect(info.version).toBe('1.7');
    expect(info.byteSize).toBe(fixture('native.pdf').byteLength);
    expect(info.pages).toHaveLength(1);
    const page = info.pages[0];
    expect(page).toBeDefined();
    expect(page?.width).toBeGreaterThan(0);
    expect(page?.height).toBeGreaterThan(0);
  });

  it('reports per-page geometry and rotation', async () => {
    const doc = await makeOrderDoc(3);
    const info = await inspectPdf(doc);
    expect(info.pageCount).toBe(3);
    expect(info.pages?.map((p) => p.width)).toEqual([300, 320, 340]);
    expect(info.pages?.every((p) => p.rotation === 0)).toBe(true);
  });

  it('inspects a real Arabic scan fixture', async () => {
    const info = await inspectPdf(fixture('scanned-arabic.pdf'));
    expect(info.encrypted).toBe(false);
    expect((info.pageCount ?? 0) >= 1).toBe(true);
    expect(info.pages?.every((p) => p.width > 0 && p.height > 0)).toBe(true);
  });

  it('round-trips metadata and PRESERVES the original Info dict', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(fixture('table.pdf'));
    doc.setTitle('عنوان الاختبار — Arabic title');
    doc.setAuthor('Abdo');
    doc.setSubject('toolkit-pdf test');
    doc.setKeywords(['pdf', 'toolkit', 'test']);
    doc.setCreator('toolkit-pdf specs');
    doc.setProducer('toolkit-pdf specs');
    doc.setCreationDate(new Date('2026-12-23T00:00:00Z'));
    doc.setModificationDate(new Date('2026-12-23T00:00:00Z'));
    // pdf-lib's save() does NOT restamp metadata (verified in its source);
    // the load in loadPdf passes updateMetadata:false so nothing between
    // these stored bytes and the assertion overwrites the Info dict.
    const bytes = await doc.save();

    const info = await inspectPdf(bytes);
    expect(info.metadata?.title).toBe('عنوان الاختبار — Arabic title');
    expect(info.metadata?.author).toBe('Abdo');
    expect(info.metadata?.subject).toBe('toolkit-pdf test');
    // pdf-lib stores keywords as an array but reads them back space-joined.
    expect(info.metadata?.keywords).toBe('pdf toolkit test');
    expect(info.metadata?.creator).toBe('toolkit-pdf specs');
    // REGRESSION (acceptance): inspection preserves the document's ORIGINAL
    // metadata. pdf-lib's load() default (updateMetadata: true) restamps
    // ModDate/Producer at LOAD time; loadPdf passes updateMetadata: false,
    // so both dates come back exactly as stored — not as "now".
    expect(info.metadata?.creationDate).toBe('2026-12-23T00:00:00.000Z');
    expect(info.metadata?.modificationDate).toBe('2026-12-23T00:00:00.000Z');
  });

  it('reports an encrypted document honestly instead of throwing', async () => {
    const info = await inspectPdf(fixture('encrypted.pdf'));
    expect(info.encrypted).toBe(true);
    expect(info.pageCount).toBeNull();
    expect(info.pages).toEqual([]);
    expect(info.metadata).toBeNull();
    // Still-honest facts from the raw bytes:
    expect(info.byteSize).toBe(fixture('encrypted.pdf').byteLength);
    expect(info.version).toBe('1.7');
  });

  it('does NOT return a successful inspection when cancelled during parsing', async () => {
    // REGRESSION (acceptance): the abort lands at the first await boundary
    // INSIDE the operation — while the parse is in flight, not before it
    // starts (a pre-aborted signal is caught by the entry check and would
    // not exercise this path). A timer cannot interrupt pdf-lib's
    // synchronous parse, so the microtask is the deterministic stand-in for
    // concurrent cancellation. The encrypted path must re-check the abort
    // context instead of handing back a verdict: cancellation wins.
    const controller = new AbortController();
    queueMicrotask(() => controller.abort());
    await expect(
      inspectPdf(fixture('encrypted.pdf'), { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('normalizes negative and >360 rotations', async () => {
    const { PDFDocument, degrees } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    const page = doc.addPage([100, 100]);
    page.setRotation(degrees(-90));
    const info = await inspectPdf(await doc.save());
    expect(info.pages?.[0]?.rotation).toBe(270);
  });

  it('throws MALFORMED_INPUT for non-PDF bytes', async () => {
    await expect(inspectPdf(new Uint8Array([1, 2, 3, 4]))).rejects.toMatchObject({
      code: 'MALFORMED_INPUT',
    });
  });

  it('handles malformed or out-of-range PDF date metadata without raw RangeError/Error', async () => {
    const { PDFDocument, PDFName, PDFString } = await import('pdf-lib');
    for (const rawDate of ['D:20261345', 'D:invalid']) {
      const doc = await PDFDocument.create();
      doc.addPage([100, 100]);
      doc.setTitle('Kept Title');
      const saved = await doc.save();
      const loaded = await PDFDocument.load(saved, { updateMetadata: false });
      const info = loaded.context.lookup(loaded.context.trailerInfo.Info);
      if (info && 'set' in info && typeof info.set === 'function') {
        info.set(PDFName.of('CreationDate'), PDFString.of(rawDate));
        info.set(PDFName.of('ModDate'), PDFString.of(rawDate));
      }
      const mutated = await loaded.save({ updateFieldAppearances: false });
      const inspected = await inspectPdf(mutated);
      expect(inspected.metadata?.title).toBe('Kept Title');
      expect(inspected.metadata?.creationDate).toBeUndefined();
      expect(inspected.metadata?.modificationDate).toBeUndefined();
    }
  });
});
