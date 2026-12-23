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
import { enforceInputChars, type LimitsInput, resolveLimits, stripBom } from './limits.js';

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
  const records: string[][] = [];
  let header: string[] | undefined;
  let row: string[] = [];
  let field = '';
  let q = false;
  let cells = 0;

  // Budgets are enforced INCREMENTALLY while scanning, not after the whole
  // table has been materialised: a hostile CSV must not be able to allocate
  // its way past maxColumns/maxRecords/maxNodes before the first check runs.
  // The row filter (a lone empty cell is a trailing-newline artefact) and the
  // header = first surviving row rule keep Toolbay's exact final semantics.
  const finishRow = (): void => {
    row.push(field);
    field = '';
    if (row.length === 1 && row[0] === '') {
      row = [];
      return;
    }
    if (row.length > limits.maxColumns) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `CSV has a row with ${row.length} columns, over the limit of ${limits.maxColumns}.`,
        { details: { columns: row.length, maxColumns: limits.maxColumns } },
      );
    }
    // Charge the EXPANDED cell count, not the raw row length: every record
    // is materialised as one entry per HEADER column (missing trailing cells
    // become ''), so a table of short rows would otherwise slip past
    // maxNodes while its records expand to header.length cells each.
    // (Acceptance fix. Columns beyond the header are dropped by the
    // expansion and are bounded by maxColumns at scan time.)
    cells += header === undefined ? row.length : header.length;
    if (cells > limits.maxNodes) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `CSV expands to more than ${limits.maxNodes} cells (maxNodes).`,
        { details: { cells, maxNodes: limits.maxNodes } },
      );
    }
    if (header === undefined) {
      header = row;
    } else {
      if (records.length >= limits.maxRecords) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `CSV has more than ${limits.maxRecords} records.`,
          { details: { records: records.length + 1, maxRecords: limits.maxRecords } },
        );
      }
      records.push(row);
    }
    row = [];
  };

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
      finishRow();
    } else field += c;
  }
  if (field !== '' || row.length) finishRow();

  const hdr = header;
  if (hdr === undefined) return [];
  return records.map((r) => Object.fromEntries(hdr.map((h, i) => [h, r[i] ?? ''])));
}

/** Leading characters that turn a spreadsheet cell into a formula (OWASP). */
const FORMULA_START = /^[=+\-@\t\r]/;

export interface SerializeCsvOptions {
  /** Single-character field delimiter. Default `,`. */
  delimiter?: string;
  /** Line ending. Default `\n` (Toolbay parity); `\r\n` for Excel-friendly files. */
  lineEnding?: '\n' | '\r\n';
  /**
   * Prefix formula-triggering cells and headers (`=`, `+`, `-`, `@`, tab, CR)
   * with `'` so Excel/Sheets/Numbers render them as text instead of
   * executing them. DEFAULT ON — a CSV that runs formulas when opened is a
   * delivered attack, and the header row is no exception. Pass `false` for
   * byte-parity with Toolbay's raw output; numeric columns written as `-5`
   * are neutralised to `'-5` under the default, so opt out when the
   * consumer's spreadsheet treats the apostrophe as data.
   */
  neutralizeFormulas?: boolean;
  limits?: LimitsInput;
}

/**
 * Serialize records (or a single object/scalar) to CSV.
 *
 * Toolbay parity: the header row is the union of every record's keys in
 * first-seen order; `null`/`undefined` cells become empty; nested
 * objects/arrays become `JSON.stringify` cells; fields containing the
 * delimiter, `"`, `\n` or `\r` (the bare CR is a toolkit fix — it breaks line
 * structure in strict readers) are quoted with `""` escapes.
 *
 * Toolkit additions beyond Toolbay: headers go through the SAME escaping and
 * formula neutralisation as values (a key of `=CMD()` is a formula like any
 * other cell, and a key containing the delimiter would corrupt the header
 * row); the quote set is delimiter-aware; and the output budget is charged
 * per cell DURING construction — `JSON.stringify` of a nested object can
 * amplify far past the input size, and build-then-check would allocate the
 * whole amplified string before any limit ran.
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
  if (keys.length > limits.maxColumns) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `CSV has ${keys.length} columns, over the limit of ${limits.maxColumns}.`,
      { details: { columns: keys.length, maxColumns: limits.maxColumns } },
    );
  }

  const neutralize = options.neutralizeFormulas !== false;
  // Delimiter-aware quote set: a custom delimiter must force quoting (a `;`
  // delimiter with a value containing `;` would otherwise corrupt the
  // structure), and the literal `,` is only special under the default.
  const needsQuote = (str: string): boolean =>
    str.includes('"') || str.includes('\n') || str.includes('\r') || str.includes(delimiter);

  let produced = 0;
  const charge = (n: number): void => {
    produced += n;
    if (produced > limits.maxOutputChars) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `CSV output exceeds the limit of ${limits.maxOutputChars} characters.`,
        { details: { outputChars: produced, maxOutputChars: limits.maxOutputChars } },
      );
    }
  };

  const esc = (v: unknown): string => {
    const raw = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    let str = raw;
    if (neutralize && str.length > 0 && FORMULA_START.test(str.charAt(0))) {
      str = `'${str}`;
    }
    const out = needsQuote(str) ? `"${str.replace(/"/g, '""')}"` : str;
    charge(out.length);
    return out;
  };

  const lineFor = (get: (key: string) => unknown): string => {
    let line = '';
    for (let idx = 0; idx < keys.length; idx++) {
      if (idx > 0) {
        line += delimiter;
        charge(delimiter.length);
      }
      line += esc(get(keys[idx] as string));
    }
    return line;
  };

  const joiner = lineEnding;
  const lines: string[] = [];
  if (keys.length === 0) {
    for (const v of arr) lines.push(esc(v));
  } else {
    lines.push(lineFor((k) => k)); // header row: escaped + neutralised like any cell
    for (const o of arr) {
      lines.push(lineFor((k) => (o as Record<string, unknown> | null | undefined)?.[k]));
    }
  }
  if (lines.length > 1) charge((lines.length - 1) * joiner.length);
  return lines.join(joiner);
}
