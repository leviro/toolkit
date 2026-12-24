/**
 * JSON formatting, validation, and TypeScript interface generation.
 *
 * Validation plus format/minify via `JSON.parse` →
 * `JSON.stringify(parsed, null, spaces)`, and an interface generator with
 * `singular`/`pascal`/`safeKey` heuristics and interface deduplication.
 * Budgets: BOM stripping, input/output/depth budgets, and typed errors.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  assertOptionsObject,
  checkDepth,
  type DataLimits,
  enforceInputChars,
  enforceOutputChars,
  type LimitsInput,
  resolveLimits,
  stripBom,
} from './limits.js';

export interface FormatJsonOptions {
  /** Indentation spaces. Default 2. */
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
  assertOptionsObject(options);
  const limits = resolveLimits(options.limits);
  if (options.minify !== undefined && typeof options.minify !== 'boolean') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `minify must be a boolean, got ${typeof options.minify}.`,
    );
  }
  if (
    options.indent !== undefined &&
    (typeof options.indent !== 'number' ||
      !Number.isInteger(options.indent) ||
      options.indent < 0 ||
      options.indent > 10)
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `indent must be an integer 0–10, got ${String(options.indent)}.`,
    );
  }
  const spaces = options.minify ? 0 : (options.indent ?? 2);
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
  assertOptionsObject(options);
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

// ── JSON → TypeScript interfaces ────────

const TS_RESERVED = new Set([
  'any',
  'as',
  'asserts',
  'async',
  'await',
  'bigint',
  'boolean',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'infer',
  'instanceof',
  'interface',
  'intrinsic',
  'is',
  'keyof',
  'let',
  'module',
  'namespace',
  'never',
  'null',
  'number',
  'object',
  'out',
  'override',
  'package',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'satisfies',
  'static',
  'string',
  'super',
  'switch',
  'symbol',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'unique',
  'unknown',
  'using',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const pascal = (s: string, fallback = 'Item'): string => {
  const words = s
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let name = words.map(cap).join('');
  if (!name) name = fallback;
  if (/^[0-9]/.test(name)) name = `T${name}`;
  if (TS_RESERVED.has(name) || !/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name)) {
    name = `${name}Type`;
  }
  return name;
};

const singular = (s: string): string => (s.endsWith('s') && s.length > 1 ? s.slice(0, -1) : s);

const safeKey = (k: string): string =>
  /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k)
    ? k
    : JSON.stringify(k)
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');

interface TsContext {
  shapeToName: Map<string, string>;
  usedNames: Set<string>;
  interfaces: Map<string, string>;
  order: string[];
  /** Running declaration size, charged as interfaces and root type are added. */
  chars: number;
  reservedRootName: string;
}

function allocateInterfaceName(
  baseName: string,
  canonicalShape: string,
  body: string,
  ctx: TsContext,
  limits: DataLimits,
  isRoot: boolean,
): string {
  const shapeKey = `${baseName}\0${canonicalShape}`;
  const existing = ctx.shapeToName.get(shapeKey);
  if (existing && (!isRoot || existing === ctx.reservedRootName)) {
    return existing;
  }

  let candidate = baseName;
  let suffix = 2;
  while (ctx.usedNames.has(candidate) || (!isRoot && candidate === ctx.reservedRootName)) {
    candidate = `${baseName}${suffix}`;
    suffix++;
  }

  const decl = `export interface ${candidate} {\n${body || '  [key: string]: unknown;'}\n}`;
  // Charge the output budget as declarations are added — a sample with many
  // distinct shapes stops immediately instead of allocating the whole output.
  ctx.chars += (ctx.order.length > 0 ? 2 : 0) + decl.length;
  if (ctx.chars > limits.maxOutputChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Generated TypeScript exceeds the limit of ${limits.maxOutputChars} characters.`,
      { details: { outputChars: ctx.chars, maxOutputChars: limits.maxOutputChars } },
    );
  }

  ctx.usedNames.add(candidate);
  ctx.shapeToName.set(shapeKey, candidate);
  ctx.interfaces.set(candidate, decl);
  ctx.order.push(candidate);
  return candidate;
}

function tsType(
  value: unknown,
  name: string,
  ctx: TsContext,
  limits: DataLimits,
  isRoot: boolean,
): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (value.length === 0) return 'unknown[]';
    let itemName = singular(name);
    if (isRoot && pascal(itemName, 'Item') === ctx.reservedRootName) {
      itemName = `${ctx.reservedRootName}Item`;
    }
    const types = Array.from(new Set(value.map((v) => tsType(v, itemName, ctx, limits, false))));
    return `${types.length === 1 ? types[0] : `(${types.join(' | ')})`}[]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const resolved: Array<[string, string, string]> = [];
    const lines: string[] = [];
    for (const [k, v] of entries) {
      const optional = v === null ? '?' : '';
      const propType = tsType(v, k, ctx, limits, false);
      resolved.push([k, optional, propType]);
      lines.push(`  ${safeKey(k)}${optional}: ${propType};`);
    }
    const canonicalShape =
      resolved.length === 0
        ? '{}'
        : [...resolved]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, opt, t]) => `${JSON.stringify(k)}${opt}:${t}`)
            .join('|');
    const baseName = isRoot ? ctx.reservedRootName : pascal(name, 'Item');
    return allocateInterfaceName(baseName, canonicalShape, lines.join('\n'), ctx, limits, isRoot);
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
 * Generate TypeScript interface and type declarations from a JSON sample.
 *
 * Identical shapes sharing a base PascalCase name are deduplicated regardless
 * of property order; distinct shapes with colliding names are disambiguated
 * deterministically. Array item names are naively singularised (trailing 's'
 * dropped), non-identifier keys are escaped as string literals, `null` members
 * become optional, empty arrays become `unknown[]`, and root arrays or scalars
 * emit `export type <Root> = ...`.
 *
 * @throws ToolkitError `INVALID_INPUT` on non-string input/rootName,
 *   `MALFORMED_INPUT` on invalid JSON, `LIMIT_EXCEEDED` past the depth or
 *   output budgets (the output budget is charged as declarations are
 *   generated, so an amplifying sample stops instead of allocating a giant file).
 */
export function jsonToTypeScript(input: string, options: JsonToTypeScriptOptions = {}): string {
  if (typeof input !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `input must be a string, got ${typeof input}.`);
  }
  assertOptionsObject(options);
  if (options.rootName !== undefined && typeof options.rootName !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `rootName must be a string, got ${typeof options.rootName}.`,
    );
  }
  const limits = resolveLimits(options.limits);
  enforceInputChars(input, limits, 'JSON');
  const parsed = parseJsonForConvert(input);
  checkDepth(parsed, limits, 'JSON');

  const rawRootName = options.rootName || 'Root';
  const rootTypeName = pascal(rawRootName, 'Root');
  const ctx: TsContext = {
    shapeToName: new Map(),
    usedNames: new Set(),
    interfaces: new Map(),
    order: [],
    chars: 0,
    reservedRootName: rootTypeName,
  };
  const isObjectRoot = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  const root = tsType(parsed, rawRootName, ctx, limits, true);

  let out: string;
  if (isObjectRoot) {
    out = ctx.order.map((n) => ctx.interfaces.get(n)).join('\n\n');
  } else {
    const rootDecl = `export type ${rootTypeName} = ${root};`;
    ctx.chars += (ctx.order.length > 0 ? 2 : 0) + rootDecl.length;
    if (ctx.chars > limits.maxOutputChars) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Generated TypeScript exceeds the limit of ${limits.maxOutputChars} characters.`,
        { details: { outputChars: ctx.chars, maxOutputChars: limits.maxOutputChars } },
      );
    }
    out =
      ctx.order.length > 0
        ? `${ctx.order.map((n) => ctx.interfaces.get(n)).join('\n\n')}\n\n${rootDecl}`
        : rootDecl;
  }
  enforceOutputChars(out.length, limits);
  return out;
}
