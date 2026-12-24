/**
 * `/text-extract` — plain-text extraction via the OPTIONAL peer `pdfjs-dist`
 * (Apache-2.0, lazy literal dynamic import, never bundled with the root entry).
 *
 * Absent peer, or an installed module without `getDocument`, is a typed
 * `ENGINE_MISSING` naming `pdfjs-dist`; non-PDF bytes are rejected with
 * `MALFORMED_INPUT` BEFORE the peer is loaded; documents that require a
 * password to open are rejected with `ENCRYPTED_INPUT` (no password option —
 * encryption is a non-goal for this toolkit). PDF.js limitation: a PDF
 * encrypted ONLY with an owner password (empty user password) can be decrypted
 * by PDF.js and processed rather than rejected.
 *
 * FIDELITY — what this returns, honestly:
 * - Plain text only, in PDF content-stream order per page. This is NOT
 *   visual/layout reading order, and columns/tables may interleave or appear
 *   in an order that differs from what the eye sees; positioned text is
 *   discarded (use `transform` from PDF.js yourself if you need geometry).
 * - Raster-only pages (e.g. a scanned image) have no text layer and yield an
 *   empty string; this is NOT OCR.
 * - PDF.js normalizes whitespace/ligatures according to font ToUnicode maps;
 *   unusual encodings or missing glyph maps can drop or substitute characters
 *   and malformed content streams may be partially recovered by PDF.js.
 * - `pages[i].text` is the canonical per-page result. The convenience `text`
 *   joins page texts with a blank line (`\n\n`) — page boundaries are not
 *   guessed from content.
 *
 * Bounds: file bytes (`maxFileBytes`) before loading, source page count
 * (`maxPages`) before any page is read, selected indices (strict page-range
 * parser, capped at `maxPages` even in tolerant mode), accumulated characters
 * (`maxTextChars`, counting all characters in the final `result.text` including
 * `hasEOL` newlines and inserted `\n\n` page separators), and incremental UTF-8
 * output size (`maxOutputBytes`, enforced as items and separators accumulate).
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
  type PdfjsTextContent,
  type PdfjsTextItem,
} from './pdfjs.js';
import { parsePageRanges } from './ranges.js';

export interface ExtractPdfTextOptions {
  /** 1-based page spec like `"1-3,5,8"`; omitted = every page in document order. */
  ranges?: string;
  /** Tolerant page-range semantics (same as `splitPdf`); default false (strict). */
  tolerant?: boolean;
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

export interface ExtractedPdfTextPage {
  /** 1-based page number in the source document. */
  pageNumber: number;
  /** Plain text of this page (empty when the page has no text layer). */
  text: string;
  /** Number of positioned text items PDF.js reported for the page. */
  itemCount: number;
}

export interface ExtractedPdfText {
  /** Convenience concatenation: page texts joined by a blank line (`\n\n`). */
  text: string;
  /** Per-page results in requested order (duplicates in `ranges` repeat). */
  pages: ExtractedPdfTextPage[];
  /** Total pages in the source document. */
  pageCount: number;
  /** Number of entries in `pages` (can exceed `pageCount` with duplicate ranges). */
  extractedPageCount: number;
}

const PAGE_SEPARATOR = '\n\n';
const PAGE_SEPARATOR_LENGTH = PAGE_SEPARATOR.length;

function mapError(error: unknown, signal: AbortSignal): ToolkitError {
  return mapPdfjsError(error, signal, 'PDF', throwIfAbortedWithContext);
}

/**
 * Compute exact UTF-8 byte delta for `str` concatenated after a string whose
 * unpaired trailing code unit (if any) was a high surrogate, matching
 * `new TextEncoder().encode(joined).byteLength` without allocating buffers.
 */
function measureUtf8Increment(
  str: string,
  prevHighSurrogate: boolean,
): { bytes: number; endsWithHighSurrogate: boolean } {
  if (str.length === 0) return { bytes: 0, endsWithHighSurrogate: prevHighSurrogate };
  let bytes = 0;
  let start = 0;
  if (prevHighSurrogate && str.length > 0) {
    const first = str.charCodeAt(0);
    if (first >= 0xdc00 && first <= 0xdfff) {
      // Previous lone high surrogate counted 3 bytes; pairing adds 1 -> 4 total.
      bytes += 1;
      start = 1;
    }
  }
  let endsWithHighSurrogate = false;
  for (let i = start; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i++;
          continue;
        }
      }
      bytes += 3;
      if (i + 1 === str.length) endsWithHighSurrogate = true;
    } else {
      bytes += 3;
    }
  }
  return { bytes, endsWithHighSurrogate };
}

export async function extractPdfText(
  input: BinaryInput,
  options: ExtractPdfTextOptions = {},
): Promise<ExtractedPdfText> {
  assertOptionsObject(options);
  // Limits are always resolved first: a junk budget is INVALID_INPUT before
  // any normalization, engine load, or parsing.
  const limits = resolveLimits(options.limits);
  if (options.ranges !== undefined && typeof options.ranges !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `options.ranges must be a string like "1-3,5", got ${typeof options.ranges}.`,
    );
  }
  if (
    options.workerSrc !== undefined &&
    (typeof options.workerSrc !== 'string' || options.workerSrc.trim().length === 0)
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `options.workerSrc must be a non-empty string, got ${String(options.workerSrc)}.`,
    );
  }

  const ctx = createAbortContext({ signal: options.signal, timeoutMs: options.timeoutMs });
  try {
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'validate' });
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

    const pdfjs = await loadPdfjs('text-extract');
    throwIfAbortedWithContext(ctx.signal);
    configurePdfjsWorker(pdfjs, options.workerSrc, 'text-extract');
    throwIfAbortedWithContext(ctx.signal);

    let loadingTask: ReturnType<typeof pdfjs.getDocument>;
    try {
      loadingTask = pdfjs.getDocument({
        // Copy: pdfjs-dist is allowed to transfer/detach its input buffer and
        // the caller's bytes must not be mutated as a side effect.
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

      let doc: Awaited<typeof loadingTask.promise>;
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
      if (options.ranges !== undefined) {
        indices = parsePageRanges(options.ranges, {
          pageCount,
          strict: options.tolerant !== true,
          maxIndices: limits.maxPages,
        });
        enforcePages(indices.length, limits.maxPages, 'Extracted PDF');
      } else {
        indices = Array.from({ length: pageCount }, (_, i) => i);
      }

      const pages: ExtractedPdfTextPage[] = [];
      let totalChars = 0;
      let totalOutputBytes = 0;
      let prevHighSurrogate = false;

      for (let i = 0; i < indices.length; i++) {
        throwIfAbortedWithContext(ctx.signal);
        const pageIndex = indices[i] as number;
        const pageNumber = pageIndex + 1;

        if (i > 0) {
          // Account for the "\n\n" separator joined between pages before reading
          // the next page so empty pages and duplicate ranges are bounded too.
          const charsWithSeparator = totalChars + PAGE_SEPARATOR_LENGTH;
          if (charsWithSeparator > limits.maxTextChars) {
            throw new ToolkitError(
              'LIMIT_EXCEEDED',
              `Extracted text exceeds the limit of ${limits.maxTextChars} characters.`,
              {
                details: {
                  chars: charsWithSeparator,
                  maxTextChars: limits.maxTextChars,
                  pageNumber,
                },
              },
            );
          }
          enforceBytes(
            totalOutputBytes + PAGE_SEPARATOR_LENGTH,
            limits.maxOutputBytes,
            'Extracted text',
            'output',
          );
          totalChars = charsWithSeparator;
          totalOutputBytes += PAGE_SEPARATOR_LENGTH;
          prevHighSurrogate = false;
        }

        let page: Awaited<ReturnType<typeof doc.getPage>>;
        try {
          page = await doc.getPage(pageNumber);
        } catch (error) {
          throw mapError(error, ctx.signal);
        }

        try {
          throwIfAbortedWithContext(ctx.signal);
          let content: PdfjsTextContent;
          try {
            content = await page.getTextContent();
          } catch (error) {
            throw mapError(error, ctx.signal);
          }
          throwIfAbortedWithContext(ctx.signal);
          const chunks: string[] = [];
          let itemCount = 0;
          for (const rawItem of content.items) {
            const item = rawItem as PdfjsTextItem;
            if (typeof item?.str !== 'string') continue;
            itemCount++;
            const addition = item.hasEOL === true ? `${item.str}\n` : item.str;
            if (totalChars + addition.length > limits.maxTextChars) {
              throw new ToolkitError(
                'LIMIT_EXCEEDED',
                `Extracted text exceeds the limit of ${limits.maxTextChars} characters.`,
                {
                  details: {
                    chars: totalChars + addition.length,
                    maxTextChars: limits.maxTextChars,
                    pageNumber,
                  },
                },
              );
            }
            const utf8 = measureUtf8Increment(addition, prevHighSurrogate);
            enforceBytes(
              totalOutputBytes + utf8.bytes,
              limits.maxOutputBytes,
              'Extracted text',
              'output',
            );
            totalChars += addition.length;
            totalOutputBytes += utf8.bytes;
            prevHighSurrogate = utf8.endsWithHighSurrogate;
            chunks.push(addition);
          }
          pages.push({
            pageNumber,
            text: chunks.join(''),
            itemCount,
          });
        } catch (error) {
          if (error instanceof ToolkitError) throw error;
          throw mapError(error, ctx.signal);
        } finally {
          try {
            page?.cleanup?.();
          } catch {
            // Releasing page resources is best-effort.
          }
        }

        throwIfAbortedWithContext(ctx.signal);
        reportProgress(options.onProgress, {
          phase: 'process',
          completed: i + 1,
          total: indices.length,
          ratio: indices.length === 0 ? 1 : (i + 1) / indices.length,
        });
      }

      const text = pages.map((p) => p.text).join(PAGE_SEPARATOR);
      throwIfAbortedWithContext(ctx.signal);
      reportProgress(options.onProgress, {
        phase: 'complete',
        ratio: 1,
        completed: 1,
        total: 1,
      });
      return {
        text,
        pages,
        pageCount,
        extractedPageCount: pages.length,
      };
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      await destroyTask();
    }
  } finally {
    ctx.cleanup();
  }
}
