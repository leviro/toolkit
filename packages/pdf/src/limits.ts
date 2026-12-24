/**
 * Resource budgets for the PDF operations.
 *
 * What these budgets CAN and CANNOT bound, stated plainly:
 *
 * - `maxFileBytes`/`maxTotalBytes` are enforced BEFORE any parsing, on the
 *   declared size. This is the primary allocation bound: pdf-lib parses the
 *   whole document in memory, and no input cap below that can stop an
 *   amplifying structure inside a file that fits under it.
 * - `maxPages` is checked as soon as a document is parsed and BEFORE any
 *   pages are copied or rendered, so operations cannot materialise more than
 *   the budget.
 * - `maxPixels` bounds declared and rendered image pixel counts (`width * height`)
 *   BEFORE pixel buffers or canvases are allocated.
 * - `maxOutputBytes` is checked AFTER `save()` / encoding — the output has
 *   already been allocated by then. It bounds what is RETURNED, not what is
 *   allocated.
 */
import { ToolkitError } from '@leviro/toolkit-core';

export interface PdfLimits {
  /** Per-input-file byte cap, checked before parsing. */
  maxFileBytes: number;
  /** Total byte cap across all inputs of a multi-file operation, checked before parsing. */
  maxTotalBytes: number;
  /** Maximum number of input files (merge / imagesToPdf). */
  maxFiles: number;
  /** Maximum pages in any single document or multi-page output. */
  maxPages: number;
  /** Maximum pixel count (`width * height`) for decoded or rendered page/image rasters. */
  maxPixels: number;
  /** Maximum size of a single returned artifact, checked after encoding/save. */
  maxOutputBytes: number;
  /**
   * Cumulative output cap for multi-part operations (chunked split, multi-page
   * rasterization): after each part is serialized, the running sum of all part
   * sizes is checked against this budget BEFORE the part is retained.
   * `maxOutputBytes` remains the per-part limit.
   */
  maxTotalOutputBytes: number;
  /**
   * Maximum characters of extracted text (`/text-extract`). Bounds text-layer
   * expansion from a small compressed PDF; checked while accumulating page
   * text, before the combined string is built.
   */
  maxTextChars: number;
}

export const DEFAULT_PDF_LIMITS: PdfLimits = {
  maxFileBytes: 60 * 1024 * 1024,
  maxTotalBytes: 100 * 1024 * 1024,
  maxFiles: 300,
  maxPages: 10_000,
  maxPixels: 40_000_000,
  maxOutputBytes: 200 * 1024 * 1024,
  // Two per-part budgets: one input file re-serialised chunk-wise cannot
  // legitimately need more, while leaving room for per-part overhead.
  maxTotalOutputBytes: 400 * 1024 * 1024,
  // Generous plain-text ceiling (~2M characters, roughly a 500-page book)
  // while still bounding a crafted text layer's expansion.
  maxTextChars: 2_000_000,
};

const LIMIT_KEYS = Object.keys(DEFAULT_PDF_LIMITS) as Array<keyof PdfLimits>;

/**
 * Validate an optional positive safe integer parameter, returning `fallback`
 * when `value` is `undefined`. Fails closed with `INVALID_INPUT` on
 * fractional, unsafe (`>= 2^53`), non-finite, zero, or negative numbers.
 */
export function resolvePositiveSafeInt(
  value: number | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${name} must be a positive safe integer, got ${String(value)}.`,
      { details: { [name]: value } },
    );
  }
  return value;
}

/** Validate an options/config object argument, failing closed with INVALID_INPUT. */
export function assertOptionsObject(
  value: unknown,
  required = false,
  message = 'options must be an object.',
): void {
  if (value === undefined && !required) return;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ToolkitError('INVALID_INPUT', message);
  }
}

/**
 * Validate a partial limit set into a complete one. Fail-closed on junk:
 * every limit must be a POSITIVE SAFE INTEGER — fractional, unsafe
 * (>= 2^53), Infinity, NaN, zero and negative values are all
 * `INVALID_INPUT`. Every PDF operation resolves its limits through this
 * function, so the rule applies uniformly.
 */
export function resolveLimits(partial?: Partial<PdfLimits>): PdfLimits {
  assertOptionsObject(partial, false, 'limits must be an object.');
  const resolved: PdfLimits = { ...DEFAULT_PDF_LIMITS };
  if (!partial) return resolved;
  for (const key of LIMIT_KEYS) {
    const value = partial[key];
    if (value === undefined) continue;
    resolved[key] = resolvePositiveSafeInt(value, resolved[key], key);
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
