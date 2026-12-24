/**
 * Shared internal helpers for @leviro/toolkit-data.
 *
 * Kept out of the package entrypoints (`tsup.config.ts` / `package.json`
 * `exports`) so subpath consumers get only the documented public API.
 */
import { ToolkitError } from '@leviro/toolkit-core';
import { formatInvalidValue, safeErrorMessage, stripBom } from './limits.js';

/**
 * Parse JSON with input validation, BOM strip, and ToolkitError wrap of SyntaxError.
 */
export function parseJsonForConvert(input: string): unknown {
  if (typeof input !== 'string') {
    throw new ToolkitError('INVALID_INPUT', `input must be a string, got ${typeof input}.`);
  }
  const text = stripBom(input);
  try {
    return JSON.parse(text);
  } catch (error) {
    const details: Record<string, unknown> = {};
    const message = safeErrorMessage(error);
    // V8 appends "at position N" and (Node >=20.12 / Chrome) "(line X column Y)".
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

const INVALID_DELIMITERS = new Set(['\n', '\r', '"', '\0']);

/**
 * Validate a CSV delimiter. Allowed: any single UTF-16 code unit except
 * `\n`/`\r` (record terminators; parser normalizes CRLF/CR to LF), `"`
 * (quote character; quoting/escaping is ambiguous), and `\0` (NUL).
 */
export function validateCsvDelimiter(raw: unknown): string {
  const delimiter = raw === undefined ? ',' : raw;
  if (
    typeof delimiter !== 'string' ||
    delimiter.length !== 1 ||
    INVALID_DELIMITERS.has(delimiter)
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `delimiter must be a single character other than \\n, \\r, ", or \\0, got ${formatInvalidValue(delimiter)}.`,
    );
  }
  return delimiter;
}

export function validateCsvLineEnding(raw: unknown): '\n' | '\r\n' {
  const lineEnding = raw === undefined ? '\n' : raw;
  if (lineEnding !== '\n' && lineEnding !== '\r\n') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `lineEnding must be '\\n' or '\\r\\n', got ${formatInvalidValue(lineEnding)}.`,
    );
  }
  return lineEnding;
}

function isXmlNameStart(cp: number): boolean {
  return (
    cp === 0x3a ||
    (cp >= 0x41 && cp <= 0x5a) ||
    cp === 0x5f ||
    (cp >= 0x61 && cp <= 0x7a) ||
    (cp >= 0xc0 && cp <= 0xd6) ||
    (cp >= 0xd8 && cp <= 0xf6) ||
    (cp >= 0xf8 && cp <= 0x2ff) ||
    (cp >= 0x370 && cp <= 0x37d) ||
    (cp >= 0x37f && cp <= 0x1fff) ||
    (cp >= 0x200c && cp <= 0x200d) ||
    (cp >= 0x2070 && cp <= 0x218f) ||
    (cp >= 0x2c00 && cp <= 0x2fef) ||
    (cp >= 0x3001 && cp <= 0xd7ff) ||
    (cp >= 0xf900 && cp <= 0xfdcf) ||
    (cp >= 0xfdf0 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0xeffff)
  );
}

function isXmlNameChar(cp: number): boolean {
  return (
    isXmlNameStart(cp) ||
    cp === 0x2d ||
    cp === 0x2e ||
    (cp >= 0x30 && cp <= 0x39) ||
    cp === 0xb7 ||
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x203f && cp <= 0x2040)
  );
}

/** Validate an XML 1.0 Name (prevents tag injection via rootName/xmlRootName). */
export function validateXmlRootName(raw: unknown, optionName: string): string {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${optionName} must be a valid XML Name, got ${formatInvalidValue(raw)}.`,
    );
  }
  let first = true;
  for (const ch of raw) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || (first ? !isXmlNameStart(cp) : !isXmlNameChar(cp))) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `${optionName} must be a valid XML Name, got ${formatInvalidValue(raw)}.`,
      );
    }
    first = false;
  }
  return raw;
}
