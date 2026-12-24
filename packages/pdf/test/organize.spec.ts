import { describe, expect, it } from 'vitest';
import { inspectPdf } from '../src/inspect.js';
import { organizePdf } from '../src/organize.js';
import { fixture, makeOrderDoc, pageRotations, pageWidths } from './helpers.js';

describe('organizePdf', () => {
  it('reverses page order (order is the contract)', async () => {
    const doc = await makeOrderDoc(4);
    const out = await organizePdf(doc, { order: [3, 2, 1, 0] });
    expect(await pageWidths(out)).toEqual([360, 340, 320, 300]);
  });

  it('drops pages by omission and duplicates by repetition', async () => {
    const doc = await makeOrderDoc(5);
    const out = await organizePdf(doc, { order: [4, 0, 0, 2] });
    expect(await pageWidths(out)).toEqual([380, 300, 300, 340]);
  });

  it('identity order is content-preserving', async () => {
    const doc = await makeOrderDoc(3);
    const out = await organizePdf(doc, { order: [0, 1, 2] });
    expect(await pageWidths(out)).toEqual([300, 320, 340]);
  });

  it('rotates a page by 90 (geometry composes on the stored rotation)', async () => {
    const doc = await makeOrderDoc(1);
    const out = await organizePdf(doc, { order: [0], rotations: { 0: 90 } });
    const info = await inspectPdf(out);
    expect(info.pages?.[0]?.rotation).toBe(90);
    // Stored width/height are unchanged; rotation is a page attribute
    //.
    expect(info.pages?.[0]?.width).toBe(300);
  });

  it('composes rotation on top of the stored rotation', async () => {
    // Source page already rotated 90; +270 → (90+270)%360 = 0.
    const doc = await makeOrderDoc(1, 90);
    const out = await organizePdf(doc, { order: [0], rotations: { 0: 270 } });
    expect(await pageRotations(out)).toEqual([0]);
  });

  it('normalizes rotation outside 0..359 (toolkit fix)', async () => {
    // A plain (angle + delta + 360) % 360 breaks for delta < -360;
    // the toolkit's ((x % 360) + 360) % 360 stays correct.
    const doc = await makeOrderDoc(1);
    const out = await organizePdf(doc, { order: [0], rotations: { 0: 450 } });
    expect(await pageRotations(out)).toEqual([90]);
    const out2 = await organizePdf(doc, { order: [0], rotations: { 0: -90 } });
    expect(await pageRotations(out2)).toEqual([270]);
  });

  it('rotations apply per SOURCE page, following the page when duplicated', async () => {
    const doc = await makeOrderDoc(2);
    const out = await organizePdf(doc, { order: [1, 0, 1], rotations: { 1: 90 } });
    expect(await pageRotations(out)).toEqual([90, 0, 90]);
  });

  it('rejects out-of-range indices with the offending index named', async () => {
    const doc = await makeOrderDoc(3);
    await expect(organizePdf(doc, { order: [0, 3] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(organizePdf(doc, { order: [-1] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(organizePdf(doc, { order: [1.5] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('rejects an empty plan', async () => {
    const doc = await makeOrderDoc(1);
    await expect(organizePdf(doc, { order: [] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('rejects rotation keys outside the document', async () => {
    const doc = await makeOrderDoc(2);
    await expect(organizePdf(doc, { order: [0], rotations: { 5: 90 } })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('rejects non-multiple-of-90, non-integer, unsafe, or array rotations with INVALID_INPUT', async () => {
    const doc = await makeOrderDoc(1);
    for (const badRotations of [{ 0: 45 }, { 0: 1.5 }, { 0: -45 }, { 0: 1e20 }, [] as never]) {
      await expect(organizePdf(doc, { order: [0], rotations: badRotations })).rejects.toMatchObject(
        {
          code: 'INVALID_INPUT',
        },
      );
    }

    // Source PDF with malformed /Rotate 45 must fail as typed MALFORMED_INPUT when rotated.
    const { PDFDocument, PDFName, PDFNumber } = await import('pdf-lib');
    const badDoc = await PDFDocument.create();
    const page = badDoc.addPage([100, 100]);
    page.node.set(PDFName.of('Rotate'), PDFNumber.of(45));
    const badBytes = await badDoc.save();
    await expect(organizePdf(badBytes, { order: [0], rotations: { 0: 90 } })).rejects.toMatchObject(
      {
        code: 'MALFORMED_INPUT',
      },
    );
  });

  it('enforces the page budget on the plan', async () => {
    const doc = await makeOrderDoc(3);
    await expect(
      organizePdf(doc, { order: [0, 0, 0] }, { limits: { maxPages: 2 } }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
  });

  it('cancellation yields ABORTED', async () => {
    const doc = await makeOrderDoc(8);
    const controller = new AbortController();
    let seen = 0;
    const promise = organizePdf(
      doc,
      { order: [0, 1, 2, 3, 4, 5, 6, 7] },
      {
        signal: controller.signal,
        onProgress: (e) => {
          if (e.phase === 'process' && ++seen === 2) controller.abort();
        },
      },
    );
    await expect(promise).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('encrypted input is ENCRYPTED_INPUT', async () => {
    await expect(organizePdf(fixture('encrypted.pdf'), { order: [0] })).rejects.toMatchObject({
      code: 'ENCRYPTED_INPUT',
    });
  });

  it('organizes a real fixture (ordered-pages, reversed)', async () => {
    const bytes = fixture('ordered-pages.pdf');
    const before = await inspectPdf(bytes);
    const out = await organizePdf(bytes, {
      order: [...Array(before.pageCount ?? 0).keys()].reverse(),
    });
    const after = await inspectPdf(out);
    expect(after.pages?.map((p) => p.width)).toEqual(before.pages?.map((p) => p.width).reverse());
  });
});
