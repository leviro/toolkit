/**
 * Assemble N images into a single PDF document via `pdf-lib`, with a pluggable
 * decode/normalize step and strict byte, file-count, page-count, and pixel caps.
 *
 * Page-size presets (kept minimal by design):
 * - `'fit'` (default): each PDF page takes the exact pixel dimensions of its
 *   normalized image in points (plus optional `margin` on each side) — zero
 *   cropping, zero aspect mismatch.
 * - `'a4'` (`595.28 × 841.89` pt, ISO 216 portrait) and `'a4-landscape'`
 *   (`841.89 × 595.28` pt): fixed paper size; each image is centred inside the
 *   printable box (`page - 2 * margin`) preserving aspect ratio (`'contain'`
 *   by default, or `'scale-down'` to avoid upscaling small images).
 */
import {
  type BinaryInput,
  createAbortContext,
  type ProgressEvent,
  reportProgress,
  ToolkitError,
  throwIfAbortedWithContext,
  toUint8Array,
} from '@leviro/toolkit-core';
import { assertPixelBudget } from '@leviro/toolkit-image';
import type { SharpEngineLoader } from '@leviro/toolkit-image/node-sharp';
import {
  concatTransformationMatrix,
  drawObject,
  PDFDocument,
  type PDFImage,
  type PDFPage,
  popGraphicsState,
  pushGraphicsState,
} from 'pdf-lib';
import { enforceBytes, enforcePages, resolveLimits, savePdf } from './internal.js';
import { assertOptionsObject, type PdfLimits, resolvePositiveSafeInt } from './limits.js';
import {
  inspectImageHeader,
  type PdfEmbeddableFormat,
  type RasterBudget,
  type RasterEngine,
  rasterForPdfPage,
} from './raster.js';

export const PDF_PAGE_PRESETS = {
  a4: [595.28, 841.89],
  'a4-landscape': [841.89, 595.28],
} as const;

export type PdfPageSizePreset = 'fit' | keyof typeof PDF_PAGE_PRESETS;
export type PdfImageFit = 'contain' | 'scale-down';

export interface DecodedPdfImage {
  /** Normalized JPEG or PNG bytes ready for `pdf-lib` embedding. */
  bytes: Uint8Array;
  /** Optional format hint; verified against the magic bytes of `bytes`. */
  format?: PdfEmbeddableFormat;
}

export interface PdfImageDecodeContext {
  /** 0-based index of the image in `inputs`. */
  index: number;
  signal: AbortSignal;
  budget: RasterBudget;
  limits: PdfLimits;
}

/**
 * Pluggable image decoder/normalizer for `imagesToPdf`.
 * Must return PDF-embeddable JPEG or PNG bytes within `context.budget`.
 */
export type PdfImageDecoder = (
  input: Uint8Array,
  context: PdfImageDecodeContext,
) => Promise<DecodedPdfImage | Uint8Array>;

export interface ImagesToPdfOptions {
  /**
   * Page-size preset: `'fit'` (default, page sized to image dimensions) or
   * `'a4'` / `'a4-landscape'` (ISO 216 A4 in points, image proportionally fitted).
   */
  pageSize?: PdfPageSizePreset;
  /**
   * How an image scales onto fixed paper presets (`'a4'` / `'a4-landscape'`).
   * `'contain'` (default) scales up or down to fit the printable box;
   * `'scale-down'` never scales above 1 pt/px.
   */
  imageFit?: PdfImageFit;
  /** Page margin in points (`0..200`, default `0`). */
  margin?: number;
  /**
   * Turn a JPEG the way its EXIF orientation says (default `false`: the stored
   * pixels are placed as they are). A JPEG that needs the raster engine is
   * oriented by that engine.
   */
  autoOrient?: boolean;
  /** Turn every image clockwise by a multiple of 90 degrees (default `0`). */
  rotate?: number;
  /** Per-image pixel budget (`width`, `height`, `maxPixels`). */
  budget?: RasterBudget;
  /**
   * Pluggable decode/normalize hook. Default path runs `rasterWithinBudget`
   * (pure-JS lossless JPEG strip / PNG pass-through when within budget, falling
   * back to `options.engine` or `@leviro/toolkit-image/node-sharp`).
   */
  decodeImage?: PdfImageDecoder;
  /** Pluggable raster engine forwarded to the default `rasterWithinBudget` chain. */
  engine?: RasterEngine;
  /** Optional sharp loader forwarded to `@leviro/toolkit-image/node-sharp`. */
  loadSharpEngine?: SharpEngineLoader;
  /** JPEG encoder quality in `1..100` when re-encoding JPEGs (default `85`). */
  quality?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: ProgressEvent) => void;
  limits?: Partial<PdfLimits>;
}

function validatePageLayout(options: ImagesToPdfOptions): {
  pageSize: PdfPageSizePreset;
  imageFit: PdfImageFit;
  margin: number;
} {
  const pageSize = options.pageSize ?? 'fit';
  if (pageSize !== 'fit' && !(pageSize in PDF_PAGE_PRESETS)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `pageSize must be 'fit', 'a4', or 'a4-landscape', got ${String(pageSize)}.`,
      { details: { pageSize } },
    );
  }
  const imageFit = options.imageFit ?? 'contain';
  if (imageFit !== 'contain' && imageFit !== 'scale-down') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `imageFit must be 'contain' or 'scale-down', got ${String(imageFit)}.`,
      { details: { imageFit } },
    );
  }
  const margin = options.margin ?? 0;
  if (typeof margin !== 'number' || !Number.isFinite(margin) || margin < 0 || margin > 200) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `margin must be a finite number in [0, 200], got ${String(margin)}.`,
      { details: { margin } },
    );
  }
  return { pageSize, imageFit, margin };
}

/**
 * Compute the PDF CTM `[a, b, c, d, e, f]` mapping a PDF image XObject's unit
 * square (`(0,1)` = stored top-left, `(0,0)` = stored bottom-left) into the
 * displayed page rectangle `(x, y, w, h)` for EXIF orientation `1..8`.
 * `w` and `h` are the post-orientation (displayed) dimensions in points.
 */
function orientationMatrix(
  orientation: number,
  x: number,
  y: number,
  w: number,
  h: number,
): [number, number, number, number, number, number] {
  switch (orientation) {
    case 2:
      return [-w, 0, 0, h, x + w, y];
    case 3:
      return [-w, 0, 0, -h, x + w, y + h];
    case 4:
      return [w, 0, 0, -h, x, y + h];
    case 5:
      return [0, -h, -w, 0, x + w, y + h];
    case 6:
      return [0, -h, w, 0, x, y + h];
    case 7:
      return [0, h, w, 0, x, y];
    case 8:
      return [0, h, -w, 0, x + w, y];
    default:
      return [w, 0, 0, h, x, y];
  }
}

/** The EXIF orientation that results from turning each one 90 degrees clockwise. */
const TURN_CLOCKWISE: Record<number, number> = { 1: 6, 6: 3, 3: 8, 8: 1, 2: 7, 7: 4, 4: 5, 5: 2 };

function turnOrientation(orientation: number, degrees: number): number {
  let result = TURN_CLOCKWISE[orientation] === undefined ? 1 : orientation;
  for (let turns = (((degrees / 90) % 4) + 4) % 4; turns > 0; turns--) {
    result = TURN_CLOCKWISE[result] ?? 1;
  }
  return result;
}

function drawOrientedImage(
  page: PDFPage,
  embedded: PDFImage,
  rect: { x: number; y: number; width: number; height: number; orientation: number },
): void {
  const xObjectKey = page.node.newXObject('Image', embedded.ref);
  const [a, b, c, d, e, f] = orientationMatrix(
    rect.orientation,
    rect.x,
    rect.y,
    rect.width,
    rect.height,
  );
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(a, b, c, d, e, f),
    drawObject(xObjectKey),
    popGraphicsState(),
  );
}

export async function imagesToPdf(
  inputs: ReadonlyArray<BinaryInput>,
  options: ImagesToPdfOptions = {},
): Promise<Uint8Array> {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new ToolkitError('INVALID_INPUT', 'imagesToPdf needs at least one input image.');
  }
  assertOptionsObject(options);
  const limits = resolveLimits(options.limits);
  if (inputs.length > limits.maxFiles) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `imagesToPdf got ${inputs.length} images, over the limit of ${limits.maxFiles}.`,
      { details: { files: inputs.length, maxFiles: limits.maxFiles } },
    );
  }
  // Each input image produces one PDF page — check page budget upfront before
  // decoding or embedding anything.
  enforcePages(inputs.length, limits.maxPages, 'Images PDF');
  const { pageSize, imageFit, margin } = validatePageLayout(options);

  const { autoOrient = false, rotate = 0 } = options;
  if (typeof autoOrient !== 'boolean') {
    throw new ToolkitError('INVALID_INPUT', 'options.autoOrient must be a boolean.');
  }
  if (!Number.isSafeInteger(rotate) || rotate % 90 !== 0) {
    throw new ToolkitError('INVALID_INPUT', 'options.rotate must be a multiple of 90.');
  }
  if (options.decodeImage !== undefined && typeof options.decodeImage !== 'function') {
    throw new ToolkitError('INVALID_INPUT', 'options.decodeImage must be a function.');
  }
  assertOptionsObject(options.budget, false, 'budget must be an object.');

  const budget: RasterBudget = {
    width:
      options.budget?.width !== undefined
        ? resolvePositiveSafeInt(options.budget.width, 1, 'budget.width')
        : undefined,
    height:
      options.budget?.height !== undefined
        ? resolvePositiveSafeInt(options.budget.height, 1, 'budget.height')
        : undefined,
    maxPixels: resolvePositiveSafeInt(
      options.budget?.maxPixels,
      limits.maxPixels,
      'budget.maxPixels',
    ),
  };

  const ctx = createAbortContext({ signal: options.signal, timeoutMs: options.timeoutMs });
  try {
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'validate' });

    // Phase 1 — normalize and byte-check every input BEFORE decoding allocates.
    const rawInputs: Uint8Array[] = [];
    let totalBytes = 0;
    for (let i = 0; i < inputs.length; i++) {
      throwIfAbortedWithContext(ctx.signal);
      const bytes = await toUint8Array(inputs[i] as BinaryInput, {
        maxBytes: limits.maxFileBytes,
        signal: ctx.signal,
      });
      totalBytes += bytes.byteLength;
      enforceBytes(totalBytes, limits.maxTotalBytes, 'Images input', 'input');
      rawInputs.push(bytes);
    }

    // Phase 2 — decode/normalize and embed page by page with cooperative
    // cancellation and per-page progress reporting.
    const doc = await PDFDocument.create();
    const total = rawInputs.length;

    for (let i = 0; i < total; i++) {
      throwIfAbortedWithContext(ctx.signal);
      const raw = rawInputs[i] as Uint8Array;

      let embedBytes: Uint8Array;
      let embedFormat: PdfEmbeddableFormat;
      let orientation = 1;

      if (options.decodeImage) {
        let decoded: DecodedPdfImage | Uint8Array;
        try {
          decoded = await options.decodeImage(raw, {
            index: i,
            signal: ctx.signal,
            budget,
            limits,
          });
        } catch (error) {
          throwIfAbortedWithContext(ctx.signal);
          if (error instanceof ToolkitError) throw error;
          throw new ToolkitError(
            'PROCESSING_FAILED',
            `decodeImage failed on image ${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
        }
        throwIfAbortedWithContext(ctx.signal);
        embedBytes = decoded instanceof Uint8Array ? decoded : decoded?.bytes;
        if (!(embedBytes instanceof Uint8Array)) {
          throw new ToolkitError(
            'PROCESSING_FAILED',
            `decodeImage did not return Uint8Array bytes for image ${i + 1}.`,
          );
        }
        enforceBytes(
          embedBytes.byteLength,
          limits.maxOutputBytes,
          `Decoded image ${i + 1}`,
          'output',
        );
        const header = await inspectImageHeader(embedBytes);
        if (header.format !== 'jpeg' && header.format !== 'png') {
          throw new ToolkitError(
            'UNSUPPORTED_FORMAT',
            `decodeImage returned "${header.format}" for image ${i + 1}; pdf-lib embeds JPEG and PNG only.`,
          );
        }
        if (
          !(decoded instanceof Uint8Array) &&
          decoded.format !== undefined &&
          decoded.format !== header.format
        ) {
          throw new ToolkitError(
            'MALFORMED_INPUT',
            `decodeImage declared format "${decoded.format}" for image ${i + 1}, but bytes are "${header.format}".`,
          );
        }
        const w = header.width ?? 0;
        const h = header.height ?? 0;
        assertPixelBudget(w, h, Math.min(limits.maxPixels, budget.maxPixels ?? limits.maxPixels));
        if (
          (budget.width !== undefined && w > budget.width) ||
          (budget.height !== undefined && h > budget.height)
        ) {
          throw new ToolkitError(
            'PIXEL_LIMIT_EXCEEDED',
            `Decoded image ${i + 1} (${w}×${h}) exceeds the dimension budget.`,
            { details: { index: i, width: w, height: h } },
          );
        }
        embedFormat = header.format;
        orientation = header.orientation;
      } else {
        const normalized = await rasterForPdfPage(raw, budget, {
          quality: options.quality,
          engine: options.engine,
          loadSharpEngine: options.loadSharpEngine,
          limits,
          signal: ctx.signal,
        });
        throwIfAbortedWithContext(ctx.signal);
        embedBytes = normalized.bytes;
        embedFormat = normalized.format;
        orientation = normalized.orientation;
      }

      reportProgress(options.onProgress, {
        phase: 'decode',
        completed: i + 1,
        total,
        ratio: (i + 1) / total,
      });

      let embedded: PDFImage;
      try {
        embedded =
          embedFormat === 'jpeg' ? await doc.embedJpg(embedBytes) : await doc.embedPng(embedBytes);
      } catch (error) {
        throwIfAbortedWithContext(ctx.signal);
        if (error instanceof ToolkitError) throw error;
        throw new ToolkitError(
          'MALFORMED_INPUT',
          `Image ${i + 1} could not be embedded into PDF: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      throwIfAbortedWithContext(ctx.signal);

      orientation = turnOrientation(autoOrient ? orientation : 1, rotate);

      const swapsAxes = orientation >= 5 && orientation <= 8;
      const displayWidth = swapsAxes ? embedded.height : embedded.width;
      const displayHeight = swapsAxes ? embedded.width : embedded.height;

      if (pageSize === 'fit') {
        const pageWidth = displayWidth + margin * 2;
        const pageHeight = displayHeight + margin * 2;
        const page = doc.addPage([pageWidth, pageHeight]);
        drawOrientedImage(page, embedded, {
          x: margin,
          y: margin,
          width: displayWidth,
          height: displayHeight,
          orientation,
        });
      } else {
        const [sheetW, sheetH] = PDF_PAGE_PRESETS[pageSize];
        const boxW = sheetW - margin * 2;
        const boxH = sheetH - margin * 2;
        const rawScale = Math.min(boxW / displayWidth, boxH / displayHeight);
        const scale = imageFit === 'scale-down' ? Math.min(1, rawScale) : rawScale;
        const drawW = displayWidth * scale;
        const drawH = displayHeight * scale;
        const x = margin + (boxW - drawW) / 2;
        const y = margin + (boxH - drawH) / 2;
        const page = doc.addPage([sheetW, sheetH]);
        drawOrientedImage(page, embedded, {
          x,
          y,
          width: drawW,
          height: drawH,
          orientation,
        });
      }

      reportProgress(options.onProgress, {
        phase: 'process',
        completed: i + 1,
        total,
        ratio: (i + 1) / total,
      });
    }

    reportProgress(options.onProgress, { phase: 'encode' });
    const saved = await savePdf(doc, limits, 'Images PDF');
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'complete', ratio: 1, completed: 1, total: 1 });
    return saved;
  } finally {
    ctx.cleanup();
  }
}
