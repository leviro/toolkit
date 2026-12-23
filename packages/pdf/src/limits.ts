/**
 * Resource budgets for the PDF operations.
 *
 * The defaults mirror the Toolbay service-upload configuration
 * (`packages/shared/src/upload-limits.ts`: pdf-toolkit-merge is 60 MB per
 * file, 100 MB total, 300 files) so a document that Toolbay's server would
 * refuse is refused here too — with a typed error instead of a 413.
 *
 * What these budgets CAN and CANNOT bound, stated plainly:
 *
 * - `maxFileBytes`/`maxTotalBytes` are enforced BEFORE any parsing, on the
 *   declared size. This is the primary allocation bound: pdf-lib parses the
 *   whole document in memory, and no input cap below that can stop an
 *   amplifying structure inside a file that fits under it.
 * - `maxPages` is checked as soon as a document is parsed and BEFORE any
 *   pages are copied, so a merge cannot materialise more than the budget.
 * - `maxOutputBytes` is checked AFTER `save()` — the output has already been
 *   allocated by then. It bounds what is RETURNED, not what is allocated.
 *
 * True incremental allocation accounting inside pdf-lib's parser is not
 * possible from the outside; the input cap plus honest documentation is the
 * technically feasible bound (see README "Limits and honesty").
 */
import { ToolkitError } from '@leviro/toolkit-core';

export interface PdfLimits {
  /** Per-input-file byte cap, checked before parsing. */
  maxFileBytes: number;
  /** Total byte cap across all inputs of a merge, checked before parsing. */
  maxTotalBytes: number;
  /** Maximum number of input documents (merge). */
  maxFiles: number;
  /** Maximum pages in any single document or merge output. */
  maxPages: number;
  /** Maximum size of the returned document, checked after save. */
  maxOutputBytes: number;
  /**
   * Cumulative output cap for a CHUNKED split: after each part is
   * serialized, the running sum of all part sizes is checked against this
   * budget BEFORE the part is retained. `maxOutputBytes` remains the
   * per-part limit. Like `maxOutputBytes`, the check runs AFTER the part's
   * serialization allocated it — serialization is atomic and cannot be
   * interrupted, so the transient peak is "budget + one in-flight part"
   * (see README "Limits and honesty").
   */
  maxTotalOutputBytes: number;
}

export const DEFAULT_PDF_LIMITS: PdfLimits = {
  maxFileBytes: 60 * 1024 * 1024,
  maxTotalBytes: 100 * 1024 * 1024,
  maxFiles: 300,
  maxPages: 10_000,
  maxOutputBytes: 200 * 1024 * 1024,
  // Two per-part budgets: one input file (the split's cap) re-serialised
  // chunk-wise cannot legitimately need more, while leaving room for
  // per-part re-serialization overhead. Generous by design — it is a
  // backstop against runaway aggregate output, not a tight cap.
  maxTotalOutputBytes: 400 * 1024 * 1024,
};

const LIMIT_KEYS = Object.keys(DEFAULT_PDF_LIMITS) as Array<keyof PdfLimits>;

/**
 * Validate a partial limit set into a complete one. Fail-closed on junk:
 * every limit must be a POSITIVE SAFE INTEGER — fractional, unsafe
 * (>= 2^53), Infinity, NaN, zero and negative values are all
 * `INVALID_INPUT`. Every PDF operation resolves its limits through this
 * function, so the rule applies uniformly (acceptance fix: the previous
 * "positive finite number" rule admitted fractions and unsafe integers).
 */
export function resolveLimits(partial?: Partial<PdfLimits>): PdfLimits {
  const resolved: PdfLimits = { ...DEFAULT_PDF_LIMITS };
  if (!partial) return resolved;
  for (const key of LIMIT_KEYS) {
    const value = partial[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `${key} must be a positive safe integer, got ${String(value)}.`,
        { details: { [key]: value } },
      );
    }
    resolved[key] = value;
  }
  return resolved;
}

/** Enforce a byte budget with a typed error. */
export function enforceBytes(
  size: number,
  max: number,
  label: string,
  kind: 'input' | 'output',
): void {
  if (size > max) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      kind === 'input'
        ? `${label} of ${size} bytes exceeds the limit of ${max} bytes.`
        : `${label} of ${size} bytes exceeds the output limit of ${max} bytes.`,
      { details: { size, maxBytes: max, label } },
    );
  }
}

/** Enforce a page budget with a typed error. */
export function enforcePages(pages: number, max: number, label: string): void {
  if (pages > max) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `${label} has ${pages} pages, over the limit of ${max}.`,
      { details: { pages, max, label } },
    );
  }
}
