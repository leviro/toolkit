/**
 * Resource budgets for the documents package.
 *
 * Same contract as every other toolkit package: every limit must be a
 * POSITIVE SAFE INTEGER (fractional, >= 2^53, Infinity, NaN, zero and
 * negative values are `INVALID_INPUT`), defaults are conservative, and the
 * resolver fails closed on junk instead of coercing.
 */
import { ToolkitError } from '@leviro/toolkit-core';

export interface DocumentLimits {
  /** Per-input-file byte cap, checked before any decompression or parsing. */
  maxFileBytes: number;
  /** Maximum data rows in a parsed or generated sheet (header excluded). */
  maxRows: number;
  /** Maximum columns (header width) in a parsed or generated sheet. */
  maxColumns: number;
  /** Maximum materialised cells while parsing (rows × columns charged as built). */
  maxCells: number;
  /** Maximum cells in a generated sheet (charged while building). */
  maxOutputCells: number;
  /** Maximum generated output bytes, checked after the ZIP is assembled. */
  maxOutputBytes: number;
  /** Maximum characters in a single cell or shared string value (parse and build). */
  maxCellChars: number;
  /** Maximum entries in xl/sharedStrings.xml while parsing. */
  maxSharedStrings: number;
  /** Maximum total decoded characters across xl/sharedStrings.xml while parsing. */
  maxSharedStringChars: number;
  /** Maximum total uncompressed bytes extracted or generated per XLSX operation. */
  maxUncompressedBytes: number;
  /** Maximum input characters for the PDF text generator. */
  maxTextChars: number;
  /** Maximum text blocks per generated PDF document. */
  maxTextBlocks: number;
  /** Maximum generated pages per PDF document. */
  maxOutputPages: number;
}

export const DEFAULT_DOCUMENT_LIMITS: DocumentLimits = {
  maxFileBytes: 60 * 1024 * 1024,
  maxRows: 100_000,
  maxColumns: 1_000,
  maxCells: 5_000_000,
  maxOutputCells: 500_000,
  maxOutputBytes: 100 * 1024 * 1024,
  maxCellChars: 100_000,
  maxSharedStrings: 1_000_000,
  maxSharedStringChars: 20_000_000,
  maxUncompressedBytes: 200 * 1024 * 1024,
  maxTextChars: 2_000_000,
  maxTextBlocks: 10_000,
  maxOutputPages: 10_000,
};

const LIMIT_KEYS = Object.keys(DEFAULT_DOCUMENT_LIMITS) as Array<keyof DocumentLimits>;

export type LimitsInput = Partial<DocumentLimits>;

/** Validate a partial limit set into a complete one. Fail-closed on junk. */
export function resolveLimits(partial?: LimitsInput): DocumentLimits {
  const resolved: DocumentLimits = { ...DEFAULT_DOCUMENT_LIMITS };
  if (!partial) return resolved;
  for (const key of LIMIT_KEYS) {
    const value = partial[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `${key} must be a positive safe integer, got ${String(value)}.`,
        { details: { [key]: value } },
      );
    }
    resolved[key] = value;
  }
  return resolved;
}

/** Strip a leading UTF-8 BOM (spreadsheet exports love to include one). */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** XML-escape a string for element/attribute content. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Leading characters that turn a spreadsheet cell into a formula (OWASP CSV
 * injection; XLSX cells carry the same risk when a string is stored where a
 * consumer may re-interpret it). Same set and same `'` prefix as
 * `@leviro/toolkit-data`'s CSV serializer, so the two packages agree.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

export function neutralizeFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}
