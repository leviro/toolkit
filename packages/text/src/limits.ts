/**
 * Resource budgets shared by the toolkit-text functions.
 *
 * Callers may raise or lower limits explicitly via `options.limits`, never
 * silently unbounded: a 50 MB textarea must not run the LCS diff to a
 * 2.5-billion-cell table (or an OOM) in the caller's tab. These defaults are
 * the guard; the shape mirrors `@leviro/toolkit-data`'s
 * `limits.ts` (positive-safe-integer validation, typed errors).
 */
import { ToolkitError } from '@leviro/toolkit-core';

export interface TextLimits {
  /** Input string length cap, per input string (5 MB default text budget). */
  maxInputChars: number;
  /** Output string length cap, checked after building the result where the
   * algorithm cannot bound growth up front (beautify, HTML generation). */
  maxOutputChars: number;
  /** Max input lines for line-oriented transforms (`transformLines`). */
  maxLines: number;
  /** Max lines PER SIDE for `diffLines`. The LCS table is (n+1)×(m+1) cells,
   * so this is the memory knob: 2 000 per side ≈ 16 MB of Int32 cells. */
  maxLinesPerSide: number;
}

export const DEFAULT_TEXT_LIMITS: TextLimits = {
  maxInputChars: 5_000_000,
  maxOutputChars: 25_000_000,
  maxLines: 200_000,
  maxLinesPerSide: 2_000,
};

export type LimitsInput = Partial<TextLimits>;

const LIMIT_KEYS = Object.keys(DEFAULT_TEXT_LIMITS) as Array<keyof TextLimits>;

/** Merge caller limits over the defaults, rejecting anything non-integer or non-positive. */
export function resolveTextLimits(limits?: LimitsInput): TextLimits {
  if (
    limits !== undefined &&
    (limits === null || typeof limits !== 'object' || Array.isArray(limits))
  ) {
    throw new ToolkitError('INVALID_INPUT', 'limits must be an object.', {
      details: { type: typeof limits },
    });
  }
  const resolved: TextLimits = { ...DEFAULT_TEXT_LIMITS, ...(limits ?? {}) };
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
        `limit ${key} must be a positive safe integer, got ${String(value)}.`,
        { details: { [key]: value } },
      );
    }
  }
  return resolved;
}

/** Reject an over-budget string with `LIMIT_EXCEEDED` (chars counted in UTF-16 units). */
export function enforceTextChars(text: string, limits: TextLimits, what: string): void {
  if (text.length > limits.maxInputChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `${what} exceeds the limit of ${limits.maxInputChars} characters.`,
      { details: { chars: text.length, maxInputChars: limits.maxInputChars } },
    );
  }
}

/** Reject an over-budget output length with `LIMIT_EXCEEDED`. */
export function enforceOutputChars(outputChars: number, limits: TextLimits, what: string): void {
  if (outputChars > limits.maxOutputChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `${what} exceeds the output limit of ${limits.maxOutputChars} characters.`,
      { details: { outputChars, maxOutputChars: limits.maxOutputChars } },
    );
  }
}

/** Validate an optional options object, returning `{}` when omitted. */
export function requireOptionsObject(options: unknown, fnName: string): Record<string, unknown> {
  if (options === undefined) return {};
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new ToolkitError('INVALID_INPUT', `${fnName} options must be an object.`, {
      details: { type: typeof options },
    });
  }
  return options as Record<string, unknown>;
}

/** Validate an optional boolean option, rejecting non-boolean values. */
export function requireBooleanOption(value: unknown, name: string, defaultValue: boolean): boolean {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'boolean') {
    throw new ToolkitError('INVALID_INPUT', `${name} must be a boolean.`, {
      details: { name, type: typeof value },
    });
  }
  return value;
}

export interface LegacyLimitOptions {
  maxChars?: number;
  limits?: LimitsInput;
}

/** Resolve limits for functions accepting either `maxChars` or `limits`. */
export function resolveLegacyLimits(
  options: LegacyLimitOptions | undefined,
  fnName: string,
): TextLimits {
  requireOptionsObject(options, fnName);
  const limits = resolveTextLimits(options?.limits);
  if (options?.maxChars !== undefined) {
    const mc = options.maxChars;
    if (typeof mc !== 'number' || !Number.isSafeInteger(mc) || mc <= 0 || !Number.isFinite(mc)) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `maxChars must be a positive safe integer, got ${String(mc)}.`,
        { details: { maxChars: mc } },
      );
    }
    return {
      ...limits,
      maxInputChars:
        options.limits?.maxInputChars !== undefined ? Math.min(limits.maxInputChars, mc) : mc,
    };
  }
  return limits;
}

/**
 * Validate that a value is a string. A UI-only caller gets strings from
 * `<textarea>` elements and never checks; a toolkit function called from a
 * server or a plugin system can receive anything, and a raw
 * `TypeError: text.split is not a function` is exactly the untyped failure
 * the ToolkitError contract exists to replace.
 */
export function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `${name} must be a string.`, {
      details: { name, type: typeof value },
    });
  }
  return value;
}
