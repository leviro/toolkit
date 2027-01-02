/**
 * Bounded image normalization for PDF embedding (`jpegForPdf` and
 * `rasterWithinBudget`).
 *
 * `pdf-lib` can embed ONLY baseline/progressive 8-bit JPEG (`embedJpg`) and
 * PNG (`embedPng`). Any other format must be converted via an image engine or
 * rejected with a typed `ToolkitError` — never silently passed through.
 *
 * Defense-in-depth sequence:
 *
 * 1. Byte cap enforced BEFORE allocation via `toUint8Array(..., { maxBytes })`.
 * 2. Bounds-checked container header walk (`inspectImageHeader`) rejects
 *    non-images (`UNSUPPORTED_FORMAT`) and truncated/corrupt streams
 *    (`MALFORMED_INPUT`) before any decoder runs.
 * 3. Input pixel-bomb guard (`assertPixelBudget` from `@leviro/toolkit-image`)
 *    checks declared `width * height` against `limits.maxPixels` BEFORE any
 *    pixel buffer is allocated (`PIXEL_LIMIT_EXCEEDED`).
 * 4. Pure target geometry (`planRasterWithinBudget`) computes resize dimensions
 *    fitting `{ width, height, maxPixels }` without upscaling.
 * 5. Fast pure-JS path: compliant unrotated JPEGs that already fit the budget
 *    are stripped losslessly via `@leviro/toolkit-image`'s `jpegForPdf`;
 *    compliant PNGs that already fit the budget pass through in `rasterWithinBudget`.
 * 6. Engine path: resizing, EXIF rotation normalization, ICC/CMYK JPEGs, and
 *    format conversion (PNG→JPEG, WebP/GIF/TIFF/AVIF→JPEG/PNG) use either a
 *    caller-injected `engine` or `@leviro/toolkit-image/node-sharp` (optional
 *    `sharp` peer — absent `sharp` degrades to typed `ENGINE_MISSING`).
 */
import {
  type BinaryInput,
  createAbortContext,
  sniffFormat,
  ToolkitError,
  throwIfAbortedWithContext,
  toUint8Array,
} from '@leviro/toolkit-core';
import {
  assertPixelBudget,
  computeResize,
  parseExif,
  type Size,
  jpegForPdf as stripJpegLossless,
  validateDimension,
} from '@leviro/toolkit-image';
import type { SharpEngineLoader } from '@leviro/toolkit-image/node-sharp';
import {
  assertOptionsObject,
  enforceBytes,
  type PdfLimits,
  resolveLimits,
  resolvePositiveSafeInt,
} from './limits.js';

export type PdfEmbeddableFormat = 'jpeg' | 'png';

/** Pixel budget for raster normalization. Every defined field must be a positive safe integer. */
export interface RasterBudget {
  /** Maximum output width in pixels. */
  width?: number;
  /** Maximum output height in pixels. */
  height?: number;
  /** Maximum output pixel area (`width * height`). Defaults to `limits.maxPixels` (40 MP). */
  maxPixels?: number;
}

export interface RasterPlan {
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  resized: boolean;
}

export interface RasterEncodeRequest {
  /** Target visual width in pixels (undefined only when source dimensions require engine probe). */
  width?: number;
  /** Target visual height in pixels. */
  height?: number;
  /** Maximum output pixel budget (`width * height`). */
  maxPixels: number;
  /** Input pixel ceiling for decode-time pixel-bomb protection. */
  limitInputPixels: number;
  /** Desired PDF-embeddable output format. */
  format: PdfEmbeddableFormat;
  /** Lossy JPEG quality in `1..100` (defined when `format === 'jpeg'`). */
  quality?: number;
  /** EXIF orientation detected on JPEG inputs (`1..8`). */
  orientation: number;
  signal: AbortSignal;
}

export interface RasterEngineResult {
  bytes: Uint8Array;
  format?: PdfEmbeddableFormat;
}

/**
 * Pluggable raster engine for resizing and format conversion (e.g. a browser
 * Canvas2D adapter or custom worker). When omitted, `@leviro/toolkit-image/node-sharp`
 * is tried lazily and throws `ENGINE_MISSING` if `sharp` is not installed.
 */
export type RasterEngine = (
  input: Uint8Array,
  request: RasterEncodeRequest,
) => Promise<RasterEngineResult | Uint8Array>;

export interface RasterWithinBudgetOptions {
  /** Force output format (`'jpeg'` or `'png'`). Default keeps JPEG/PNG or converts others to `'png'`. */
  format?: PdfEmbeddableFormat;
  /** JPEG encoder quality in `1..100` when encoding JPEG (default `85`). */
  quality?: number;
  /** Pluggable pixel resize/convert engine. */
  engine?: RasterEngine;
  /** Optional loader passed through to `@leviro/toolkit-image/node-sharp` `openImage`. */
  loadSharpEngine?: SharpEngineLoader;
  limits?: Partial<PdfLimits>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface RasterBudgetResult {
  /** Normalized image bytes (JPEG or PNG) ready for `pdf-lib` embedding. */
  bytes: Uint8Array;
  format: PdfEmbeddableFormat;
  mime: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  resized: boolean;
}

export interface JpegForPdfOptions extends RasterBudget {
  /** JPEG encoder quality in `1..100` when re-encoding is needed (default `85`). */
  quality?: number;
  /** Pluggable pixel resize/convert engine. */
  engine?: RasterEngine;
  /** Optional loader passed through to `@leviro/toolkit-image/node-sharp` `openImage`. */
  loadSharpEngine?: SharpEngineLoader;
  limits?: Partial<PdfLimits>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type SniffedImageFormat = 'jpeg' | 'png' | 'webp' | 'gif' | 'tiff' | 'avif';

export interface InspectedImageHeader {
  format: SniffedImageFormat;
  /** Raw stored dimensions, or null for containers needing an engine probe (TIFF/AVIF). */
  rawWidth: number | null;
  rawHeight: number | null;
  /** Visual dimensions after applying EXIF orientation (`5..8` swap axes). */
  width: number | null;
  height: number | null;
  /** EXIF orientation (`1..8`, default `1`). */
  orientation: number;
}

const DEFAULT_JPEG_QUALITY = 85;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function validateQuality(quality: number | undefined): number {
  if (quality === undefined) return DEFAULT_JPEG_QUALITY;
  if (
    typeof quality !== 'number' ||
    !Number.isSafeInteger(quality) ||
    quality < 1 ||
    quality > 100
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `quality must be an integer in 1..100, got ${String(quality)}.`,
      { details: { quality } },
    );
  }
  return quality;
}

function validateBudgetFields(
  budget: RasterBudget,
  defaultMaxPixels: number,
): {
  width?: number;
  height?: number;
  maxPixels: number;
} {
  const width =
    budget.width !== undefined
      ? resolvePositiveSafeInt(budget.width, 1, 'budget.width')
      : undefined;
  const height =
    budget.height !== undefined
      ? resolvePositiveSafeInt(budget.height, 1, 'budget.height')
      : undefined;
  const maxPixels = resolvePositiveSafeInt(budget.maxPixels, defaultMaxPixels, 'budget.maxPixels');
  return { width, height, maxPixels };
}

/**
 * Pure geometry decision: compute output dimensions fitting `{ width, height, maxPixels }`
 * without upscaling, preserving aspect ratio and guaranteeing `out.width * out.height <= maxPixels`.
 */
export function planRasterWithinBudget(source: Size, budget: RasterBudget = {}): RasterPlan {
  assertOptionsObject(source, true, 'source must be an object with width and height.');
  assertOptionsObject(budget, false, 'budget must be an object.');
  const sw = validateDimension(source.width, 'source.width');
  const sh = validateDimension(source.height, 'source.height');
  const bw =
    budget.width !== undefined
      ? resolvePositiveSafeInt(budget.width, sw, 'budget.width')
      : undefined;
  const bh =
    budget.height !== undefined
      ? resolvePositiveSafeInt(budget.height, sh, 'budget.height')
      : undefined;
  const maxPixels =
    budget.maxPixels !== undefined
      ? resolvePositiveSafeInt(budget.maxPixels, sw * sh, 'budget.maxPixels')
      : undefined;

  const capW = bw !== undefined ? Math.min(sw, bw) : sw;
  const capH = bh !== undefined ? Math.min(sh, bh) : sh;

  let w = sw;
  let h = sh;
  if (capW < sw || capH < sh) {
    const fitted = computeResize(
      { width: sw, height: sh },
      { width: capW, height: capH, mode: 'fit' },
      { maxPixels: Number.MAX_SAFE_INTEGER },
    );
    w = Math.min(capW, fitted.width);
    h = Math.min(capH, fitted.height);
  }

  if (maxPixels !== undefined && w * h > maxPixels) {
    const scale = Math.sqrt(maxPixels / (w * h));
    w = Math.max(1, Math.min(capW, Math.floor(w * scale)));
    h = Math.max(1, Math.min(capH, Math.floor(h * scale)));
    while (w * h > maxPixels && (w > 1 || h > 1)) {
      if (w >= h && w > 1) w--;
      else if (h > 1) h--;
    }
  }

  return {
    width: w,
    height: h,
    originalWidth: sw,
    originalHeight: sh,
    resized: w !== sw || h !== sh,
  };
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  if (offset < 0 || offset + length > bytes.length) return '';
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] as number);
  return out;
}

function inspectPngHeader(bytes: Uint8Array): InspectedImageHeader {
  // 8-byte signature + 25-byte IHDR chunk + 12-byte IEND chunk minimum = 45 bytes.
  if (bytes.length < 45) {
    throw new ToolkitError('MALFORMED_INPUT', 'PNG stream is truncated.');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrLen = dv.getUint32(8, false);
  const ihdrType = asciiAt(bytes, 12, 4);
  if (ihdrLen !== 13 || ihdrType !== 'IHDR') {
    throw new ToolkitError('MALFORMED_INPUT', 'PNG stream is missing a valid IHDR chunk.');
  }
  const width = dv.getUint32(16, false);
  const height = dv.getUint32(20, false);
  const bitDepth = bytes[24] ?? 0;
  const colorType = bytes[25] ?? 255;
  if (
    width === 0 ||
    height === 0 ||
    ![1, 2, 4, 8, 16].includes(bitDepth) ||
    ![0, 2, 3, 4, 6].includes(colorType)
  ) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      'PNG IHDR declares invalid dimensions or color type.',
    );
  }

  // Walk chunk headers without decompressing IDAT so truncated/corrupt streams
  // fail deterministically before reaching pdf-lib's UPNG decoder.
  let offset = 8;
  let hasIdat = false;
  let hasIend = false;
  while (offset + 12 <= bytes.length) {
    const len = dv.getUint32(offset, false);
    const type = asciiAt(bytes, offset + 4, 4);
    const next = offset + 12 + len;
    if (next > bytes.length) {
      throw new ToolkitError('MALFORMED_INPUT', `PNG chunk "${type}" extends past end of buffer.`);
    }
    if (type === 'IDAT' && len > 0) hasIdat = true;
    if (type === 'IEND') {
      if (len !== 0) {
        throw new ToolkitError('MALFORMED_INPUT', 'PNG IEND chunk must have zero length.');
      }
      hasIend = true;
      break;
    }
    offset = next;
  }
  if (!hasIdat || !hasIend) {
    throw new ToolkitError('MALFORMED_INPUT', 'PNG stream is missing IDAT or IEND chunk.');
  }
  return {
    format: 'png',
    rawWidth: width,
    rawHeight: height,
    width,
    height,
    orientation: 1,
  };
}

async function inspectJpegHeader(bytes: Uint8Array): Promise<InspectedImageHeader> {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new ToolkitError('MALFORMED_INPUT', 'JPEG stream is missing SOI marker.');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  let rawWidth: number | null = null;
  let rawHeight: number | null = null;
  let hasSos = false;
  let scanOffset = -1;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      throw new ToolkitError('MALFORMED_INPUT', 'JPEG stream contains garbage between markers.', {
        details: { offset },
      });
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) {
      throw new ToolkitError('MALFORMED_INPUT', 'JPEG stream ended mid-marker.');
    }
    const marker = bytes[offset++] as number;
    if (marker === 0xd9) break; // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > bytes.length) {
      throw new ToolkitError('MALFORMED_INPUT', 'JPEG marker length is truncated.');
    }
    const segLen = dv.getUint16(offset, false);
    if (segLen < 2 || offset + segLen > bytes.length) {
      throw new ToolkitError('MALFORMED_INPUT', 'JPEG segment length exceeds buffer bounds.');
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (segLen < 8) {
        throw new ToolkitError('MALFORMED_INPUT', 'JPEG SOF segment is truncated.');
      }
      rawHeight = dv.getUint16(offset + 3, false);
      rawWidth = dv.getUint16(offset + 5, false);
      if (rawWidth === 0 || rawHeight === 0) {
        throw new ToolkitError('MALFORMED_INPUT', 'JPEG SOF declares zero width or height.');
      }
    }
    if (marker === 0xda) {
      if (rawWidth === null || rawHeight === null) {
        throw new ToolkitError('MALFORMED_INPUT', 'JPEG start-of-scan precedes frame header.');
      }
      hasSos = true;
      scanOffset = offset + segLen;
      break;
    }
    offset += segLen;
  }

  if (!hasSos || rawWidth === null || rawHeight === null) {
    throw new ToolkitError('MALFORMED_INPUT', 'JPEG stream is missing frame header or scan data.');
  }
  // Entropy data byte-stuffs 0xFF as 0xFF 0x00 and restart markers are
  // 0xFFD0..0xFFD7, so the first 0xFFD9 after SOS is the EOI. A stream that
  // ends before one is truncated and must never reach an engine.
  let hasEoi = false;
  for (let i = scanOffset; i + 1 < bytes.length; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) {
      hasEoi = true;
      break;
    }
  }
  if (!hasEoi) {
    throw new ToolkitError('MALFORMED_INPUT', 'JPEG stream is truncated before its EOI marker.');
  }

  const exif = await parseExif(bytes, { maxBytes: bytes.byteLength });
  const orientationTag = exif.ifd0.find((t) => t.tag === 0x0112);
  const rawOrientation =
    orientationTag && Array.isArray(orientationTag.value) ? orientationTag.value[0] : undefined;
  const orientation =
    typeof rawOrientation === 'number' &&
    Number.isInteger(rawOrientation) &&
    rawOrientation >= 1 &&
    rawOrientation <= 8
      ? rawOrientation
      : 1;
  const swapsAxes = orientation >= 5 && orientation <= 8;

  return {
    format: 'jpeg',
    rawWidth,
    rawHeight,
    width: swapsAxes ? rawHeight : rawWidth,
    height: swapsAxes ? rawWidth : rawHeight,
    orientation,
  };
}

function inspectWebpHeader(bytes: Uint8Array): InspectedImageHeader {
  if (bytes.length < 20) {
    throw new ToolkitError('MALFORMED_INPUT', 'WebP stream is truncated.');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunkType = asciiAt(bytes, 12, 4);
  const chunkLen = dv.getUint32(16, true);
  if (20 + chunkLen > bytes.length) {
    throw new ToolkitError('MALFORMED_INPUT', 'WebP chunk extends past end of buffer.');
  }
  const payload = bytes.subarray(20, 20 + chunkLen);
  let width = 0;
  let height = 0;
  if (chunkType === 'VP8 ') {
    if (
      payload.length < 10 ||
      ((payload[0] ?? 1) & 1) !== 0 ||
      payload[3] !== 0x9d ||
      payload[4] !== 0x01 ||
      payload[5] !== 0x2a
    ) {
      throw new ToolkitError('MALFORMED_INPUT', 'WebP VP8 keyframe header is malformed.');
    }
    width = ((payload[6] ?? 0) | ((payload[7] ?? 0) << 8)) & 0x3fff;
    height = ((payload[8] ?? 0) | ((payload[9] ?? 0) << 8)) & 0x3fff;
  } else if (chunkType === 'VP8L') {
    if (payload.length < 5 || payload[0] !== 0x2f) {
      throw new ToolkitError('MALFORMED_INPUT', 'WebP VP8L header is malformed.');
    }
    const b0 = payload[1] ?? 0;
    const b1 = payload[2] ?? 0;
    const b2 = payload[3] ?? 0;
    const b3 = payload[4] ?? 0;
    width = 1 + (((b1 & 0x3f) << 8) | b0);
    height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
  } else if (chunkType === 'VP8X') {
    if (payload.length < 10) {
      throw new ToolkitError('MALFORMED_INPUT', 'WebP VP8X header is truncated.');
    }
    width = 1 + ((payload[4] ?? 0) | ((payload[5] ?? 0) << 8) | ((payload[6] ?? 0) << 16));
    height = 1 + ((payload[7] ?? 0) | ((payload[8] ?? 0) << 8) | ((payload[9] ?? 0) << 16));
  } else {
    throw new ToolkitError('MALFORMED_INPUT', `Unrecognised WebP image chunk "${chunkType}".`);
  }
  if (width <= 0 || height <= 0) {
    throw new ToolkitError('MALFORMED_INPUT', 'WebP header declares zero dimensions.');
  }
  return { format: 'webp', rawWidth: width, rawHeight: height, width, height, orientation: 1 };
}

function inspectGifHeader(bytes: Uint8Array): InspectedImageHeader {
  const magic = asciiAt(bytes, 0, 6);
  if (bytes.length < 14 || (magic !== 'GIF87a' && magic !== 'GIF89a')) {
    throw new ToolkitError('MALFORMED_INPUT', 'GIF header is truncated or invalid.');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = dv.getUint16(6, true);
  const height = dv.getUint16(8, true);
  if (width === 0 || height === 0) {
    throw new ToolkitError('MALFORMED_INPUT', 'GIF header declares zero dimensions.');
  }
  return { format: 'gif', rawWidth: width, rawHeight: height, width, height, orientation: 1 };
}

function isTiff(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  return (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
  );
}

function isAvifOrHeif(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || asciiAt(bytes, 4, 4) !== 'ftyp') return false;
  const brand = asciiAt(bytes, 8, 4);
  return brand === 'avif' || brand === 'avis' || brand === 'heic' || brand === 'mif1';
}

/**
 * Inspect leading container bytes without decoding pixels.
 * Rejects non-images with `UNSUPPORTED_FORMAT` and broken headers with `MALFORMED_INPUT`.
 */
export async function inspectImageHeader(bytes: Uint8Array): Promise<InspectedImageHeader> {
  if (!(bytes instanceof Uint8Array)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `inspectImageHeader: expected a Uint8Array, got ${bytes === null ? 'null' : typeof bytes}.`,
    );
  }
  if (bytes.byteLength === 0) {
    throw new ToolkitError('MALFORMED_INPUT', 'Image input is empty.');
  }

  let isPngSig = bytes.length >= PNG_SIGNATURE.length;
  if (isPngSig) {
    for (let i = 0; i < PNG_SIGNATURE.length; i++) {
      if (bytes[i] !== PNG_SIGNATURE[i]) {
        isPngSig = false;
        break;
      }
    }
  }
  if (isPngSig) return inspectPngHeader(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return inspectJpegHeader(bytes);
  }
  if (bytes.length >= 12 && asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WEBP') {
    return inspectWebpHeader(bytes);
  }
  if (bytes.length >= 4 && asciiAt(bytes, 0, 4) === 'GIF8') {
    return inspectGifHeader(bytes);
  }

  const sniffed = sniffFormat(bytes);
  if (sniffed !== null && !sniffed.mime.startsWith('image/')) {
    throw new ToolkitError(
      'UNSUPPORTED_FORMAT',
      `Expected an image input, got ${sniffed.mime}. pdf-lib embeds JPEG and PNG only.`,
      { details: { sniffed: sniffed.mime } },
    );
  }

  if (isTiff(bytes)) {
    return {
      format: 'tiff',
      rawWidth: null,
      rawHeight: null,
      width: null,
      height: null,
      orientation: 1,
    };
  }
  if (isAvifOrHeif(bytes)) {
    return {
      format: 'avif',
      rawWidth: null,
      rawHeight: null,
      width: null,
      height: null,
      orientation: 1,
    };
  }

  throw new ToolkitError(
    'UNSUPPORTED_FORMAT',
    'Unsupported image format. pdf-lib embeds JPEG and PNG only; convert other formats with an image engine.',
  );
}

function orientationToTransform(orientation: number): {
  rotate?: number;
  flipH?: boolean;
  flipV?: boolean;
  swapsAxes: boolean;
} {
  switch (orientation) {
    case 2:
      return { flipH: true, swapsAxes: false };
    case 3:
      return { rotate: 180, swapsAxes: false };
    case 4:
      return { flipV: true, swapsAxes: false };
    case 5:
      return { rotate: 90, flipH: true, swapsAxes: true };
    case 6:
      return { rotate: 90, swapsAxes: true };
    case 7:
      return { rotate: 270, flipH: true, swapsAxes: true };
    case 8:
      return { rotate: 270, swapsAxes: true };
    default:
      return { swapsAxes: false };
  }
}

async function runDefaultSharpEngine(
  bytes: Uint8Array,
  request: RasterEncodeRequest,
  options: {
    maxBytes: number;
    timeoutMs?: number;
    loadSharpEngine?: SharpEngineLoader;
    planned: boolean;
  },
): Promise<{
  bytes: Uint8Array;
  originalWidth: number;
  originalHeight: number;
}> {
  const { openDefaultSharpImage } = await import('#sharp-engine');
  let image: Awaited<ReturnType<typeof openDefaultSharpImage>>;
  try {
    image = await openDefaultSharpImage(bytes, {
      limitInputPixels: request.limitInputPixels,
      maxBytes: options.maxBytes,
      timeoutMs: options.timeoutMs,
      loadEngine: options.loadSharpEngine,
      signal: request.signal,
    });
  } catch (error) {
    if (
      error instanceof ToolkitError &&
      error.code === 'ENGINE_MISSING' &&
      !options.loadSharpEngine
    ) {
      throw new ToolkitError(
        'ENGINE_MISSING',
        'Image resizing or format conversion requires an image engine: install the optional peer "sharp" (Node via @leviro/toolkit-image/node-sharp) or inject options.engine.',
        { cause: error },
      );
    }
    throw error;
  }

  let targetW = request.width;
  let targetH = request.height;
  let origW = request.width ?? 0;
  let origH = request.height ?? 0;
  let effectiveOrientation = request.orientation;

  if (!options.planned || targetW === undefined || targetH === undefined) {
    const meta = await image.metadata();
    if (!meta.width || !meta.height) {
      throw new ToolkitError('MALFORMED_INPUT', 'Could not read image dimensions.');
    }
    assertPixelBudget(meta.width, meta.height, request.limitInputPixels);
    effectiveOrientation = meta.orientation ?? request.orientation;
    const metaOrient = orientationToTransform(effectiveOrientation);
    origW = metaOrient.swapsAxes ? meta.height : meta.width;
    origH = metaOrient.swapsAxes ? meta.width : meta.height;
    const plan = planRasterWithinBudget(
      { width: origW, height: origH },
      { width: request.width, height: request.height, maxPixels: request.maxPixels },
    );
    targetW = plan.width;
    targetH = plan.height;
  }

  const orient = orientationToTransform(effectiveOrientation);
  // `@leviro/toolkit-image/node-sharp` runs `resize` BEFORE `rotate`, so when
  // EXIF rotation swaps axes we pass pre-rotation dimensions to `resize`.
  const preRotateW = orient.swapsAxes ? targetH : targetW;
  const preRotateH = orient.swapsAxes ? targetW : targetH;

  const encoded = await image.transform({
    width: preRotateW,
    height: preRotateH,
    rotate: orient.rotate,
    flipH: orient.flipH,
    flipV: orient.flipV,
    format: request.format,
    quality: request.format === 'jpeg' ? request.quality : undefined,
  });

  return { bytes: encoded, originalWidth: origW, originalHeight: origH };
}

/** Package-internal result carrying an unapplied EXIF orientation for PDF page drawing. */
export interface PdfPageRasterResult extends RasterBudgetResult {
  /** EXIF orientation (`1..8`) to apply when drawing onto a PDF page (`1` if already upright). */
  orientation: number;
}

async function rasterWithinBudgetInternal(
  input: BinaryInput,
  budget: RasterBudget & RasterWithinBudgetOptions,
  options: RasterWithinBudgetOptions,
  deferOrientation: boolean,
): Promise<PdfPageRasterResult> {
  assertOptionsObject(budget, false, 'budget must be an object.');
  assertOptionsObject(options);
  const mergedOptions: RasterWithinBudgetOptions = { ...budget, ...options };
  const limits = resolveLimits(mergedOptions.limits);
  const resolvedBudget = validateBudgetFields(budget, limits.maxPixels);
  const effectiveMaxPixels = Math.min(limits.maxPixels, resolvedBudget.maxPixels);
  if (
    mergedOptions.format !== undefined &&
    mergedOptions.format !== 'jpeg' &&
    mergedOptions.format !== 'png'
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `format must be 'jpeg' or 'png', got ${String(mergedOptions.format)}.`,
      { details: { format: mergedOptions.format } },
    );
  }
  const quality = validateQuality(mergedOptions.quality);
  if (mergedOptions.engine !== undefined && typeof mergedOptions.engine !== 'function') {
    throw new ToolkitError('INVALID_INPUT', 'options.engine must be a function.');
  }

  const ctx = createAbortContext({
    signal: mergedOptions.signal,
    timeoutMs: mergedOptions.timeoutMs,
  });
  try {
    throwIfAbortedWithContext(ctx.signal);
    const bytes = await toUint8Array(input, { maxBytes: limits.maxFileBytes, signal: ctx.signal });
    throwIfAbortedWithContext(ctx.signal);

    const header = await inspectImageHeader(bytes);
    if (header.width !== null && header.height !== null) {
      assertPixelBudget(header.width, header.height, limits.maxPixels);
    }

    const desiredFormat: PdfEmbeddableFormat =
      mergedOptions.format ?? (header.format === 'jpeg' ? 'jpeg' : 'png');

    let plan: RasterPlan | null = null;
    if (header.width !== null && header.height !== null) {
      plan = planRasterWithinBudget(
        { width: header.width, height: header.height },
        { ...resolvedBudget, maxPixels: effectiveMaxPixels },
      );
    }

    // Pure zero-engine fast path when dimensions already fit the budget and
    // the format is directly PDF-embeddable.
    if (plan !== null && !plan.resized) {
      if (header.format === 'png' && desiredFormat === 'png') {
        enforceBytes(bytes.byteLength, limits.maxOutputBytes, 'Rasterized PNG', 'output');
        throwIfAbortedWithContext(ctx.signal);
        return {
          bytes,
          format: 'png',
          mime: 'image/png',
          width: plan.width,
          height: plan.height,
          originalWidth: plan.originalWidth,
          originalHeight: plan.originalHeight,
          resized: false,
          orientation: 1,
        };
      }
      if (header.format === 'jpeg' && desiredFormat === 'jpeg') {
        // A rotation left for the page transform keeps the pixels untouched.
        const stripped = await stripJpegLossless(bytes, {
          maxBytes: limits.maxFileBytes,
          signal: ctx.signal,
          allowRotated: deferOrientation,
        });
        // The image helper translates any ToolkitError (including ABORTED /
        // TIMEOUT) into `null`; re-check the signal before falling through to
        // the engine so a cancelled call never starts more work.
        throwIfAbortedWithContext(ctx.signal);
        if (stripped !== null) {
          enforceBytes(stripped.byteLength, limits.maxOutputBytes, 'Rasterized JPEG', 'output');
          throwIfAbortedWithContext(ctx.signal);
          return {
            bytes: stripped,
            format: 'jpeg',
            mime: 'image/jpeg',
            width: plan.width,
            height: plan.height,
            originalWidth: plan.originalWidth,
            originalHeight: plan.originalHeight,
            resized: false,
            orientation: deferOrientation ? header.orientation : 1,
          };
        }
      }
    }

    const request: RasterEncodeRequest = {
      width: plan?.width ?? resolvedBudget.width,
      height: plan?.height ?? resolvedBudget.height,
      maxPixels: effectiveMaxPixels,
      limitInputPixels: limits.maxPixels,
      format: desiredFormat,
      quality: desiredFormat === 'jpeg' ? quality : undefined,
      orientation: header.orientation,
      signal: ctx.signal,
    };

    let outBytes: Uint8Array;
    let origW = plan?.originalWidth ?? 0;
    let origH = plan?.originalHeight ?? 0;

    if (mergedOptions.engine) {
      let rawResult: RasterEngineResult | Uint8Array;
      try {
        rawResult = await mergedOptions.engine(bytes, request);
      } catch (error) {
        throwIfAbortedWithContext(ctx.signal);
        if (error instanceof ToolkitError) throw error;
        throw new ToolkitError(
          'PROCESSING_FAILED',
          `Image engine failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      const candidate =
        rawResult instanceof Uint8Array
          ? rawResult
          : rawResult && typeof rawResult === 'object'
            ? (rawResult as { bytes?: unknown }).bytes
            : undefined;
      if (!(candidate instanceof Uint8Array)) {
        throw new ToolkitError(
          'PROCESSING_FAILED',
          'Image engine did not return Uint8Array bytes.',
        );
      }
      outBytes = candidate;
    } else {
      const sharpOut = await runDefaultSharpEngine(bytes, request, {
        maxBytes: limits.maxFileBytes,
        timeoutMs: mergedOptions.timeoutMs,
        loadSharpEngine: mergedOptions.loadSharpEngine,
        planned: plan !== null,
      });
      outBytes = sharpOut.bytes;
      if (origW === 0 || origH === 0) {
        origW = sharpOut.originalWidth;
        origH = sharpOut.originalHeight;
      }
    }

    throwIfAbortedWithContext(ctx.signal);
    enforceBytes(outBytes.byteLength, limits.maxOutputBytes, 'Rasterized image', 'output');

    // Post-encode verification: never trust an engine blindly — confirm the
    // returned stream is a valid JPEG or PNG and obeys the requested budget.
    const outHeader = await inspectImageHeader(outBytes);
    if (outHeader.format !== 'jpeg' && outHeader.format !== 'png') {
      throw new ToolkitError(
        'UNSUPPORTED_FORMAT',
        `Image engine produced "${outHeader.format}"; pdf-lib embeds JPEG and PNG only.`,
      );
    }
    if (outHeader.format !== desiredFormat) {
      throw new ToolkitError(
        'PROCESSING_FAILED',
        `Image engine produced "${outHeader.format}" when "${desiredFormat}" was requested.`,
      );
    }
    const finalW = outHeader.width ?? plan?.width ?? 0;
    const finalH = outHeader.height ?? plan?.height ?? 0;
    assertPixelBudget(finalW, finalH, effectiveMaxPixels);
    if (
      (resolvedBudget.width !== undefined && finalW > resolvedBudget.width) ||
      (resolvedBudget.height !== undefined && finalH > resolvedBudget.height)
    ) {
      throw new ToolkitError(
        'PIXEL_LIMIT_EXCEEDED',
        `Rasterized image ${finalW}×${finalH} exceeds the requested dimension budget (${String(resolvedBudget.width ?? '∞')}×${String(resolvedBudget.height ?? '∞')}).`,
        {
          details: {
            width: finalW,
            height: finalH,
            maxWidth: resolvedBudget.width,
            maxHeight: resolvedBudget.height,
          },
        },
      );
    }

    if (origW === 0 || origH === 0) {
      origW = finalW;
      origH = finalH;
    }

    return {
      bytes: outBytes,
      format: outHeader.format,
      mime: outHeader.format === 'jpeg' ? 'image/jpeg' : 'image/png',
      width: finalW,
      height: finalH,
      originalWidth: origW,
      originalHeight: origH,
      resized: finalW !== origW || finalH !== origH,
      orientation: outHeader.orientation,
    };
  } finally {
    ctx.cleanup();
  }
}

/**
 * Normalize and optionally resize an image so its pixel dimensions fit
 * `{ width, height, maxPixels }` and its format is PDF-embeddable (`jpeg` or `png`).
 */
export async function rasterWithinBudget(
  input: BinaryInput,
  budget: RasterBudget & RasterWithinBudgetOptions = {},
  options: RasterWithinBudgetOptions = {},
): Promise<RasterBudgetResult> {
  const { orientation: _orientation, ...result } = await rasterWithinBudgetInternal(
    input,
    budget,
    options,
    false,
  );
  return result;
}

/**
 * Package-internal variant for `imagesToPdf`: defers EXIF orientation `2..8`
 * on compliant, budget-fitting JPEGs to a PDF drawing transform so no raster
 * engine or re-encode is needed.
 */
export async function rasterForPdfPage(
  input: BinaryInput,
  budget: RasterBudget & RasterWithinBudgetOptions = {},
  options: RasterWithinBudgetOptions = {},
): Promise<PdfPageRasterResult> {
  return rasterWithinBudgetInternal(input, budget, options, true);
}

/**
 * Produce a metadata-stripped, budget-compliant JPEG that `pdf-lib` can embed.
 *
 * Compliant unrotated JPEGs already within the pixel/dimension budget are
 * stripped losslessly via `@leviro/toolkit-image` with zero re-encoding.
 * Rotated/ICC/CMYK JPEGs, oversized JPEGs, and other raster formats (PNG, WebP,
 * GIF, TIFF, AVIF) are converted/resized via `options.engine` or
 * `@leviro/toolkit-image/node-sharp` (throwing `ENGINE_MISSING` when absent).
 * Non-image formats are rejected with `UNSUPPORTED_FORMAT`.
 */
export async function jpegForPdf(
  input: BinaryInput,
  options: JpegForPdfOptions = {},
): Promise<Uint8Array> {
  assertOptionsObject(options);
  const result = await rasterWithinBudget(
    input,
    {
      width: options.width,
      height: options.height,
      maxPixels: options.maxPixels,
    },
    {
      format: 'jpeg',
      quality: options.quality,
      engine: options.engine,
      loadSharpEngine: options.loadSharpEngine,
      limits: options.limits,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    },
  );
  return result.bytes;
}
