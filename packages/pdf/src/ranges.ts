/**
 * Page-range parsing: `"1,3-5,8"` / `"1:3, 8"` → zero-based page indices.
 *
 * Two modes, pinned by tests:
 *
 * STRICT (default) — accurate validation, as the Toolkit contract requires.
 * Every chunk must be a bare integer or an integer range; anything else is a
 * typed `MALFORMED_INPUT` naming the offending chunk. Out-of-page numbers,
 * reversed ranges (`3-1`), `0`, negatives, signs, and prefix numbers
 * (`"3abc"`) are all errors. Expansion past `maxIndices` is a
 * `LIMIT_EXCEEDED`, not a silent truncation.
 *
 * TOLERANT (`{ strict: false }`) — Toolbay byte-parity. This reproduces
 * Leviro Toolbay's server parsers (`apps/api/src/modules/pdf/pdf.service.ts`
 * `parseRanges` and `apps/api/src/modules/pro/pdf-toolkit/pdf-toolkit.service.ts`
 * `parseRanges`, which are near-identical) EXACTLY, quirks included:
 *
 * - `parseInt` prefix behaviour: `"3abc"` → 3, `" 4 "` → 4.
 * - Invalid chunks are SILENTLY SKIPPED — never an error. `"abc,2"` → [1].
 * - Reversed ranges (`3-1`) and chunks with more than two parts (`1-2-3`)
 *   are silently dropped.
 * - `0` and negatives are silently dropped (only `n >= 1` qualifies).
 * - With `maxIndices`, expansion truncates MID-RANGE and the result may
 *   contain `maxIndices + 1` entries — the Toolbay check is `> limit`, not
 *   `>= limit`. This is a Toolbay bug reproduced deliberately so callers
 *   migrating off it see identical behaviour; strict mode does not have it.
 * - An all-invalid spec yields `[]`, never an error (Toolbay raises its own
 *   400 at the HTTP edge; the toolkit reports the empty result and lets the
 *   caller decide).
 */
import { ToolkitError } from '@leviro/toolkit-core';

export interface PageRangeOptions {
  /** Total number of pages in the document the spec applies to. */
  pageCount: number;
  /**
   * Default `true`: validate every chunk strictly. `false`: Toolbay
   * tolerant semantics (silent skipping, prefix integers, mid-range
   * truncation at `maxIndices`).
   */
  strict?: boolean;
  /**
   * Cap on the number of expanded indices. Unbounded when omitted. Must be
   * a safe integer >= 0 when provided.
   */
  maxIndices?: number;
}

const STRICT_CHUNK = /^(\d+)(?:\s*[-:]\s*(\d+))?$/;

function validatePageCount(pageCount: number): void {
  // Safe integers, not just integers: 2^53+1 and NaN/Infinity must be
  // rejected before they can poison range comparisons or index arithmetic.
  if (!Number.isSafeInteger(pageCount) || pageCount < 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `pageCount must be a non-negative safe integer, got ${String(pageCount)}.`,
      { details: { pageCount } },
    );
  }
}

function validateMaxIndices(maxIndices: number | undefined): void {
  if (maxIndices === undefined) return;
  if (!Number.isSafeInteger(maxIndices) || maxIndices < 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `maxIndices must be a non-negative safe integer or omitted, got ${String(maxIndices)}.`,
      { details: { maxIndices } },
    );
  }
}

export function parsePageRanges(spec: string, options: PageRangeOptions): number[] {
  if (typeof spec !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `spec must be a string, got ${typeof spec}.`);
  }
  const { pageCount } = options;
  validatePageCount(pageCount);
  validateMaxIndices(options.maxIndices);
  const strict = options.strict ?? true;
  return strict
    ? strictParse(spec, pageCount, options.maxIndices)
    : tolerantParse(spec, pageCount, options.maxIndices);
}

function strictParse(spec: string, pageCount: number, maxIndices: number | undefined): number[] {
  if (spec.trim() === '') {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      'The page-range spec is empty. Expected something like "1,3-5" or "1:3, 8".',
    );
  }
  const indices: number[] = [];
  for (const chunk of spec.split(',')) {
    const match = STRICT_CHUNK.exec(chunk.trim());
    if (!match) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `Invalid page-range chunk ${JSON.stringify(chunk)}. Expected a page number (e.g. "4") or a range (e.g. "2-5" or "2:5").`,
        { details: { chunk } },
      );
    }
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (start < 1 || start > pageCount) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `Page ${start} in ${JSON.stringify(chunk)} is outside 1..${pageCount}.`,
        { details: { chunk, page: start, pageCount } },
      );
    }
    if (end < start) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `Range ${JSON.stringify(chunk)} is reversed: it starts at ${start} and ends at ${end}.`,
        { details: { chunk, start, end } },
      );
    }
    if (end > pageCount) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `Page ${end} in ${JSON.stringify(chunk)} is outside 1..${pageCount}.`,
        { details: { chunk, page: end, pageCount } },
      );
    }
    for (let i = start; i <= end; i++) {
      indices.push(i - 1);
      if (maxIndices !== undefined && indices.length > maxIndices) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `The page-range spec expands to more than ${maxIndices} pages.`,
          { details: { expanded: indices.length, maxIndices } },
        );
      }
    }
  }
  return indices;
}

/**
 * Toolbay's parser, reproduced exactly — see the module doc for the quirk
 * list. Do NOT "clean this up" without a migration note: the point is parity.
 */
function tolerantParse(spec: string, pageCount: number, maxIndices: number | undefined): number[] {
  const indices: number[] = [];
  for (const range of spec.split(',')) {
    const parts = range.trim().split(/[-:]/);
    if (parts.length === 1 && parts[0] !== '') {
      const n = Number.parseInt(parts[0] as string, 10);
      if (Number.isInteger(n) && n >= 1 && n <= pageCount) indices.push(n - 1);
    } else if (parts.length === 2) {
      const start = Number.parseInt(parts[0] as string, 10);
      const end = Number.parseInt(parts[1] as string, 10);
      if (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 1 &&
        end <= pageCount &&
        start <= end
      ) {
        for (let i = start; i <= end; i++) {
          indices.push(i - 1);
          // Toolbay's exact truncation: `> limit` lets limit+1 through.
          if (maxIndices !== undefined && indices.length > maxIndices) return indices;
        }
      }
    }
    if (maxIndices !== undefined && indices.length > maxIndices) break;
  }
  return indices;
}
