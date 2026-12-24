/**
 * Line-oriented transforms.
 *
 * The pipeline: trim → case → strip-empty → dedupe → sort, with defaults
 * (dedupe/trim/removeEmpty on, sort/case off) and fixed comparators
 * (`localeCompare` for asc/desc, `length` for len, `.reverse()` for
 * reverse). Line numbering runs last, after every filter.
 *
 * Sorting is STABLE where the engine guarantees it (V8's Array#sort is
 * stable); equal lines deduped by `Set` keep first occurrence.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceOutputChars,
  enforceTextChars,
  formatInvalidValue,
  type LimitsInput,
  requireBooleanOption,
  requireOptionsObject,
  requireString,
  resolveTextLimits,
} from './limits.js';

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
  requireOptionsObject(options, 'transformLines');
  const trim = requireBooleanOption(options?.trim, 'trim', true);
  const removeEmpty = requireBooleanOption(options?.removeEmpty, 'removeEmpty', true);
  const dedupe = requireBooleanOption(options?.dedupe, 'dedupe', true);

  const sort = options?.sort === undefined ? 'none' : options.sort;
  if (typeof sort !== 'string' || !SORTS.includes(sort)) {
    throw new ToolkitError('INVALID_INPUT', `Unknown sort mode: ${formatInvalidValue(sort)}.`, {
      details: { sort, allowed: SORTS },
    });
  }
  const caseMode = options?.case === undefined ? 'none' : options.case;
  if (typeof caseMode !== 'string' || !CASES.includes(caseMode)) {
    throw new ToolkitError('INVALID_INPUT', `Unknown case mode: ${formatInvalidValue(caseMode)}.`, {
      details: { case: caseMode, allowed: CASES },
    });
  }

  const numbering = options?.numberLines;
  let numStart = 1;
  let numSuffix = '. ';
  let useNumbering = false;
  if (numbering !== undefined && numbering !== false) {
    if (
      numbering !== true &&
      (numbering === null || typeof numbering !== 'object' || Array.isArray(numbering))
    ) {
      throw new ToolkitError('INVALID_INPUT', 'numberLines must be a boolean or options object.', {
        details: { type: typeof numbering },
      });
    }
    useNumbering = true;
    numStart = numbering === true || numbering.start === undefined ? 1 : numbering.start;
    if (typeof numStart !== 'number' || !Number.isSafeInteger(numStart) || numStart < 0) {
      throw new ToolkitError('INVALID_INPUT', `numberLines.start must be a non-negative integer.`, {
        details: { start: numStart },
      });
    }
    numSuffix = numbering === true || numbering.suffix === undefined ? '. ' : numbering.suffix;
    if (typeof numSuffix !== 'string') {
      throw new ToolkitError('INVALID_INPUT', 'numberLines.suffix must be a string.', {
        details: { suffix: typeof numSuffix },
      });
    }
  }

  const limits = resolveTextLimits(options?.limits);
  enforceTextChars(text, limits, 'transformLines input');
  if (useNumbering) {
    enforceTextChars(numSuffix, limits, 'transformLines numberLines.suffix');
  }

  let lines = text.split('\n');
  if (lines.length > limits.maxLines) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `transformLines input has ${lines.length} lines, above the limit of ${limits.maxLines}.`,
      { details: { lines: lines.length, maxLines: limits.maxLines } },
    );
  }
  if (trim) lines = lines.map((l) => l.trim());
  if (caseMode === 'lower') lines = lines.map((l) => l.toLowerCase());
  else if (caseMode === 'upper') lines = lines.map((l) => l.toUpperCase());
  if (removeEmpty) lines = lines.filter((l) => l.trim() !== '');
  if (dedupe) lines = [...new Set(lines)];
  if (sort === 'asc') lines = [...lines].sort((a, b) => a.localeCompare(b));
  else if (sort === 'desc') lines = [...lines].sort((a, b) => b.localeCompare(a));
  else if (sort === 'len') lines = [...lines].sort((a, b) => a.length - b.length);
  else if (sort === 'reverse') lines = [...lines].reverse();

  if (useNumbering && lines.length > 0 && numStart > Number.MAX_SAFE_INTEGER - (lines.length - 1)) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      'transformLines line numbering exceeds Number.MAX_SAFE_INTEGER.',
      { details: { start: numStart, lines: lines.length } },
    );
  }

  let outChars = 0;
  const outLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const prefix = useNumbering ? `${numStart + i}${numSuffix}` : '';
    outChars += (i > 0 ? 1 : 0) + prefix.length + line.length;
    enforceOutputChars(outChars, limits, 'transformLines output');
    outLines.push(useNumbering ? `${prefix}${line}` : line);
  }

  return outLines.join('\n');
}
