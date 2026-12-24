/**
 * Bounded sharp decoding (opt-in, Node, NATIVE).
 *
 * An image file's size on disk says nothing about what decoding it costs —
 * a 40 KB PNG can declare 30,000×30,000 pixels and ask for ~3.6 GB of RAM
 * the moment anything reads it. Every decode goes through `openImage` with
 * pre-decode header inspection for PNG/JPEG/GIF/WebP, `limitInputPixels`
 * (default 40 MP), `limitOutputPixels` (default `limitInputPixels`),
 * `maxOutputBytes` (default 25 MB), and `failOn: 'error'` — a partially
 * decoded image is a silent wrong answer.
 *
 * Toolkit design:
 * - `sharp` is an OPTIONAL peer dependency, loaded lazily. Importing this
 *   module (or installing this package) never pulls libvips in; calling a
 *   function without sharp installed is a typed `ENGINE_MISSING`, not a
 *   crash at import time. Pass `options.loadEngine` to inject the engine
 *   (tests, exotic bundlers).
 * - Typed `ToolkitError` codes (`MALFORMED_INPUT`, `PIXEL_LIMIT_EXCEEDED`,
 *   `LIMIT_EXCEEDED`, `TIMEOUT`, `ABORTED`). Sharp reports its input ceiling
 *   by message only, and that message is what the detection keys on.
 * - NO sharp class ever appears in a public type: the handle behind
 *   `BoundedImage` is `unknown` internally, and the surface is plain data.
 */
import {
  type BinaryInput,
  sniffFormat,
  ToolkitError,
  throwIfAborted,
  toUint8Array,
} from '@leviro/toolkit-core';
import { inspectImageDimensionsIfKnown, readExifOrientation } from './dimensions.js';
import {
  assertPixelBudget,
  DEFAULT_MAX_INPUT_BYTES,
  DEFAULT_MAX_OUTPUT_BYTES,
  resolvePositiveInt,
} from './limits.js';

/**
 * ~40 megapixels: comfortably above any real photograph or scanned page
 * (a 300 dpi A4 scan is about 8.7 MP), far below what exhausts memory.
 */
export const MAX_INPUT_PIXELS = 40_000_000;

/** Longest any single image operation may run before it is abandoned. */
export const IMAGE_TIMEOUT_MS = 20_000;

const SHARP_OUTPUT_FORMATS = new Set(['jpeg', 'png', 'webp', 'avif', 'tiff', 'gif']);

/** How the sharp module is obtained. Inject via `loadEngine` to override. */
export type SharpEngineFactory = (
  input: Uint8Array,
  options: { limitInputPixels: number; failOn: 'error' },
) => unknown;

export type SharpEngineLoader = () => Promise<unknown>;

export interface OpenImageOptions {
  /** Input pixel ceiling (default `MAX_INPUT_PIXELS`). Lower it for mobile. */
  limitInputPixels?: number;
  /** Output pixel ceiling (default `limitInputPixels`). */
  limitOutputPixels?: number;
  /** Per-operation deadline in ms (default `IMAGE_TIMEOUT_MS`). */
  timeoutMs?: number;
  /** Input size cap (default 25 MB). */
  maxBytes?: number;
  /** Output encoded byte cap (default 25 MB). */
  maxOutputBytes?: number;
  /**
   * Override how the sharp engine is obtained. Default: a lazy
   * `import('sharp')`; when sharp is absent the call fails with
   * `ENGINE_MISSING` instead of an unhandled module error.
   */
  loadEngine?: SharpEngineLoader;
  signal?: AbortSignal;
}

export interface ImageMetadata {
  format?: string;
  width?: number;
  height?: number;
  hasAlpha?: boolean;
  orientation?: number;
  space?: string;
  channels?: number;
}

export interface TransformSpec {
  /** Output encoder. Default: keep the source format. */
  format?: 'jpeg' | 'png' | 'webp' | 'avif' | 'tiff' | 'gif';
  /** 0..100 for lossy encoders. */
  quality?: number;
  /** Resize dimensions (sharp semantics: one axis may be omitted). */
  width?: number;
  height?: number;
  rotate?: number;
  /** Mirror horizontally (sharp `flop`). */
  flipH?: boolean;
  /** Mirror vertically (sharp `flip`). */
  flipV?: boolean;
  /** Override output encoded byte cap for this transform. */
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

/**
 * A bounded handle over one decoded image. Deliberately NOT a sharp type —
 * the native classes never leak into the public surface.
 */
export interface BoundedImage {
  metadata(): Promise<ImageMetadata>;
  /** Apply a transform and encode in one call. */
  transform(spec?: TransformSpec): Promise<Uint8Array>;
  /** Release the underlying native handle when finished. */
  close(): void;
}

function toToolkitError(err: unknown, what: string): ToolkitError {
  if (err instanceof ToolkitError) return err;
  const message = err instanceof Error ? err.message : String(err);
  // Sharp reports its input ceiling by message only.
  if (/exceeds pixel limit/i.test(message)) {
    return new ToolkitError(
      'PIXEL_LIMIT_EXCEEDED',
      `This ${what} has too many pixels to process safely.`,
      { details: { message }, cause: err },
    );
  }
  return new ToolkitError('MALFORMED_INPUT', `Could not process the ${what}.`, {
    details: { message },
    cause: err,
  });
}

function composeSignals(a?: AbortSignal, b?: AbortSignal): AbortSignal | undefined {
  if (!a) return b;
  if (!b) return a;
  return AbortSignal.any([a, b]);
}

// Non-literal specifier on purpose: sharp is an OPTIONAL peer and is absent
// from this workspace's type graph (its libvips binaries are LGPL, banned by
// the repo license gate), so tsc must not try to resolve 'sharp' at compile
// time. A runtime `import('sharp')` still resolves normally in Node.
const SHARP_SPECIFIER: string = 'sharp';

async function defaultLoadEngine(): Promise<SharpEngineFactory> {
  try {
    const mod = (await import(SHARP_SPECIFIER)) as { default?: unknown };
    const factory = mod.default ?? mod;
    if (typeof factory !== 'function') {
      throw new Error('the sharp module did not export a callable factory');
    }
    return factory as SharpEngineFactory;
  } catch (err) {
    throw new ToolkitError(
      'ENGINE_MISSING',
      "The 'sharp' package is not installed. Install it (e.g. `npm install sharp`) to use @leviro/toolkit-image/node-sharp.",
      { cause: err },
    );
  }
}

async function loadEngine(options: OpenImageOptions): Promise<SharpEngineFactory> {
  if (options.loadEngine) {
    try {
      const mod = await options.loadEngine();
      const factory = (mod as { default?: unknown })?.default ?? mod;
      if (typeof factory !== 'function') {
        throw new ToolkitError(
          'INVALID_INPUT',
          'loadEngine must resolve to a sharp-compatible factory function.',
        );
      }
      return factory as SharpEngineFactory;
    } catch (err) {
      if (err instanceof ToolkitError) throw err;
      throw new ToolkitError('ENGINE_MISSING', 'The injected image engine could not be loaded.', {
        cause: err,
      });
    }
  }
  // `import('sharp')` is module-cached by Node; a failed load is not
  // memoised, so a transient error never permanently poisons the process.
  return defaultLoadEngine();
}

/**
 * Run an image operation under a deadline (and optional AbortSignal).
 *
 * Sharp does its work on libvips threads, which cannot be cancelled from
 * here. The deadline/signal therefore frees the CALLER, not the thread: the
 * caller gets a clear `TIMEOUT` or `ABORTED` instead of waiting indefinitely.
 */
export async function withImageTimeout<T>(
  work: Promise<T>,
  what: string,
  timeoutMs: number = IMAGE_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<T> {
  const validTimeout = resolvePositiveInt(timeoutMs, IMAGE_TIMEOUT_MS, 'timeoutMs');
  throwIfAborted(signal);
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;

  const racePromises: Promise<T>[] = [
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new ToolkitError('TIMEOUT', `${what} took too long — try a smaller image.`, {
              details: { timeoutMs: validTimeout },
            }),
          ),
        validTimeout,
      );
      timer.unref?.();
    }),
  ];

  if (signal) {
    racePromises.push(
      new Promise<never>((_, reject) => {
        onAbort = () => {
          try {
            throwIfAborted(signal);
          } catch (err) {
            reject(err);
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    );
  }

  return Promise.race(racePromises).finally(() => {
    clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
  }) as Promise<T>;
}

/**
 * Open a buffer for decoding with pre-decode header inspection, the
 * input-pixel ceiling, and fail-on-error applied. Nothing downstream should
 * call `sharp()` directly.
 */
export async function openImage(
  input: BinaryInput,
  options: OpenImageOptions = {},
): Promise<BoundedImage> {
  const maxBytes = resolvePositiveInt(options.maxBytes, DEFAULT_MAX_INPUT_BYTES, 'maxBytes');
  const maxOutputBytes = resolvePositiveInt(
    options.maxOutputBytes,
    DEFAULT_MAX_OUTPUT_BYTES,
    'maxOutputBytes',
  );
  const limitInputPixels = resolvePositiveInt(
    options.limitInputPixels,
    MAX_INPUT_PIXELS,
    'limitInputPixels',
  );
  const limitOutputPixels = resolvePositiveInt(
    options.limitOutputPixels,
    limitInputPixels,
    'limitOutputPixels',
  );
  const timeoutMs = resolvePositiveInt(options.timeoutMs, IMAGE_TIMEOUT_MS, 'timeoutMs');
  const bytes = await toUint8Array(input, { maxBytes, signal: options.signal });
  throwIfAborted(options.signal);

  const detection = sniffFormat(bytes);
  // Pre-decode check for the 4 common web formats catches pixel bombs and
  // truncated headers before loading/calling sharp; other codecs still pass through.
  const headerDimensions = inspectImageDimensionsIfKnown(bytes, detection?.mime, limitInputPixels);
  const exifOrientation =
    detection?.mime === 'image/jpeg' ||
    detection?.mime === 'image/webp' ||
    detection?.mime === 'image/png'
      ? readExifOrientation(bytes, detection.mime)
      : undefined;

  throwIfAborted(options.signal);
  const engine = await loadEngine(options);
  throwIfAborted(options.signal);

  let handle: unknown;
  try {
    handle = engine(bytes, { limitInputPixels, failOn: 'error' });
  } catch (err) {
    throw toToolkitError(err, 'image');
  }

  interface RawHandle {
    metadata(): Promise<Record<string, unknown> | undefined>;
    // sharp's resize accepts (width, height?), (width), or an options object;
    // the handle is `unknown`-cast anyway, so keep the call surface loose.
    resize(...args: unknown[]): unknown;
    rotate(angle?: number): unknown;
    flop(enabled?: boolean): unknown;
    flip(enabled?: boolean): unknown;
    // sharp ≥0.32 sets encoder options via toFormat(format, opts) — its
    // toBuffer(options) only ever accepted `resolveWithObject`, and passing
    // {format, quality} there throws.
    toFormat(format: string, opts?: Record<string, unknown>): unknown;
    toBuffer(): Promise<Uint8Array>;
    destroy?(): void;
  }
  const raw = handle as RawHandle;
  let closed = false;

  const close = (): void => {
    if (closed) return;
    closed = true;
    try {
      raw.destroy?.();
    } catch {
      // Ignore cleanup errors on native handles.
    }
  };

  return {
    close,
    async metadata(): Promise<ImageMetadata> {
      try {
        throwIfAborted(options.signal);
        const meta = await withImageTimeout(
          Promise.resolve(raw.metadata()),
          'Reading the image',
          timeoutMs,
          options.signal,
        );
        throwIfAborted(options.signal);
        return (meta ?? {}) as ImageMetadata;
      } catch (err) {
        throw toToolkitError(err, 'image');
      }
    },
    async transform(spec: TransformSpec = {}): Promise<Uint8Array> {
      const effectiveSignal = composeSignals(options.signal, spec.signal);
      try {
        throwIfAborted(effectiveSignal);
        const effectiveMaxOutputBytes = resolvePositiveInt(
          spec.maxOutputBytes,
          maxOutputBytes,
          'maxOutputBytes',
        );
        if (spec.format !== undefined && !SHARP_OUTPUT_FORMATS.has(spec.format)) {
          throw new ToolkitError(
            'UNSUPPORTED_FORMAT',
            `Unsupported output format "${String(spec.format)}".`,
            { details: { format: spec.format } },
          );
        }
        if (spec.rotate !== undefined) {
          if (typeof spec.rotate !== 'number' || !Number.isFinite(spec.rotate)) {
            throw new ToolkitError(
              'INVALID_INPUT',
              `rotate must be a finite number, got ${String(spec.rotate)}.`,
              { details: { rotate: spec.rotate } },
            );
          }
        }
        if (spec.width !== undefined) resolvePositiveInt(spec.width, 1, 'width');
        if (spec.height !== undefined) resolvePositiveInt(spec.height, 1, 'height');
        if (spec.width !== undefined && spec.height !== undefined) {
          assertPixelBudget(spec.width, spec.height, limitOutputPixels);
        } else if (spec.width !== undefined && spec.width > limitOutputPixels) {
          assertPixelBudget(spec.width, 1, limitOutputPixels);
        } else if (spec.height !== undefined && spec.height > limitOutputPixels) {
          assertPixelBudget(1, spec.height, limitOutputPixels);
        }

        const autoOrient =
          spec.rotate === undefined &&
          exifOrientation !== undefined &&
          exifOrientation >= 2 &&
          exifOrientation <= 8;

        let cachedMeta: Record<string, unknown> | undefined;
        let outWidth: number;
        let outHeight: number;
        if (spec.width !== undefined && spec.height !== undefined) {
          outWidth = spec.width;
          outHeight = spec.height;
        } else {
          let srcWidth: number;
          let srcHeight: number;
          if (headerDimensions !== null) {
            srcWidth = headerDimensions.width;
            srcHeight = headerDimensions.height;
          } else {
            cachedMeta = await withImageTimeout(
              Promise.resolve(raw.metadata()),
              'Reading the image',
              timeoutMs,
              effectiveSignal,
            );
            throwIfAborted(effectiveSignal);
            const mw = cachedMeta?.width;
            const mh = cachedMeta?.height;
            if (
              typeof mw !== 'number' ||
              typeof mh !== 'number' ||
              !Number.isSafeInteger(mw) ||
              !Number.isSafeInteger(mh) ||
              mw <= 0 ||
              mh <= 0
            ) {
              throw new ToolkitError('MALFORMED_INPUT', 'Could not read the image dimensions.');
            }
            srcWidth = mw;
            srcHeight = mh;
          }
          if (autoOrient && exifOrientation >= 5 && exifOrientation <= 8) {
            [srcWidth, srcHeight] = [srcHeight, srcWidth];
          }
          if (spec.width !== undefined) {
            outWidth = spec.width;
            outHeight = Math.max(1, Math.round(srcHeight * (spec.width / srcWidth)));
          } else if (spec.height !== undefined) {
            outWidth = Math.max(1, Math.round(srcWidth * (spec.height / srcHeight)));
            outHeight = spec.height;
          } else {
            outWidth = srcWidth;
            outHeight = srcHeight;
          }
        }

        if (spec.rotate !== undefined) {
          const angle = ((spec.rotate % 360) + 360) % 360;
          if (angle === 90 || angle === 270) {
            [outWidth, outHeight] = [outHeight, outWidth];
          } else if (angle !== 0 && angle !== 180) {
            const rad = (angle * Math.PI) / 180;
            const cos = Math.abs(Math.cos(rad));
            const sin = Math.abs(Math.sin(rad));
            const rotWidth = Math.max(1, Math.ceil(outWidth * cos + outHeight * sin));
            const rotHeight = Math.max(1, Math.ceil(outWidth * sin + outHeight * cos));
            outWidth = rotWidth;
            outHeight = rotHeight;
          }
        }

        if (!Number.isSafeInteger(outWidth) || !Number.isSafeInteger(outHeight)) {
          throw new ToolkitError(
            'PIXEL_LIMIT_EXCEEDED',
            `Projected output dimensions exceed safe pixel bounds (limit ${String(limitOutputPixels)}).`,
            { details: { width: outWidth, height: outHeight, maxPixels: limitOutputPixels } },
          );
        }
        assertPixelBudget(outWidth, outHeight, limitOutputPixels);

        let current: unknown = raw;
        const step = (next: unknown): void => {
          current = next;
        };

        // When no explicit rotation is requested on an EXIF-rotated image,
        // apply sharp's auto-orient (.rotate() with no args) before resize so
        // EXIF stripping does not leave pixels sideways.
        if (autoOrient) {
          step((current as RawHandle).rotate());
        }

        if (spec.width !== undefined || spec.height !== undefined) {
          const h = current as RawHandle;
          if (spec.width !== undefined && spec.height !== undefined) {
            step(h.resize(spec.width, spec.height));
          } else if (spec.width !== undefined) {
            step(h.resize(spec.width));
          } else {
            step(h.resize({ height: spec.height }));
          }
        }
        if (spec.rotate !== undefined) step((current as RawHandle).rotate(spec.rotate));
        if (spec.flipH) step((current as RawHandle).flop(true));
        if (spec.flipV) step((current as RawHandle).flip(true));
        let encoderOpts: Record<string, unknown> | undefined;
        if (spec.quality !== undefined) {
          // 0 is a VALID sharp quality (worst); the positive-integer helper
          // would reject it, so the range is checked explicitly.
          if (
            typeof spec.quality !== 'number' ||
            !Number.isInteger(spec.quality) ||
            spec.quality < 0 ||
            spec.quality > 100
          ) {
            throw new ToolkitError(
              'INVALID_INPUT',
              `quality must be an integer between 0 and 100, got ${String(spec.quality)}.`,
              { details: { quality: spec.quality } },
            );
          }
          encoderOpts = { quality: spec.quality };
        }
        if (spec.format !== undefined || encoderOpts !== undefined) {
          if (spec.format !== undefined) {
            step((current as RawHandle).toFormat(spec.format, encoderOpts));
          } else {
            // Quality without an explicit output format: sharp's toFormat
            // needs a format name, so infer the source's. An unknown format
            // encodes as-is rather than failing a quality tweak.
            const meta =
              cachedMeta ??
              (await withImageTimeout(
                Promise.resolve(raw.metadata()),
                'Reading the image',
                timeoutMs,
                effectiveSignal,
              ));
            throwIfAborted(effectiveSignal);
            const fmt = (meta as { format?: unknown } | undefined)?.format;
            if (typeof fmt === 'string' && fmt.length > 0) {
              step((current as RawHandle).toFormat(fmt, encoderOpts));
            }
          }
        }
        throwIfAborted(effectiveSignal);
        const buffer = await withImageTimeout(
          Promise.resolve((current as RawHandle).toBuffer()),
          'Encoding the image',
          timeoutMs,
          effectiveSignal,
        );
        throwIfAborted(effectiveSignal);
        if (buffer.byteLength > effectiveMaxOutputBytes) {
          throw new ToolkitError(
            'LIMIT_EXCEEDED',
            `Encoded image of ${String(buffer.byteLength)} bytes exceeds the output limit of ${String(effectiveMaxOutputBytes)} bytes.`,
            { details: { size: buffer.byteLength, maxOutputBytes: effectiveMaxOutputBytes } },
          );
        }
        return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      } catch (err) {
        throw toToolkitError(err, 'image');
      }
    },
  };
}

/**
 * Decode metadata under the same protections.
 *
 * `limitInputPixels` is enforced when pixels are read, so a hostile header is
 * caught here — before a resize allocates anything. Width/height are
 * guaranteed present on success.
 */
export async function readImageMetadata(
  input: BinaryInput,
  options: OpenImageOptions = {},
): Promise<ImageMetadata & { width: number; height: number }> {
  const limitInputPixels = resolvePositiveInt(
    options.limitInputPixels,
    MAX_INPUT_PIXELS,
    'limitInputPixels',
  );
  const image = await openImage(input, options);
  try {
    const meta = await image.metadata();
    if (
      typeof meta.width !== 'number' ||
      typeof meta.height !== 'number' ||
      !Number.isSafeInteger(meta.width) ||
      !Number.isSafeInteger(meta.height) ||
      meta.width <= 0 ||
      meta.height <= 0
    ) {
      throw new ToolkitError('MALFORMED_INPUT', 'Could not read the image dimensions.');
    }
    assertPixelBudget(meta.width, meta.height, limitInputPixels);
    return meta as ImageMetadata & { width: number; height: number };
  } finally {
    image.close();
  }
}

/** True when the image carries a real alpha channel. */
export async function hasTransparency(
  input: BinaryInput,
  options: OpenImageOptions = {},
): Promise<boolean> {
  const image = await openImage(input, options);
  try {
    const meta = await image.metadata();
    return Boolean(meta.hasAlpha);
  } finally {
    image.close();
  }
}

/** Open + transform in one call (the common server path). */
export async function transformImage(
  input: BinaryInput,
  spec: TransformSpec,
  options: OpenImageOptions = {},
): Promise<Uint8Array> {
  const image = await openImage(input, options);
  try {
    return await image.transform(spec);
  } finally {
    image.close();
  }
}
