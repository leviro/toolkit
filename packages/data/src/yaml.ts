/**
 * YAML parsing and dumping via js-yaml, with js-yaml-4.x resolution
 * semantics restored.
 *
 * js-yaml 4.3.0's default `load` schema included merge keys
 * (`<<`), timestamps (→ `Date`), `!!binary`, omap/pairs. js-yaml 5.x dropped
 * them from the default schema; the explicit schema below restores the 4.x
 * behaviour byte-for-byte (16/16 parity corpus — see docs/DEPENDENCY-AUDIT.md,
 * js-yaml@5.6.1 entry). `!!js` tags stay rejected (the safe-schema default
 * both versions share).
 *
 * The alias budget (`countNodes`) is the defense js-yaml never had: anchors
 * plus repeated aliases (`a: &x [...]`, `b: [*x,*x]`, ×30 levels) are a 2 KB
 * input that stringifies to gigabytes. The walk counts expansions, so the
 * bomb costs LIMIT_EXCEEDED instead of the tab's memory.
 */

import { ToolkitError } from '@leviro/toolkit-core';
import {
  binaryTag,
  CORE_SCHEMA,
  mergeTag,
  omapTag,
  pairsTag,
  timestampTag,
  YAMLException,
  dump as yamlDump,
  load as yamlLoad,
} from 'js-yaml';
import {
  assertOptionsObject,
  countNodes,
  enforceInputChars,
  enforceOutputChars,
  type LimitsInput,
  resolveLimits,
  stripBom,
} from './limits.js';

/** js-yaml v5 default + 4.x resolution semantics (merge, Date, binary, omap/pairs). */
const PARITY_SCHEMA = CORE_SCHEMA.withTags(mergeTag, timestampTag, binaryTag, omapTag, pairsTag);

export interface ParseYamlOptions {
  limits?: LimitsInput;
}

/**
 * Parse a single YAML document.
 *
 * @throws ToolkitError `MALFORMED_INPUT` on invalid YAML (js-yaml's message,
 *   including line/column), `LIMIT_EXCEEDED` past the input/node/depth budgets.
 */
export function parseYaml(input: string, options: ParseYamlOptions = {}): unknown {
  if (typeof input !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `input must be a string, got ${typeof input}.`);
  }
  assertOptionsObject(options);
  const limits = resolveLimits(options.limits);
  enforceInputChars(input, limits, 'YAML');
  const text = stripBom(input);
  let value: unknown;
  try {
    value = yamlLoad(text, { schema: PARITY_SCHEMA });
  } catch (error) {
    const message =
      error instanceof YAMLException
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error);
    const details: Record<string, unknown> = {};
    if (error instanceof YAMLException && error.mark) {
      details.line = error.mark.line + 1;
      details.column = error.mark.column + 1;
    }
    throw new ToolkitError('MALFORMED_INPUT', `Invalid YAML: ${message}`, { details });
  }
  countNodes(value, limits, 'YAML document');
  return value;
}

export interface DumpYamlOptions {
  /** Indentation spaces. Default 2 (js-yaml's default). */
  indent?: number;
  limits?: LimitsInput;
}

/**
 * Dump a value to YAML.
 *
 * The node budget runs BEFORE the dump allocates: a value with shared
 * subgraphs (the shape parseYaml produces for anchored documents) expands
 * per occurrence under dump, and that expansion is what gets counted.
 *
 * @throws ToolkitError `LIMIT_EXCEEDED` past the node/output budgets.
 */
export function dumpYaml(value: unknown, options: DumpYamlOptions = {}): string {
  assertOptionsObject(options);
  const limits = resolveLimits(options.limits);
  const indent = options.indent === undefined ? 2 : options.indent;
  if (typeof indent !== 'number' || !Number.isInteger(indent) || indent < 0 || indent > 10) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `indent must be an integer 0–10, got ${String(indent)}.`,
    );
  }
  countNodes(value, limits, 'YAML value');
  let out: string;
  try {
    out = yamlDump(value, { indent });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ToolkitError('PROCESSING_FAILED', `Could not dump YAML: ${message}`);
  }
  enforceOutputChars(out.length, limits);
  return out;
}
