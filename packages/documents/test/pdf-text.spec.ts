import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { documentNeedsUnicodeFont, generatePdfText, needsUnicodeFont } from '../src/pdf-text.js';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const tajawalRegular = new Uint8Array(readFileSync(join(FIXTURES, 'Tajawal-Regular.ttf')));
const tajawalBold = new Uint8Array(readFileSync(join(FIXTURES, 'Tajawal-Bold.ttf')));

/**
 * Structural font check: object streams are Flate-compressed, so a raw-byte
 * grep for 'FontFile2' proves nothing either way. Enumerate the parsed
 * indirect objects and look for the font-file entry instead.
 */
async function hasEmbeddedFontFile(bytes: Uint8Array): Promise<boolean> {
  const doc = await PDFDocument.load(bytes);
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.lookup(PDFName.of('FontFile2')) !== undefined) return true;
  }
  return false;
}

describe('needsUnicodeFont', () => {
  it('classifies WinAnsi vs Unicode text', () => {
    expect(needsUnicodeFont('hello world 123 café')).toBe(false); // é is WinAnsi
    expect(needsUnicodeFont('مرحبا')).toBe(true);
    expect(needsUnicodeFont('Привет')).toBe(true);
    expect(needsUnicodeFont('')).toBe(false);
    expect(needsUnicodeFont(null)).toBe(false);
    expect(documentNeedsUnicodeFont(['a', 'b', 'مرحبا'])).toBe(true);
    expect(documentNeedsUnicodeFont(['a', 'b'])).toBe(false);
  });
});

describe('generatePdfText', () => {
  it('generates a WinAnsi document without any font bytes (Helvetica path)', async () => {
    const bytes = await generatePdfText({
      title: 'Invoice',
      blocks: 'Hello world. This is a plain document.\n\nSecond paragraph.',
    });
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    // Helvetica, not an embedded font.
    expect(await hasEmbeddedFontFile(bytes)).toBe(false);
  });

  it('refuses Unicode content without font bytes (ENGINE_MISSING, never "?" degradation)', async () => {
    await expect(generatePdfText({ blocks: 'فاتورة رقم 123' })).rejects.toMatchObject({
      code: 'ENGINE_MISSING',
    });
  });

  it('embeds caller-provided TTF for Arabic and produces a re-parseable document', async () => {
    const bytes = await generatePdfText({
      title: 'فاتورة',
      blocks: ['مرحبا بك في Leviro. هذا نص عربي مع أرقام 123.', 'فقرة ثانية.'],
      fonts: { regular: tajawalRegular, bold: tajawalBold },
    });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
    // A subset-embedded TrueType font part is present.
    expect(await hasEmbeddedFontFile(bytes)).toBe(true);
  });

  it('bold falls back to regular when only regular bytes are provided', async () => {
    const bytes = await generatePdfText({
      blocks: [{ text: 'عنوان', bold: true }, 'نص عادي'],
      fonts: { regular: tajawalRegular },
    });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('rejects invalid font bytes with MALFORMED_INPUT', async () => {
    await expect(
      generatePdfText({ blocks: 'مرحبا', fonts: { regular: new Uint8Array([1, 2, 3, 4]) } }),
    ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
  });

  it('wraps and paginates long content', async () => {
    const long = Array.from({ length: 3000 }, (_, i) => `word${i} `).join('');
    const bytes = await generatePdfText({ blocks: long });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
  });

  it('hard-splits a single word longer than the column', async () => {
    const bytes = await generatePdfText({ blocks: 'a'.repeat(500), fontSize: 24, margin: 200 });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it('enforces text and block budgets', async () => {
    await expect(
      generatePdfText({ blocks: 'x'.repeat(100), limits: { maxTextChars: 10 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    await expect(
      generatePdfText({ blocks: ['a', 'b', 'c'], limits: { maxTextBlocks: 2 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('rejects junk fontSize/margin with INVALID_INPUT', async () => {
    await expect(generatePdfText({ blocks: 'a', fontSize: 0 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(generatePdfText({ blocks: 'a', margin: -5 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(
      generatePdfText({ blocks: 'a', limits: { maxTextChars: 1.5 } }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('cancellation before the call is honoured', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(generatePdfText({ blocks: 'a', signal: controller.signal })).rejects.toMatchObject(
      { code: 'ABORTED' },
    );
  });
});
