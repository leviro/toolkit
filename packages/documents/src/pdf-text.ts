/**
 * Unicode-capable PDF text generation with CALLER-PROVIDED font bytes.
 *
 * Port of Toolbay's `apps/api/src/common/pdf/pdf-fonts.ts` font-selection
 * logic, re-based for the toolkit's contract: instead of reading bundled font
 * files off disk, the caller supplies TTF bytes (Toolbay's product bundled
 * Tajawal; the toolkit ships NO font assets — a conservative packaging
 * decision recorded in FINAL-STATUS, so no OFL obligations travel with this
 * package and consumers pick their own typeface).
 *
 * The three load-bearing facts from the Toolbay implementation are preserved
 * verbatim in spirit (and in the comments where they matter):
 *
 * - Standard fonts stay the default: a document with nothing outside WinAnsi
 *   draws with Helvetica exactly as before — no font bytes needed, no output
 *   gets heavier for a feature it does not use.
 * - Non-WinAnsi text (Arabic, Cyrillic, CJK, smart quotes) requires an
 *   embedded Unicode font. The toolkit FAILS LOUDLY (`ENGINE_MISSING`) when
 *   such a document is generated without font bytes — Toolbay's `?`
 *   substitution existed because its quota was already spent by the time the
 *   page rendered; a library can and should refuse instead of degrading.
 * - Text is drawn in logical order, unshaped and unreordered: fontkit applies
 *   the font's OpenType shaping and lays Arabic out right-to-left. Hand-rolled
 *   reshaping or bidi reordering does it twice (measured in Toolbay against a
 *   real browser rendering: 0.08 vs 0.83 column-ink agreement).
 *
 * Known limit, stated rather than hidden: pdf-lib does no bidirectional
 * reordering BETWEEN runs, so a line mixing an Arabic phrase and a Latin
 * phrase may order those two runs naively. Pure Arabic, and Arabic with
 * numbers or a single Latin token, are correct.
 *
 * Verification honesty: Toolbay proved its subset embedding by rasterising
 * pages and counting ink (some fonts — Amiri, Noto Naskh — subset to blank
 * pages while producing valid bytes). The toolkit has no rasteriser, so the
 * tests here verify structure (font part embedded, subset present, document
 * re-parses, text extractable at the object level) and use the SAME font
 * family Toolbay ink-verified (Tajawal) as the fixture. Full ink verification
 * belongs to a consumer with a rasteriser; documented, not pretended.
 */
import { type BinaryInput, ToolkitError, throwIfAborted, toUint8Array } from '@leviro/toolkit-core';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { type LimitsInput, resolveLimits } from './limits.js';

/** Everything WinAnsi can encode, plus the whitespace the renderers rely on. */
const WINANSI_SAFE = /^[\t\n\x20-\xFF]*$/;

/** True when a string needs a real Unicode font (Arabic, Cyrillic, CJK, …). */
export function needsUnicodeFont(text: string | undefined | null): boolean {
  return !WINANSI_SAFE.test(text ?? '');
}

/** True when any of these strings needs one. A document picks one font family. */
export function documentNeedsUnicodeFont(texts: Iterable<string | undefined | null>): boolean {
  for (const text of texts) if (needsUnicodeFont(text)) return true;
  return false;
}

export interface PdfTextBlock {
  text: string;
  /** Draw with the bold face. Default false. */
  bold?: boolean;
  /** Point size override. Default: the document's fontSize. */
  size?: number;
}

export interface GeneratePdfTextOptions {
  /** Paragraph(s) to draw. A plain string is split on blank lines into paragraphs. */
  blocks: string | ReadonlyArray<string | PdfTextBlock>;
  /** Optional document title, drawn bold above the body. */
  title?: string;
  /**
   * Caller-provided TTF bytes for Unicode text. Required (ENGINE_MISSING)
   * only when the document contains non-WinAnsi characters; ignored for
   * WinAnsi-only documents, which use Helvetica (parity with Toolbay: the
   * standard fonts stay the default). `bold` falls back to `regular` when
   * absent.
   */
  fonts?: { regular?: Uint8Array; bold?: Uint8Array };
  pageSize?: 'a4' | 'letter';
  /** Body point size. Default 12. */
  fontSize?: number;
  /** Page margin in points. Default 48. */
  margin?: number;
  limits?: LimitsInput;
  signal?: AbortSignal;
}

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] } as const;

function normaliseBlocks(blocks: GeneratePdfTextOptions['blocks']): string[] {
  if (typeof blocks === 'string') {
    return blocks
      .split(/\n\s*\n/)
      .map((p) => p.replace(/\r/g, '').trim())
      .filter((p) => p !== '');
  }
  return blocks.map((block) =>
    typeof block === 'string' ? block.replace(/\r/g, '') : block.text.replace(/\r/g, ''),
  );
}

async function loadFontBytes(input: Uint8Array | undefined, maxBytes: number): Promise<Uint8Array> {
  if (input === undefined) return input as never;
  // Accept any BinaryInput for convenience, but bytes must be plain TTF.
  return toUint8Array(input, { maxBytes });
}

/**
 * Generate a PDF document of flowing text with automatic wrapping and page
 * breaks. Returns the document bytes; every failure is a typed ToolkitError.
 */
export async function generatePdfText(options: GeneratePdfTextOptions): Promise<Uint8Array> {
  throwIfAborted(options.signal);
  const limits = resolveLimits(options.limits);

  const rawBlocks: Array<string | PdfTextBlock> =
    typeof options.blocks === 'string' ? [options.blocks] : [...options.blocks];
  if (rawBlocks.length > limits.maxTextBlocks) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Document exceeds the block limit of ${limits.maxTextBlocks}.`,
      {
        details: { blocks: rawBlocks.length, maxTextBlocks: limits.maxTextBlocks },
      },
    );
  }
  const paragraphs = normaliseBlocks(options.blocks);
  const allText = [...paragraphs, options.title ?? ''];
  let totalChars = 0;
  for (const text of allText) {
    totalChars += text.length;
    if (totalChars > limits.maxTextChars) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Document exceeds the text limit of ${limits.maxTextChars} characters.`,
        {
          details: { chars: totalChars, maxTextChars: limits.maxTextChars },
        },
      );
    }
  }

  const fontSize = options.fontSize ?? 12;
  if (!Number.isFinite(fontSize) || fontSize <= 0 || fontSize > 72) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `fontSize must be in (0, 72], got ${String(fontSize)}.`,
    );
  }
  const margin = options.margin ?? 48;
  if (!Number.isFinite(margin) || margin < 0 || margin > 200) {
    throw new ToolkitError('INVALID_INPUT', `margin must be in [0, 200], got ${String(margin)}.`);
  }

  const needsUnicode = documentNeedsUnicodeFont(allText);
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.create();
  } catch (error) {
    throw new ToolkitError(
      'PROCESSING_FAILED',
      `Could not create PDF document: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  let regularFont: Awaited<ReturnType<PDFDocument['embedFont']>>;
  let boldFont: Awaited<ReturnType<PDFDocument['embedFont']>>;
  if (!needsUnicode) {
    // Standard fonts stay the default — parity with Toolbay, and no font
    // bytes are needed for WinAnsi-only content.
    regularFont = await pdf.embedFont(StandardFonts.Helvetica);
    boldFont = await pdf.embedFont(StandardFonts.HelveticaBold);
  } else {
    const regularBytes = await loadFontBytes(options.fonts?.regular, limits.maxFileBytes);
    if (regularBytes === undefined) {
      throw new ToolkitError(
        'ENGINE_MISSING',
        'This document contains characters outside WinAnsi (Arabic, Cyrillic, CJK, …). Provide caller font bytes via options.fonts.regular (a TTF with the needed glyphs).',
      );
    }
    const boldBytes =
      options.fonts?.bold !== undefined
        ? await loadFontBytes(options.fonts.bold, limits.maxFileBytes)
        : regularBytes;
    try {
      pdf.registerFontkit(fontkit);
      regularFont = await pdf.embedFont(regularBytes, { subset: true });
      boldFont =
        boldBytes === regularBytes ? regularFont : await pdf.embedFont(boldBytes, { subset: true });
    } catch (error) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `The provided font bytes could not be embedded (expected a TTF with the needed glyphs): ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  const [pageWidth, pageHeight] = PAGE_SIZES[options.pageSize ?? 'a4'];
  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;
  const lineHeight = (size: number) => size * 1.5;

  const drawLine = (text: string, font: typeof regularFont, size: number): void => {
    // Logical order, unshaped: fontkit applies the font's shaping. See module
    // doc — hand-rolled bidi/reshaping would apply it twice.
    page.drawText(text, { x: margin, y, size, font, lineHeight: lineHeight(size) });
    y -= lineHeight(size);
  };

  const ensureRoom = (needed: number): void => {
    if (y - needed < margin) {
      page = pdf.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
    }
  };

  try {
    if (options.title !== undefined && options.title !== '') {
      const titleSize = fontSize + 4;
      ensureRoom(lineHeight(titleSize));
      drawLine(options.title, boldFont, titleSize);
      y -= fontSize * 0.5;
    }
    for (let i = 0; i < rawBlocks.length; i++) {
      throwIfAborted(options.signal);
      const block = rawBlocks[i] as string | PdfTextBlock;
      const text = typeof block === 'string' ? block : block.text;
      const bold = typeof block === 'string' ? false : (block.bold ?? false);
      const size = typeof block === 'string' ? fontSize : (block.size ?? fontSize);
      const font = bold ? boldFont : regularFont;

      // Word wrap by measured width; over-long single words are hard-split.
      const maxWidth = pageWidth - margin * 2;
      let line = '';
      const flushLine = (): void => {
        ensureRoom(lineHeight(size));
        drawLine(line, font, size);
        line = '';
      };
      for (const word of text.split(/\s+/)) {
        if (word === '') continue;
        const candidate = line === '' ? word : `${line} ${word}`;
        if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
          line = candidate;
          continue;
        }
        if (line !== '') flushLine();
        // Hard-split a word wider than the column. Binary search keeps this
        // O(n log n) measurements instead of the quadratic char-by-char scan.
        let rest = word;
        while (font.widthOfTextAtSize(rest, size) > maxWidth && rest.length > 1) {
          let lo = 1;
          let hi = rest.length - 1;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (font.widthOfTextAtSize(rest.slice(0, mid), size) <= maxWidth) lo = mid;
            else hi = mid - 1;
          }
          line = rest.slice(0, lo);
          rest = rest.slice(lo);
          flushLine();
        }
        line = rest;
      }
      if (line !== '') flushLine();
      y -= fontSize * 0.5; // paragraph gap
    }

    const saved = await pdf.save();
    throwIfAborted(options.signal);
    return saved;
  } catch (error) {
    if (error instanceof ToolkitError) throw error;
    throw new ToolkitError(
      'PROCESSING_FAILED',
      `PDF generation failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export type { BinaryInput };
