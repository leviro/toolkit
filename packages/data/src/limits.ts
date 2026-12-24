/**
 * Resource budgets shared by every data API.
 *
 * Callers may raise or lower limits explicitly via `options.limits`, never
 * silently unbounded: a 100 MB JSON, a YAML alias bomb, or a CSV with a
 * million rows must not run to completion (or OOM) in the caller's tab.
 * These defaults are the guard.
 */
import { ToolkitError } from '@leviro/toolkit-core';

export interface DataLimits {
  /** Input string length cap (10 MB default input budget). */
  maxInputChars: number;
  /** Output string length cap, checked BEFORE the final allocation where possible. */
  maxOutputChars: number;
  /** Max object/array nesting levels (JSON values, YAML nodes, XML depth). */
  maxDepth: number;
  /** Max CSV data records (rows below the header). */
  maxRecords: number;
  /** Max CSV header columns. */
  maxColumns: number;
  /**
   * Max node visits when walking a parsed document, counting every occurrence.
   * This is the YAML alias/DAG budget: `a: &x [...]` + `b: [*x,*x]` shares
   * memory but JSON.stringify expands it per occurrence, so the walk counts
   * expansions, not distinct objects — the billion-laughs shape in YAML.
   */
  maxNodes: number;
  /** Max `<!ENTITY>` definitions extracted from an XML DTD. */
  maxEntityDefinitions: number;
  /** Max characters produced by XML entity expansion (billion laughs budget). */
  maxEntityExpansionChars: number;
}

export const DEFAULT_DATA_LIMITS: DataLimits = {
  maxInputChars: 10_000_000,
  maxOutputChars: 50_000_000,
  maxDepth: 256,
  maxRecords: 100_000,
  maxColumns: 10_000,
  maxNodes: 5_000_000,
  maxEntityDefinitions: 1_000,
  maxEntityExpansionChars: 64_000_000,
};

export type LimitsInput = Partial<DataLimits>;

const LIMIT_KEYS = Object.keys(DEFAULT_DATA_LIMITS) as Array<keyof DataLimits>;

/** Format an untrusted value for error messages without invoking `toString`/`valueOf` on objects. */
export function formatInvalidValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint' ||
    typeof value === 'symbol'
  ) {
    return String(value);
  }
  if (typeof value === 'function') return '[function]';
  return '[object]';
}

/** Extract an error message safely without throwing on hostile Error subclasses or non-Error throws. */
export function safeErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    try {
      const message = error.message;
      if (typeof message === 'string') return message;
    } catch {
      return '[Error]';
    }
  }
  return formatInvalidValue(error);
}

/** Reject non-object option bags fail-closed instead of leaking raw TypeErrors. */
export function assertOptionsObject(options: unknown, name = 'options'): void {
  if (
    options !== undefined &&
    (typeof options !== 'object' || options === null || Array.isArray(options))
  ) {
    const kind = options === null ? 'null' : Array.isArray(options) ? 'array' : typeof options;
    throw new ToolkitError('INVALID_INPUT', `${name} must be a plain object, got ${kind}.`);
  }
}

/** Merge caller limits over the defaults, rejecting anything non-integer or non-positive. */
export function resolveLimits(limits?: LimitsInput): DataLimits {
  assertOptionsObject(limits, 'limits');
  const resolved: DataLimits = { ...DEFAULT_DATA_LIMITS };
  if (limits !== undefined) {
    for (const key of LIMIT_KEYS) {
      let hasKey = false;
      let raw: unknown;
      try {
        hasKey = Object.hasOwn(limits, key);
        if (hasKey) raw = (limits as Record<string, unknown>)[key];
      } catch (cause) {
        throw new ToolkitError('INVALID_INPUT', `Could not read limit ${key}.`, { cause });
      }
      if (hasKey) {
        resolved[key] = raw as number;
      }
    }
  }
  for (const key of LIMIT_KEYS) {
    const value = resolved[key];
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value <= 0 ||
      !Number.isFinite(value)
    ) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `limit ${key} must be a positive integer, got ${formatInvalidValue(value)}.`,
        { details: { [key]: value } },
      );
    }
  }
  return resolved;
}

export function enforceInputChars(input: string, limits: DataLimits, format: string): void {
  if (input.length > limits.maxInputChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `${format} input exceeds the limit of ${limits.maxInputChars} characters.`,
      { details: { inputChars: input.length, maxInputChars: limits.maxInputChars } },
    );
  }
}

export function enforceOutputChars(chars: number, limits: DataLimits): void {
  if (chars > limits.maxOutputChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Converted output exceeds the limit of ${limits.maxOutputChars} characters.`,
      { details: { outputChars: chars, maxOutputChars: limits.maxOutputChars } },
    );
  }
}

/** Strip a leading UTF-8 BOM. Fed to the parsers it becomes part of the
 * first header/key — a real bug for Excel-exported CSV (the first column
 * name arrives as "\uFEFFid"). Stripped everywhere. */
export function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

/**
 * Iterative nesting-depth check. Depth counts container levels: a scalar is
 * 0, `{}` is 1, nested objects add 1 each. Iterative on purpose — JSON.parse
 * and the XML parser are iterative in their engines, but a 100k-deep array
 * would blow the stack in any recursive walker here.
 */
export function checkDepth(root: unknown, limits: DataLimits, what: string): void {
  if (root === null || typeof root !== 'object') return;
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 1 }];
  let max = 0;
  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    const { value, depth } = frame;
    if (depth > max) max = depth;
    if (max > limits.maxDepth) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `${what} nests deeper than the limit of ${limits.maxDepth} levels.`,
        { details: { depth: max, maxDepth: limits.maxDepth } },
      );
    }
    if (Array.isArray(value)) {
      try {
        for (const item of value) {
          if (item !== null && typeof item === 'object')
            stack.push({ value: item, depth: depth + 1 });
        }
      } catch (error) {
        throw new ToolkitError(
          'INVALID_INPUT',
          `Could not inspect ${what}: ${safeErrorMessage(error)}`,
        );
      }
    } else if (
      value instanceof Date ||
      value instanceof Uint8Array ||
      value instanceof ArrayBuffer
    ) {
    } else {
      const record = value as Record<string, unknown>;
      try {
        for (const key of Object.keys(record)) {
          const child = record[key];
          if (child !== null && typeof child === 'object')
            stack.push({ value: child, depth: depth + 1 });
        }
      } catch (error) {
        throw new ToolkitError(
          'INVALID_INPUT',
          `Could not inspect ${what}: ${safeErrorMessage(error)}`,
        );
      }
    }
  }
}

/**
 * Iterative node counter that counts EVERY occurrence, so a YAML alias DAG
 * (`b: [*a,*a]` over 30 levels) is counted as expanded — exactly what
 * JSON.stringify and js-yaml's dump will produce. The budget is what makes a
 * 2 KB alias bomb cost more than 5M node visits instead of 200 MB of string.
 */
export function countNodes(root: unknown, limits: DataLimits, what: string): number {
  if (root === null || typeof root !== 'object') return 1;
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 1 }];
  let count = 0;
  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) break;
    const { value, depth } = frame;
    count++;
    if (count > limits.maxNodes) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `${what} expands to more than ${limits.maxNodes} nodes (alias/merge explosion?).`,
        { details: { nodes: count, maxNodes: limits.maxNodes } },
      );
    }
    if (depth > limits.maxDepth) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `${what} nests deeper than the limit of ${limits.maxDepth} levels.`,
        { details: { depth, maxDepth: limits.maxDepth } },
      );
    }
    if (value === null || typeof value !== 'object') continue; // counted above; strings are leaves (Object.keys('42') would otherwise expand into characters)
    if (Array.isArray(value)) {
      try {
        for (const item of value) stack.push({ value: item, depth: depth + 1 });
      } catch (error) {
        throw new ToolkitError(
          'INVALID_INPUT',
          `Could not inspect ${what}: ${safeErrorMessage(error)}`,
        );
      }
    } else if (
      value instanceof Date ||
      value instanceof Uint8Array ||
      value instanceof ArrayBuffer
    ) {
    } else {
      const record = value as Record<string, unknown>;
      try {
        for (const key of Object.keys(record)) stack.push({ value: record[key], depth: depth + 1 });
      } catch (error) {
        throw new ToolkitError(
          'INVALID_INPUT',
          `Could not inspect ${what}: ${safeErrorMessage(error)}`,
        );
      }
    }
  }
  return count;
}
