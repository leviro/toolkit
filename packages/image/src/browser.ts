/**
 * Canvas2D image adapter (opt-in, browser/DOM).
 *
 * Resize, compress, convert, and metadata-strip by re-encoding through a
 * canvas. Everything DOM-shaped is reached through an injectable factory
 * (`options.dom`) that defaults to `globalThis.document` /
 * `globalThis.createImageBitmap`, so the module typechecks and imports
 * anywhere and only fails — with a typed `RUNTIME_UNSUPPORTED` — when the
 * runtime genuinely has no Canvas.
 *
 * RESOURCE PROTECTION:
 * - Pre-decode header inspection (PNG IHDR, JPEG SOF, GIF header, WebP
 *   VP8/VP8L/VP8X) rejects malformed headers and pixel bombs BEFORE calling
 *   `createImageBitmap`.
 * - Post-decode validation checks decoded bitmap dimensions against both the
 *   pixel ceiling (default 40 MP) and the header dimensions before creating any
 *   canvas. (Browser decoders manage their own internal memory, so this bounds
 *   validated pixel counts rather than guaranteeing browser allocator limits.)
 * - `bitmap.close()` and adapter-created canvases/listeners are always cleaned
 *   up in `try/finally` across success, error, and cancellation paths.
 * - `maxOutputBytes` (default 25 MB) is enforced against `blob.size` before
 *   allocating the output `ArrayBuffer`, and re-checked after reading.
 * - `blob.type` (and output magic bytes) are verified so a browser fallback to
 *   PNG never returns mislabeled bytes (`UNSUPPORTED_FORMAT` / `PROCESSING_FAILED`).
 *
 * HONESTY: re-encoding is lossy by construction. Compressing a PNG through
 * Canvas can INFLATE it (Canvas encodes PNG losslessly-but-generically, and
 * a JPEG at high quality is often bigger than the source). `compressImage`
 * therefore reports `{ bytes, originalBytes, ratio }` — a ratio above 1 is
 * the truth, not a bug to hide.
 */
import {
  type BinaryInput,
  sniffFormat,
  ToolkitError,
  throwIfAborted,
  toUint8Array,
} from '@leviro/toolkit-core';
import { allowsSwappedDimensions, inspectImageDimensions } from './dimensions.js';
import {
  computeResize,
  fitCropToRatio,
  planTransform,
  type Rect,
  type ResizeMode,
  type Size,
  type TransformPlan,
  validateDimension,
  validateSize,
} from './geometry.js';
import {
  assertPixelBudget,
  DEFAULT_MAX_INPUT_BYTES,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_MAX_PIXELS,
  resolvePositiveInt,
} from './limits.js';

/** Formats a browser canvas can encode. GIF cannot be encoded — decode-only. */
export const ENCODABLE_FORMATS = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type ImageFormat = (typeof ENCODABLE_FORMATS)[number];

/** Formats the default decode path understands (core's sniff categories). */
const DECODABLE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export interface CompressionResult {
  bytes: Uint8Array;
  /** Size of the input image bytes. */
  originalBytes: number;
  /** `bytes / originalBytes`. Above 1 means the re-encode grew the file. */
  ratio: number;
}

export interface DecodedBitmap {
  width: number;
  height: number;
  close(): void;
}

/** Minimal 2D context surface the adapter uses. */
export interface Canvas2DLike {
  imageSmoothingEnabled?: boolean;
  imageSmoothingQuality?: 'low' | 'medium' | 'high';
  fillStyle?: string;
  fillRect(x: number, y: number, width: number, height: number): void;
  translate(x: number, y: number): void;
  rotate(radians: number): void;
  scale(x: number, y: number): void;
  drawImage(image: unknown, ...rest: number[]): void;
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d'): Canvas2DLike | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string, quality?: number): void;
}

/** The DOM surface the adapter needs; inject a partial to override pieces. */
export interface ImageDom {
  createImageBitmap(input: Blob): Promise<DecodedBitmap>;
  createCanvas(width: number, height: number): CanvasLike;
}

export interface BrowserImageOptions {
  /** Pixel-bomb ceiling for decoded and output sizes (default 40 MP). */
  maxPixels?: number;
  /** Input size cap (default 25 MB). */
  maxBytes?: number;
  /** Output encoded byte cap (default 25 MB). */
  maxOutputBytes?: number;
  /** Injected DOM factory (tests, exotic hosts). Missing pieces fall back to globals. */
  dom?: Partial<ImageDom>;
  signal?: AbortSignal;
}

/** Rotate/flip applied during the re-encode, in `rotate -> flipH -> flipV` order. */
export interface TransformOptions {
  rotate?: 0 | 90 | 180 | 270;
  flipH?: boolean;
  flipV?: boolean;
}

export interface ReEncodeOptions extends BrowserImageOptions, TransformOptions {
  /** Output format. Default: the source format when encodable, else PNG. */
  format?: ImageFormat;
  /** 0..1 for JPEG/WebP; ignored for PNG. */
  quality?: number;
  /** Matte colour filled under transparent pixels when encoding JPEG. */
  background?: string;
}

function runtimeUnsupported(detail: string): ToolkitError {
  return new ToolkitError(
    'RUNTIME_UNSUPPORTED',
    `No Canvas image runtime available (${detail}). Run in a browser/worker with createImageBitmap, or inject options.dom.`,
    { details: { detail } },
  );
}

function resolveDom(injected?: Partial<ImageDom>): ImageDom {
  const g = globalThis as {
    Blob?: { new (parts: unknown[], options?: { type?: string }): Blob };
    createImageBitmap?: (input: Blob) => Promise<DecodedBitmap>;
    document?: { createElement(tag: 'canvas'): HTMLCanvasElement };
  };
  const defaults: ImageDom = {
    createImageBitmap(blob) {
      if (typeof g.createImageBitmap !== 'function') {
        throw runtimeUnsupported('globalThis.createImageBitmap');
      }
      return g.createImageBitmap(blob);
    },
    createCanvas(width, height) {
      if (!g.document) throw runtimeUnsupported('document.createElement("canvas")');
      const canvas = g.document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      // CanvasRenderingContext2D.drawImage is typed with CanvasImageSource
      // overloads, which cannot satisfy the `unknown`-image structural
      // surface Canvas2DLike declares; the real canvas fulfils it at runtime.
      return canvas as unknown as CanvasLike;
    },
  };
  return { ...defaults, ...injected };
}

function resolveFormat(requested: ImageFormat | undefined, sourceMime: string): ImageFormat {
  if (requested !== undefined) {
    if (!(ENCODABLE_FORMATS as readonly string[]).includes(requested)) {
      throw new ToolkitError(
        'UNSUPPORTED_FORMAT',
        `Canvas cannot encode "${requested}"; supported: ${ENCODABLE_FORMATS.join(', ')}.`,
        { details: { requested } },
      );
    }
    return requested;
  }
  return (
    DECODABLE_MIMES.has(sourceMime) && (ENCODABLE_FORMATS as readonly string[]).includes(sourceMime)
      ? sourceMime
      : 'image/png'
  ) as ImageFormat;
}

function toTransformPlan(options: TransformOptions): TransformPlan | undefined {
  const rotate = options.rotate ?? 0;
  if (![0, 90, 180, 270].includes(rotate)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `rotate must be 0, 90, 180 or 270, got ${String(rotate)}.`,
      { details: { rotate } },
    );
  }
  const plan: TransformPlan = {
    rotate,
    flipH: Boolean(options.flipH),
    flipV: Boolean(options.flipV),
  };
  if (!plan.rotate && !plan.flipH && !plan.flipV) return undefined;
  return plan;
}

function releaseHtmlCanvas(canvas: CanvasLike | undefined): void {
  if (!canvas) return;
  if (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function encodeCanvasToBlob(
  canvas: CanvasLike,
  format: ImageFormat,
  quality: number | undefined,
  signal?: AbortSignal,
): Promise<Blob> {
  throwIfAborted(signal);
  return new Promise<Blob>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        throwIfAborted(signal);
      } catch (err) {
        reject(err);
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      canvas.toBlob(
        (result) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (signal?.aborted) {
            try {
              throwIfAborted(signal);
            } catch (err) {
              reject(err);
            }
            return;
          }
          if (result) {
            resolve(result);
          } else {
            reject(new ToolkitError('PROCESSING_FAILED', 'Canvas encoding produced no blob.'));
          }
        },
        format,
        quality,
      );
    } catch (err) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        err instanceof ToolkitError
          ? err
          : new ToolkitError('PROCESSING_FAILED', 'Canvas encoding failed.', { cause: err }),
      );
    }
  });
}

interface RenderSpec {
  /** Explicit output size, or undefined to derive from maxWidth/maxHeight/none. */
  target?: { width?: number; height?: number; mode?: ResizeMode };
  maxWidth?: number;
  maxHeight?: number;
  format?: ImageFormat;
  quality?: number;
  background?: string;
  transform?: TransformPlan;
}

/**
 * Decode → (optional transform bake) → crop/scale-draw → encode.
 * The single pipeline behind all four public functions.
 */
async function renderImage(
  input: BinaryInput,
  spec: RenderSpec,
  options: BrowserImageOptions = {},
): Promise<{ bytes: Uint8Array; originalBytes: number }> {
  const maxBytes = resolvePositiveInt(options.maxBytes, DEFAULT_MAX_INPUT_BYTES, 'maxBytes');
  const maxOutputBytes = resolvePositiveInt(
    options.maxOutputBytes,
    DEFAULT_MAX_OUTPUT_BYTES,
    'maxOutputBytes',
  );
  const maxPixels = resolvePositiveInt(options.maxPixels, DEFAULT_MAX_PIXELS, 'maxPixels');
  if (
    spec.background !== undefined &&
    (typeof spec.background !== 'string' || spec.background.trim().length === 0)
  ) {
    throw new ToolkitError('INVALID_INPUT', 'background must be a non-empty colour string.');
  }
  if (spec.target?.mode !== undefined && !['fit', 'cover', 'exact'].includes(spec.target.mode)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `mode must be 'fit', 'cover' or 'exact', got ${String(spec.target.mode)}.`,
      { details: { mode: spec.target.mode } },
    );
  }
  if (
    spec.target?.mode === 'exact' &&
    (spec.target.width === undefined || spec.target.height === undefined)
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      "mode 'exact' requires both target.width and target.height.",
    );
  }

  const bytes = await toUint8Array(input, { maxBytes, signal: options.signal });
  throwIfAborted(options.signal);

  const detection = sniffFormat(bytes);
  if (detection === null || !DECODABLE_MIMES.has(detection.mime)) {
    throw new ToolkitError(
      'UNSUPPORTED_FORMAT',
      'Unsupported image input for the Canvas adapter.',
      detection ? { details: { sniffed: detection.mime } } : undefined,
    );
  }

  const format = resolveFormat(spec.format, detection.mime);

  // Pre-decode header inspection: catches malformed headers and pixel bombs
  // before `createImageBitmap` allocates anything.
  const headerSize = inspectImageDimensions(bytes, detection.mime, maxPixels);

  const dom = resolveDom(options.dom);
  const g = globalThis as { Blob?: { new (parts: unknown[], options?: { type?: string }): Blob } };
  if (!g.Blob) throw runtimeUnsupported('Blob');

  throwIfAborted(options.signal);

  let bitmap: DecodedBitmap | undefined;
  let bakeCanvas: CanvasLike | undefined;
  let outputCanvas: CanvasLike | undefined;

  try {
    try {
      bitmap = await dom.createImageBitmap(new g.Blob([bytes], { type: detection.mime }));
    } catch (err) {
      throwIfAborted(options.signal);
      if (err instanceof ToolkitError) throw err;
      throw new ToolkitError('MALFORMED_INPUT', 'Could not decode the image.', { cause: err });
    }
    throwIfAborted(options.signal);

    // Post-decode validation: verify valid dimensions, pixel ceiling, and
    // consistency with the pre-decode header (allowing EXIF 5..8 axis swaps).
    if (
      !bitmap ||
      typeof bitmap.width !== 'number' ||
      typeof bitmap.height !== 'number' ||
      !Number.isSafeInteger(bitmap.width) ||
      !Number.isSafeInteger(bitmap.height) ||
      bitmap.width <= 0 ||
      bitmap.height <= 0
    ) {
      throw new ToolkitError('MALFORMED_INPUT', 'Decoded bitmap reported invalid dimensions.', {
        details: { width: bitmap?.width, height: bitmap?.height },
      });
    }
    assertPixelBudget(bitmap.width, bitmap.height, maxPixels);

    const exactMatch = bitmap.width === headerSize.width && bitmap.height === headerSize.height;
    const rotatedMatch =
      bitmap.width === headerSize.height &&
      bitmap.height === headerSize.width &&
      allowsSwappedDimensions(bytes, detection.mime);
    if (!exactMatch && !rotatedMatch) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `Decoded bitmap dimensions (${String(bitmap.width)}×${String(bitmap.height)}) do not match header dimensions (${String(headerSize.width)}×${String(headerSize.height)}).`,
        {
          details: {
            decoded: { width: bitmap.width, height: bitmap.height },
            header: headerSize,
          },
        },
      );
    }

    let source: unknown = bitmap;
    let sourceSize: Size = { width: bitmap.width, height: bitmap.height };

    if (spec.transform) {
      const transformed = planTransform(sourceSize, spec.transform, { maxPixels });
      assertPixelBudget(transformed.width, transformed.height, maxPixels);
      throwIfAborted(options.signal);

      bakeCanvas = dom.createCanvas(transformed.width, transformed.height);
      const ctx = bakeCanvas.getContext('2d');
      if (!ctx) throw runtimeUnsupported('canvas.getContext("2d")');
      applyTransform(ctx, transformed, spec.transform);
      ctx.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height);
      source = bakeCanvas;
      sourceSize = transformed;
    }

    let crop: Rect = { x: 0, y: 0, width: sourceSize.width, height: sourceSize.height };
    let output: Size;

    if (spec.target && (spec.target.width !== undefined || spec.target.height !== undefined)) {
      const mode = spec.target.mode ?? 'fit';
      if (mode === 'cover' && spec.target.width !== undefined && spec.target.height !== undefined) {
        output = validateSize(
          { width: spec.target.width, height: spec.target.height },
          'resize target',
          maxPixels,
        );
        crop = fitCropToRatio(sourceSize, output.width / output.height, { maxPixels });
      } else {
        output = computeResize(sourceSize, spec.target, { maxPixels });
      }
    } else if (spec.maxWidth !== undefined || spec.maxHeight !== undefined) {
      // Constrain into the box WITHOUT upscaling (compressor semantics).
      const mw =
        spec.maxWidth !== undefined ? validateDimension(spec.maxWidth, 'maxWidth') : undefined;
      const mh =
        spec.maxHeight !== undefined ? validateDimension(spec.maxHeight, 'maxHeight') : undefined;
      const scale = Math.min(
        1,
        mw !== undefined ? mw / sourceSize.width : 1,
        mh !== undefined ? mh / sourceSize.height : 1,
      );
      output = validateSize(
        {
          width: Math.max(1, Math.round(sourceSize.width * scale)),
          height: Math.max(1, Math.round(sourceSize.height * scale)),
        },
        'output image',
        maxPixels,
      );
    } else {
      output = validateSize(sourceSize, 'source image', maxPixels);
    }

    throwIfAborted(options.signal);

    outputCanvas = dom.createCanvas(output.width, output.height);
    const ctx = outputCanvas.getContext('2d');
    if (!ctx) throw runtimeUnsupported('canvas.getContext("2d")');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // JPEG has no alpha — fill a matte colour so transparency isn't black.
    if (format === 'image/jpeg') {
      ctx.fillStyle = spec.background ?? '#ffffff';
      ctx.fillRect(0, 0, output.width, output.height);
    }
    ctx.drawImage(
      source,
      crop.x,
      crop.y,
      crop.width,
      crop.height,
      0,
      0,
      output.width,
      output.height,
    );

    // Drop intermediate references before async encoding.
    source = undefined;
    releaseHtmlCanvas(bakeCanvas);

    const quality = format === 'image/jpeg' || format === 'image/webp' ? spec.quality : undefined;
    const blob = await encodeCanvasToBlob(outputCanvas, format, quality, options.signal);
    throwIfAborted(options.signal);

    const actualMime = (blob.type ?? '').split(';', 1)[0]!.trim().toLowerCase();
    if (actualMime.length === 0) {
      throw new ToolkitError(
        'PROCESSING_FAILED',
        `Canvas encoding did not report a MIME type (expected "${format}").`,
        { details: { expectedMime: format, actualMime: blob.type } },
      );
    }
    if (actualMime !== format) {
      throw new ToolkitError(
        'UNSUPPORTED_FORMAT',
        `Canvas encoded "${actualMime}" instead of requested "${format}".`,
        { details: { expectedMime: format, actualMime } },
      );
    }

    if (typeof blob.size !== 'number' || !Number.isFinite(blob.size) || blob.size < 0) {
      throw new ToolkitError('PROCESSING_FAILED', 'Canvas encoding returned an invalid blob size.');
    }
    if (blob.size === 0) {
      throw new ToolkitError('PROCESSING_FAILED', 'Canvas encoding produced an empty image blob.');
    }
    if (blob.size > maxOutputBytes) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Encoded image of ${String(blob.size)} bytes exceeds the output limit of ${String(maxOutputBytes)} bytes.`,
        { details: { size: blob.size, maxOutputBytes } },
      );
    }

    throwIfAborted(options.signal);
    let buffer: ArrayBuffer;
    try {
      buffer = await blob.arrayBuffer();
    } catch (err) {
      throwIfAborted(options.signal);
      throw new ToolkitError('PROCESSING_FAILED', 'Failed to read encoded image blob.', {
        cause: err,
      });
    }
    throwIfAborted(options.signal);

    const out = new Uint8Array(buffer);
    if (out.byteLength === 0) {
      throw new ToolkitError('PROCESSING_FAILED', 'Canvas encoding produced an empty image.');
    }
    if (out.byteLength > maxOutputBytes) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Encoded image of ${String(out.byteLength)} bytes exceeds the output limit of ${String(maxOutputBytes)} bytes.`,
        { details: { size: out.byteLength, maxOutputBytes } },
      );
    }
    const outSniff = sniffFormat(out);
    if (outSniff === null || outSniff.mime !== format) {
      throw new ToolkitError(
        'PROCESSING_FAILED',
        outSniff === null
          ? `Encoded bytes could not be identified as "${format}".`
          : `Encoded bytes sniff as "${outSniff.mime}" instead of "${format}".`,
        { details: { expectedMime: format, sniffedMime: outSniff?.mime ?? null } },
      );
    }

    return { bytes: out, originalBytes: bytes.length };
  } finally {
    try {
      bitmap?.close?.();
    } catch {
      // Ignore secondary errors during bitmap disposal.
    }
    releaseHtmlCanvas(bakeCanvas);
    releaseHtmlCanvas(outputCanvas);
  }
}

/**
 * `applyTransform` canvas maths: rotate 90° CW / 90° CCW / 180°, then
 * horizontal / vertical mirror in the rotated output frame.
 *
 * Canvas2D post-multiplies the CTM, so output-space flips (`flipH`/`flipV`)
 * are applied before rotation in context call order (`M = Fv * Fh * R`).
 */
function applyTransform(ctx: Canvas2DLike, target: Size, plan: TransformPlan): void {
  if (plan.flipH) {
    ctx.translate(target.width, 0);
    ctx.scale(-1, 1);
  }
  if (plan.flipV) {
    ctx.translate(0, target.height);
    ctx.scale(1, -1);
  }
  if (plan.rotate === 90) {
    ctx.translate(target.width, 0);
    ctx.rotate(Math.PI / 2);
  } else if (plan.rotate === 270) {
    ctx.translate(0, target.height);
    ctx.rotate(-Math.PI / 2);
  } else if (plan.rotate === 180) {
    ctx.translate(target.width, target.height);
    ctx.rotate(Math.PI);
  }
}

export interface ResizeImageOptions extends ReEncodeOptions {
  mode?: ResizeMode;
}

/**
 * Resize to a target size (fit/cover/exact via `target.mode`).
 * Output format defaults to the source's when the canvas can encode it.
 */
export async function resizeImage(
  input: BinaryInput,
  target: { width?: number; height?: number; mode?: ResizeMode },
  options?: ResizeImageOptions,
): Promise<Uint8Array> {
  if (!target || typeof target !== 'object') {
    throw new ToolkitError('INVALID_INPUT', 'target must be an object.');
  }
  const { bytes } = await renderImage(
    input,
    {
      target: { ...target, mode: options?.mode ?? target.mode ?? 'fit' },
      format: options?.format,
      quality: options?.quality,
      background: options?.background,
      transform: toTransformPlan(options ?? {}),
    },
    options ?? {},
  );
  return bytes;
}

export interface CompressImageOptions extends ReEncodeOptions {
  /** Constrain into this box without upscaling. */
  maxWidth?: number;
  maxHeight?: number;
}

/**
 * Compress: optional box constraint + quality + format.
 *
 * Reports the honest size delta — `{ bytes, originalBytes, ratio }` — because
 * a re-encode can grow the file (PNG→PNG, high-quality JPEG). Callers that
 * must not grow the image compare `ratio` against 1 and keep the original.
 */
export async function compressImage(
  input: BinaryInput,
  options: CompressImageOptions = {},
): Promise<CompressionResult> {
  const { bytes, originalBytes } = await renderImage(
    input,
    {
      maxWidth: options.maxWidth,
      maxHeight: options.maxHeight,
      format: options.format,
      quality: options.quality,
      background: options.background,
      transform: toTransformPlan(options),
    },
    options,
  );
  return { bytes, originalBytes, ratio: originalBytes > 0 ? bytes.length / originalBytes : 1 };
}

export type ConvertImageOptions = ReEncodeOptions;

/**
 * Convert between PNG / JPEG / WebP (decode-only formats like GIF convert
 * out, never in). Transparency is matted for JPEG output.
 */
export async function convertImage(
  input: BinaryInput,
  options: ConvertImageOptions & { format: ImageFormat },
): Promise<Uint8Array> {
  const { bytes } = await renderImage(
    input,
    {
      format: options.format,
      quality: options.quality,
      background: options.background,
      transform: toTransformPlan(options),
    },
    options,
  );
  return bytes;
}

export type StripImageMetadataOptions = ReEncodeOptions;

/**
 * Remove ALL metadata (Exif/GPS/ICC/thumbnail) by re-encoding: the pixels
 * are redrawn, so nothing beside them survives. Unlike the root
 * `stripJpegMetadata` (lossless, JPEG-only, fails closed on rotated Exif /
 * ICC), this works for every decodable format and always succeeds — at the
 * cost of one lossy re-encode. For JPEGs where losslessness matters, prefer
 * the root `stripJpegMetadata`.
 */
export async function stripImageMetadata(
  input: BinaryInput,
  options: StripImageMetadataOptions = {},
): Promise<Uint8Array> {
  const { bytes } = await renderImage(
    input,
    {
      format: options.format,
      quality: options.quality,
      background: options.background,
    },
    options,
  );
  return bytes;
}
