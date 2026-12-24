import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ToolkitError } from '@leviro/toolkit-core';
import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFFont,
  PDFName,
  PDFPage,
  PDFRawStream,
} from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_DOCUMENT_LIMITS } from '../src/limits.js';
import { manifest } from '../src/manifest.js';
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

/**
 * Patch the advanceWidth of one code point in an in-memory copy of a TTF font
 * (e.g. to force a single glyph wider than the column for hard-split testing).
 */
function makeWideGlyphFont(baseTtf: Uint8Array, char: string, advanceWidth: number): Uint8Array {
  const copy = new Uint8Array(baseTtf);
  const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  const numTables = dv.getUint16(4);
  let hmtxOff = 0;
  let cmapOff = 0;
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    const tag = String.fromCharCode(copy[off]!, copy[off + 1]!, copy[off + 2]!, copy[off + 3]!);
    if (tag === 'hmtx') hmtxOff = dv.getUint32(off + 8);
    if (tag === 'cmap') cmapOff = dv.getUint32(off + 8);
  }
  // Read cmap format 4 subtable to find the glyph ID for ASCII `char`.
  const cp = char.codePointAt(0)!;
  const subCount = dv.getUint16(cmapOff + 2);
  let gid = 0;
  for (let i = 0; i < subCount; i++) {
    const subOff = cmapOff + dv.getUint32(cmapOff + 4 + i * 8 + 4);
    if (dv.getUint16(subOff) !== 4) continue;
    const segCount = dv.getUint16(subOff + 6) / 2;
    const endCodes = subOff + 14;
    const startCodes = endCodes + segCount * 2 + 2;
    const idDeltas = startCodes + segCount * 2;
    const idRangeOffsets = idDeltas + segCount * 2;
    for (let s = 0; s < segCount; s++) {
      const end = dv.getUint16(endCodes + s * 2);
      const start = dv.getUint16(startCodes + s * 2);
      if (cp < start || cp > end) continue;
      const rangeOff = dv.getUint16(idRangeOffsets + s * 2);
      if (rangeOff === 0) {
        gid = (cp + dv.getInt16(idDeltas + s * 2)) & 0xffff;
      } else {
        gid = dv.getUint16(idRangeOffsets + s * 2 + rangeOff + (cp - start) * 2);
      }
      break;
    }
    if (gid !== 0) break;
  }
  dv.setUint16(hmtxOff + gid * 4, advanceWidth);
  return copy;
}

/** Patch `head.unitsPerEm` to 0 in an in-memory copy of a TTF font. */
function makeZeroUnitsPerEmFont(baseTtf: Uint8Array): Uint8Array {
  const copy = new Uint8Array(baseTtf);
  const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  const numTables = dv.getUint16(4);
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    const tag = String.fromCharCode(copy[off]!, copy[off + 1]!, copy[off + 2]!, copy[off + 3]!);
    if (tag === 'head') {
      const headOff = dv.getUint32(off + 8);
      dv.setUint16(headOff + 18, 0);
      break;
    }
  }
  return copy;
}

interface DrawnTextOp {
  page: number;
  x: number;
  y: number;
  font: string;
  size: number;
  hex: string;
  text: string;
  glyphIds: number[];
}

function parseToUnicodeCMap(cmapText: string): Map<number, string> {
  const map = new Map<number, string>();
  const hexToStr = (hex: string): string => {
    const codes: number[] = [];
    for (let i = 0; i < hex.length; i += 4) {
      codes.push(Number.parseInt(hex.slice(i, i + 4), 16));
    }
    return String.fromCharCode(...codes);
  };
  for (const block of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const line of block[1]!.matchAll(/<([0-9A-Fa-f]+)>\s+<([0-9A-Fa-f]+)>/g)) {
      map.set(Number.parseInt(line[1]!, 16), hexToStr(line[2]!));
    }
  }
  for (const block of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const line of block[1]!.matchAll(
      /<([0-9A-Fa-f]+)>\s+<([0-9A-Fa-f]+)>\s+<([0-9A-Fa-f]+)>/g,
    )) {
      const start = Number.parseInt(line[1]!, 16);
      const end = Number.parseInt(line[2]!, 16);
      let dst = Number.parseInt(line[3]!, 16);
      for (let g = start; g <= end; g++, dst++) {
        map.set(g, String.fromCharCode(dst));
      }
    }
  }
  return map;
}

/**
 * Extract drawn text operators (position, font, raw glyph IDs, decoded text)
 * from every page of a generated PDF by parsing page content streams and
 * embedded ToUnicode CMaps.
 */
async function extractDrawnTextOps(bytes: Uint8Array): Promise<DrawnTextOp[]> {
  const doc = await PDFDocument.load(bytes);
  const ops: DrawnTextOp[] = [];

  for (let p = 0; p < doc.getPageCount(); p++) {
    const page = doc.getPage(p);
    const fontMaps = new Map<string, Map<number, string> | null>();
    const resources = page.node.lookupMaybe(PDFName.of('Resources'), PDFDict);
    const fontsDict = resources?.lookupMaybe(PDFName.of('Font'), PDFDict);
    if (fontsDict) {
      for (const [key, val] of fontsDict.entries()) {
        const fontDict = doc.context.lookup(val);
        if (fontDict instanceof PDFDict) {
          const tu = fontDict.lookup(PDFName.of('ToUnicode'));
          if (tu instanceof PDFRawStream) {
            const cmapBytes = decodePDFRawStream(tu).decode();
            fontMaps.set(
              key.decodeText(),
              parseToUnicodeCMap(Buffer.from(cmapBytes).toString('latin1')),
            );
          } else {
            fontMaps.set(key.decodeText(), null);
          }
        }
      }
    }

    const contents = page.node.Contents();
    if (!contents) continue;
    const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
    let streamText = '';
    for (const ref of refs) {
      const obj = doc.context.lookup(ref);
      if (obj instanceof PDFRawStream) {
        streamText += `${Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1')}\n`;
      }
    }

    let currentFont = '';
    let currentSize = 0;
    let x = 0;
    let y = 0;
    for (const rawLine of streamText.split('\n')) {
      const line = rawLine.trim();
      const tf = line.match(/^\/(\S+)\s+([\d.]+)\s+Tf$/);
      if (tf) {
        currentFont = tf[1]!;
        currentSize = Number(tf[2]!);
        continue;
      }
      const tm = line.match(
        /^[\d.-]+\s+[\d.-]+\s+[\d.-]+\s+[\d.-]+\s+(-?[\d.]+)\s+(-?[\d.]+)\s+Tm$/,
      );
      if (tm) {
        x = Number(tm[1]!);
        y = Number(tm[2]!);
        continue;
      }
      const tj = line.match(/^<([0-9A-Fa-f]+)>\s+Tj$/);
      if (tj) {
        const hex = tj[1]!;
        const cmap = fontMaps.get(currentFont) ?? null;
        const glyphIds: number[] = [];
        let decoded = '';
        if (cmap) {
          for (let i = 0; i < hex.length; i += 4) {
            const gid = Number.parseInt(hex.slice(i, i + 4), 16);
            glyphIds.push(gid);
            decoded += cmap.get(gid) ?? '';
          }
        } else {
          for (let i = 0; i < hex.length; i += 2) {
            const code = Number.parseInt(hex.slice(i, i + 2), 16);
            glyphIds.push(code);
            decoded += String.fromCharCode(code);
          }
        }
        ops.push({
          page: p,
          x,
          y,
          font: currentFont,
          size: currentSize,
          hex,
          text: decoded,
          glyphIds,
        });
      }
    }
  }
  return ops;
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const cu = text.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
      else return true;
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      return true;
    }
  }
  return false;
}

describe('needsUnicodeFont', () => {
  it('classifies WinAnsi vs Unicode text (including CRLF and DEL/C1 controls)', () => {
    expect(needsUnicodeFont('hello world 123 café')).toBe(false); // é is WinAnsi
    expect(needsUnicodeFont('hello\r\nworld')).toBe(false); // normalized before drawing
    expect(needsUnicodeFont('\x00')).toBe(true);
    expect(needsUnicodeFont('\x7f')).toBe(true);
    expect(needsUnicodeFont('\x80')).toBe(true);
    expect(needsUnicodeFont('\x9f')).toBe(true);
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
    await expect(generatePdfText({ blocks: '日本語テスト' })).rejects.toMatchObject({
      code: 'ENGINE_MISSING',
    });
    await expect(generatePdfText({ blocks: 'שלום עולם' })).rejects.toMatchObject({
      code: 'ENGINE_MISSING',
    });
    await expect(generatePdfText({ blocks: 'Hello 😀' })).rejects.toMatchObject({
      code: 'ENGINE_MISSING',
    });
    for (const ctrl of ['\x00', '\x7f', '\x80', '\x9f']) {
      await expect(generatePdfText({ blocks: ctrl })).rejects.toMatchObject({
        code: 'ENGINE_MISSING',
      });
    }
    // CRLF-only WinAnsi text succeeds without fonts (consistent with needsUnicodeFont).
    const crlfWinAnsi = await generatePdfText({ blocks: 'Line A\r\nLine B' });
    expect((await extractDrawnTextOps(crlfWinAnsi)).map((o) => o.text)).toEqual([
      'Line A',
      'Line B',
    ]);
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

  // --- Hardening regression tests ---

  it('enforces maxOutputBytes exact boundary after pdf.save()', async () => {
    const exactBytes = await generatePdfText({ blocks: 'Hello output byte limit' });
    const within = await generatePdfText({
      blocks: 'Hello output byte limit',
      limits: { maxOutputBytes: exactBytes.byteLength },
    });
    expect(within.byteLength).toBe(exactBytes.byteLength);

    await expect(
      generatePdfText({
        blocks: 'Hello output byte limit',
        limits: { maxOutputBytes: exactBytes.byteLength - 1 },
      }),
    ).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { bytes: exactBytes.byteLength, maxOutputBytes: exactBytes.byteLength - 1 },
    });
  });

  it('enforces maxOutputPages exact boundary, fail-closed validation, and manifest consistency', async () => {
    expect(DEFAULT_DOCUMENT_LIMITS.maxOutputPages).toBe(10_000);
    const pdfTool = manifest.find((t) => t.id === 'documents.pdf.generate');
    expect(pdfTool?.defaultLimits).toEqual({
      maxOutputBytes: DEFAULT_DOCUMENT_LIMITS.maxOutputBytes,
      maxOutputPages: DEFAULT_DOCUMENT_LIMITS.maxOutputPages,
      maxTextChars: DEFAULT_DOCUMENT_LIMITS.maxTextChars,
      maxTextBlocks: DEFAULT_DOCUMENT_LIMITS.maxTextBlocks,
    });

    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        generatePdfText({ blocks: 'a', limits: { maxOutputPages: bad } }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }

    // 100 lines at fontSize=12 (18pt line height) on A4 (~745.89pt usable height) => ~3 pages.
    const multiPageText = Array.from({ length: 100 }, (_, i) => `Line ${i}`).join('\n');
    const fullBytes = await generatePdfText({ blocks: multiPageText });
    const fullDoc = await PDFDocument.load(fullBytes);
    const pageCount = fullDoc.getPageCount();
    expect(pageCount).toBeGreaterThanOrEqual(2);

    const exact = await generatePdfText({
      blocks: multiPageText,
      limits: { maxOutputPages: pageCount },
    });
    expect((await PDFDocument.load(exact)).getPageCount()).toBe(pageCount);

    await expect(
      generatePdfText({
        blocks: multiPageText,
        limits: { maxOutputPages: pageCount - 1 },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // Oversized document stops when hitting maxOutputPages before saving.
    const huge = Array.from({ length: 10_000 }, (_, i) => `word${i}`).join(' ');
    await expect(
      generatePdfText({ blocks: huge, limits: { maxOutputPages: 2 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  });

  it('accounts raw input chars before normalization and paragraph counts against maxTextBlocks', async () => {
    // Raw whitespace/CR padding exceeds maxTextChars even though trimmed result is 1 char.
    await expect(
      generatePdfText({
        blocks: `${' '.repeat(40)}\r\n\r\na${' '.repeat(40)}`,
        limits: { maxTextChars: 20 },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // Title + blocks combined exceed maxTextChars.
    await expect(
      generatePdfText({
        title: '123456',
        blocks: ['abcdef'],
        limits: { maxTextChars: 11 },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    // Plain string split into paragraphs must respect maxTextBlocks.
    await expect(
      generatePdfText({
        blocks: 'p1\n\np2\n\np3\n\np4',
        limits: { maxTextBlocks: 3 },
      }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });

    const exactParagraphs = await generatePdfText({
      blocks: 'p1\n\np2\n\np3',
      limits: { maxTextBlocks: 3 },
    });
    expect((await PDFDocument.load(exactParagraphs)).getPageCount()).toBe(1);
  });

  it('preserves logical line breaks, CRLF/CR, and paragraph gaps in PDF content streams', async () => {
    const plainBytes = await generatePdfText({
      blocks: 'Line 1\nLine 2\r\nLine 3\rLine 4\n\nPara 2',
    });
    const plainOps = await extractDrawnTextOps(plainBytes);
    expect(plainOps.map((o) => o.text)).toEqual(['Line 1', 'Line 2', 'Line 3', 'Line 4', 'Para 2']);
    // Within paragraph: 18pt line height (12 * 1.5). Between paragraphs: 18 + 6 = 24pt.
    expect(plainOps[0]!.y - plainOps[1]!.y).toBeCloseTo(18, 2);
    expect(plainOps[1]!.y - plainOps[2]!.y).toBeCloseTo(18, 2);
    expect(plainOps[2]!.y - plainOps[3]!.y).toBeCloseTo(18, 2);
    expect(plainOps[3]!.y - plainOps[4]!.y).toBeCloseTo(24, 2);

    // Array blocks preserve internal \n, \r\n, and blank lines, plus inter-block paragraph gaps.
    const arrayBytes = await generatePdfText({
      blocks: ['Alpha\nBeta\r\nGamma', 'Delta\n\nEpsilon'],
    });
    const arrayOps = await extractDrawnTextOps(arrayBytes);
    expect(arrayOps.map((o) => o.text)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']);
    expect(arrayOps[0]!.y - arrayOps[1]!.y).toBeCloseTo(18, 2);
    expect(arrayOps[1]!.y - arrayOps[2]!.y).toBeCloseTo(18, 2);
    expect(arrayOps[2]!.y - arrayOps[3]!.y).toBeCloseTo(24, 2); // block gap
    expect(arrayOps[3]!.y - arrayOps[4]!.y).toBeCloseTo(36, 2); // explicit blank line (2 * 18)

    // Horizontal tabs within a WinAnsi line must not crash Helvetica.
    const tabBytes = await generatePdfText({ blocks: 'Col1\tCol2' });
    const tabOps = await extractDrawnTextOps(tabBytes);
    expect(tabOps.map((o) => o.text)).toEqual(['Col1 Col2']);
  });

  it('bounds width measurements and handles non-repeating long words and a single glyph wider than column', async () => {
    const drawSpy = vi.spyOn(PDFPage.prototype, 'drawText');
    const widthSpy = vi.spyOn(PDFFont.prototype, 'widthOfTextAtSize');
    try {
      // Deterministic LCG non-repeating ASCII prevents cache masking and exercises O(N log L).
      let seed = 1;
      const lcgLongWord = Array.from({ length: 5_000 }, () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return String.fromCharCode(65 + (seed % 26));
      }).join('');
      const bytes = await generatePdfText({ blocks: lcgLongWord, fontSize: 24, margin: 150 });
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBeGreaterThan(1);
      expect(drawSpy).toHaveBeenCalled();
      expect(widthSpy.mock.calls.length).toBeLessThan(2_000);

      // Single glyph wider than the usable column (360pt > 595.28 - 400 = 195.28pt) must still
      // make forward progress and terminate cleanly without infinite looping.
      // Include a non-WinAnsi glyph ('أ') so caller TTF bytes are embedded instead of Helvetica.
      const wideFont = makeWideGlyphFont(tajawalRegular, 'W', 5000);
      const wideBytes = await generatePdfText({
        blocks: 'WWأ',
        fontSize: 72,
        margin: 200,
        fonts: { regular: wideFont },
      });
      const wideOps = await extractDrawnTextOps(wideBytes);
      expect(wideOps.map((o) => o.text)).toEqual(['W', 'W', 'أ']);
    } finally {
      widthSpy.mockRestore();
      drawSpy.mockRestore();
    }
  });

  it('never splits surrogate pairs, ZWJ emoji sequences, or combining marks during wrapping', async () => {
    const drawn: string[] = [];
    const origDrawText = PDFPage.prototype.drawText;
    const spy = vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (
      this: PDFPage,
      text,
      opts,
    ) {
      drawn.push(text);
      return origDrawText.call(this, text, opts);
    });
    try {
      // Surrogate pairs across varied font sizes
      for (const size of [18, 24, 36, 72]) {
        drawn.length = 0;
        await generatePdfText({
          blocks: `a${'😀'.repeat(60)}`,
          fontSize: size,
          margin: 200,
          fonts: { regular: tajawalRegular },
        });
        expect(drawn.length).toBeGreaterThan(1);
        for (const chunk of drawn) {
          expect(hasLoneSurrogate(chunk)).toBe(false);
        }
      }

      // ZWJ family emoji sequence must stay intact on every wrapped line
      drawn.length = 0;
      await generatePdfText({
        blocks: '👨‍👩‍👧‍👦'.repeat(20),
        fontSize: 36,
        margin: 200,
        fonts: { regular: tajawalRegular },
      });
      expect(drawn.length).toBeGreaterThan(1);
      for (const chunk of drawn) {
        expect(hasLoneSurrogate(chunk)).toBe(false);
        expect(chunk.startsWith('\u200D')).toBe(false);
        expect(chunk.endsWith('\u200D')).toBe(false);
        expect(chunk.replaceAll('👨‍👩‍👧‍👦', '')).toBe('');
      }

      // Arabic combining marks (harakat) must never detach from their base letters
      drawn.length = 0;
      await generatePdfText({
        blocks: 'مَرْحَبًا'.repeat(30),
        fontSize: 36,
        margin: 200,
        fonts: { regular: tajawalRegular },
      });
      expect(drawn.length).toBeGreaterThan(1);
      for (const chunk of drawn) {
        expect(/^[\u064B-\u065F]/.test(chunk)).toBe(false);
      }

      // Latin combining mark must never detach from base letter
      drawn.length = 0;
      await generatePdfText({
        blocks: 'e\u0301'.repeat(60),
        fontSize: 48,
        margin: 200,
        fonts: { regular: tajawalRegular },
      });
      expect(drawn.length).toBeGreaterThan(1);
      for (const chunk of drawn) {
        expect(chunk.startsWith('\u0301')).toBe(false);
        expect(chunk.replaceAll('e\u0301', '')).toBe('');
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('validates blocks, PdfTextBlock shapes, title, pageSize, and fonts with INVALID_INPUT', async () => {
    const badInputs: Array<Record<string, unknown>> = [
      { blocks: null },
      { blocks: 123 },
      { blocks: [null] },
      { blocks: [42] },
      { blocks: [{ text: 123 }] },
      { blocks: [{ text: 'ok', bold: 'yes' }] },
      { blocks: [{ text: 'ok', size: 0 }] },
      { blocks: [{ text: 'ok', size: -2 }] },
      { blocks: [{ text: 'ok', size: Number.NaN }] },
      { blocks: [{ text: 'ok', size: Number.POSITIVE_INFINITY }] },
      { blocks: [{ text: 'ok', size: 73 }] },
      { blocks: [{ text: 'ok', size: '12' }] },
      { blocks: 'ok', title: 123 },
      { blocks: 'ok', pageSize: 'a5' },
      { blocks: 'ok', fonts: 'not-an-object' },
      { blocks: 'ok', fonts: null },
      { blocks: 'ok', fonts: { regular: 'not-bytes' } },
      { blocks: 'ok', fonts: { bold: 123 } },
      { blocks: 'ok', signal: {} },
      { blocks: 'ok', limits: null },
    ];
    for (const input of badInputs) {
      await expect(generatePdfText(input as never)).rejects.toBeInstanceOf(ToolkitError);
      await expect(generatePdfText(input as never)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    }
    await expect(generatePdfText(null as never)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('rejects non-finite font metrics (unitsPerEm = 0 or NaN width) with MALFORMED_INPUT', async () => {
    const zeroUpemFont = makeZeroUnitsPerEmFont(tajawalRegular);
    await expect(
      generatePdfText({ blocks: 'مرحبا', fonts: { regular: zeroUpemFont } }),
    ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });

    const widthSpy = vi.spyOn(PDFFont.prototype, 'widthOfTextAtSize').mockReturnValue(Number.NaN);
    try {
      await expect(generatePdfText({ blocks: 'Hello' })).rejects.toMatchObject({
        code: 'MALFORMED_INPUT',
      });
      widthSpy.mockReturnValue(-1);
      await expect(generatePdfText({ blocks: 'Hello' })).rejects.toMatchObject({
        code: 'MALFORMED_INPUT',
      });
    } finally {
      widthSpy.mockRestore();
    }
  });

  it('honours AbortSignal.timeout with TIMEOUT', async () => {
    const signal = AbortSignal.timeout(1);
    await new Promise((resolve) => setTimeout(resolve, 15));
    await expect(generatePdfText({ blocks: 'Hello', signal })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  });

  it('honours mid-generation cancellation checkpoints without calling pdf.save()', async () => {
    // 1) Microtask abort after initial async yield (PDFDocument.create)
    const ctrl1 = new AbortController();
    const saveSpy1 = vi.spyOn(PDFDocument.prototype, 'save');
    try {
      queueMicrotask(() => ctrl1.abort());
      await expect(
        generatePdfText({
          blocks: 'مرحبا بكم',
          fonts: { regular: tajawalRegular },
          signal: ctrl1.signal,
        }),
      ).rejects.toMatchObject({ code: 'ABORTED' });
      expect(saveSpy1).not.toHaveBeenCalled();
    } finally {
      saveSpy1.mockRestore();
    }

    // 2) Abort mid-drawing inside a single multi-line block after 2 lines; stops and skips pdf.save()
    const ctrl2 = new AbortController();
    const saveSpy2 = vi.spyOn(PDFDocument.prototype, 'save');
    const origDraw = PDFPage.prototype.drawText;
    let drawCount = 0;
    const drawSpy2 = vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (
      this: PDFPage,
      text,
      opts,
    ) {
      drawCount++;
      if (drawCount === 2) ctrl2.abort();
      return origDraw.call(this, text, opts);
    });
    try {
      await expect(
        generatePdfText({
          blocks: 'Line 1\nLine 2\nLine 3\nLine 4',
          signal: ctrl2.signal,
        }),
      ).rejects.toMatchObject({ code: 'ABORTED' });
      expect(drawCount).toBe(2);
      expect(saveSpy2).not.toHaveBeenCalled();
    } finally {
      drawSpy2.mockRestore();
      saveSpy2.mockRestore();
    }
  });

  it('preserves Arabic shaping and orders mixed Arabic/Latin/number runs properly', async () => {
    // Pure Arabic: shaped (non-isolated contextual glyphs) and laid out RTL -> LTR visual order.
    const pureBytes = await generatePdfText({
      blocks: 'مرحبا',
      fonts: { regular: tajawalRegular },
    });
    const pureOps = await extractDrawnTextOps(pureBytes);
    expect(pureOps).toHaveLength(1);
    expect(pureOps[0]!.text).toBe('ابحرم'); // visual LTR order of RTL 'مرحبا'
    const shapedArabicGlyphIds = pureOps[0]!.glyphIds;

    // Mixed Arabic + Latin + numbers (RTL paragraph):
    // Latin 'Leviro' and 'Hello' and digits '123' must NOT be reversed!
    const mixedRtlBytes = await generatePdfText({
      blocks: ['مرحبا بك في Leviro. هذا نص عربي مع أرقام 123.', 'مرحبا Hello عالم'],
      fonts: { regular: tajawalRegular },
    });
    const mixedRtlOps = await extractDrawnTextOps(mixedRtlBytes);
    const line1Text = mixedRtlOps
      .filter((o) => Math.abs(o.y - mixedRtlOps[0]!.y) < 0.1)
      .sort((a, b) => a.x - b.x)
      .map((o) => o.text)
      .join('');
    expect(line1Text).toContain('Leviro');
    expect(line1Text).toContain('123');
    expect(line1Text).not.toContain('oriveL');
    expect(line1Text).not.toContain('321');

    const line2Ops = mixedRtlOps
      .filter((o) => Math.abs(o.y - mixedRtlOps[mixedRtlOps.length - 1]!.y) < 0.1)
      .sort((a, b) => a.x - b.x);
    expect(line2Ops.map((o) => o.text).join('')).toBe('ملاع Hello ابحرم');

    // Mixed Latin + Arabic (LTR paragraph):
    // Latin stays LTR and embedded 'لا' collapses via OpenType GSUB into 1 ligature glyph.
    const mixedLtrBytes = await generatePdfText({
      blocks: ['Hello مرحبا world', 'Hello لا world'],
      fonts: { regular: tajawalRegular },
    });
    const mixedLtrOps = await extractDrawnTextOps(mixedLtrBytes);
    const l1 = mixedLtrOps
      .filter((o) => Math.abs(o.y - mixedLtrOps[0]!.y) < 0.1)
      .sort((a, b) => a.x - b.x);
    expect(l1.map((o) => o.text).join('')).toBe('Hello ابحرم world');
    const arabicRun = l1.find((o) => o.text === 'ابحرم');
    expect(arabicRun).toBeDefined();
    expect(arabicRun!.glyphIds).toHaveLength(shapedArabicGlyphIds.length);

    const l2 = mixedLtrOps
      .filter((o) => Math.abs(o.y - mixedLtrOps[mixedLtrOps.length - 1]!.y) < 0.1)
      .sort((a, b) => a.x - b.x);
    expect(l2.map((o) => o.text).join('')).toBe('Hello لا world');
    const lamAlefRun = l2.find((o) => o.text === 'لا');
    expect(lamAlefRun).toBeDefined();
    // Lam + Alef (2 code points) collapse into 1 shaped ligature glyph ID.
    expect(lamAlefRun!.glyphIds).toHaveLength(1);

    // Arabic-Indic digits (١٢٣) inside an RTL sentence stay LTR visually.
    const indicBytes = await generatePdfText({
      blocks: 'مرحبا ١٢٣ عالم',
      fonts: { regular: tajawalRegular },
    });
    const indicOps = (await extractDrawnTextOps(indicBytes)).sort((a, b) => a.x - b.x);
    expect(indicOps.map((o) => o.text).join('')).toBe('ملاع ١٢٣ ابحرم');
  });

  it('handles Unicode punctuation, symbols, ZWNJ/ZWJ, W7 terminators, extended digits, and Arabic punctuation in bidi', async () => {
    // 1) Non-ASCII punctuation & symbols must not flip RTL base direction or split RTL runs.
    const punctBytes = await generatePdfText({
      blocks: [
        '• مرحبا Hello عالم',
        '«مرحبا Hello عالم»',
        '“مرحبا Hello عالم”',
        'Hello مرحبا — عالم world',
      ],
      fonts: { regular: tajawalRegular },
    });
    const punctOps = await extractDrawnTextOps(punctBytes);
    const byLine = (idx: number): string => {
      const ys = [...new Set(punctOps.map((o) => o.y))].sort((a, b) => b - a);
      return punctOps
        .filter((o) => Math.abs(o.y - ys[idx]!) < 0.1)
        .sort((a, b) => a.x - b.x)
        .map((o) => o.text)
        .join('');
    };
    expect(byLine(0)).toBe('ملاع Hello ابحرم •');
    expect(byLine(1)).toBe('»ملاع Hello ابحرم«');
    expect(byLine(2)).toBe('”ملاع Hello ابحرم“');
    expect(byLine(3)).toBe('Hello ملاع — ابحرم world');

    // 2) W7 after W5: % stays attached to 100 after Hello in RTL line.
    const pctBytes = await generatePdfText({
      blocks: 'مرحبا Hello 100% عالم',
      fonts: { regular: tajawalRegular },
    });
    const pctOps = (await extractDrawnTextOps(pctBytes)).sort((a, b) => a.x - b.x);
    expect(pctOps.map((o) => o.text).join('')).toBe('ملاع Hello 100% ابحرم');

    // 3) Odd-level neutral reversal when neutral run contains Arabic comma / question mark,
    //    and NO double reversal for fontkit-RTL punctuation (٪ ٭ ۔ ؋ ׃).
    const arPunctBytes = await generatePdfText({
      blocks: [
        'مرحبا 123، 456 عالم',
        'مرحبا 123؟ 456 عالم',
        'مرحبا 123\u066A 456 عالم',
        'مرحبا 123\u066D 456 عالم',
      ],
      fonts: { regular: tajawalRegular },
    });
    const arPunctOps = await extractDrawnTextOps(arPunctBytes);
    const arYs = [...new Set(arPunctOps.map((o) => o.y))].sort((a, b) => b - a);
    const arLine = (idx: number): string =>
      arPunctOps
        .filter((o) => Math.abs(o.y - arYs[idx]!) < 0.1)
        .sort((a, b) => a.x - b.x)
        .map((o) => o.text)
        .join('');
    expect(arLine(0)).toBe('ملاع 456 ،123 ابحرم');
    expect(arLine(1)).toBe('ملاع 456 ؟123 ابحرم');
    expect(arLine(2)).toBe('ملاع 456 ٪123 ابحرم');
    expect(arLine(3)).toBe('ملاع 456 ٭123 ابحرم');

    // 4) Even-level fontkit-RTL isolation: U+066A/066D/06D4/0609/0600 must not reverse numbers/Latin.
    const evenIsoBytes = await generatePdfText({
      blocks: ['100\u066A', '100\u066A Hello', '١٢٣\u066A Hello', '\u066D Hello', '123 \u066D 456'],
      fonts: { regular: tajawalRegular },
    });
    const evenIsoOps = await extractDrawnTextOps(evenIsoBytes);
    const evenYs = [...new Set(evenIsoOps.map((o) => o.y))].sort((a, b) => b - a);
    const evenLine = (idx: number): string =>
      evenIsoOps
        .filter((o) => Math.abs(o.y - evenYs[idx]!) < 0.1)
        .sort((a, b) => a.x - b.x)
        .map((o) => o.text)
        .join('');
    expect(evenLine(0)).toBe('100٪');
    expect(evenLine(1)).toBe('100٪ Hello');
    expect(evenLine(2)).toBe('١٢٣٪ Hello');
    expect(evenLine(3)).toBe('٭ Hello');
    expect(evenLine(4)).toBe('123 ٭ 456');

    // Verify ZWJ shaping directly in the PDF content-stream glyph sequence:
    // Tajawal shapes 'ب\u200D' to initial uniFE91 (different glyph ID from isolated 'ب' uni0628).
    const zwjShapeBytes = await generatePdfText({
      blocks: ['ب', 'ب\u200D'],
      fonts: { regular: tajawalRegular },
    });
    const zwjShapeOps = await extractDrawnTextOps(zwjShapeBytes);
    expect(zwjShapeOps).toHaveLength(2);
    expect(zwjShapeOps[0]!.glyphIds).toHaveLength(1);
    expect(zwjShapeOps[1]!.glyphIds).toHaveLength(2);
    expect(zwjShapeOps[1]!.glyphIds).not.toContain(zwjShapeOps[0]!.glyphIds[0]);

    // 5) ZWNJ, ZWJ, Extended Arabic-Indic digits, Arabic separators, and odd/even fontkit-RTL
    //    characters without Tajawal glyphs verified via drawText run strings and left-to-right x order.
    const drawnRuns: Array<{ text: string; x: number; y: number }> = [];
    const origDraw = PDFPage.prototype.drawText;
    const drawSpy = vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (
      this: PDFPage,
      text,
      opts,
    ) {
      drawnRuns.push({ text, x: opts?.x ?? 0, y: opts?.y ?? 0 });
      return origDraw.call(this, text, opts);
    });
    try {
      await generatePdfText({
        blocks: [
          'Hello مرحبا\u200Cبكم world',
          'مرحبا\u200Cبكم',
          'ب\u200D',
          '۱۲۳ Hello',
          'مرحبا ۱۲۳ عالم',
          'مرحبا ١٢٣٫٤٥ عالم',
          'مرحبا ١٢٣٬٤٥٦ عالم',
          '۱۲۳\u066A Hello',
          '100\u0609 Hello',
          'مرحبا \u0600123 عالم',
          '\u06D4 Hello',
          'مرحبا 123\u06D4 456 عالم',
          'مرحبا 123\u060B 456 عالم',
          'שלום 123\u05C3 456 עולם',
        ],
        fonts: { regular: tajawalRegular },
      });
      const ys = [...new Set(drawnRuns.map((r) => r.y))].sort((a, b) => b - a);
      const runsForLine = (idx: number): string[] =>
        drawnRuns
          .filter((r) => Math.abs(r.y - ys[idx]!) < 0.1)
          .sort((a, b) => a.x - b.x)
          .map((r) => r.text);

      // ZWNJ stays inside a single Arabic run in both LTR and RTL contexts.
      expect(runsForLine(0)).toEqual(['Hello ', 'مرحبا\u200Cبكم', ' world']);
      expect(runsForLine(1)).toEqual(['مرحبا\u200Cبكم']);
      // ZWJ stays attached in one run.
      expect(runsForLine(2)).toEqual(['ب\u200D']);
      // Extended Arabic-Indic digits isolated from 'Hello' and never reversed.
      expect(runsForLine(3)).toEqual(['۱', '۲', '۳', ' Hello']);
      expect(runsForLine(4)).toEqual([' عالم', '۱', '۲', '۳', 'مرحبا ']);
      // Arabic decimal and thousands separators keep numbers intact left-to-right.
      expect(runsForLine(5)).toEqual([' عالم', '١', '٢', '٣', '٫', '٤', '٥', 'مرحبا ']);
      expect(runsForLine(6)).toEqual([' عالم', '١', '٢', '٣', '٬', '٤', '٥', '٦', 'مرحبا ']);
      // Additional even-level isolation & odd-level non-double-reversal checks:
      expect(runsForLine(7)).toEqual(['۱', '۲', '۳', '\u066A', ' Hello']);
      expect(runsForLine(8)).toEqual(['100', '\u0609', ' Hello']);
      expect(runsForLine(9)).toEqual([' عالم', '\u0600', '123', 'مرحبا ']);
      expect(runsForLine(10)).toEqual(['\u06D4', ' Hello']);
      expect(runsForLine(11)).toEqual([' عالم', '456', '\u06D4 ', '123', 'مرحبا ']);
      expect(runsForLine(12)).toEqual([' عالم', '456', '\u060B ', '123', 'مرحبا ']);
      expect(runsForLine(13)).toEqual([' עולם', '456', '\u05C3 ', '123', 'שלום ']);
    } finally {
      drawSpy.mockRestore();
    }
  });
});
