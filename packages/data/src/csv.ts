/**
 * CSV parsing and serialization — Toolbay's hand-rolled state machine,
 * ported verbatim (DataConverter.tsx `csvParse`/`csvSerialize`), plus the
 * budgets and spreadsheet-safety Toolbay never had.
 *
 * No CSV dependency: Toolbay's parser is ~40 lines and is the parity
 * reference (DEPENDENCY-POLICY §2). Its quirks are kept deliberately:
 *
 * - A `"` anywhere outside quotes toggles quoted mode (RFC 4180 says quotes
 *   are only special at field start; `ab"cd,e` parses as one field `abcd`
 *   followed by quoted-mode chaos). Parity over correctness here — documents
 *   converted through Toolbay keep behaving identically.
 * - Rows are dropped when they have a single empty cell (trailing newline
 *   handling), and the first surviving row is the header.
 * - Missing trailing cells become `''`.
 * - Duplicate header names: last value wins (`Object.fromEntries`).
 */
import { ToolkitError } from '@leviro/toolkit-core';
import {
  enforceInputChars,
  enforceOutputChars,
  type LimitsInput,
  resolveLimits,
  stripBom,
} from './limits.js';

export interface ParseCsvOptions {
  /** Single-character field delimiter. Default `,`. */
  delimiter?: string;
  limits?: LimitsInput;
}

/**
 * Parse CSV text into records keyed by the header row.
 *
 * Handles quoted fields, `""` escapes, embedded newlines inside quotes, and
 * `\r\n`/`\r` line endings (normalised to `\n` before parsing, as Toolbay
 * does). A leading BOM is stripped (toolkit fix — Toolbay's first header
 * arrived as `\uFEFFid` for Excel-exported files).
 *
 * @throws ToolkitError `LIMIT_EXCEEDED` past the record/column/input budgets.
 */
export function parseCsv(
  input: string,
  options: ParseCsvOptions = {},
): Array<Record<string, string>> {
  if (typeof input !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `input must be a string, got ${typeof input}.`);
  }
  const limits = resolveLimits(options.limits);
  const delimiter = options.delimiter ?? ',';
  if (delimiter.length !== 1 || delimiter === '\n') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `delimiter must be a single character, got ${JSON.stringify(delimiter)}.`,
    );
  }
  enforceInputChars(input, limits, 'CSV');

  const s = stripBom(input).replace(/\r\n?/g, '\n');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }

  const clean = rows.filter((r) => r.length > 1 || r[0] !== '');
  const header = clean.shift();
  if (!header) return [];
  if (header.length > limits.maxColumns) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `CSV has ${header.length} columns, over the limit of ${limits.maxColumns}.`,
      { details: { columns: header.length, maxColumns: limits.maxColumns } },
    );
  }
  if (clean.length > limits.maxRecords) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `CSV has ${clean.length} records, over the limit of ${limits.maxRecords}.`,
      { details: { records: clean.length, maxRecords: limits.maxRecords } },
    );
  }
  return clean.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

/** Leading characters that turn a spreadsheet cell into a formula (OWASP). */
const FORMULA_START = /^[=+\-@\t\r]/;

export interface SerializeCsvOptions {
  /** Single-character field delimiter. Default `,`. */
  delimiter?: string;
  /** Line ending. Default `\n` (Toolbay parity); `\r\n` for Excel-friendly files. */
  lineEnding?: '\n' | '\r\n';
  /**
   * Prefix formula-triggering cells (`=`, `+`, `-`, `@`, tab, CR) with `'`
   * so Excel/Sheets/Numbers render them as text instead of executing them.
   * DEFAULT ON — a CSV that runs formulas when opened is a delivered attack.
   * Pass `false` for byte-parity with Toolbay's raw output; numeric columns
   * written as `-5` are neutralised to `'-5` under the default, so opt out
   * when the consumer's spreadsheet treats the apostrophe as data.
   */
  neutralizeFormulas?: boolean;
  limits?: LimitsInput;
}

/**
 * Serialize records (or a single object/scalar) to CSV.
 *
 * Toolbay parity: the header row is the union of every record's keys in first-
 * seen order; `null`/`undefined` cells become empty; nested objects/arrays
 * become `JSON.stringify` cells; fields containing `,`, `"`, `\n` (or `\r`,
 * a toolkit fix — a bare CR inside an unquoted field breaks line structure
 * in strict readers) are quoted with `""` escapes.
 */
export function serializeCsv(data: unknown, options: SerializeCsvOptions = {}): string {
  const limits = resolveLimits(options.limits);
  const delimiter = options.delimiter ?? ',';
  if (delimiter.length !== 1 || delimiter === '\n') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `delimiter must be a single character, got ${JSON.stringify(delimiter)}.`,
    );
  }
  const lineEnding = options.lineEnding ?? '\n';
  if (lineEnding !== '\n' && lineEnding !== '\r\n') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `lineEnding must be '\\n' or '\\r\\n', got ${JSON.stringify(lineEnding)}.`,
    );
  }

  const arr = Array.isArray(data) ? data : [data];
  if (arr.length > limits.maxRecords) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `CSV has ${arr.length} records, over the limit of ${limits.maxRecords}.`,
      { details: { records: arr.length, maxRecords: limits.maxRecords } },
    );
  }

  const keys = [
    ...new Set(arr.flatMap((o) => (o && typeof o === 'object' ? Object.keys(o as object) : []))),
  ];
  const neutralize = options.neutralizeFormulas !== false;
  const esc = (v: unknown): string => {
    const raw = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    let str = raw;
    if (neutralize && str.length > 0 && FORMULA_START.test(str.charAt(0))) {
      str = `'${str}`;
    }
    return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };

  const joiner = lineEnding;
  let out: string;
  if (keys.length === 0) {
    out = arr.map((v) => esc(v)).join(joiner);
  } else {
    out = [
      keys.join(delimiter),
      ...arr.map((o) =>
        keys
          .map((k) => esc((o as Record<string, unknown> | null | undefined)?.[k]))
          .join(delimiter),
      ),
    ].join(joiner);
  }
  enforceOutputChars(out.length, limits);
  return out;
}
