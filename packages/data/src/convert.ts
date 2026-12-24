/**
 * convertData — JSON ↔ YAML ↔ CSV ↔ XML.
 *
 * Parses by source format and serializes by target format with these
 * configurations:
 *   json → JSON.parse / JSON.stringify(data, null, 2)
 *   yaml → js-yaml load / dump
 *   csv  → the hand-rolled parser / serializer (see csv.ts)
 *   xml  → XMLParser/Builder with ignoreAttributes:false, '@_' prefix, format:true
 *
 * Lossy edges (documented in the README, pinned by tests):
 * - CSV cells are strings on the way in and `String(v)` on the way out;
 *   nested objects/arrays serialize to CSV as JSON strings.
 * - YAML timestamps become Date objects; JSON-serializing them yields ISO
 *   strings, YAML-dumping them yields YAML timestamps.
 * - XML infers numeric tag values as numbers and encodes attributes as
 *   `@_`-prefixed keys; repeated elements become arrays.
 * - CSV→anything loses the header/row structure's typing entirely.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { parseCsv, serializeCsv, validateCsvDelimiter, validateCsvLineEnding } from './csv.js';
import { parseJsonForConvert } from './json.js';
import {
  assertOptionsObject,
  checkDepth,
  countNodes,
  type DataLimits,
  enforceInputChars,
  enforceOutputChars,
  formatInvalidValue,
  type LimitsInput,
  resolveLimits,
} from './limits.js';
import { parseXml, serializeXml } from './xml.js';
import { dumpYaml, parseYaml } from './yaml.js';

export type DataFormat = 'json' | 'yaml' | 'csv' | 'xml';

const FORMATS: readonly DataFormat[] = ['json', 'yaml', 'csv', 'xml'];

function assertFormat(format: string, which: 'from' | 'to'): DataFormat {
  if (!FORMATS.includes(format as DataFormat)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `Unknown ${which} format ${formatInvalidValue(format)}; expected one of ${FORMATS.join(', ')}.`,
      { details: { [which]: format } },
    );
  }
  return format as DataFormat;
}

export interface ConvertDataOptions {
  /** JSON output indentation. Default 2. */
  indent?: number;
  /** CSV delimiter. Default `,`. */
  delimiter?: string;
  /** CSV line ending. Default `\n`. */
  lineEnding?: '\n' | '\r\n';
  /** CSV formula neutralisation. Default true (spreadsheet-safe). */
  neutralizeFormulas?: boolean;
  /** XML builder pretty-print. Default true. */
  xmlFormat?: boolean;
  /**
   * Wrap the XML output under this root element. Without it the parsed
   * value's own keys are used (arrays serialize as bare `<0>`, `<1>`…
   * roots).
   */
  xmlRootName?: string;
  limits?: LimitsInput;
}

function parseByFormat(
  input: string,
  format: DataFormat,
  limits: DataLimits,
  options: ConvertDataOptions,
): unknown {
  switch (format) {
    case 'json':
      return parseJsonForConvert(input);
    case 'yaml':
      return parseYaml(input, { limits });
    case 'csv':
      return parseCsv(input, { delimiter: options.delimiter, limits });
    case 'xml':
      return parseXml(input, { limits });
  }
}

function serializeByFormat(
  data: unknown,
  format: DataFormat,
  limits: DataLimits,
  options: ConvertDataOptions,
): string {
  switch (format) {
    case 'json': {
      let jsonOut: string | undefined;
      try {
        jsonOut = JSON.stringify(data, null, options.indent ?? 2);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new ToolkitError('PROCESSING_FAILED', `Could not serialize JSON: ${message}`);
      }
      if (jsonOut === undefined) {
        throw new ToolkitError('PROCESSING_FAILED', 'Could not serialize value to JSON.');
      }
      return jsonOut;
    }
    case 'yaml':
      return dumpYaml(data, { limits });
    case 'csv':
      return serializeCsv(data, {
        delimiter: options.delimiter,
        lineEnding: options.lineEnding,
        neutralizeFormulas: options.neutralizeFormulas,
        limits,
      });
    case 'xml':
      return serializeXml(data, {
        format: options.xmlFormat,
        rootName: options.xmlRootName,
        limits,
      });
  }
}

/**
 * Convert a document between JSON, YAML, CSV, and XML.
 *
 * @param input  source document text
 * @param from   source format
 * @param to     target format
 * @throws ToolkitError `INVALID_INPUT` for unknown formats or bad options,
 *   `MALFORMED_INPUT` for unparseable sources, `LIMIT_EXCEEDED` past any
 *   budget (input, output, depth, records, nodes, entity expansion).
 */
export function convertData(
  input: string,
  from: string,
  to: string,
  options: ConvertDataOptions = {},
): string {
  if (typeof input !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `input must be a string, got ${typeof input}.`);
  }
  assertOptionsObject(options);
  const source = assertFormat(from, 'from');
  const target = assertFormat(to, 'to');
  const limits = resolveLimits(options.limits);
  const indent = options.indent === undefined ? 2 : options.indent;
  if (typeof indent !== 'number' || !Number.isInteger(indent) || indent < 0 || indent > 10) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `indent must be an integer 0–10, got ${String(indent)}.`,
    );
  }
  if (options.delimiter !== undefined) validateCsvDelimiter(options.delimiter);
  if (options.lineEnding !== undefined) validateCsvLineEnding(options.lineEnding);
  if (options.neutralizeFormulas !== undefined && typeof options.neutralizeFormulas !== 'boolean') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `neutralizeFormulas must be a boolean, got ${typeof options.neutralizeFormulas}.`,
    );
  }
  if (options.xmlFormat !== undefined && typeof options.xmlFormat !== 'boolean') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `xmlFormat must be a boolean, got ${typeof options.xmlFormat}.`,
    );
  }
  if (
    options.xmlRootName !== undefined &&
    (typeof options.xmlRootName !== 'string' || options.xmlRootName.length === 0)
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `xmlRootName must be a non-empty string, got ${formatInvalidValue(options.xmlRootName)}.`,
    );
  }
  enforceInputChars(input, limits, source.toUpperCase());

  const data = parseByFormat(input, source, limits, options);
  // Same structural budgets the individual parsers enforce, applied to the
  // parsed shape once so a json→yaml conversion gets the YAML node budget too.
  checkDepth(data, limits, `${source.toUpperCase()} value`);
  countNodes(data, limits, `${source.toUpperCase()} value`);

  const out = serializeByFormat(data, target, limits, { ...options, indent });
  enforceOutputChars(out.length, limits);
  return out;
}
