/**
 * Split a PDF, three shapes:
 *
 * - `splitPdf(input, { ranges: "1-3,5" })` → ONE document with the selected
 *   pages, in spec order, duplicates honoured.
 * - `splitPdf(input, { chunkPages: n })` → an ARRAY of documents of at most
 *   `n` pages each, in page order (the caller zips or saves as it likes; the
 *   toolkit returns the parts).
 * - `splitPdfMany(input, { ranges: ["1-3", "4-6,8"] })` → parses the source
 *   ONCE and returns ONE document per range group in order, with per-part and
 *   cumulative page/byte budgets enforced across all outputs.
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

export interface SplitManyOptions extends SplitBaseOptions {
  /** Non-empty list of page-range specs (one output PDF per group), e.g. `["1-3", "4-6,8"]`. */
  ranges: ReadonlyArray<string>;
}

async function withLoadedPdf<T>(
  input: Uint8Array | ArrayBuffer | ArrayBufferView | Blob,
  options: SplitBaseOptions,
  limits: PdfLimits,
  run: (loaded: { doc: PDFDocument; pageCount: number; signal: AbortSignal }) => Promise<T>,
): Promise<T> {
  const ctx = createAbortContext({ signal: options.signal, timeoutMs: options.timeoutMs });
  try {
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'validate' });
    const bytes = await normalizeInput(input, limits, ctx.signal);
    throwIfAbortedWithContext(ctx.signal);
    const { doc } = await loadPdf(bytes, limits);
    throwIfAbortedWithContext(ctx.signal);
    const result = await run({ doc, pageCount: doc.getPageCount(), signal: ctx.signal });
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'complete', ratio: 1, completed: 1, total: 1 });
    return result;
  } finally {
    ctx.cleanup();
  }
}

function resolveRangeSelection(
  ranges: string,
  pageCount: number,
  strict: boolean,
  maxPages: number,
  label: string,
): number[] {
  const indices = parsePageRanges(ranges, {
    pageCount,
    strict,
    maxIndices: maxPages,
  });
  // Hard page budget on the OUTPUT, independent of range-parsing mode.
  // Tolerant mode reproduces the mid-range truncation quirk, which
  // can return maxIndices + 1 entries (see ranges.ts); the quirk is a
  // parsing curiosity, not a budget exemption — the output still may not
  // exceed maxPages.
  enforcePages(indices.length, maxPages, label);
  if (indices.length === 0) {
    throw new ToolkitError('INVALID_INPUT', 'The page selection resolved to zero pages.', {
      details: { ranges },
    });
  }
  return indices;
}

async function extractPagesToPdf(
  doc: PDFDocument,
  indices: number[],
  limits: PdfLimits,
  signal: AbortSignal,
  label: string,
): Promise<Uint8Array> {
  throwIfAbortedWithContext(signal);
  const out = await PDFDocument.create();
  const pages = await out.copyPages(doc, indices);
  for (const page of pages) out.addPage(page);
  throwIfAbortedWithContext(signal);
  const serialized = await savePdf(out, limits, label);
  // Cancellation after the atomic save, before the result is handed on.
  throwIfAbortedWithContext(signal);
  return serialized;
}

async function extractManyParts(
  doc: PDFDocument,
  indexGroups: ReadonlyArray<number[]>,
  limits: PdfLimits,
  signal: AbortSignal,
  onProgress?: (event: ProgressEvent) => void,
): Promise<Uint8Array[]> {
  const partCount = indexGroups.length;
  const parts: Uint8Array[] = [];
  let totalOut = 0;
  for (const indices of indexGroups) {
    // savePdf enforces the PER-PART cap (maxOutputBytes). The cumulative
    // budget is then checked BEFORE the part is retained: serialization
    // is atomic and cannot be interrupted, so the honest bound is
    // "budget + one in-flight part" (documented in README).
    const serialized = await extractPagesToPdf(
      doc,
      indices,
      limits,
      signal,
      `split part ${parts.length + 1}`,
    );
    totalOut += serialized.byteLength;
    enforceBytes(
      totalOut,
      limits.maxTotalOutputBytes,
      `Split output (cumulative, ${parts.length + 1} parts)`,
      'output',
    );
    parts.push(serialized);
    reportProgress(onProgress, {
      phase: 'process',
      completed: parts.length,
      total: partCount,
      ratio: partCount === 0 ? 1 : parts.length / partCount,
    });
  }
  return parts;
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
  return withLoadedPdf(input, options, limits, async ({ doc, pageCount, signal }) => {
    if ('chunkPages' in options) {
      const { chunkPages } = options;
      if (!Number.isSafeInteger(chunkPages) || chunkPages < 1) {
        throw new ToolkitError(
          'INVALID_INPUT',
          `chunkPages must be a safe integer >= 1, got ${String(chunkPages)}.`,
        );
      }
      const indexGroups: number[][] = [];
      for (let start = 0; start < pageCount; start += chunkPages) {
        const end = Math.min(start + chunkPages, pageCount);
        const indices: number[] = [];
        for (let i = start; i < end; i++) indices.push(i);
        indexGroups.push(indices);
      }
      return extractManyParts(doc, indexGroups, limits, signal, options.onProgress);
    }

    const strict = options.tolerant !== true;
    const indices = resolveRangeSelection(
      options.ranges,
      pageCount,
      strict,
      limits.maxPages,
      'Split output',
    );
    reportProgress(options.onProgress, { phase: 'process', ratio: 0.5 });
    return extractPagesToPdf(doc, indices, limits, signal, 'Split PDF');
  });
}

export async function splitPdfMany(
  input: Uint8Array | ArrayBuffer | ArrayBufferView | Blob,
  options: SplitManyOptions,
): Promise<Uint8Array[]> {
  assertOptionsObject(
    options,
    true,
    'splitPdfMany requires options with a non-empty ranges array.',
  );
  const limits = resolveLimits(options.limits);
  if (!Array.isArray(options.ranges) || options.ranges.length === 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'splitPdfMany requires a non-empty ranges array of page-range specs.',
    );
  }
  const rangeSpecs: string[] = [];
  for (let i = 0; i < options.ranges.length; i++) {
    const spec = options.ranges[i];
    if (typeof spec !== 'string') {
      throw new ToolkitError(
        'INVALID_INPUT',
        `ranges[${i}] must be a string, got ${typeof spec}.`,
        { details: { groupIndex: i } },
      );
    }
    rangeSpecs.push(spec);
  }

  return withLoadedPdf(input, options, limits, async ({ doc, pageCount, signal }) => {
    const strict = options.tolerant !== true;
    const indexGroups: number[][] = [];
    let totalPages = 0;
    // Validate and expand every group BEFORE copying any pages so a bad
    // spec or total page-budget overflow fails immediately without partial
    // serialization work. Passing the remaining page budget bounds expansion
    // memory across groups while preserving strict/tolerant semantics.
    for (let i = 0; i < rangeSpecs.length; i++) {
      throwIfAbortedWithContext(signal);
      const spec = rangeSpecs[i] as string;
      const remaining = limits.maxPages - totalPages;
      let indices: number[];
      try {
        indices = resolveRangeSelection(
          spec,
          pageCount,
          strict,
          remaining,
          `Split output (group ${i + 1})`,
        );
      } catch (error) {
        if (totalPages > 0 && error instanceof ToolkitError && error.code === 'LIMIT_EXCEEDED') {
          throw new ToolkitError(
            'LIMIT_EXCEEDED',
            `Split output (total) exceeds the limit of ${limits.maxPages} pages.`,
            { details: { max: limits.maxPages, groupIndex: i }, cause: error },
          );
        }
        throw error;
      }
      totalPages += indices.length;
      enforcePages(totalPages, limits.maxPages, 'Split output (total)');
      indexGroups.push(indices);
    }

    return extractManyParts(doc, indexGroups, limits, signal, options.onProgress);
  });
}
