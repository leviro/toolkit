/**
 * Merge PDFs, preserving every page of every input in input order.
 *
 * Toolbay parity: this is exactly what `PdfMerge.tsx` (browser) and
 * `pdf-toolkit.service.ts` (server) do — `PDFDocument.load` each file,
 * `copyPages(src, allIndices)`, `addPage` each copy — with the toolkit's
 * limits, typed errors, progress and cancellation wrapped around it.
 *
 * Page order is the contract: output page k belongs to input
 * `floor` determined by cumulative page counts, in the order the files were
 * passed. Pinned by tests with per-page-unique geometries.
 */

import type { ProgressEvent } from '@leviro/toolkit-core';
import {
  createAbortContext,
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
import type { PdfLimits } from './limits.js';

export interface MergePdfOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: ProgressEvent) => void;
  limits?: Partial<PdfLimits>;
}

export async function mergePdf(
  inputs: ReadonlyArray<Uint8Array | ArrayBuffer | ArrayBufferView | Blob>,
  options: MergePdfOptions = {},
): Promise<Uint8Array> {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new ToolkitError('INVALID_INPUT', 'mergePdf needs at least one input document.');
  }
  const limits = resolveLimits(options.limits);
  if (inputs.length > limits.maxFiles) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `mergePdf got ${inputs.length} documents, over the limit of ${limits.maxFiles}.`,
      { details: { files: inputs.length, maxFiles: limits.maxFiles } },
    );
  }
  const ctx = createAbortContext({ signal: options.signal, timeoutMs: options.timeoutMs });
  try {
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'validate' });

    // Phase 1 — normalize and byte-check every input BEFORE any parsing
    // allocates (the primary bound; see limits.ts).
    const docs: PDFDocument[] = [];
    let totalBytes = 0;
    for (let i = 0; i < inputs.length; i++) {
      throwIfAbortedWithContext(ctx.signal);
      const bytes = await normalizeInput(inputs[i], limits);
      totalBytes += bytes.byteLength;
      enforceBytes(totalBytes, limits.maxTotalBytes, 'Merged input', 'input');
      const loaded = await loadPdf(bytes, limits, `input ${i + 1}`);
      // Cancellation after each atomic parse, not only at the next input's
      // boundary — a single-document merge has no later boundary.
      throwIfAbortedWithContext(ctx.signal);
      docs.push(loaded.doc);
      reportProgress(options.onProgress, {
        phase: 'decode',
        completed: i + 1,
        total: inputs.length,
        ratio: (i + 1) / inputs.length,
      });
    }

    // Phase 2 — total page budget, checked before any copying allocates.
    const totalPages = docs.reduce((sum, doc) => sum + doc.getPageCount(), 0);
    enforcePages(totalPages, limits.maxPages, 'Merged output');

    // Phase 3 — copy page by page. Per-page copyPages (instead of one call
    // per document) so progress is honest per page and cancellation lands
    // between pages instead of after a whole document.
    const merged = await PDFDocument.create();
    let copied = 0;
    for (const doc of docs) {
      for (const index of doc.getPageIndices()) {
        throwIfAbortedWithContext(ctx.signal);
        const [page] = await merged.copyPages(doc, [index]);
        if (page) merged.addPage(page);
        copied++;
        reportProgress(options.onProgress, {
          phase: 'process',
          completed: copied,
          total: totalPages,
          ratio: totalPages === 0 ? 1 : copied / totalPages,
        });
      }
    }

    reportProgress(options.onProgress, { phase: 'encode' });
    const out = await savePdf(merged, limits, 'Merged PDF');
    // Cancellation after the atomic save, before the result is handed on:
    // a timeout that fires during save still ends in TIMEOUT/ABORTED
    // instead of returning a document the caller already cancelled.
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'complete', ratio: 1, completed: 1, total: 1 });
    return out;
  } finally {
    ctx.cleanup();
  }
}
