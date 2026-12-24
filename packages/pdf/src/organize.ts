/**
 * Organize: reorder, drop, duplicate, and rotate pages.
 *
 * The toolkit's `order` array is a list of source indices (0-based,
 * duplicates and drops expressed naturally), and `rotations` maps a source
 * page to extra degrees; each copied page is set to
 * `degrees((page.getRotation().angle + rotation) % 360)`. The rotation is
 * normalized to 0..359 — a plain `(angle + delta + 360) % 360` only works
 * for deltas in [-360, 360); this formula handles any integer degrees and
 * stays correct outside that range.
 */
import {
  createAbortContext,
  type ProgressEvent,
  reportProgress,
  ToolkitError,
  throwIfAbortedWithContext,
} from '@leviro/toolkit-core';
import { degrees, PDFDocument } from 'pdf-lib';
import { loadPdf, normalizeInput, resolveLimits, savePdf } from './internal.js';
import { assertOptionsObject, type PdfLimits } from './limits.js';

export interface OrganizePlan {
  /**
   * Output sequence of 0-based source page indices. Duplicates copy a page
   * more than once; omitted indices drop it. Must be non-empty.
   */
  order: ReadonlyArray<number>;
  /**
   * Extra rotation, in degrees, keyed by 0-based SOURCE page index.
   * Applied on top of the page's existing rotation
   * (`(existing + delta)` normalized to 0..359). Unlisted pages keep their
   * stored rotation.
   */
  rotations?: Readonly<Record<number, number>>;
}

export interface OrganizePdfOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: ProgressEvent) => void;
  limits?: Partial<PdfLimits>;
}

export async function organizePdf(
  input: Uint8Array | ArrayBuffer | ArrayBufferView | Blob,
  plan: OrganizePlan,
  options: OrganizePdfOptions = {},
): Promise<Uint8Array> {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.order) || plan.order.length === 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'organizePdf needs a plan with a non-empty `order` array of 0-based page indices.',
    );
  }
  assertOptionsObject(options);
  const limits = resolveLimits(options.limits);
  enforceOrderBudget(plan.order.length, limits);
  const ctx = createAbortContext({ signal: options.signal, timeoutMs: options.timeoutMs });
  try {
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'validate' });
    const bytes = await normalizeInput(input, limits, ctx.signal);
    throwIfAbortedWithContext(ctx.signal);
    const { doc } = await loadPdf(bytes, limits);
    throwIfAbortedWithContext(ctx.signal);
    const pageCount = doc.getPageCount();

    for (const index of plan.order) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= pageCount) {
        throw new ToolkitError(
          'INVALID_INPUT',
          `Page index ${String(index)} in the organize plan is outside 0..${pageCount - 1}.`,
          { details: { index, pageCount } },
        );
      }
    }
    if (plan.rotations !== undefined) {
      if (
        typeof plan.rotations !== 'object' ||
        plan.rotations === null ||
        Array.isArray(plan.rotations)
      ) {
        throw new ToolkitError('INVALID_INPUT', 'plan.rotations must be an object.');
      }
      for (const key of Object.keys(plan.rotations)) {
        const index = /^(0|[1-9]\d*)$/.test(key) ? Number(key) : -1;
        const delta = (plan.rotations as Record<string, unknown>)[key];
        if (!Number.isSafeInteger(index) || index < 0 || index >= pageCount) {
          throw new ToolkitError(
            'INVALID_INPUT',
            `Rotation key ${key} is outside 0..${pageCount - 1}.`,
            { details: { key, pageCount } },
          );
        }
        if (typeof delta !== 'number' || !Number.isSafeInteger(delta) || delta % 90 !== 0) {
          throw new ToolkitError(
            'INVALID_INPUT',
            `Rotation for page ${key} must be a safe-integer multiple of 90 degrees, got ${String(delta)}.`,
          );
        }
      }
    }

    reportProgress(options.onProgress, { phase: 'process' });
    const out = await PDFDocument.create();
    let done = 0;
    for (const index of plan.order) {
      throwIfAbortedWithContext(ctx.signal);
      const [page] = await out.copyPages(doc, [index]);
      if (!page) continue;
      const delta = plan.rotations?.[index];
      if (delta !== undefined) {
        const baseAngle = page.getRotation().angle;
        if (!Number.isSafeInteger(baseAngle) || baseAngle % 90 !== 0) {
          throw new ToolkitError(
            'MALFORMED_INPUT',
            `Source page ${index + 1} has invalid /Rotate value (${String(baseAngle)}).`,
          );
        }
        const normalized = ((((baseAngle % 360) + (delta % 360)) % 360) + 360) % 360;
        try {
          page.setRotation(degrees(normalized));
        } catch (cause) {
          throw new ToolkitError(
            'MALFORMED_INPUT',
            `Failed to apply rotation to page ${index + 1}.`,
            { cause },
          );
        }
      }
      out.addPage(page);
      done++;
      reportProgress(options.onProgress, {
        phase: 'process',
        completed: done,
        total: plan.order.length,
        ratio: done / plan.order.length,
      });
    }

    reportProgress(options.onProgress, { phase: 'encode' });
    const result = await savePdf(out, limits, 'Organized PDF');
    // Cancellation after the atomic save, before the result is handed on.
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'complete', ratio: 1, completed: 1, total: 1 });
    return result;
  } finally {
    ctx.cleanup();
  }
}

function enforceOrderBudget(orderLength: number, limits: PdfLimits): void {
  if (orderLength > limits.maxPages) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `The organize plan has ${orderLength} pages, over the limit of ${limits.maxPages}.`,
      { details: { pages: orderLength, maxPages: limits.maxPages } },
    );
  }
}
