/**
 * Adversarial + scale tests: malformed bytes, encryption decoys, and
 * large runtime-generated inputs. Timed budgets are generous (linearity
 * proofs, not speed records — this machine runs ~15% slower than
 * calibration).
 */
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { inspectPdf } from '../src/inspect.js';
import { mergePdf } from '../src/merge.js';
import { fixture, makeOrderDoc } from './helpers.js';

describe('malformed inputs', () => {
  it('rejects truncated real PDFs', async () => {
    const full = fixture('native.pdf');
    const half = full.subarray(0, Math.floor(full.byteLength / 2));
    await expect(mergePdf([half])).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
    await expect(inspectPdf(half)).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
  });

  it('rejects header-only stubs', async () => {
    await expect(mergePdf([new TextEncoder().encode('%PDF-1.7\n')])).rejects.toMatchObject({
      code: 'MALFORMED_INPUT',
    });
  });

  it('rejects corrupted cross-reference sections', async () => {
    const full = fixture('table.pdf');
    const corrupted = new Uint8Array(full);
    // Flip bytes around the last startxref so offsets dangle.
    const tail = corrupted.subarray(corrupted.byteLength - 64);
    for (let i = 0; i < tail.length; i++) tail[i] = (tail[i] as number) ^ 0xff;
    await expect(mergePdf([corrupted])).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
  });

  it('rejects non-binary junk with no header', async () => {
    await expect(mergePdf([new Uint8Array(64)])).rejects.toMatchObject({
      code: 'MALFORMED_INPUT',
    });
  });

  it('does NOT false-positive encryption on document text mentioning /Encrypt', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([200, 100]);
    page.drawText('/Encrypt 1 0 R — decoy text, not a trailer entry', {
      x: 5,
      y: 50,
      size: 9,
      font,
    });
    const bytes = await doc.save();
    // Detection is structural (pdf-lib reads the parsed TRAILER's /Encrypt),
    // so rendered page content can never look encrypted — this pins that no
    // raw-byte token scan is relied on anymore.
    const info = await inspectPdf(bytes);
    expect(info.encrypted).toBe(false);
    expect(info.pageCount).toBe(1);
  });

  it('rejects an encrypted document in every operation', async () => {
    const enc = fixture('encrypted.pdf');
    const { splitPdf, splitPdfMany } = await import('../src/split.js');
    const { organizePdf } = await import('../src/organize.js');
    for (const run of [
      () => mergePdf([enc]),
      () => splitPdf(enc, { ranges: '1' }),
      () => splitPdfMany(enc, { ranges: ['1'] }),
      () => organizePdf(enc, { order: [0] }),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: 'ENCRYPTED_INPUT' });
    }
    // …while inspect reports it instead of throwing.
    expect((await inspectPdf(enc)).encrypted).toBe(true);
  });
});

describe('scale', () => {
  it('merges three 200-page documents (600 pages) in bounded time', async () => {
    const docs = await Promise.all([makeOrderDoc(200), makeOrderDoc(200), makeOrderDoc(200)]);
    const t = performance.now();
    const out = await mergePdf(docs);
    const ms = performance.now() - t;
    const info = await inspectPdf(out);
    expect(info.pageCount).toBe(600);
    expect(ms).toBeLessThan(30_000);
  }, 60_000);

  it('merges a multi-megabyte document (incompressible content)', async () => {
    // Deterministic pseudo-random rectangles: geometry pdf-lib's Flate
    // encoding cannot compress away, so the stored bytes are real bulk.
    let seed = 0x5eed;
    const rand = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const doc = await PDFDocument.create();
    for (let i = 0; i < 300; i++) {
      const page = doc.addPage([600, 800]);
      for (let r = 0; r < 400; r++) {
        page.drawRectangle({
          x: rand() * 500,
          y: rand() * 700,
          width: 2 + rand() * 30,
          height: 2 + rand() * 30,
        });
      }
    }
    const bytes = await doc.save();
    expect(bytes.byteLength).toBeGreaterThan(1024 * 1024);
    const t = performance.now();
    const out = await mergePdf([bytes, bytes]);
    const ms = performance.now() - t;
    const info = await inspectPdf(out);
    expect(info.pageCount).toBe(600);
    expect(ms).toBeLessThan(60_000);
  }, 120_000);

  it('enforces the page budget against a large generated document', async () => {
    const doc = await makeOrderDoc(50);
    await expect(mergePdf([doc], { limits: { maxPages: 40 } })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
  });
});
