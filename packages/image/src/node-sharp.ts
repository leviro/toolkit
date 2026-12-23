/**
 * Bounded sharp decoding (opt-in, Node, NATIVE).
 *
 * Ported from Toolbay's `apps/api/src/common/image/safe-image.ts`. The
 * rationale is unchanged and load-bearing: an image file's size on disk says
 * nothing about what decoding it costs — a 40 KB PNG can declare 30,000×30,000
 * pixels and ask for ~3.6 GB of RAM the moment anything reads it. Every decode
 * goes through `openImage` with `limitInputPixels` (default 40 MP, the plan's
 * ceiling; Toolbay's own comment: sharp's default is generous enough to still
 * hurt a small server) and `failOn: 'error'` — a partially decoded image is a
 * silent wrong answer, and for a paid conversion that is worse than an error.
 *
 * Toolkit changes over the Toolbay original:
 *
 * - `sharp` is an OPTIONAL peer dependency, loaded lazily. Importing this
 *   module (or installing this package) never pulls libvips in; calling a
 *   function without sharp installed is a typed `ENGINE_MISSING`, not a
 *   crash at import time. Pass `options.loadEngine` to inject the engine
 *   (tests, exotic bundlers).
 * - NestJS `BadRequestException`/`RequestTimeoutException` → typed
 *   `ToolkitError` codes (`MALFORMED_INPUT`, `PIXEL_LIMIT_EXCEEDED`,
 *   `TIMEOUT`). Sharp's own pixel-limit message keeps Toolbay's detection
 *   verbatim — it reports its input ceiling by message only.
 * - NO sharp class ever appears in a public type: the handle behind
 *   `BoundedImage` is `unknown` internally, and the surface is plain data.
 */
import { type BinaryInput, ToolkitError, toUint8Array } from '@leviro/toolkit-core';
import { DEFAULT_MAX_INPUT_BYTES, resolvePositiveInt } from './limits.js';

/**
 * ~40 megapixels: comfortably above any real photograph or scanned page
 * (a 300 dpi A4 scan is about 8.7 MP), far below what exhausts memory.
 */
export const MAX_INPUT_PIXELS = 40_000_000;

/** Longest any single image operation may run before it is abandoned. */
export const IMAGE_TIMEOUT_MS = 20_000;

/** How the sharp module is obtained. Inject via `loadEngine` to override. */
export type SharpEngineFactory = (
  input: Uint8Array,
  options: { limitInputPixels: number; failOn: 'error' },
) => unknown;

export type SharpEngineLoader = () => Promise<unknown>;

export interface OpenImageOptions {
  /** Input pixel ceiling (default `MAX_INPUT_PIXELS`). Lower it for mobile. */
  limitInputPixels?: number;
  /** Per-operation deadline in ms (default `IMAGE_TIMEOUT_MS`). */
  timeoutMs?: number;
  /** Input size cap (default 25 MB). */
  maxBytes?: number;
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
  /** Resize to exact dimensions (sharp semantics: one axis may be omitted). */
  width?: number;
  height?: number;
  rotate?: number;
  /** Mirror horizontally (sharp `flop`). */
  flipH?: boolean;
  /** Mirror vertically (sharp `flip`). */
  flipV?: boolean;
}

/**
 * A bounded handle over one decoded image. Deliberately NOT a sharp type —
 * the native classes never leak into the public surface.
 */
export interface BoundedImage {
  metadata(): Promise<ImageMetadata>;
  /** Apply a transform and encode in one call. */
  transform(spec?: TransformSpec): Promise<Uint8Array>;
}

function toToolkitError(err: unknown, what: string): ToolkitError {
  if (err instanceof ToolkitError) return err;
  const message = err instanceof Error ? err.message : String(err);
  // Sharp reports its input ceiling by message only (Toolbay verbatim).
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
 * Run an image operation under a deadline.
 *
 * Sharp does its work on libvips threads, which cannot be cancelled from
 * here (the plan's honesty note, verbatim from safe-image.ts:52). The
 * deadline therefore frees the CALLER, not the thread: the user gets a clear
 * `TIMEOUT` instead of an open connection.
 */
export function withImageTimeout<T>(
  work: Promise<T>,
  what: string,
  timeoutMs: number = IMAGE_TIMEOUT_MS,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new ToolkitError('TIMEOUT', `${what} took too long — try a smaller image.`, {
              details: { timeoutMs },
            }),
          ),
        timeoutMs,
      );
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer)) as Promise<T>;
}

/**
 * Open a buffer for decoding with the input-pixel ceiling and
 * fail-on-error applied. Nothing downstream should call `sharp()` directly
 * (the Toolbay rule, preserved).
 */
export async function openImage(
  input: BinaryInput,
  options: OpenImageOptions = {},
): Promise<BoundedImage> {
  const maxBytes = resolvePositiveInt(options.maxBytes, DEFAULT_MAX_INPUT_BYTES, 'maxBytes');
  const limitInputPixels = resolvePositiveInt(
    options.limitInputPixels,
    MAX_INPUT_PIXELS,
    'limitInputPixels',
  );
  const timeoutMs = resolvePositiveInt(options.timeoutMs, IMAGE_TIMEOUT_MS, 'timeoutMs');
  const bytes = await toUint8Array(input, { maxBytes, signal: options.signal });
  const engine = await loadEngine(options);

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
  }
  const raw = handle as RawHandle;

  return {
    async metadata(): Promise<ImageMetadata> {
      try {
        const meta = await withImageTimeout(
          Promise.resolve(raw.metadata()),
          'Reading the image',
          timeoutMs,
        );
        return (meta ?? {}) as ImageMetadata;
      } catch (err) {
        throw toToolkitError(err, 'image');
      }
    },
    async transform(spec: TransformSpec = {}): Promise<Uint8Array> {
      try {
        let current: unknown = raw;
        const step = (next: unknown): void => {
          current = next;
        };
        if (spec.width !== undefined || spec.height !== undefined) {
          if (spec.width !== undefined) resolvePositiveInt(spec.width, 1, 'width');
          if (spec.height !== undefined) resolvePositiveInt(spec.height, 1, 'height');
          const h = raw as RawHandle;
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
            const meta = await raw.metadata();
            const fmt = (meta as { format?: unknown } | undefined)?.format;
            if (typeof fmt === 'string' && fmt.length > 0) {
              step((current as RawHandle).toFormat(fmt, encoderOpts));
            }
          }
        }
        const buffer = await withImageTimeout(
          Promise.resolve((current as RawHandle).toBuffer()),
          'Encoding the image',
          timeoutMs,
        );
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
 * guaranteed present on success (Toolbay's `readImageMetadata` contract).
 */
export async function readImageMetadata(
  input: BinaryInput,
  options: OpenImageOptions = {},
): Promise<ImageMetadata & { width: number; height: number }> {
  const image = await openImage(input, options);
  const meta = await image.metadata();
  if (!meta.width || !meta.height) {
    throw new ToolkitError('MALFORMED_INPUT', 'Could not read the image dimensions.');
  }
  const limitInputPixels = resolvePositiveInt(
    options.limitInputPixels,
    MAX_INPUT_PIXELS,
    'limitInputPixels',
  );
  if (meta.width * meta.height > limitInputPixels) {
    throw new ToolkitError(
      'PIXEL_LIMIT_EXCEEDED',
      `This image has too many pixels to process safely (${String(meta.width)}×${String(meta.height)}).`,
      { details: { width: meta.width, height: meta.height, limitInputPixels } },
    );
  }
  return meta as ImageMetadata & { width: number; height: number };
}

/** True when the image carries a real alpha channel. */
export async function hasTransparency(
  input: BinaryInput,
  options: OpenImageOptions = {},
): Promise<boolean> {
  const image = await openImage(input, options);
  const meta = await image.metadata();
  return Boolean(meta.hasAlpha);
}

/** Open + transform in one call (the common server path). */
export async function transformImage(
  input: BinaryInput,
  spec: TransformSpec,
  options: OpenImageOptions = {},
): Promise<Uint8Array> {
  const image = await openImage(input, options);
  return image.transform(spec);
}
