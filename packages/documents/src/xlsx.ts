/**
 * Safe XLSX parsing and typed XLSX generation.
 *
 * Design decision (docs/DEPENDENCY-AUDIT.md): `exceljs`'s transitive
 * `unzipper` carries a Zip Slip advisory and its package is ~1.5 MB. The
 * chosen path — a minimal OOXML reader and writer over `fflate` (MIT, ~8 KB,
 * no advisories) with `@leviro/toolkit-core`'s central-directory guards — is
 * what ships here. The guards are load-bearing: `assertOfficeArchive` inspects
 * the ZIP central directory (ratio, entry count, entry sizes, Zip Slip paths,
 * ZIP64) BEFORE a single byte is decompressed, so a spreadsheet bomb costs one
 * rejected request.
 *
 * Archive extraction uses selective streaming inflation (`fflate.Inflate` on
 * only the required workbook, relationship, style, shared-string, and selected
 * worksheet entries), enforcing actual inflated byte limits and compression
 * ratios during extraction rather than trusting central-directory sizes alone.
 *
 * Residual synchronous-allocation limitation: `parseXlsx` and `buildXlsx`
 * operate synchronously on in-memory `Uint8Array` buffers (`<= maxFileBytes` /
 * `<= maxUncompressedBytes`), and a single `fflate.Inflate` slice push can
 * briefly expand up to DEFLATE's per-slice buffer before the chunk limit fires.
 *
 * Reader scope (honest, stated rather than hidden):
 * - First worksheet by default; other sheets selectable by name or index.
 * - Cell values are coerced to strings: shared/inline strings, formula cached
 *   results, booleans, numbers, and date-formatted cells converted from Excel
 *   serials to `YYYY-MM-DD` (time-of-day discarded).
 * - Date detection uses `styles.xml` number formats (built-in date IDs and
 *   custom formats containing date/time tokens). Unformatted serials stay
 *   numbers — a cell with no format carries no date intent.
 * - No styles, charts, merged-cell expansion, or workbook-level formulas:
 *   this reads VALUES.
 *
 * CSV is deliberately NOT re-implemented here — `@leviro/toolkit-data` owns
 * `parseCsv`/`serializeCsv` with the same formula-neutralisation contract.
 */
import {
  assertOfficeArchive,
  type BinaryInput,
  OFFICE_ARCHIVE_LIMITS,
  ToolkitError,
  throwIfAborted,
  toUint8Array,
  XLSX_REQUIRED_ENTRIES,
} from '@leviro/toolkit-core';
import { Inflate, strToU8, zipSync } from 'fflate';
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
   * whose cells execute formulas when opened is the same formula-injection
   * class the toolkit-data CSV serializer neutralises.
   */
  neutralizeFormulas?: boolean;
  /** Worksheet name. Default `Sheet1`. Sanitised (Excel forbids `[]:*?/\` and >31 chars). */
  sheetName?: string;
  limits?: LimitsInput;
  signal?: AbortSignal;
}

/* ------------------------------------------------------------------ *
 * Safe own-property record construction
 * ------------------------------------------------------------------ */

function setOwnProperty(target: Record<string, string>, key: string, value: string): void {
  // Object.defineProperty avoids invoking Object.prototype.__proto__ setters
  // and ensures special keys (__proto__, constructor, prototype, toString,
  // hasOwnProperty) become own enumerable data properties.
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function createRecord(columns: readonly string[]): Record<string, string> {
  const record: Record<string, string> = {};
  for (const column of columns) {
    setOwnProperty(record, column, '');
  }
  return record;
}

/* ------------------------------------------------------------------ *
 * Linear-time XML helpers
 * ------------------------------------------------------------------ */

function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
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
    if (
      !Number.isFinite(codePoint) ||
      codePoint < 0 ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      return whole;
    }
    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return whole;
    }
  });
}

function findTagEnd(xml: string, start: number): { end: number; selfClosing: boolean } {
  let quote = 0;
  for (let i = start; i < xml.length; i++) {
    const ch = xml.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) quote = 0;
      continue;
    }
    if (ch === 34 || ch === 39) {
      quote = ch;
    } else if (ch === 62) {
      const selfClosing = i > start && xml.charCodeAt(i - 1) === 47;
      return { end: i, selfClosing };
    }
  }
  throw new ToolkitError('MALFORMED_INPUT', 'Malformed XLSX XML: unclosed tag.');
}

function tagNameOf(
  xml: string,
  nameStart: number,
  tagEnd: number,
): { full: string; local: string; attrsStart: number } {
  let i = nameStart;
  while (i < tagEnd) {
    const ch = xml.charCodeAt(i);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 47) break;
    i++;
  }
  const full = xml.slice(nameStart, i);
  const colon = full.indexOf(':');
  const local = colon >= 0 ? full.slice(colon + 1) : full;
  return { full, local, attrsStart: i };
}

function readAttr(xml: string, start: number, end: number, name: string): string | undefined {
  let i = start;
  while (i < end) {
    while (i < end && (xml.charCodeAt(i) <= 32 || xml.charCodeAt(i) === 47)) i++;
    if (i >= end) break;
    const keyStart = i;
    while (i < end) {
      const ch = xml.charCodeAt(i);
      if (ch === 61 || ch <= 32 || ch === 47) break;
      i++;
    }
    const key = xml.slice(keyStart, i);
    while (i < end && xml.charCodeAt(i) <= 32) i++;
    if (i >= end || xml.charCodeAt(i) !== 61) continue;
    i++;
    while (i < end && xml.charCodeAt(i) <= 32) i++;
    if (i >= end) break;
    const quote = xml.charCodeAt(i);
    if (quote !== 34 && quote !== 39) break;
    i++;
    const valStart = i;
    while (i < end && xml.charCodeAt(i) !== quote) i++;
    if (i >= end) break;
    if (key === name) {
      return decodeXmlEntities(xml.slice(valStart, i));
    }
    i++;
  }
  return undefined;
}

/** Skip comments, processing instructions, or reject DOCTYPE declarations. Returns new position or -1 if ordinary tag. */
function skipXmlMarkup(xml: string, lt: number): number {
  if (xml.startsWith('<!--', lt)) {
    const end = xml.indexOf('-->', lt + 4);
    if (end < 0) throw new ToolkitError('MALFORMED_INPUT', 'Malformed XLSX XML: unclosed comment.');
    return end + 3;
  }
  if (xml.startsWith('<?', lt)) {
    const end = xml.indexOf('?>', lt + 2);
    if (end < 0)
      throw new ToolkitError('MALFORMED_INPUT', 'Malformed XLSX XML: unclosed instruction.');
    return end + 2;
  }
  if (xml.startsWith('<!', lt)) {
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0) throw new ToolkitError('MALFORMED_INPUT', 'Malformed XLSX XML: unclosed CDATA.');
      return end + 3;
    }
    throw new ToolkitError('MALFORMED_INPUT', 'Malformed XLSX XML: unsupported <! declaration.');
  }
  return -1;
}

function skipElement(xml: string, start: number, closeLocal: string): number {
  let depth = 1;
  let pos = start;
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) break;
    const markupNext = skipXmlMarkup(xml, lt);
    if (markupNext >= 0) {
      pos = markupNext;
      continue;
    }
    if (xml.charCodeAt(lt + 1) === 47) {
      const tag = findTagEnd(xml, lt + 2);
      const name = tagNameOf(xml, lt + 2, tag.end);
      pos = tag.end + 1;
      if (name.local === closeLocal) {
        depth -= 1;
        if (depth === 0) return pos;
      }
      continue;
    }
    const tag = findTagEnd(xml, lt + 1);
    const name = tagNameOf(xml, lt + 1, tag.end);
    pos = tag.end + 1;
    if (!tag.selfClosing && name.local === closeLocal) {
      depth += 1;
    }
  }
  throw new ToolkitError(
    'MALFORMED_INPUT',
    `Malformed XLSX XML: unclosed <${closeLocal}> element.`,
  );
}

function readElementText(
  xml: string,
  start: number,
  closeLocal: string,
  maxChars: number,
  existingLength = 0,
): { text: string; endPos: number } {
  let pos = start;
  let text = '';
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) break;
    if (lt > pos) {
      text += decodeXmlEntities(xml.slice(pos, lt));
      if (existingLength + text.length > maxChars) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Cell text exceeds the limit of ${maxChars} characters.`,
          {
            details: { maxCellChars: maxChars },
          },
        );
      }
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const cdataEnd = xml.indexOf(']]>', lt + 9);
      if (cdataEnd < 0) {
        throw new ToolkitError('MALFORMED_INPUT', 'Malformed XLSX XML: unclosed CDATA.');
      }
      text += xml.slice(lt + 9, cdataEnd);
      if (existingLength + text.length > maxChars) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Cell text exceeds the limit of ${maxChars} characters.`,
          {
            details: { maxCellChars: maxChars },
          },
        );
      }
      pos = cdataEnd + 3;
      continue;
    }
    const markupNext = skipXmlMarkup(xml, lt);
    if (markupNext >= 0) {
      pos = markupNext;
      continue;
    }
    if (xml.charCodeAt(lt + 1) === 47) {
      const tag = findTagEnd(xml, lt + 2);
      const name = tagNameOf(xml, lt + 2, tag.end);
      pos = tag.end + 1;
      if (name.local === closeLocal) {
        return { text, endPos: pos };
      }
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `Malformed XLSX XML: unexpected </${name.full}> inside <${closeLocal}>.`,
      );
    }
    const tag = findTagEnd(xml, lt + 1);
    const name = tagNameOf(xml, lt + 1, tag.end);
    pos = tag.end + 1;
    if (!tag.selfClosing) {
      pos = skipElement(xml, pos, name.local);
    }
  }
  throw new ToolkitError(
    'MALFORMED_INPUT',
    `Malformed XLSX XML: unclosed <${closeLocal}> element.`,
  );
}

function parseRichTextContainer(
  xml: string,
  start: number,
  closeLocal: string,
  maxChars: number,
): { text: string; endPos: number } {
  let pos = start;
  let text = '';
  let inPhonetic = false;
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) break;
    const markupNext = skipXmlMarkup(xml, lt);
    if (markupNext >= 0) {
      pos = markupNext;
      continue;
    }
    if (xml.charCodeAt(lt + 1) === 47) {
      const tag = findTagEnd(xml, lt + 2);
      const name = tagNameOf(xml, lt + 2, tag.end);
      pos = tag.end + 1;
      if (name.local === closeLocal) {
        return { text, endPos: pos };
      }
      if (name.local === 'rPh') inPhonetic = false;
      continue;
    }
    const tag = findTagEnd(xml, lt + 1);
    const name = tagNameOf(xml, lt + 1, tag.end);
    pos = tag.end + 1;
    if (name.local === 'rPh' && !tag.selfClosing) {
      inPhonetic = true;
      continue;
    }
    if (name.local === 't' && !inPhonetic && !tag.selfClosing) {
      const tRes = readElementText(xml, pos, 't', maxChars, text.length);
      text += tRes.text;
      pos = tRes.endPos;
    }
  }
  throw new ToolkitError(
    'MALFORMED_INPUT',
    `Malformed XLSX XML: unclosed <${closeLocal}> element.`,
  );
}

/* ------------------------------------------------------------------ *
 * Archive selective streaming extraction
 * ------------------------------------------------------------------ */

interface ZipCdEntry {
  name: string;
  flags: number;
  compressionMethod: number;
  compressedBytes: number;
  uncompressedBytes: number;
  localOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const EOCD_MIN_SIZE = 22;
const MAX_COMMENT = 0xffff;
const UTF8_NAME_FLAG = 0x0800;
const ENCRYPTED_FLAG = 0x0001;
const INFLATE_SLICE_BYTES = 16_384;

function readZipIndex(bytes: Uint8Array): Map<string, ZipCdEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const earliest = Math.max(0, bytes.byteLength - EOCD_MIN_SIZE - MAX_COMMENT);
  for (let i = bytes.byteLength - EOCD_MIN_SIZE; i >= earliest; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new ToolkitError('MALFORMED_INPUT', 'Could not read XLSX archive directory.');
  }
  const entryCount = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const index = new Map<string, ZipCdEntry>();

  for (let i = 0; i < entryCount; i++) {
    const flags = view.getUint16(cursor + 8, true);
    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedBytes = view.getUint32(cursor + 20, true);
    const uncompressedBytes = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const nameRaw = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    // Use UTF-8 consistently with assertOfficeArchive when bit 11 is set or default UTF-8.
    const rawName =
      (flags & UTF8_NAME_FLAG) !== 0 ? decoder.decode(nameRaw) : decoder.decode(nameRaw);
    const name = rawName.replace(/\\/g, '/');
    index.set(name, {
      name,
      flags,
      compressionMethod,
      compressedBytes,
      uncompressedBytes,
      localOffset,
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return index;
}

class ArchiveExtractor {
  private readonly view: DataView;
  private readonly index: Map<string, ZipCdEntry>;
  private totalInflated = 0;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly limits: DocumentLimits,
    private readonly signal?: AbortSignal,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.index = readZipIndex(bytes);
  }

  has(name: string): boolean {
    return this.index.has(name);
  }

  extract(name: string, maxEntryBytes: number): Uint8Array | undefined {
    const entry = this.index.get(name);
    if (entry === undefined) return undefined;
    if ((entry.flags & ENCRYPTED_FLAG) !== 0) {
      throw new ToolkitError('ENCRYPTED_INPUT', 'Encrypted XLSX archives are not supported.');
    }
    if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
      throw new ToolkitError(
        'UNSUPPORTED_FORMAT',
        `Unsupported ZIP compression method ${entry.compressionMethod} for "${entry.name}".`,
      );
    }

    const localNameLen = this.view.getUint16(entry.localOffset + 26, true);
    const localExtraLen = this.view.getUint16(entry.localOffset + 28, true);
    const dataStart = entry.localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedBytes;
    if (dataStart < 0 || dataEnd > this.bytes.byteLength) {
      throw new ToolkitError('MALFORMED_INPUT', `Corrupt ZIP entry bounds for "${entry.name}".`);
    }

    const payload = this.bytes.subarray(dataStart, dataEnd);
    const entryMax = Math.min(
      maxEntryBytes,
      this.limits.maxUncompressedBytes,
      OFFICE_ARCHIVE_LIMITS.maxEntryBytes,
    );
    const archiveTotalMax = Math.min(
      this.limits.maxUncompressedBytes,
      OFFICE_ARCHIVE_LIMITS.maxTotalBytes,
    );

    if (entry.compressionMethod === 0) {
      const size = payload.byteLength;
      if (size > entryMax || this.totalInflated + size > archiveTotalMax) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Decompressed XLSX content exceeds the limit of ${this.limits.maxUncompressedBytes} bytes.`,
          {
            details: { entry: entry.name, maxUncompressedBytes: this.limits.maxUncompressedBytes },
          },
        );
      }
      this.totalInflated += size;
      return payload;
    }

    const chunks: Uint8Array[] = [];
    let entryInflated = 0;
    const inflater = new Inflate((chunk) => {
      if (chunk.byteLength === 0) return;
      entryInflated += chunk.byteLength;
      this.totalInflated += chunk.byteLength;
      if (entryInflated > entryMax || this.totalInflated > archiveTotalMax) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Decompressed XLSX content exceeds the limit of ${this.limits.maxUncompressedBytes} bytes.`,
          {
            details: { entry: entry.name, maxUncompressedBytes: this.limits.maxUncompressedBytes },
          },
        );
      }
      if (
        entryInflated > 65_536 &&
        (entry.compressedBytes === 0 ||
          entryInflated > entry.compressedBytes * OFFICE_ARCHIVE_LIMITS.maxRatio)
      ) {
        throw new ToolkitError('ARCHIVE_BOMB', 'XLSX entry expansion ratio exceeds safe limits.', {
          details: {
            entry: entry.name,
            inflatedBytes: entryInflated,
            compressedBytes: entry.compressedBytes,
            maxRatio: OFFICE_ARCHIVE_LIMITS.maxRatio,
          },
        });
      }
      chunks.push(chunk);
    });

    try {
      if (payload.byteLength === 0) {
        inflater.push(payload, true);
      } else {
        for (let offset = 0; offset < payload.byteLength; offset += INFLATE_SLICE_BYTES) {
          throwIfAborted(this.signal);
          const end = Math.min(offset + INFLATE_SLICE_BYTES, payload.byteLength);
          inflater.push(payload.subarray(offset, end), end === payload.byteLength);
        }
      }
    } catch (error) {
      if (error instanceof ToolkitError) throw error;
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `XLSX archive entry "${entry.name}" could not be inflated: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

    if (chunks.length === 0) return new Uint8Array(0);
    if (chunks.length === 1) return chunks[0] as Uint8Array;
    const combined = new Uint8Array(entryInflated);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return combined;
  }
}

/* ------------------------------------------------------------------ *
 * Parsing
 * ------------------------------------------------------------------ */

/** Built-in numFmtIds Excel treats as date/time (subset actually emitted by writers). */
const BUILTIN_DATE_FMT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
  52, 53, 54, 55, 56, 57,
]);

const MAX_COLUMN_INDEX = 16_383; // Excel's XFD (16,384 columns, 0-based 0..16383)
const MAX_COLUMN_COUNT = MAX_COLUMN_INDEX + 1;

/** "AB12" → 27 (0-based column). Returns -1 for a malformed or out-of-range ref. */
function columnFromRef(ref: string): number {
  if (!/^[A-Za-z]+\d+$/.test(ref)) return -1;
  let column = 0;
  for (let i = 0; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      column = column * 26 + (code - 64);
    } else if (code >= 97 && code <= 122) {
      column = column * 26 + (code - 96);
    } else {
      break;
    }
    if (column - 1 > MAX_COLUMN_INDEX) return -1;
  }
  return column > 0 ? column - 1 : -1;
}

/**
 * Excel 1900 serial → `YYYY-MM-DD`. The 1900 leap-year bug means serials
 * below 60 and above 60 use different epochs, while serial 60 (including
 * fractional times `60 <= serial < 61`) is Excel's phantom `1900-02-29`.
 * Returns null for values outside the representable date range (<1 or >2958465).
 */
function serialToIsoDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  const wholeDays = Math.floor(serial);
  if (wholeDays === 60) return '1900-02-29';
  const dayMs = 86_400_000;
  const epoch = wholeDays > 60 ? Date.UTC(1899, 11, 30) : Date.UTC(1900, 0, 1);
  const offsetDays = wholeDays > 60 ? wholeDays : wholeDays - 1;
  const date = new Date(epoch + offsetDays * dayMs);
  if (Number.isNaN(date.getTime()) || date.getUTCFullYear() > 9999) return null;
  return date.toISOString().slice(0, 10);
}

interface SheetInfo {
  name: string;
  /** Path inside the ZIP, normalised to no leading slash. */
  path: string;
}

interface WorkbookMeta {
  sheets: SheetInfo[];
  sharedStringsPath: string;
  stylesPath: string;
}

function resolveRelationshipTarget(
  baseDir: string,
  rawTarget: string,
  targetMode?: string,
): string | null {
  if (targetMode !== undefined && targetMode.trim().toLowerCase() === 'external') {
    return null;
  }
  const normalized = rawTarget.replace(/\\/g, '/').trim();
  if (
    normalized === '' ||
    /^[a-zA-Z]:/.test(normalized) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalized)
  ) {
    return null;
  }
  const segments = normalized.startsWith('/') ? [] : baseDir.split('/').filter(Boolean);
  for (const part of normalized.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments.length > 0 ? segments.join('/') : null;
}

function parseWorkbook(xml: string, relsXml: string | undefined): WorkbookMeta {
  const relTargets = new Map<string, string | null>();
  let sharedStringsPath = 'xl/sharedStrings.xml';
  let stylesPath = 'xl/styles.xml';

  if (relsXml !== undefined) {
    let pos = 0;
    while (pos < relsXml.length) {
      const lt = relsXml.indexOf('<', pos);
      if (lt < 0) break;
      const markupNext = skipXmlMarkup(relsXml, lt);
      if (markupNext >= 0) {
        pos = markupNext;
        continue;
      }
      if (relsXml.charCodeAt(lt + 1) === 47) {
        pos = findTagEnd(relsXml, lt + 2).end + 1;
        continue;
      }
      const tag = findTagEnd(relsXml, lt + 1);
      const { local, attrsStart } = tagNameOf(relsXml, lt + 1, tag.end);
      pos = tag.end + 1;
      if (local !== 'Relationship') continue;
      const id = readAttr(relsXml, attrsStart, tag.end, 'Id');
      const target = readAttr(relsXml, attrsStart, tag.end, 'Target');
      const targetMode = readAttr(relsXml, attrsStart, tag.end, 'TargetMode');
      const type = readAttr(relsXml, attrsStart, tag.end, 'Type');
      if (id !== undefined && target !== undefined) {
        const resolved = resolveRelationshipTarget('xl', target, targetMode);
        if (
          resolved === null &&
          (targetMode === undefined || targetMode.trim().toLowerCase() !== 'external')
        ) {
          throw new ToolkitError(
            'MALFORMED_INPUT',
            `Workbook relationship "${id}" has an unsafe or invalid target path.`,
          );
        }
        relTargets.set(id, resolved);
        if (resolved !== null && type !== undefined) {
          if (type.endsWith('/sharedStrings')) sharedStringsPath = resolved;
          else if (type.endsWith('/styles')) stylesPath = resolved;
        }
      }
    }
  }

  const sheets: SheetInfo[] = [];
  let sawWorkbook = false;
  let pos = 0;
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) break;
    const markupNext = skipXmlMarkup(xml, lt);
    if (markupNext >= 0) {
      pos = markupNext;
      continue;
    }
    if (xml.charCodeAt(lt + 1) === 47) {
      pos = findTagEnd(xml, lt + 2).end + 1;
      continue;
    }
    const tag = findTagEnd(xml, lt + 1);
    const { local, attrsStart } = tagNameOf(xml, lt + 1, tag.end);
    pos = tag.end + 1;
    if (local === 'workbook') {
      sawWorkbook = true;
      continue;
    }
    if (local !== 'sheet') continue;
    const name = readAttr(xml, attrsStart, tag.end, 'name');
    const relId =
      readAttr(xml, attrsStart, tag.end, 'r:id') ?? readAttr(xml, attrsStart, tag.end, 'id');
    if (name === undefined) continue;
    const target = relId !== undefined ? relTargets.get(relId) : undefined;
    sheets.push({
      name,
      path: typeof target === 'string' ? target : '',
    });
  }
  if (!sawWorkbook) {
    throw new ToolkitError('MALFORMED_INPUT', 'XLSX xl/workbook.xml is malformed.');
  }
  return { sheets, sharedStringsPath, stylesPath };
}

function parseSharedStrings(xml: string | undefined, limits: DocumentLimits): string[] {
  if (xml === undefined) return [];
  const out: string[] = [];
  let sawSst = false;
  let totalChars = 0;
  let pos = 0;

  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) break;
    const markupNext = skipXmlMarkup(xml, lt);
    if (markupNext >= 0) {
      pos = markupNext;
      continue;
    }
    if (xml.charCodeAt(lt + 1) === 47) {
      pos = findTagEnd(xml, lt + 2).end + 1;
      continue;
    }
    const tag = findTagEnd(xml, lt + 1);
    const { local } = tagNameOf(xml, lt + 1, tag.end);
    pos = tag.end + 1;
    if (local === 'sst') {
      sawSst = true;
      continue;
    }
    if (local !== 'si') continue;

    if (out.length >= limits.maxSharedStrings) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Shared strings exceed the limit of ${limits.maxSharedStrings} entries.`,
        { details: { maxSharedStrings: limits.maxSharedStrings } },
      );
    }

    let text = '';
    if (!tag.selfClosing) {
      const siRes = parseRichTextContainer(xml, pos, 'si', limits.maxCellChars);
      text = siRes.text;
      pos = siRes.endPos;
    }
    if (totalChars + text.length > limits.maxSharedStringChars) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Shared strings exceed the total character limit of ${limits.maxSharedStringChars}.`,
        { details: { maxSharedStringChars: limits.maxSharedStringChars } },
      );
    }
    totalChars += text.length;
    out.push(text);
  }

  if (!sawSst && xml.trim() !== '') {
    throw new ToolkitError('MALFORMED_INPUT', 'XLSX xl/sharedStrings.xml is malformed.');
  }
  return out;
}

/** Per-cellXfs-index date flag, from built-in IDs plus custom formats with date tokens. */
function parseDateStyles(stylesXml: string | undefined): boolean[] {
  if (stylesXml === undefined) return [];
  const customDate = new Map<string, boolean>();
  const flags: boolean[] = [];
  let inCellXfs = false;
  let pos = 0;

  while (pos < stylesXml.length) {
    const lt = stylesXml.indexOf('<', pos);
    if (lt < 0) break;
    const markupNext = skipXmlMarkup(stylesXml, lt);
    if (markupNext >= 0) {
      pos = markupNext;
      continue;
    }
    if (stylesXml.charCodeAt(lt + 1) === 47) {
      const tag = findTagEnd(stylesXml, lt + 2);
      const { local } = tagNameOf(stylesXml, lt + 2, tag.end);
      pos = tag.end + 1;
      if (local === 'cellXfs') inCellXfs = false;
      continue;
    }
    const tag = findTagEnd(stylesXml, lt + 1);
    const { local, attrsStart } = tagNameOf(stylesXml, lt + 1, tag.end);
    pos = tag.end + 1;

    if (local === 'numFmt') {
      const idStr = readAttr(stylesXml, attrsStart, tag.end, 'numFmtId');
      const code = readAttr(stylesXml, attrsStart, tag.end, 'formatCode');
      const id =
        idStr !== undefined && /^\d+$/.test(idStr) ? Number.parseInt(idStr, 10) : Number.NaN;
      if (Number.isFinite(id) && code !== undefined) {
        // Strip quoted literals, colour/condition segments, and backslash/underscore
        // escaped literal characters so units like `0.00\m` are not mistaken for dates.
        const stripped = code
          .replace(/"([^"]*)"/g, '')
          .replace(/\[[^\]]*\]/g, '')
          .replace(/\\.|_./g, '');
        customDate.set(String(id), /[yYmMdDhHsS]/.test(stripped));
      }
    } else if (local === 'cellXfs' && !tag.selfClosing) {
      inCellXfs = true;
    } else if (local === 'xf' && inCellXfs) {
      const numFmtId = readAttr(stylesXml, attrsStart, tag.end, 'numFmtId') ?? '0';
      flags.push(BUILTIN_DATE_FMT_IDS.has(Number(numFmtId)) || customDate.get(numFmtId) === true);
    }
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
    const trimmed = valueText.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `Shared string index "${valueText}" is not a valid integer.`,
      );
    }
    const index = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(index) || index < 0 || index >= shared.length) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `Shared string index ${valueText} is out of range.`,
      );
    }
    return shared[index] ?? '';
  }
  if (rawType === 'b') {
    return valueText === '1' || valueText.toLowerCase() === 'true' ? 'TRUE' : 'FALSE';
  }
  if (rawType === 'e' || rawType === 'str') return valueText;
  const numeric = Number(valueText);
  if (!Number.isFinite(numeric)) return valueText;
  const isDate = styleIndex !== undefined && styleFlags[styleIndex] === true;
  if (isDate) {
    const iso = serialToIsoDate(numeric);
    if (iso !== null) return iso;
  }
  return String(numeric);
}

/**
 * Parse the first (or selected) worksheet of an XLSX file into string rows
 * keyed by header.
 *
 * Defence order: byte cap → magic/structure via `assertOfficeArchive`
 * (central-directory only; nothing is inflated) → selective streaming inflation
 * of only required XML parts → per-row/per-column/materialised-cell/text
 * budgets charged WHILE building, before expanded records are allocated.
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

  const extractor = new ArchiveExtractor(bytes, limits, options.signal);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const textOf = (name: string, maxEntryBytes: number): string | undefined => {
    const raw = extractor.extract(name, maxEntryBytes);
    return raw === undefined ? undefined : stripBom(decoder.decode(raw));
  };

  const metadataMaxBytes = Math.min(limits.maxUncompressedBytes, 16 * 1024 * 1024);
  const workbookXml = textOf('xl/workbook.xml', metadataMaxBytes);
  if (workbookXml === undefined) {
    throw new ToolkitError('MALFORMED_INPUT', 'XLSX is missing xl/workbook.xml.');
  }
  const relsXml = textOf('xl/_rels/workbook.xml.rels', metadataMaxBytes);
  const workbookMeta = parseWorkbook(workbookXml, relsXml);
  const { sheets } = workbookMeta;
  if (sheets.length === 0) {
    throw new ToolkitError('MALFORMED_INPUT', 'XLSX workbook declares no worksheets.');
  }
  const sheetNames = sheets.map((s) => s.name);

  let selected: SheetInfo;
  if (typeof options.sheet === 'number') {
    if (!Number.isInteger(options.sheet) || options.sheet < 0 || options.sheet >= sheets.length) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `Sheet index ${options.sheet} does not exist (workbook has ${sheets.length} sheets).`,
      );
    }
    selected = sheets[options.sheet] as SheetInfo;
  } else if (typeof options.sheet === 'string') {
    const found = sheets.find((s) => s.name === options.sheet);
    if (found === undefined) {
      throw new ToolkitError('INVALID_INPUT', `Sheet "${options.sheet}" does not exist.`);
    }
    selected = found;
  } else if (options.sheet === undefined) {
    selected = sheets[0] as SheetInfo;
  } else {
    throw new ToolkitError('INVALID_INPUT', 'Sheet selector must be a sheet index or name.');
  }

  if (selected.path === '' || !extractor.has(selected.path)) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      `Worksheet "${selected.name}" has no resolvable part (broken relationships?).`,
    );
  }

  const shared = parseSharedStrings(
    textOf(workbookMeta.sharedStringsPath, limits.maxUncompressedBytes),
    limits,
  );
  const styleFlags = parseDateStyles(textOf(workbookMeta.stylesPath, metadataMaxBytes));

  const sheetXml = textOf(selected.path, limits.maxUncompressedBytes);
  if (sheetXml === undefined) {
    throw new ToolkitError('MALFORMED_INPUT', `Worksheet part "${selected.path}" is missing.`);
  }

  return parseWorksheetXml(sheetXml, sheetNames, shared, styleFlags, limits, options.signal);
}

function parseWorksheetXml(
  sheetXml: string,
  sheetNames: string[],
  shared: string[],
  styleFlags: boolean[],
  limits: DocumentLimits,
  signal?: AbortSignal,
): ParsedSheet {
  const columns: string[] = [];
  const seenColumns = new Set<string>();
  const headerByCol = new Map<number, string>();
  const rows: Array<Record<string, string>> = [];

  let physicalCells = 0;
  let materializedCells = 0;
  let rowIndex = 0;

  // Locate <sheetData> inside <worksheet>.
  let pos = 0;
  let foundSheetData = false;
  let sheetDataSelfClosing = false;
  while (pos < sheetXml.length) {
    const lt = sheetXml.indexOf('<', pos);
    if (lt < 0) break;
    const markupNext = skipXmlMarkup(sheetXml, lt);
    if (markupNext >= 0) {
      pos = markupNext;
      continue;
    }
    if (sheetXml.charCodeAt(lt + 1) === 47) {
      pos = findTagEnd(sheetXml, lt + 2).end + 1;
      continue;
    }
    const tag = findTagEnd(sheetXml, lt + 1);
    const { local } = tagNameOf(sheetXml, lt + 1, tag.end);
    pos = tag.end + 1;
    if (local === 'sheetData') {
      foundSheetData = true;
      sheetDataSelfClosing = tag.selfClosing;
      break;
    }
  }
  if (!foundSheetData) {
    throw new ToolkitError('MALFORMED_INPUT', 'Malformed worksheet XML: missing <sheetData>.');
  }
  if (sheetDataSelfClosing) {
    return { columns, rows, sheetNames };
  }

  let closedSheetData = false;
  while (pos < sheetXml.length) {
    const lt = sheetXml.indexOf('<', pos);
    if (lt < 0) break;
    const markupNext = skipXmlMarkup(sheetXml, lt);
    if (markupNext >= 0) {
      pos = markupNext;
      continue;
    }
    if (sheetXml.charCodeAt(lt + 1) === 47) {
      const tag = findTagEnd(sheetXml, lt + 2);
      const { local } = tagNameOf(sheetXml, lt + 2, tag.end);
      pos = tag.end + 1;
      if (local === 'sheetData') {
        closedSheetData = true;
        break;
      }
      continue;
    }

    const rowTag = findTagEnd(sheetXml, lt + 1);
    const rowName = tagNameOf(sheetXml, lt + 1, rowTag.end);
    pos = rowTag.end + 1;
    if (rowName.local !== 'row') {
      if (!rowTag.selfClosing) pos = skipElement(sheetXml, pos, rowName.local);
      continue;
    }

    throwIfAborted(signal);
    rowIndex += 1;
    if (rowIndex > limits.maxRows + 1) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Sheet exceeds the row limit of ${limits.maxRows} data rows.`,
        { details: { maxRows: limits.maxRows } },
      );
    }

    let record: Record<string, string> | null = null;
    if (rowIndex > 1) {
      // Charge expanded materialised-record width BEFORE allocating the object.
      if (materializedCells + columns.length > limits.maxCells) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Sheet exceeds the materialised cell limit of ${limits.maxCells} cells.`,
          { details: { maxCells: limits.maxCells } },
        );
      }
      materializedCells += columns.length;
      record = createRecord(columns);
    }

    if (rowTag.selfClosing) {
      if (record !== null) rows.push(record);
      continue;
    }

    let nextColumn = 0;
    let headerCells = 0;
    let closedRow = false;

    while (pos < sheetXml.length) {
      const cellLt = sheetXml.indexOf('<', pos);
      if (cellLt < 0) break;
      const cellMarkupNext = skipXmlMarkup(sheetXml, cellLt);
      if (cellMarkupNext >= 0) {
        pos = cellMarkupNext;
        continue;
      }
      if (sheetXml.charCodeAt(cellLt + 1) === 47) {
        const endTag = findTagEnd(sheetXml, cellLt + 2);
        const endName = tagNameOf(sheetXml, cellLt + 2, endTag.end);
        pos = endTag.end + 1;
        if (endName.local === 'row') {
          closedRow = true;
          break;
        }
        continue;
      }

      const cellTag = findTagEnd(sheetXml, cellLt + 1);
      const cellName = tagNameOf(sheetXml, cellLt + 1, cellTag.end);
      pos = cellTag.end + 1;
      if (cellName.local !== 'c') {
        if (!cellTag.selfClosing) pos = skipElement(sheetXml, pos, cellName.local);
        continue;
      }

      physicalCells += 1;
      if (physicalCells > limits.maxCells) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Sheet exceeds the cell limit of ${limits.maxCells} cells.`,
          { details: { maxCells: limits.maxCells } },
        );
      }
      if (rowIndex === 1) {
        headerCells += 1;
        if (headerCells > limits.maxColumns) {
          throw new ToolkitError(
            'LIMIT_EXCEEDED',
            `Sheet header exceeds the column limit of ${limits.maxColumns}.`,
            { details: { maxColumns: limits.maxColumns } },
          );
        }
      }

      const ref = readAttr(sheetXml, cellName.attrsStart, cellTag.end, 'r');
      let column: number;
      if (ref !== undefined) {
        column = columnFromRef(ref);
        if (column < 0) {
          throw new ToolkitError('MALFORMED_INPUT', `Malformed cell reference "${ref}".`);
        }
        nextColumn = column + 1;
      } else {
        column = nextColumn;
        if (column > MAX_COLUMN_INDEX) {
          throw new ToolkitError(
            'MALFORMED_INPUT',
            `Cell column index ${column + 1} exceeds Excel maximum of ${MAX_COLUMN_COUNT}.`,
          );
        }
        nextColumn += 1;
      }

      const styleIndexAttr = readAttr(sheetXml, cellName.attrsStart, cellTag.end, 's');
      let styleIndex: number | undefined;
      if (styleIndexAttr !== undefined) {
        if (!/^\d+$/.test(styleIndexAttr)) {
          throw new ToolkitError(
            'MALFORMED_INPUT',
            `Malformed cell style index "${styleIndexAttr}".`,
          );
        }
        styleIndex = Number.parseInt(styleIndexAttr, 10);
      }
      const rawType = readAttr(sheetXml, cellName.attrsStart, cellTag.end, 't');

      let valueText = '';
      let inlineText: string | undefined;
      if (!cellTag.selfClosing) {
        let closedCell = false;
        while (pos < sheetXml.length) {
          const innerLt = sheetXml.indexOf('<', pos);
          if (innerLt < 0) break;
          const innerMarkupNext = skipXmlMarkup(sheetXml, innerLt);
          if (innerMarkupNext >= 0) {
            pos = innerMarkupNext;
            continue;
          }
          if (sheetXml.charCodeAt(innerLt + 1) === 47) {
            const innerEndTag = findTagEnd(sheetXml, innerLt + 2);
            const innerEndName = tagNameOf(sheetXml, innerLt + 2, innerEndTag.end);
            pos = innerEndTag.end + 1;
            if (innerEndName.local === 'c') {
              closedCell = true;
              break;
            }
            continue;
          }
          const innerTag = findTagEnd(sheetXml, innerLt + 1);
          const innerName = tagNameOf(sheetXml, innerLt + 1, innerTag.end);
          pos = innerTag.end + 1;
          if (!innerTag.selfClosing) {
            if (innerName.local === 'v') {
              const vRes = readElementText(sheetXml, pos, 'v', limits.maxCellChars);
              valueText = vRes.text;
              pos = vRes.endPos;
            } else if (innerName.local === 'is' && rawType === 'inlineStr') {
              const isRes = parseRichTextContainer(sheetXml, pos, 'is', limits.maxCellChars);
              inlineText = isRes.text;
              pos = isRes.endPos;
            } else {
              pos = skipElement(sheetXml, pos, innerName.local);
            }
          }
        }
        if (!closedCell) {
          throw new ToolkitError(
            'MALFORMED_INPUT',
            'Malformed worksheet XML: unclosed <c> element.',
          );
        }
      }

      const value = coerceCell(rawType, styleFlags, styleIndex, valueText, inlineText, shared);
      if (value.length > limits.maxCellChars) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Cell text exceeds the limit of ${limits.maxCellChars} characters.`,
          { details: { maxCellChars: limits.maxCellChars } },
        );
      }

      if (rowIndex === 1) {
        const name = value.trim();
        if (name !== '') {
          if (!seenColumns.has(name)) {
            if (columns.length >= limits.maxColumns) {
              throw new ToolkitError(
                'LIMIT_EXCEEDED',
                `Sheet header exceeds the column limit of ${limits.maxColumns}.`,
                { details: { maxColumns: limits.maxColumns } },
              );
            }
            seenColumns.add(name);
            columns.push(name);
          }
          headerByCol.set(column, name);
        }
      } else if (record !== null) {
        const name = headerByCol.get(column);
        if (name !== undefined) {
          setOwnProperty(record, name, value);
        }
      }
    }

    if (!closedRow) {
      throw new ToolkitError('MALFORMED_INPUT', 'Malformed worksheet XML: unclosed <row> element.');
    }

    if (rowIndex === 1) {
      materializedCells = columns.length;
    } else if (record !== null) {
      rows.push(record);
    }
  }

  if (!closedSheetData) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      'Malformed worksheet XML: unclosed <sheetData> element.',
    );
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

function cellXml(value: string | number, neutralise: boolean, maxCellChars: number): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `Cell values must be finite numbers, got ${String(value)}.`,
      );
    }
    return `><v>${value}</v>`;
  }
  if (typeof value !== 'string') {
    throw new ToolkitError(
      'INVALID_INPUT',
      `Cell values must be strings or finite numbers, got ${typeof value}.`,
    );
  }
  if (value.length > maxCellChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Cell text exceeds the limit of ${maxCellChars} characters.`,
      { details: { maxCellChars } },
    );
  }
  const text = neutralise ? neutralizeFormula(value) : value;
  if (text.length > maxCellChars) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Cell text exceeds the limit of ${maxCellChars} characters.`,
      { details: { maxCellChars } },
    );
  }
  // A leading apostrophe from neutralisation must survive as literal text;
  // inlineStr carries it verbatim, which is exactly the intent.
  return ` t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is>`;
}

/**
 * Build a minimal, valid XLSX (one worksheet, inline strings, numeric cells
 * stay numeric) and return its bytes. Deterministic: fixed ZIP timestamps.
 *
 * Budgets are charged BEFORE and WHILE cells are serialised — `maxRows`,
 * `maxColumns`, `maxOutputCells`, `maxCellChars`, and uncompressed XML byte
 * bounds fire before `zipSync` assembly, and `maxOutputBytes` is verified on
 * the final archive bytes.
 */
export function buildXlsx(
  columns: string[],
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
  options: BuildXlsxOptions = {},
): Uint8Array {
  throwIfAborted(options.signal);
  const limits = resolveLimits(options.limits);
  if (!Array.isArray(columns)) {
    throw new ToolkitError('INVALID_INPUT', 'columns must be an array of strings.');
  }
  if (columns.length > limits.maxColumns) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Sheet header exceeds the column limit of ${limits.maxColumns}.`,
      { details: { maxColumns: limits.maxColumns } },
    );
  }
  if (columns.length > MAX_COLUMN_COUNT) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Sheet header exceeds Excel's maximum column count of ${MAX_COLUMN_COUNT}.`,
      { details: { maxColumns: MAX_COLUMN_COUNT } },
    );
  }
  for (const column of columns) {
    if (typeof column !== 'string') {
      throw new ToolkitError('INVALID_INPUT', 'columns must contain strings.');
    }
  }
  if (!Array.isArray(rows)) {
    throw new ToolkitError('INVALID_INPUT', 'rows must be an array of cell arrays.');
  }
  if (rows.length > limits.maxRows) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Sheet exceeds the row limit of ${limits.maxRows} data rows.`,
      { details: { maxRows: limits.maxRows } },
    );
  }
  if (options.sheetName !== undefined && typeof options.sheetName !== 'string') {
    throw new ToolkitError('INVALID_INPUT', 'sheetName must be a string.');
  }
  if (options.neutralizeFormulas !== undefined && typeof options.neutralizeFormulas !== 'boolean') {
    throw new ToolkitError('INVALID_INPUT', 'neutralizeFormulas must be a boolean.');
  }

  let cellCount = columns.length;
  if (cellCount > limits.maxOutputCells) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Sheet exceeds the cell limit of ${limits.maxOutputCells} cells.`,
      { details: { maxOutputCells: limits.maxOutputCells } },
    );
  }
  for (const row of rows) {
    if (!Array.isArray(row)) {
      throw new ToolkitError('INVALID_INPUT', 'Each row must be an array of cell values.');
    }
    if (row.length > limits.maxColumns) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Sheet row exceeds the column limit of ${limits.maxColumns}.`,
        { details: { maxColumns: limits.maxColumns } },
      );
    }
    if (row.length > MAX_COLUMN_COUNT) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Sheet row exceeds Excel's maximum column count of ${MAX_COLUMN_COUNT}.`,
        { details: { maxColumns: MAX_COLUMN_COUNT } },
      );
    }
    cellCount += row.length;
    if (cellCount > limits.maxOutputCells) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Sheet exceeds the cell limit of ${limits.maxOutputCells} cells.`,
        { details: { maxOutputCells: limits.maxOutputCells } },
      );
    }
  }

  const neutralise = options.neutralizeFormulas ?? true;
  const sheetName = sanitiseSheetName(options.sheetName ?? 'Sheet1');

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

  // Uncompressed sheet XML cannot legitimately exceed maxUncompressedBytes or
  // 200x maxOutputBytes (the office archive ratio cap enforced by parseXlsx).
  const ratioCappedBytes =
    limits.maxOutputBytes <= Math.floor(Number.MAX_SAFE_INTEGER / OFFICE_ARCHIVE_LIMITS.maxRatio)
      ? limits.maxOutputBytes * OFFICE_ARCHIVE_LIMITS.maxRatio
      : Number.MAX_SAFE_INTEGER;
  const maxSheetXmlBytes = Math.min(limits.maxUncompressedBytes, ratioCappedBytes);

  const encoder = new TextEncoder();
  const xmlChunks: Uint8Array[] = [];
  let sheetXmlBytes = 0;

  const pushXmlChunk = (xmlPart: string): void => {
    const encoded = encoder.encode(xmlPart);
    sheetXmlBytes += encoded.byteLength;
    if (sheetXmlBytes > maxSheetXmlBytes) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Generated worksheet XML exceeds the uncompressed limit of ${maxSheetXmlBytes} bytes.`,
        { details: { bytes: sheetXmlBytes, maxUncompressedBytes: maxSheetXmlBytes } },
      );
    }
    xmlChunks.push(encoded);
  };

  const CHUNK_FLUSH_CHARS = 65_536;
  const flushThreshold = Math.min(CHUNK_FLUSH_CHARS, maxSheetXmlBytes);
  let pendingXml = '';
  const flushPendingXml = (): void => {
    if (pendingXml.length === 0) return;
    pushXmlChunk(pendingXml);
    pendingXml = '';
  };
  const appendXml = (part: string): void => {
    if (pendingXml.length + part.length > flushThreshold) {
      flushPendingXml();
      if (part.length > flushThreshold) {
        pushXmlChunk(part);
        return;
      }
    }
    pendingXml += part;
  };

  appendXml(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetData>',
  );

  const allRows: Array<ReadonlyArray<string | number>> = [columns, ...rows];
  let produced = 0;
  for (let r = 0; r < allRows.length; r++) {
    throwIfAborted(options.signal);
    const row = allRows[r] as ReadonlyArray<string | number>;
    appendXml(`<row r="${r + 1}">`);
    for (let c = 0; c < row.length; c++) {
      if ((c & 0xff) === 0) throwIfAborted(options.signal);
      produced += 1;
      if (produced > limits.maxOutputCells) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `Sheet exceeds the cell limit of ${limits.maxOutputCells} cells.`,
          { details: { maxOutputCells: limits.maxOutputCells } },
        );
      }
      const value = row[c] as string | number;
      appendXml(
        `<c r="${columnLetter(c)}${r + 1}"${cellXml(value, neutralise, limits.maxCellChars)}</c>`,
      );
    }
    appendXml('</row>');
  }
  appendXml('</sheetData></worksheet>');
  flushPendingXml();

  const sheetBytes = new Uint8Array(sheetXmlBytes);
  let writeOffset = 0;
  for (const chunk of xmlChunks) {
    sheetBytes.set(chunk, writeOffset);
    writeOffset += chunk.byteLength;
  }

  const fixedDate = new Date(Date.UTC(2020, 0, 1, 0, 0, 0));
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
      'xl/worksheets/sheet1.xml': sheetBytes,
    },
    { mtime: fixedDate, level: 6 },
  );

  if (archive.byteLength > limits.maxOutputBytes) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Generated XLSX exceeds the output limit of ${limits.maxOutputBytes} bytes.`,
      { details: { bytes: archive.byteLength, maxOutputBytes: limits.maxOutputBytes } },
    );
  }

  return archive;
}

export type { DocumentLimits, LimitsInput };
export { resolveLimits, stripBom };
