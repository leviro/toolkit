/**
 * JSON formatting, validation, and TypeScript interface generation.
 *
 * Behavioral parity with Toolbay's JsonFormatter (validate + format/minify via
 * `JSON.parse` → `JSON.stringify(parsed, null, spaces)`) and JsonToTypescript
 * (the interface generator ported verbatim, including its `singular`/`pascal`/
 * `safeKey` heuristics and interface deduplication). Toolkit additions: BOM
 * stripping, input/output/depth budgets (Toolbay had none — its own risk note
 * was "deeply nested objects recursion limit"), and typed errors instead of
 * React-state error strings.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  checkDepth,
  type DataLimits,
  enforceInputChars,
  enforceOutputChars,
  type LimitsInput,
  resolveLimits,
  stripBom,
} from './limits.js';

export interface FormatJsonOptions {
  /** Indentation spaces. Default 2 (Toolbay's default). */
  indent?: number;
  /** Single-line output; shorthand for `indent: 0`. Default false. */
  minify?: boolean;
  limits?: LimitsInput;
}

/**
 * Parse JSON with a BOM strip and a ToolkitError wrap of the SyntaxError.
 * Exported for convert.ts (shared parse path = shared error semantics).
 */
export function parseJsonForConvert(input: string): unknown {
  const text = stripBom(input);
  try {
    return JSON.parse(text);
  } catch (error) {
    const details: Record<string, unknown> = {};
    const message = error instanceof Error ? error.message : String(error);
    // V8 appends "at position N" and (Node ≥20.12 / Chrome) "(line X column Y)".
    const line = /\(line (\d+) column (\d+)\)/.exec(message);
    if (line) {
      details.line = Number(line[1]);
      details.column = Number(line[2]);
    } else {
      const pos = /at position (\d+)/.exec(message);
      if (pos) {
        const index = Math.min(Number(pos[1]), text.length);
        const before = text.slice(0, index);
        details.position = index;
        details.line = before.split('\n').length;
        details.column = index - before.lastIndexOf('\n');
      }
    }
    throw new ToolkitError('MALFORMED_INPUT', `Invalid JSON: ${message}`, { details });
  }
}

/**
 * Format (pretty-print) or minify a JSON string.
 *
 * @throws ToolkitError `MALFORMED_INPUT` on invalid JSON (with line/column in
 *   `details` when V8 provides them), `LIMIT_EXCEEDED` on the input/output/
 *   depth budgets, `INVALID_INPUT` on a bad `indent`.
 */
export function formatJson(input: string, options: FormatJsonOptions = {}): string {
  if (typeof input !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `input must be a string, got ${typeof input}.`);
  }
  const limits = resolveLimits(options.limits);
  const spaces = options.minify ? 0 : (options.indent ?? 2);
  if (!Number.isInteger(spaces) || spaces < 0 || spaces > 10) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `indent must be an integer 0–10, got ${String(spaces)}.`,
    );
  }
  enforceInputChars(input, limits, 'JSON');
  const parsed = parseJsonForConvert(input);
  checkDepth(parsed, limits, 'JSON');
  const out = JSON.stringify(parsed, null, spaces);
  enforceOutputChars(out.length, limits);
  return out;
}

export type JsonValidation =
  { valid: true; value: unknown } | { valid: false; error: string; line?: number; column?: number };

/**
 * Validate JSON without throwing on malformed input — the verdict is the
 * return value, which is what a form UI needs. Resource limits still throw
 * (`LIMIT_EXCEEDED`): they are guard rails, not data verdicts. Structural
 * problems (including exceeding `maxDepth`) come back as `{ valid: false }`.
 */
export function validateJson(
  input: string,
  options: { limits?: LimitsInput } = {},
): JsonValidation {
  if (typeof input !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `input must be a string, got ${typeof input}.`);
  }
  const limits = resolveLimits(options.limits);
  enforceInputChars(input, limits, 'JSON');
  const text = stripBom(input);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const line = /\(line (\d+) column (\d+)\)/.exec(message);
    if (line) {
      return { valid: false, error: message, line: Number(line[1]), column: Number(line[2]) };
    }
    return { valid: false, error: message };
  }
  try {
    checkDepth(value, limits, 'JSON');
  } catch (error) {
    return { valid: false, error: error instanceof Error ? error.message : String(error) };
  }
  return { valid: true, value };
}

// ── JSON → TypeScript interfaces (Toolbay JsonToTypescript, verbatim) ────────

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const pascal = (s: string) =>
  s
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .map(cap)
    .join('') || 'Item';
const singular = (s: string) => (s.endsWith('s') && s.length > 1 ? s.slice(0, -1) : s);
const safeKey = (k: string) => (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k));

interface TsContext {
  interfaces: Map<string, string>;
  order: string[];
  /** Running declaration size, charged as interfaces are added. */
  chars: number;
}

function tsType(
  value: unknown,
  name: string,
  ctx: TsContext,
  limits: DataLimits,
  depth: number,
): string {
  if (depth > limits.maxDepth) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `JSON nests deeper than the limit of ${limits.maxDepth} levels.`,
      { details: { depth, maxDepth: limits.maxDepth } },
    );
  }
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (value.length === 0) return 'unknown[]';
    const itemName = singular(name);
    const types = Array.from(
      new Set(value.map((v) => tsType(v, itemName, ctx, limits, depth + 1))),
    );
    return `${types.length === 1 ? types[0] : `(${types.join(' | ')})`}[]`;
  }
  if (typeof value === 'object') {
    const iName = pascal(name);
    const body = Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => {
        const optional = v === null ? '?' : '';
        return `  ${safeKey(k)}${optional}: ${tsType(v, k, ctx, limits, depth + 1)};`;
      })
      .join('\n');
    const decl = `export interface ${iName} {\n${body || '  [key: string]: unknown;'}\n}`;
    // Deduplicate identical shapes under the same name.
    if (!ctx.interfaces.has(iName)) {
      // Charge the output budget as declarations are added — a sample with
      // 100k distinct keys produces 100k interfaces, and build-then-check
      // would allocate the whole generated file before any limit ran.
      ctx.chars += decl.length + 2; // +2: blank-line separator between decls
      if (ctx.chars > limits.maxOutputChars) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Generated TypeScript exceeds the limit of ${limits.maxOutputChars} characters.`,
          { details: { outputChars: ctx.chars, maxOutputChars: limits.maxOutputChars } },
        );
      }
      ctx.interfaces.set(iName, decl);
      ctx.order.push(iName);
    }
    return iName;
  }
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  return 'string';
}

export interface JsonToTypeScriptOptions {
  /** Name for the root type. Default 'Root'. */
  rootName?: string;
  limits?: LimitsInput;
}

/**
 * Generate TypeScript interface declarations from a JSON sample.
 *
 * Port of Toolbay's `JsonToTypescript` logic: interfaces are deduplicated by
 * PascalCase name, array item names are naively singularised (trailing 's'
 * dropped), non-identifier keys are JSON-quoted, `null` members become
 * optional, empty arrays become `unknown[]`, and scalars map to
 * number/boolean/string. A sample without objects/arrays yields a single
 * `export type` alias.
 *
 * @throws ToolkitError `MALFORMED_INPUT` on invalid JSON, `LIMIT_EXCEEDED`
 *   past the depth or output budgets (the output budget is charged as
 *   interfaces are generated, so an amplifying sample stops instead of
 *   allocating a giant file).
 */
export function jsonToTypeScript(input: string, options: JsonToTypeScriptOptions = {}): string {
  if (typeof input !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `input must be a string, got ${typeof input}.`);
  }
  const limits = resolveLimits(options.limits);
  enforceInputChars(input, limits, 'JSON');
  const parsed = parseJsonForConvert(input);
  const rootName = options.rootName || 'Root';
  const ctx: TsContext = { interfaces: new Map(), order: [], chars: 0 };
  const root = tsType(parsed, rootName, ctx, limits, 1);
  let out: string;
  if (!ctx.order.length) {
    out = `export type ${pascal(rootName)} = ${root};`;
  } else {
    // Emit root interface last for readability.
    const rootPascal = pascal(rootName);
    const ordered = [
      ...ctx.order.filter((n) => n !== rootPascal),
      ...(ctx.order.includes(rootPascal) ? [rootPascal] : []),
    ];
    out = ordered.map((n) => ctx.interfaces.get(n)).join('\n\n');
  }
  // Safety net for anything the per-declaration charge cannot see (e.g. a
  // caller-supplied `rootName` of unbounded length).
  enforceOutputChars(out.length, limits);
  return out;
}
