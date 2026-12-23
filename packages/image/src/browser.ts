/**
 * Canvas2D image adapter (opt-in, browser/DOM).
 *
 * Resize, compress, convert, and metadata-strip by re-encoding through a
 * canvas — the engine Toolbay's ImageResizer/ImageCompressor/ImageConverter
 * use. Everything DOM-shaped is reached through an injectable factory
 * (`options.dom`) that defaults to `globalThis.document` /
 * `globalThis.createImageBitmap`, so the module typechecks and imports
 * anywhere and only fails — with a typed `RUNTIME_UNSUPPORTED` — when the
 * runtime genuinely has no Canvas.
 *
 * PIXEL BOMB GUARD (QUALITY-SECURITY): the decoded bitmap's
 * `width × height` is checked against a pixel ceiling (default 40 MP,
 * configurable lower for mobile) BEFORE any output canvas is created. The
 * ceiling also bounds every computed output size.
 *
 * HONESTY: re-encoding is lossy by construction. Compressing a PNG through
 * Canvas can INFLATE it (Canvas encodes PNG losslessly-but-generically, and
 * a JPEG at high quality is often bigger than the source). `compressImage`
 * therefore reports `{ bytes, originalBytes, ratio }` — a ratio above 1 is
 * the truth, not a bug to hide.
 */
import { type BinaryInput, sniffFormat, ToolkitError, toUint8Array } from '@leviro/toolkit-core';
import {
  computeResize,
  planTransform,
  type ResizeMode,
  type Size,
  type TransformPlan,
  validateSize,
} from './geometry.js';
import { DEFAULT_MAX_INPUT_BYTES, DEFAULT_MAX_PIXELS, resolvePositiveInt } from './limits.js';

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

/** Minimal 2D context surface the adapter uses (Toolbay's draw path). */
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
  /** Injected DOM factory (tests, exotic hosts). Missing pieces fall back to globals. */
  dom?: Partial<ImageDom>;
  signal?: AbortSignal;
}

/** Rotate/flip applied during the re-encode, in Toolbay's `applyTransform` order. */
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
    Blob?: { new (parts: unknown[]): Blob };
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
  const plan: TransformPlan = {
    rotate: options.rotate ?? 0,
    flipH: options.flipH ?? false,
    flipV: options.flipV ?? false,
  };
  if (!plan.rotate && !plan.flipH && !plan.flipV) return undefined;
  return plan;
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
 * Decode → (optional transform bake) → scale-draw → encode.
 * The single pipeline behind all four public functions.
 */
async function renderImage(
  input: BinaryInput,
  spec: RenderSpec,
  options: BrowserImageOptions = {},
): Promise<{ bytes: Uint8Array; originalBytes: number }> {
  const maxBytes = resolvePositiveInt(options.maxBytes, DEFAULT_MAX_INPUT_BYTES, 'maxBytes');
  const maxPixels = resolvePositiveInt(options.maxPixels, DEFAULT_MAX_PIXELS, 'maxPixels');
  const bytes = await toUint8Array(input, { maxBytes, signal: options.signal });

  const detection = sniffFormat(bytes);
  if (detection === null || !DECODABLE_MIMES.has(detection.mime)) {
    throw new ToolkitError(
      'UNSUPPORTED_FORMAT',
      'Unsupported image input for the Canvas adapter.',
      detection ? { details: { sniffed: detection.mime } } : undefined,
    );
  }

  const dom = resolveDom(options.dom);
  const g = globalThis as { Blob?: { new (parts: unknown[]): Blob } };
  if (!g.Blob) throw runtimeUnsupported('Blob');
  const bitmap = await dom.createImageBitmap(new g.Blob([bytes]));

  // PIXEL BOMB GUARD: dimensions are checked before ANY canvas is created.
  // (A 30,000×30,000 "photo" is ~3.6 GB of RGBA the moment a canvas exists.)
  validateSize({ width: bitmap.width, height: bitmap.height }, 'decoded image', maxPixels);

  let source: unknown = bitmap;
  let sourceSize: Size = { width: bitmap.width, height: bitmap.height };
  try {
    if (spec.transform) {
      const transformed = planTransform(sourceSize, spec.transform);
      const bake = dom.createCanvas(transformed.width, transformed.height);
      const ctx = bake.getContext('2d');
      if (!ctx) throw runtimeUnsupported('canvas.getContext("2d")');
      applyTransform(ctx, transformed, spec.transform);
      ctx.drawImage(bitmap, 0, 0);
      source = bake;
      sourceSize = transformed;
    }

    let output: Size;
    if (spec.target && (spec.target.width !== undefined || spec.target.height !== undefined)) {
      output = computeResize(sourceSize, spec.target, { maxPixels });
    } else if (spec.maxWidth !== undefined || spec.maxHeight !== undefined) {
      // Constrain into the box WITHOUT upscaling (compressor semantics).
      const box: Size = {
        width: spec.maxWidth ?? sourceSize.width,
        height: spec.maxHeight ?? sourceSize.height,
      };
      validateSize(box, 'maxWidth/maxHeight box', maxPixels);
      const fitted = computeResize(sourceSize, { ...box, mode: 'fit' }, { maxPixels });
      output = {
        width: Math.min(fitted.width, sourceSize.width),
        height: Math.min(fitted.height, sourceSize.height),
      };
    } else {
      output = validateSize(sourceSize, 'source image', maxPixels);
    }

    const format = resolveFormat(spec.format, detection.mime);
    const canvas = dom.createCanvas(output.width, output.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw runtimeUnsupported('canvas.getContext("2d")');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // JPEG has no alpha — fill a matte colour so transparency isn't black
    // (Toolbay's resizer does the same).
    if (format === 'image/jpeg') {
      ctx.fillStyle = spec.background ?? '#ffffff';
      ctx.fillRect(0, 0, output.width, output.height);
    }
    ctx.drawImage(source, 0, 0);

    const quality = format === 'image/jpeg' || format === 'image/webp' ? spec.quality : undefined;
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) =>
          result
            ? resolve(result)
            : reject(new ToolkitError('PROCESSING_FAILED', 'Canvas encoding produced no blob.')),
        format,
        quality,
      );
    });
    const out = new Uint8Array(await blob.arrayBuffer());
    return { bytes: out, originalBytes: bytes.length };
  } finally {
    bitmap.close?.();
  }
}

/**
 * Toolbay's `applyTransform` canvas maths: rotate 90° CW / 90° CCW / 180°,
 * horizontal / vertical mirror, composed in that order when combined.
 */
function applyTransform(ctx: Canvas2DLike, target: Size, plan: TransformPlan): void {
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
  if (plan.flipH) {
    ctx.translate(target.width, 0);
    ctx.scale(-1, 1);
  }
  if (plan.flipV) {
    ctx.translate(0, target.height);
    ctx.scale(1, -1);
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
