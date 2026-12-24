/**
 * `/browser-render` — rasterize PDF pages to PNG via the OPTIONAL peer
 * `pdfjs-dist` (Apache-2.0, lazy literal dynamic import, never bundled with
 * the root entry).
 *
 * Canvas ownership stays with the caller: this subpath NEVER calls
 * `document.createElement` and holds no DOM. The caller passes `createCanvas`
 * (sync or async) returning a canvas-like object with writable `width`/
 * `height` and `getContext('2d')`; the default PNG encoder uses the canvas's
 * `toBuffer('image/png')` (Node native canvas), `convertToBlob({type})`
 * (OffscreenCanvas), or `toBlob(cb, 'image/png')` (HTMLCanvasElement). Pass
 * `encodePng` for anything else. Browsers must provide `workerSrc` (URL of
 * pdfjs-dist's worker module resolved by the bundler/CDN) unless the caller
 * already configured `GlobalWorkerOptions.workerSrc` on the same module.
 *
 * Non-PDF bytes are rejected with `MALFORMED_INPUT` BEFORE pdfjs-dist loads;
 * absent peer → typed `ENGINE_MISSING`; PDFs requiring a password to open →
 * `ENCRYPTED_INPUT` (PDF.js limitation: a PDF encrypted ONLY with an owner
 * password, i.e. an empty user password, may be decrypted and rendered rather
 * than rejected); every page is checked against `maxPixels` BEFORE the
 * caller's factory allocates a canvas, and every encoded PNG is checked
 * against `maxOutputBytes` / cumulative `maxTotalOutputBytes` before it is
 * retained.
 *
 * Cancellation: checked before/after every page and wired into PDF.js's
 * `RenderTask.cancel()` so an in-flight page render can abort asynchronously.
 * A timeout while PDF.js is parsing the document JSON/streams lands when the
 * load promise settles; the engine has no synchronous-parser interruption.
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
import { findPdfHeader, HEADER_SEARCH_WINDOW } from './header.js';
import {
  assertOptionsObject,
  enforceBytes,
  enforcePages,
  type PdfLimits,
  resolveLimits,
} from './limits.js';
import {
  configurePdfjsWorker,
  loadPdfjs,
  mapPdfjsError,
  type PdfjsDocument,
  type PdfjsLoadingTask,
  type PdfjsPage,
  type PdfjsRenderTask,
} from './pdfjs.js';
import { parsePageRanges } from './ranges.js';

/** Minimal structural canvas contract — no DOM or engine class leaks into types. */
export interface PdfRenderCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): unknown;
}

/** Caller-supplied canvas allocation hook (never owns/creates DOM itself). */
export type PdfRenderCanvasFactory = (
  width: number,
  height: number,
) => PdfRenderCanvas | Promise<PdfRenderCanvas>;

/** Optional custom PNG encoder for canvases without the standard methods. */
export type PdfRenderPngEncoder = (
  canvas: PdfRenderCanvas,
  info: { pageNumber: number; width: number; height: number },
) => Promise<Uint8Array> | Uint8Array;

export interface RenderPdfPagesOptions {
  /** 1-based page spec like `"1-3,5,8"`; omitted = every page in document order. */
  ranges?: string;
  /** Tolerant page-range semantics (same as `splitPdf`); default false (strict). */
  tolerant?: boolean;
  /** Render scale relative to 72 dpi (default `1`). Must be finite and > 0. */
  scale?: number;
  /** Required caller-injected canvas factory; receives exact pixel dimensions. */
  createCanvas: PdfRenderCanvasFactory;
  /** Optional custom PNG encoder; default uses standard canvas serializer methods. */
  encodePng?: PdfRenderPngEncoder;
  /**
   * URL of pdfjs-dist's worker module. Required in browsers unless the
   * caller already configured `GlobalWorkerOptions.workerSrc` on the same
   * pdfjs-dist legacy build; ignored effectively in Node (worker disabled).
   */
  workerSrc?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: ProgressEvent) => void;
  limits?: Partial<PdfLimits>;
}

export interface PdfRenderedPage {
  /** 1-based source page number (in requested order; ranges may duplicate). */
  pageNumber: number;
  /** Rendered pixel width (`ceil(viewport.width)`). */
  width: number;
  /** Rendered pixel height (`ceil(viewport.height)`). */
  height: number;
  /** PNG bytes; verified against the PNG signature and IHDR dimensions. */
  bytes: Uint8Array;
}

const DEFAULT_RENDER_SCALE = 1;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

interface LooseCanvas {
  width: number;
  height: number;
  getContext?: (contextId: string, options?: unknown) => unknown;
  convertToBlob?: (options: { type: string }) => Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
  toBlob?: (
    callback: (blob: { arrayBuffer(): Promise<ArrayBuffer> } | null) => void,
    type?: string,
    quality?: number,
  ) => void;
  toBuffer?: (mime: string) => Uint8Array;
}

function mapError(error: unknown, signal: AbortSignal, label = 'PDF'): ToolkitError {
  return mapPdfjsError(error, signal, label, throwIfAbortedWithContext);
}

async function defaultEncodePng(canvas: PdfRenderCanvas): Promise<Uint8Array> {
  const loose = canvas as unknown as LooseCanvas;
  if (typeof loose.toBuffer === 'function') {
    return new Uint8Array(loose.toBuffer('image/png'));
  }
  if (typeof loose.convertToBlob === 'function') {
    const blob = await loose.convertToBlob({ type: 'image/png' });
    if (!blob || typeof blob.arrayBuffer !== 'function') {
      throw new ToolkitError('PROCESSING_FAILED', 'Canvas convertToBlob returned no PNG blob.');
    }
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof loose.toBlob === 'function') {
    const blob = await new Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>(
      (resolve, reject) => {
        try {
          loose.toBlob?.((result) => resolve(result), 'image/png');
        } catch (error) {
          reject(error);
        }
      },
    );
    if (!blob || typeof blob.arrayBuffer !== 'function') {
      throw new ToolkitError('PROCESSING_FAILED', 'Canvas toBlob produced no PNG blob.');
    }
    return new Uint8Array(await blob.arrayBuffer());
  }
  throw new ToolkitError(
    'INVALID_INPUT',
    'The injected canvas has no PNG serializer (toBuffer/convertToBlob/toBlob). Pass options.encodePng.',
  );
}

function assertPngBytes(
  bytes: unknown,
  width: number,
  height: number,
  pageNumber: number,
): Uint8Array {
  if (!(bytes instanceof Uint8Array)) {
    throw new ToolkitError(
      'PROCESSING_FAILED',
      `PNG encoder did not return Uint8Array bytes for page ${pageNumber}.`,
    );
  }
  if (bytes.byteLength < 33) {
    throw new ToolkitError(
      'PROCESSING_FAILED',
      `PNG encoder returned a truncated PNG (${bytes.byteLength} bytes) for page ${pageNumber}.`,
    );
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new ToolkitError(
        'PROCESSING_FAILED',
        `PNG encoder returned non-PNG bytes for page ${pageNumber}.`,
      );
    }
  }
  const type =
    String.fromCharCode(bytes[12] as number) +
    String.fromCharCode(bytes[13] as number) +
    String.fromCharCode(bytes[14] as number) +
    String.fromCharCode(bytes[15] as number);
  if (type !== 'IHDR') {
    throw new ToolkitError(
      'PROCESSING_FAILED',
      `PNG encoder returned a PNG without a leading IHDR for page ${pageNumber}.`,
    );
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pngW = dv.getUint32(16, false);
  const pngH = dv.getUint32(20, false);
  if (pngW !== width || pngH !== height) {
    throw new ToolkitError(
      'PROCESSING_FAILED',
      `PNG encoder returned ${pngW}×${pngH} PNG for page ${pageNumber}, expected ${width}×${height}.`,
    );
  }
  return bytes;
}

export async function renderPdfPages(
  input: BinaryInput,
  options: RenderPdfPagesOptions,
): Promise<PdfRenderedPage[]> {
  assertOptionsObject(
    options,
    true,
    'renderPdfPages requires an options object with createCanvas(width, height).',
  );
  const opts = options;
  const limits = resolveLimits(opts.limits);
  if (typeof opts.createCanvas !== 'function') {
    throw new ToolkitError(
      'INVALID_INPUT',
      'renderPdfPages requires options.createCanvas(width, height) returning a canvas-like object.',
    );
  }
  if (opts.encodePng !== undefined && typeof opts.encodePng !== 'function') {
    throw new ToolkitError('INVALID_INPUT', 'options.encodePng must be a function.');
  }
  if (opts.ranges !== undefined && typeof opts.ranges !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `options.ranges must be a string like "1-3,5", got ${typeof opts.ranges}.`,
    );
  }
  if (
    opts.workerSrc !== undefined &&
    (typeof opts.workerSrc !== 'string' || opts.workerSrc.trim().length === 0)
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `options.workerSrc must be a non-empty string, got ${String(opts.workerSrc)}.`,
    );
  }
  const scale = opts.scale ?? DEFAULT_RENDER_SCALE;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `options.scale must be a positive finite number, got ${String(scale)}.`,
    );
  }

  const ctx = createAbortContext({ signal: opts.signal, timeoutMs: opts.timeoutMs });
  try {
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(opts.onProgress, { phase: 'validate' });
    const bytes = await toUint8Array(input as BinaryInput, {
      maxBytes: limits.maxFileBytes,
      signal: ctx.signal,
    });
    throwIfAbortedWithContext(ctx.signal);
    if (findPdfHeader(bytes) === -1) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `PDF is not a PDF: no %PDF header found in the first ${HEADER_SEARCH_WINDOW} bytes.`,
      );
    }

    const pdfjs = await loadPdfjs('browser-render');
    throwIfAbortedWithContext(ctx.signal);
    configurePdfjsWorker(pdfjs, opts.workerSrc, 'browser-render');
    throwIfAbortedWithContext(ctx.signal);

    let loadingTask: PdfjsLoadingTask;
    try {
      loadingTask = pdfjs.getDocument({
        // Copy: pdfjs-dist may transfer/detach the input buffer.
        data: new Uint8Array(bytes),
        verbosity: 0,
        useSystemFonts: true,
        disableFontFace: true,
      });
    } catch (error) {
      throw mapError(error, ctx.signal);
    }

    // Prevent an unhandled rejection if the signal aborts before `await loadingTask.promise`.
    loadingTask.promise.catch(() => {});

    let destroyPromise: Promise<void> | null = null;
    const destroyTask = (): Promise<void> => {
      if (!destroyPromise) {
        destroyPromise = Promise.resolve()
          .then(() => loadingTask.destroy())
          .catch(() => {
            // Cleanup is best-effort; never mask the operation's own error.
          });
      }
      return destroyPromise;
    };
    const onAbort = (): void => {
      void destroyTask();
    };
    ctx.signal.addEventListener('abort', onAbort, { once: true });

    try {
      if (ctx.signal.aborted) {
        void destroyTask();
        throwIfAbortedWithContext(ctx.signal);
      }

      let doc: PdfjsDocument;
      try {
        doc = await loadingTask.promise;
      } catch (error) {
        throw mapError(error, ctx.signal);
      }
      throwIfAbortedWithContext(ctx.signal);

      const pageCount = doc.numPages;
      if (!Number.isSafeInteger(pageCount) || pageCount < 0) {
        throw new ToolkitError(
          'PROCESSING_FAILED',
          `PDF engine reported an invalid page count (${String(pageCount)}).`,
        );
      }
      enforcePages(pageCount, limits.maxPages, 'PDF');

      let indices: number[];
      if (opts.ranges !== undefined) {
        indices = parsePageRanges(opts.ranges, {
          pageCount,
          strict: opts.tolerant !== true,
          maxIndices: limits.maxPages,
        });
        enforcePages(indices.length, limits.maxPages, 'Rendered PDF');
      } else {
        indices = Array.from({ length: pageCount }, (_, i) => i);
      }

      const results: PdfRenderedPage[] = [];
      let totalOutputBytes = 0;

      for (let i = 0; i < indices.length; i++) {
        throwIfAbortedWithContext(ctx.signal);
        const pageIndex = indices[i] as number;
        const pageNumber = pageIndex + 1;

        let page: PdfjsPage;
        try {
          page = await doc.getPage(pageNumber);
        } catch (error) {
          throw mapError(error, ctx.signal);
        }

        let result: PdfRenderedPage;
        try {
          throwIfAbortedWithContext(ctx.signal);
          let viewport: { width: number; height: number };
          try {
            viewport = page.getViewport({ scale });
          } catch (error) {
            throw mapError(error, ctx.signal, `PDF page ${pageNumber}`);
          }
          const width = Math.ceil(viewport.width);
          const height = Math.ceil(viewport.height);
          if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
            throw new ToolkitError(
              'MALFORMED_INPUT',
              `PDF page ${pageNumber} has invalid geometry (${String(viewport.width)}×${String(viewport.height)} pt at scale ${scale}).`,
            );
          }
          const pixels = width * height;
          if (pixels > limits.maxPixels) {
            throw new ToolkitError(
              'PIXEL_LIMIT_EXCEEDED',
              `Page ${pageNumber} at scale ${scale} needs ${width}×${height} (${pixels} pixels), above the limit of ${limits.maxPixels}.`,
              {
                details: {
                  pageNumber,
                  width,
                  height,
                  pixels,
                  maxPixels: limits.maxPixels,
                  scale,
                },
              },
            );
          }
          throwIfAbortedWithContext(ctx.signal);

          let canvas: PdfRenderCanvas;
          try {
            canvas = await opts.createCanvas(width, height);
          } catch (error) {
            throwIfAbortedWithContext(ctx.signal);
            if (error instanceof ToolkitError) throw error;
            throw new ToolkitError(
              'PROCESSING_FAILED',
              `createCanvas failed for page ${pageNumber}: ${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            );
          }
          throwIfAbortedWithContext(ctx.signal);
          if (
            !canvas ||
            typeof canvas !== 'object' ||
            typeof (canvas as { getContext?: unknown }).getContext !== 'function'
          ) {
            throw new ToolkitError(
              'INVALID_INPUT',
              `options.createCanvas must return a canvas-like object with getContext('2d') for page ${pageNumber}.`,
            );
          }
          try {
            canvas.width = width;
            canvas.height = height;
          } catch (error) {
            throw new ToolkitError(
              'INVALID_INPUT',
              `options.createCanvas returned a canvas whose width/height could not be set for page ${pageNumber}.`,
              { cause: error },
            );
          }
          if (canvas.width !== width || canvas.height !== height) {
            throw new ToolkitError(
              'INVALID_INPUT',
              `options.createCanvas must return a canvas with writable width/height (page ${pageNumber}).`,
            );
          }
          throwIfAbortedWithContext(ctx.signal);

          let renderTask: PdfjsRenderTask;
          try {
            renderTask = page.render({ canvas, viewport });
          } catch (error) {
            throw mapError(error, ctx.signal, `PDF page ${pageNumber}`);
          }
          const onRenderAbort = (): void => {
            try {
              renderTask.cancel?.();
            } catch {
              // Cancellation is advisory at the engine boundary.
            }
          };
          ctx.signal.addEventListener('abort', onRenderAbort, { once: true });
          if (ctx.signal.aborted) onRenderAbort();
          try {
            await renderTask.promise;
          } catch (error) {
            throw mapError(error, ctx.signal, `PDF page ${pageNumber}`);
          } finally {
            ctx.signal.removeEventListener('abort', onRenderAbort);
          }
          throwIfAbortedWithContext(ctx.signal);

          let pngBytes: unknown;
          try {
            pngBytes =
              opts.encodePng !== undefined
                ? await opts.encodePng(canvas, { pageNumber, width, height })
                : await defaultEncodePng(canvas);
          } catch (error) {
            throwIfAbortedWithContext(ctx.signal);
            if (error instanceof ToolkitError) throw error;
            throw new ToolkitError(
              'PROCESSING_FAILED',
              `PNG encoding failed for page ${pageNumber}: ${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            );
          }
          throwIfAbortedWithContext(ctx.signal);
          const verified = assertPngBytes(pngBytes, width, height, pageNumber);

          enforceBytes(
            verified.byteLength,
            limits.maxOutputBytes,
            `Rendered page ${pageNumber}`,
            'output',
          );
          totalOutputBytes += verified.byteLength;
          enforceBytes(
            totalOutputBytes,
            limits.maxTotalOutputBytes,
            'Rendered pages (cumulative)',
            'output',
          );
          result = {
            pageNumber,
            width,
            height,
            bytes: verified,
          };
          throwIfAbortedWithContext(ctx.signal);
        } catch (error) {
          if (error instanceof ToolkitError) throw error;
          throw mapError(error, ctx.signal, `PDF page ${pageNumber}`);
        } finally {
          try {
            page?.cleanup?.();
          } catch {
            // Releasing page resources is best-effort.
          }
        }

        results.push(result);
        reportProgress(opts.onProgress, {
          phase: 'process',
          completed: i + 1,
          total: indices.length,
          ratio: indices.length === 0 ? 1 : (i + 1) / indices.length,
        });
      }

      throwIfAbortedWithContext(ctx.signal);
      reportProgress(opts.onProgress, {
        phase: 'complete',
        ratio: 1,
        completed: 1,
        total: 1,
      });
      return results;
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      await destroyTask();
    }
  } finally {
    ctx.cleanup();
  }
}
