/**
 * Line-oriented transforms.
 *
 * The pipeline order and every step are a port of Toolbay's `LineTools.tsx`
 * (see PROVENANCE.md): trim → case → strip-empty → dedupe → sort, with the
 * component's defaults (dedupe/trim/removeEmpty on, sort/case off) and its
 * exact comparators (`localeCompare` for asc/desc, `length` for len,
 * `.reverse()` for reverse). Line numbering is new in Toolkit — the
 * component's inventory line promises it but the component itself has no
 * such control — and runs last, after every filter.
 *
 * Sorting is STABLE where the engine guarantees it (V8's Array#sort is
 * stable), matching the component; equal lines deduped by `Set` keep first
 * occurrence, also matching.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { enforceTextChars, type LimitsInput, requireString, resolveTextLimits } from './limits.js';

export type LineSort = 'none' | 'asc' | 'desc' | 'len' | 'reverse';
export type LineCase = 'none' | 'lower' | 'upper';

export interface NumberLinesOptions {
  /** First line number. Default 1. */
  start?: number;
  /** Text appended to the number, e.g. `'. '` or `') '`. Default `'. '`. */
  suffix?: string;
}

export interface TransformLinesOptions {
  /** Trim whitespace around each line. Default true (component default). */
  trim?: boolean;
  /** Drop lines that are empty (or whitespace-only, after trim). Default true. */
  removeEmpty?: boolean;
  /** Drop duplicate lines, keeping the first occurrence. Default true. */
  dedupe?: boolean;
  /** Sort mode. Default 'none'. `len` sorts by line LENGTH ascending, as in
   * the component — there is no numeric-value sort there either. */
  sort?: LineSort;
  /** Per-line case fold. Default 'none'. */
  case?: LineCase;
  /** Prefix each output line with its number (`1. text`). Off by default. */
  numberLines?: NumberLinesOptions | boolean;
  limits?: LimitsInput;
}

const SORTS: LineSort[] = ['none', 'asc', 'desc', 'len', 'reverse'];
const CASES: LineCase[] = ['none', 'lower', 'upper'];

/**
 * Clean and transform a block of text line by line.
 *
 * Input is split on `\n` exactly like the component (a lone `\r` stays part
 * of the line). Returns the transformed lines joined with `\n`; empty input
 * yields empty output, as there.
 */
export function transformLines(text: string, options?: TransformLinesOptions): string {
  requireString(text, 'text');
  const sort = options?.sort ?? 'none';
  if (!SORTS.includes(sort)) {
    throw new ToolkitError('INVALID_INPUT', `Unknown sort mode: ${String(sort)}.`, {
      details: { sort, allowed: SORTS },
    });
  }
  const caseMode = options?.case ?? 'none';
  if (!CASES.includes(caseMode)) {
    throw new ToolkitError('INVALID_INPUT', `Unknown case mode: ${String(caseMode)}.`, {
      details: { case: caseMode, allowed: CASES },
    });
  }

  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'transformLines input');

  let lines = text.split('\n');
  if (lines.length > limits.maxLines) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `transformLines input has ${lines.length} lines, above the limit of ${limits.maxLines}.`,
      { details: { lines: lines.length, maxLines: limits.maxLines } },
    );
  }
  if (options?.trim !== false) lines = lines.map((l) => l.trim());
  if (caseMode === 'lower') lines = lines.map((l) => l.toLowerCase());
  else if (caseMode === 'upper') lines = lines.map((l) => l.toUpperCase());
  if (options?.removeEmpty !== false) lines = lines.filter((l) => l.trim() !== '');
  if (options?.dedupe !== false) lines = [...new Set(lines)];
  if (sort === 'asc') lines = [...lines].sort((a, b) => a.localeCompare(b));
  else if (sort === 'desc') lines = [...lines].sort((a, b) => b.localeCompare(a));
  else if (sort === 'len') lines = [...lines].sort((a, b) => a.length - b.length);
  else if (sort === 'reverse') lines = [...lines].reverse();

  const numbering = options?.numberLines;
  if (numbering !== undefined && numbering !== false) {
    const start = numbering === true ? 1 : (numbering.start ?? 1);
    if (!Number.isSafeInteger(start) || start < 0) {
      throw new ToolkitError('INVALID_INPUT', `numberLines.start must be a non-negative integer.`, {
        details: { start },
      });
    }
    const suffix = numbering === true ? '. ' : (numbering.suffix ?? '. ');
    if (typeof suffix !== 'string') {
      throw new ToolkitError('INVALID_INPUT', 'numberLines.suffix must be a string.', {
        details: { suffix: typeof suffix },
      });
    }
    lines = lines.map((l, i) => `${start + i}${suffix}${l}`);
  }

  const output = lines.join('\n');
  if (output.length > limits.maxOutputChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `transformLines output exceeds the limit of ${limits.maxOutputChars} characters.`,
      { details: { chars: output.length, maxOutputChars: limits.maxOutputChars } },
    );
  }
  return output;
}
