/**
 * Split a PDF, two shapes, chosen by options:
 *
 * - `{ ranges: "1-3,5" }` → ONE document with the selected pages, in spec
 *   order, duplicates honoured.
 * - `{ chunkPages: n }`   → an ARRAY of documents of at most n pages each,
 *   in page order (the caller zips or saves as it likes; the toolkit
 *   returns the parts).
 *
 * Ranges go through `parsePageRanges` in STRICT mode by default (accurate
 * validation); pass `tolerant: true` for the silent-skip semantics.
 */
import {
  createAbortContext,
  type ProgressEvent,
  reportProgress,
  ToolkitError,
  throwIfAbortedWithContext,
} from '@leviro/toolkit-core';
import { PDFDocument } from 'pdf-lib';
import {
  enforceBytes,
  enforcePages,
  loadPdf,
  normalizeInput,
  resolveLimits,
  savePdf,
} from './internal.js';
import { assertOptionsObject, type PdfLimits } from './limits.js';
import { parsePageRanges } from './ranges.js';

interface SplitBaseOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: ProgressEvent) => void;
  limits?: Partial<PdfLimits>;
  /** Tolerant range semantics; default false (strict validation). */
  tolerant?: boolean;
}

export interface SplitRangesOptions extends SplitBaseOptions {
  /** Page spec like "1-3,5,8". */
  ranges: string;
}

export interface SplitChunksOptions extends SplitBaseOptions {
  /** Max pages per output document. */
  chunkPages: number;
}

export async function splitPdf(
  input: Uint8Array | ArrayBuffer | ArrayBufferView | Blob,
  options: SplitRangesOptions,
): Promise<Uint8Array>;
export async function splitPdf(
  input: Uint8Array | ArrayBuffer | ArrayBufferView | Blob,
  options: SplitChunksOptions,
): Promise<Uint8Array[]>;
export async function splitPdf(
  input: Uint8Array | ArrayBuffer | ArrayBufferView | Blob,
  options: SplitRangesOptions | SplitChunksOptions,
): Promise<Uint8Array | Uint8Array[]> {
  assertOptionsObject(options, true, 'splitPdf requires options with either ranges or chunkPages.');
  const limits = resolveLimits(options.limits);
  const ctx = createAbortContext({ signal: options.signal, timeoutMs: options.timeoutMs });
  try {
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'validate' });
    const bytes = await normalizeInput(input, limits, ctx.signal);
    throwIfAbortedWithContext(ctx.signal);
    const { doc } = await loadPdf(bytes, limits);
    throwIfAbortedWithContext(ctx.signal);
    const pageCount = doc.getPageCount();

    if ('chunkPages' in options) {
      const { chunkPages } = options;
      if (!Number.isSafeInteger(chunkPages) || chunkPages < 1) {
        throw new ToolkitError(
          'INVALID_INPUT',
          `chunkPages must be a safe integer >= 1, got ${String(chunkPages)}.`,
        );
      }
      const partCount = Math.max(1, Math.ceil(pageCount / chunkPages));
      const parts: Uint8Array[] = [];
      let totalOut = 0;
      for (let start = 0; start < pageCount; start += chunkPages) {
        throwIfAbortedWithContext(ctx.signal);
        const end = Math.min(start + chunkPages, pageCount);
        const indices: number[] = [];
        for (let i = start; i < end; i++) indices.push(i);
        const part = await PDFDocument.create();
        const pages = await part.copyPages(doc, indices);
        for (const page of pages) part.addPage(page);
        // savePdf enforces the PER-PART cap (maxOutputBytes). The cumulative
        // budget is then checked BEFORE the part is retained: serialization
        // is atomic and cannot be interrupted, so the honest bound is
        // "budget + one in-flight part" (documented in README).
        const serialized = await savePdf(part, limits, `split part ${parts.length + 1}`);
        totalOut += serialized.byteLength;
        enforceBytes(
          totalOut,
          limits.maxTotalOutputBytes,
          `Split output (cumulative, ${parts.length + 1} parts)`,
          'output',
        );
        parts.push(serialized);
        // Cancellation after the atomic save, before the result is handed on.
        throwIfAbortedWithContext(ctx.signal);
        reportProgress(options.onProgress, {
          phase: 'process',
          completed: parts.length,
          total: partCount,
          ratio: pageCount === 0 ? 1 : parts.length / partCount,
        });
      }
      reportProgress(options.onProgress, { phase: 'complete', ratio: 1, completed: 1, total: 1 });
      return parts;
    }

    const { ranges } = options;
    const strict = options.tolerant !== true;
    const indices = parsePageRanges(ranges, {
      pageCount,
      strict,
      maxIndices: limits.maxPages,
    });
    // Hard page budget on the OUTPUT, independent of range-parsing mode.
    // Tolerant mode reproduces the mid-range truncation quirk, which
    // can return maxIndices + 1 entries (see ranges.ts); the quirk is a
    // parsing curiosity, not a budget exemption — the output still may not
    // exceed maxPages.
    enforcePages(indices.length, limits.maxPages, 'Split output');
    if (indices.length === 0) {
      throw new ToolkitError('INVALID_INPUT', 'The page selection resolved to zero pages.', {
        details: { ranges },
      });
    }
    reportProgress(options.onProgress, { phase: 'process', ratio: 0.5 });
    const out = await PDFDocument.create();
    const pages = await out.copyPages(doc, indices);
    for (const page of pages) out.addPage(page);
    throwIfAbortedWithContext(ctx.signal);
    const bytesOut = await savePdf(out, limits, 'Split PDF');
    // Cancellation after the atomic save, before the result is handed on.
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'complete', ratio: 1, completed: 1, total: 1 });
    return bytesOut;
  } finally {
    ctx.cleanup();
  }
}
