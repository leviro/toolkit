/**
 * Safe XLSX parsing and typed XLSX generation.
 *
 * Design decision (docs/DEPENDENCY-AUDIT.md): Toolbay's spreadsheet utility
 * used `exceljs`, whose transitive `unzipper` carries a Zip Slip advisory and
 * whose package is ~1.5 MB. The approved fallback — a minimal OOXML reader and
 * writer over `fflate` (MIT, ~8 KB, no advisories) with `@leviro/toolkit-core`'s
 * central-directory guards — is what ships here. The guards are load-bearing:
 * `assertOfficeArchive` inspects the ZIP central directory (ratio, entry
 * count, entry sizes, Zip Slip paths, ZIP64) BEFORE a single byte is
 * decompressed, so a spreadsheet bomb costs one rejected request.
 *
 * Reader scope (honest, stated rather than hidden):
 * - First worksheet by default; other sheets selectable by name or index.
 * - Cell values are coerced to strings with Toolbay's `cellToString`
 *   semantics: shared/inline strings, formula cached results, booleans,
 *   numbers, and date-formatted cells converted from Excel serials to
 *   `YYYY-MM-DD` (time-of-day discarded, matching Toolbay).
 * - Date detection uses `styles.xml` number formats (built-in date IDs and
 *   custom formats containing date/time tokens). Unformatted serials stay
 *   numbers — a cell with no format carries no date intent.
 * - No styles, charts, merged-cell expansion, or workbook-level formulas:
 *   this reads VALUES, which is what the extracted Toolbay tools consumed.
 *
 * CSV is deliberately NOT re-implemented here — `@leviro/toolkit-data` owns
 * `parseCsv`/`serializeCsv` with the same formula-neutralisation contract.
 */
import {
  assertOfficeArchive,
  type BinaryInput,
  ToolkitError,
  throwIfAborted,
  toUint8Array,
  XLSX_REQUIRED_ENTRIES,
} from '@leviro/toolkit-core';
import { strToU8, unzipSync, zipSync } from 'fflate';
import {
  type DocumentLimits,
  escapeXml,
  type LimitsInput,
  neutralizeFormula,
  resolveLimits,
  stripBom,
} from './limits.js';

export interface ParseXlsxOptions {
  limits?: LimitsInput;
  signal?: AbortSignal;
  /** Worksheet to read: 0-based index or sheet name. Default: first sheet. */
  sheet?: number | string;
}

export interface ParsedSheet {
  /** Header names of the first row (trimmed, empties skipped, first position wins). */
  columns: string[];
  /** Data rows keyed by column name; missing cells are ''. */
  rows: Array<Record<string, string>>;
  /** Every worksheet name in the workbook, in order. */
  sheetNames: string[];
}

export interface BuildXlsxOptions {
  /**
   * Prefix formula-triggering cells (`=`, `+`, `-`, `@`, tab, CR) with `'`
   * so spreadsheet apps render them as text. DEFAULT ON — a generated XLSX
   * whose cells execute formulas when opened is the injection the
   * toolkit-data CSV serializer already neutralises.
   */
  neutralizeFormulas?: boolean;
  /** Worksheet name. Default `Sheet1`. Sanitised (Excel forbids `[]:*?/\` and >31 chars). */
  sheetName?: string;
  limits?: LimitsInput;
  signal?: AbortSignal;
}

/* ------------------------------------------------------------------ *
 * Parsing
 * ------------------------------------------------------------------ */

/** Built-in numFmtIds Excel treats as date/time (subset actually emitted by writers). */
const BUILTIN_DATE_FMT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
  52, 53, 54, 55, 56, 57,
]);

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        break;
    }
    const codePoint =
      entity[1] === 'x'
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10);
    if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return whole;
    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return whole;
    }
  });
}

function attr(tag: string, name: string): string | undefined {
  const match = new RegExp(`${name}="([^"]*)"`).exec(tag);
  return match?.[1];
}

/** "AB12" → 27 (0-based column). Returns -1 for a malformed ref. */
function columnFromRef(ref: string): number {
  let column = 0;
  let sawLetter = false;
  for (const ch of ref) {
    if (ch >= 'A' && ch <= 'Z') {
      column = column * 26 + (ch.charCodeAt(0) - 64);
      sawLetter = true;
    } else if (ch >= 'a' && ch <= 'z') {
      column = column * 26 + (ch.charCodeAt(0) - 96);
      sawLetter = true;
    } else {
      break;
    }
  }
  return sawLetter && column > 0 ? column - 1 : -1;
}

/**
 * Excel 1900 serial → `YYYY-MM-DD`. The 1900 leap-year bug means serials
 * below 60 and above 60 use different epochs (serial 60 is the phantom
 * 1900-02-29 that never existed); the >60 path is the one real files hit.
 * Returns null for values outside the representable date range.
 */
function serialToIsoDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  const dayMs = 86_400_000;
  const epoch = serial > 60 ? Date.UTC(1899, 11, 30) : Date.UTC(1900, 0, 1);
  const offsetDays = serial > 60 ? serial : serial - 1;
  const ms = epoch + offsetDays * dayMs;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime()) || date.getUTCFullYear() > 9999) return null;
  return date.toISOString().slice(0, 10);
}

interface SheetInfo {
  name: string;
  /** Path inside the ZIP, normalised to no leading slash. */
  path: string;
}

function parseWorkbook(xml: string, relsXml: string | undefined): SheetInfo[] {
  const relTargets = new Map<string, string>();
  if (relsXml !== undefined) {
    for (const match of relsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
      const tag = match[0];
      const id = attr(tag, 'Id');
      const target = attr(tag, 'Target');
      if (id !== undefined && target !== undefined) {
        relTargets.set(id, target.replace(/^\/?xl\//, '').replace(/^\//, ''));
      }
    }
  }
  const sheets: SheetInfo[] = [];
  for (const match of xml.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const tag = match[0];
    const name = attr(tag, 'name');
    const relId = attr(tag, 'r:id') ?? attr(tag, 'id');
    if (name === undefined) continue;
    const target = relId !== undefined ? relTargets.get(relId) : undefined;
    sheets.push({
      name: decodeXmlEntities(name),
      path: target !== undefined ? `xl/${target.replace(/^xl\//, '')}` : '',
    });
  }
  return sheets;
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (xml === undefined) return [];
  const out: string[] = [];
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    let text = '';
    for (const t of (match[1] ?? '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
      text += decodeXmlEntities(t[1] ?? '');
    }
    out.push(text);
  }
  return out;
}

/** Per-cellXfs-index date flag, from built-in IDs plus custom formats with date tokens. */
function parseDateStyles(stylesXml: string | undefined): boolean[] {
  const customDate = new Map<string, boolean>();
  if (stylesXml === undefined) return [];
  for (const match of stylesXml.matchAll(/<numFmt\b[^>]*\/?>/g)) {
    const tag = match[0];
    const id = Number.parseInt(attr(tag, 'numFmtId') ?? '', 10);
    const code = attr(tag, 'formatCode');
    if (!Number.isFinite(id) || code === undefined) continue;
    // Strip quoted literals and colour/condition segments; what remains should
    // carry a date/time token for this to count as a date format.
    const stripped = code.replace(/"([^"]*)"/g, '').replace(/\[[^\]]*\]/g, '');
    customDate.set(String(id), /[yYmMdDhHsS]/.test(stripped));
  }
  const flags: boolean[] = [];
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1];
  if (cellXfs === undefined) return flags;
  for (const match of cellXfs.matchAll(/<xf\b[^>]*\/?>/g)) {
    const numFmtId = attr(match[0], 'numFmtId') ?? '0';
    flags.push(BUILTIN_DATE_FMT_IDS.has(Number(numFmtId)) || customDate.get(numFmtId) === true);
  }
  return flags;
}

function coerceCell(
  rawType: string | undefined,
  styleFlags: boolean[],
  styleIndex: number | undefined,
  valueText: string,
  inlineText: string | undefined,
  shared: string[],
): string {
  if (rawType === 'inlineStr') return inlineText ?? '';
  if (valueText === '') return '';
  if (rawType === 's') {
    const index = Number.parseInt(valueText, 10);
    if (!Number.isFinite(index) || index < 0 || index >= shared.length) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `Shared string index ${valueText} is out of range.`,
      );
    }
    return shared[index] ?? '';
  }
  if (rawType === 'b') return valueText === '1' ? 'TRUE' : 'FALSE';
  if (rawType === 'e') return valueText; // error value kept as its code (#REF! etc.)
  // t="str" (formula string result) and untyped (numeric) both carry <v>.
  if (rawType === 'str') return decodeXmlEntities(valueText);
  const numeric = Number(valueText);
  if (!Number.isFinite(numeric)) return decodeXmlEntities(valueText);
  const isDate = styleIndex !== undefined && styleFlags[styleIndex] === true;
  if (isDate) {
    const iso = serialToIsoDate(numeric);
    if (iso !== null) return iso;
  }
  return String(numeric);
}

/**
 * Parse the first (or selected) worksheet of an XLSX file into string rows
 * keyed by header — Toolbay's `parseSpreadsheet` semantics, minus ExcelJS.
 *
 * Defence order: byte cap → magic/structure via `assertOfficeArchive`
 * (central-directory only; nothing is inflated) → bounded inflation →
 * per-row/per-cell budgets charged WHILE building, so a hostile sheet cannot
 * allocate its way past the caps.
 */
export async function parseXlsx(
  input: BinaryInput,
  options: ParseXlsxOptions = {},
): Promise<ParsedSheet> {
  throwIfAborted(options.signal);
  const limits = resolveLimits(options.limits);
  const bytes = await toUint8Array(input, {
    maxBytes: limits.maxFileBytes,
    signal: options.signal,
  });

  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new ToolkitError(
      'UNSUPPORTED_FORMAT',
      'Input is not a ZIP container — expected an .xlsx file. Use @leviro/toolkit-data parseCsv for CSV input.',
    );
  }
  // Central-directory inspection: bomb ratio, entry caps, Zip Slip, ZIP64,
  // and proof this is really an XLSX (manifest + workbook part present).
  assertOfficeArchive(bytes, 'spreadsheet', XLSX_REQUIRED_ENTRIES);

  let files: Record<string, Uint8Array<ArrayBuffer>>;
  try {
    files = unzipSync(bytes);
  } catch (error) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      `XLSX archive could not be inflated: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  throwIfAborted(options.signal);

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const textOf = (name: string): string | undefined => {
    const file = files[name];
    return file === undefined ? undefined : decoder.decode(file);
  };

  const workbookXml = textOf('xl/workbook.xml');
  if (workbookXml === undefined) {
    throw new ToolkitError('MALFORMED_INPUT', 'XLSX is missing xl/workbook.xml.');
  }
  const sheets = parseWorkbook(workbookXml, textOf('xl/_rels/workbook.xml.rels'));
  if (sheets.length === 0) {
    throw new ToolkitError('MALFORMED_INPUT', 'XLSX workbook declares no worksheets.');
  }
  const sheetNames = sheets.map((s) => s.name);

  let selected: SheetInfo;
  if (typeof options.sheet === 'number') {
    const found = sheets[options.sheet];
    if (found === undefined) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `Sheet index ${options.sheet} does not exist (workbook has ${sheets.length} sheets).`,
      );
    }
    selected = found;
  } else if (typeof options.sheet === 'string') {
    const found = sheets.find((s) => s.name === options.sheet);
    if (found === undefined) {
      throw new ToolkitError('INVALID_INPUT', `Sheet "${options.sheet}" does not exist.`);
    }
    selected = found;
  } else {
    selected = sheets[0] as SheetInfo;
  }
  if (selected.path === '' || files[selected.path] === undefined) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      `Worksheet "${selected.name}" has no resolvable part (broken relationships?).`,
    );
  }

  const shared = parseSharedStrings(textOf('xl/sharedStrings.xml'));
  const styleFlags = parseDateStyles(textOf('xl/styles.xml'));

  const sheetXml = decoder.decode(files[selected.path] as Uint8Array<ArrayBuffer>);
  const columns: string[] = [];
  const headerByCol = new Map<number, string>();
  const rows: Array<Record<string, string>> = [];
  let cells = 0;
  let rowIndex = 0;

  // Tokenise rows, then cells. Spreadsheet XML from real writers is
  // well-formed and flat (<row> → <c> → <v>/<is>), so a scoped scan is safe;
  // every budget is charged here, during the scan, before objects grow.
  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    throwIfAborted(options.signal);
    rowIndex += 1;
    if (rowIndex > limits.maxRows + 1) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Sheet exceeds the row limit of ${limits.maxRows} data rows.`,
        {
          details: { maxRows: limits.maxRows },
        },
      );
    }
    const rowXml = rowMatch[1] ?? '';
    const row: Array<{ column: number; value: string }> = [];
    for (const cellMatch of rowXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = cellMatch[1] ?? '';
      const body = cellMatch[2] ?? '';
      const ref = attr(tag, 'r');
      const column = ref !== undefined ? columnFromRef(ref) : row.length;
      if (column < 0) continue;
      cells += 1;
      if (cells > limits.maxCells) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Sheet exceeds the cell limit of ${limits.maxCells} cells.`,
          {
            details: { maxCells: limits.maxCells },
          },
        );
      }
      const styleIndexAttr = attr(tag, 's');
      const styleIndex =
        styleIndexAttr !== undefined ? Number.parseInt(styleIndexAttr, 10) : undefined;
      const rawType = attr(tag, 't');
      const valueText = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '';
      let inlineText: string | undefined;
      if (rawType === 'inlineStr') {
        inlineText = '';
        for (const t of body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
          inlineText += decodeXmlEntities(t[1] ?? '');
        }
      }
      row.push({
        column,
        value: coerceCell(rawType, styleFlags, styleIndex, valueText, inlineText, shared),
      });
    }

    if (rowIndex === 1) {
      // Header row: Toolbay semantics — trimmed names, empties skipped, the
      // columns list keeps the FIRST position of a duplicate name while the
      // cell mapping keeps the LAST (both pinned by tests).
      for (const cell of row) {
        const name = cell.value.trim();
        if (!name) continue;
        if (columns.length >= limits.maxColumns) {
          throw new ToolkitError(
            'LIMIT_EXCEEDED',
            `Sheet header exceeds the column limit of ${limits.maxColumns}.`,
            {
              details: { maxColumns: limits.maxColumns },
            },
          );
        }
        if (!columns.includes(name)) columns.push(name);
        headerByCol.set(cell.column, name);
      }
      continue;
    }

    const record: Record<string, string> = {};
    for (const column of columns) record[column] = '';
    for (const cell of row) {
      const name = headerByCol.get(cell.column);
      if (name !== undefined) record[name] = cell.value;
    }
    rows.push(record);
  }

  return { columns, rows, sheetNames };
}

/* ------------------------------------------------------------------ *
 * Generation
 * ------------------------------------------------------------------ */

/** Excel forbids these in sheet names, and caps the length at 31. */
function sanitiseSheetName(name: string): string {
  const cleaned = name
    .replace(/[[\]:*?/\\]/g, ' ')
    .trim()
    .slice(0, 31);
  return cleaned === '' ? 'Sheet1' : cleaned;
}

function cellXml(value: string | number, neutralise: boolean): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `Cell values must be finite numbers, got ${String(value)}.`,
      );
    }
    // Closes the <c ...> tag, then the numeric value.
    return `><v>${value}</v>`;
  }
  const text = neutralise ? neutralizeFormula(value) : value;
  // A leading apostrophe from neutralisation must survive as literal text;
  // inlineStr carries it verbatim, which is exactly the intent. Closes the
  // <c ...> tag with the type attribute, then the inline string.
  return ` t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is>`;
}

/**
 * Build a minimal, valid XLSX (one worksheet, inline strings, numeric cells
 * stay numeric) and return its bytes. Deterministic: fixed ZIP timestamps.
 *
 * Budgets are charged WHILE cells are serialised — `maxOutputCells` fires
 * mid-build, and `maxOutputBytes` is checked once after the ZIP is assembled
 * (ZIP assembly is atomic; the check bounds what is returned, honestly).
 */
export function buildXlsx(
  columns: string[],
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
  options: BuildXlsxOptions = {},
): Uint8Array {
  throwIfAborted(options.signal);
  const limits = resolveLimits(options.limits);
  if (!Array.isArray(columns) || columns.length > limits.maxColumns) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `columns must be an array of at most ${limits.maxColumns} entries.`,
    );
  }
  for (const column of columns) {
    if (typeof column !== 'string') {
      throw new ToolkitError('INVALID_INPUT', 'columns must contain strings.');
    }
  }
  if (rows.length > limits.maxRows) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Sheet exceeds the row limit of ${limits.maxRows} data rows.`,
      {
        details: { maxRows: limits.maxRows },
      },
    );
  }
  const neutralise = options.neutralizeFormulas ?? true;
  const sheetName = sanitiseSheetName(options.sheetName ?? 'Sheet1');

  const cellCount = rows.reduce((sum, row) => sum + row.length, 0) + columns.length;
  if (cellCount > limits.maxOutputCells) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Sheet exceeds the cell limit of ${limits.maxOutputCells} cells.`,
      {
        details: { maxOutputCells: limits.maxOutputCells },
      },
    );
  }

  const columnLetter = (index: number): string => {
    let n = index + 1;
    let out = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  };

  let sheetXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetData>';
  const allRows: Array<ReadonlyArray<string | number>> = [columns, ...rows];
  let produced = 0;
  for (let r = 0; r < allRows.length; r++) {
    throwIfAborted(options.signal);
    const row = allRows[r] as ReadonlyArray<string | number>;
    sheetXml += `<row r="${r + 1}">`;
    for (let c = 0; c < row.length; c++) {
      produced += 1;
      if (produced > limits.maxOutputCells) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Sheet exceeds the cell limit of ${limits.maxOutputCells} cells.`,
          {
            details: { maxOutputCells: limits.maxOutputCells },
          },
        );
      }
      const value = row[c] as string | number;
      sheetXml += `<c r="${columnLetter(c)}${r + 1}"${cellXml(value, neutralise)}</c>`;
    }
    sheetXml += '</row>';
  }
  sheetXml += '</sheetData></worksheet>';

  const fixedDate = new Date(Date.UTC(2020, 0, 1, 0, 0, 0));
  // zipSync returns the assembled ZIP archive itself (Uint8Array).
  const archive = zipSync(
    {
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '</Types>',
      ),
      '_rels/.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          '</Relationships>',
      ),
      'xl/workbook.xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
          `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          '</Relationships>',
      ),
      'xl/worksheets/sheet1.xml': strToU8(sheetXml),
    },
    { mtime: fixedDate, level: 6 },
  );

  if (archive.byteLength > limits.maxOutputBytes) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Generated XLSX exceeds the output limit of ${limits.maxOutputBytes} bytes.`,
      {
        details: { bytes: archive.byteLength, maxOutputBytes: limits.maxOutputBytes },
      },
    );
  }

  return archive;
}

export type { DocumentLimits, LimitsInput };
export { resolveLimits, stripBom };
