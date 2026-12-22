/**
 * Decompression limits and container validation for ZIP-based formats.
 *
 * Ported from Toolbay's `apps/api/src/common/upload/archive-limits.ts`
 * (see PROVENANCE.md): NestJS `BadRequestException` replaced with typed
 * `ToolkitError` codes, Node `Buffer` reads replaced with `DataView`, and
 * `toString('utf8')` replaced with `TextDecoder`. The defense logic is
 * unchanged and load-bearing:
 *
 * DOCX and XLSX are ZIP archives, so every byte cap upstream is a cap on the
 * *compressed* size. A 40 KB file can hold a gigabyte of zeroes, and the cost
 * is paid the moment a parser expands it. Deflate reaches roughly 1000:1 on
 * repetitive input, so the ratio ceiling is the load-bearing check; the byte
 * caps alone cannot see the problem.
 *
 * The archive is inspected by reading its central directory, which records the
 * uncompressed size of every entry. Nothing is decompressed to find out, so a
 * bomb is rejected before it costs anything.
 *
 * The same pass doubles as container validation: `assertOfficeArchive`
 * additionally requires the parts a real DOCX or XLSX must contain, which is
 * what rejects a polyglot whose ZIP payload is carrying something else.
 */
import { ToolkitError } from './errors.js';

export interface ArchiveLimits {
  /** Entry count. Thousands of tiny files is its own denial of service. */
  maxEntries: number;
  /** Total uncompressed bytes across the archive. */
  maxTotalBytes: number;
  /** Uncompressed bytes in any single entry. */
  maxEntryBytes: number;
  /** Uncompressed ÷ compressed. The check a size cap cannot make. */
  maxRatio: number;
}

const MB = 1024 * 1024;

/**
 * Sized for real office documents. A 15 MB DOCX of scanned images expands very
 * little; a text-heavy one might reach 20:1. 200:1 leaves generous headroom
 * while still being two orders of magnitude below what a bomb needs.
 */
export const OFFICE_ARCHIVE_LIMITS: ArchiveLimits = {
  maxEntries: 2_000,
  maxTotalBytes: 400 * MB,
  maxEntryBytes: 200 * MB,
  maxRatio: 200,
};

export interface ZipEntry {
  name: string;
  compressedBytes: number;
  uncompressedBytes: number;
  /**
   * General-purpose flag bit 3: sizes live in a trailing data descriptor, so
   * the central directory's size fields are placeholders the producer filled
   * in after the fact (or, for a lying producer, not at all). See the trust
   * model note on `inspectZip`.
   */
  hasDataDescriptor: boolean;
}

export interface ZipInspection {
  entries: ZipEntry[];
  totalCompressed: number;
  totalUncompressed: number;
  /** Whole-archive expansion factor; 0 when nothing is compressed. */
  ratio: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN_SIZE = 22;
/** A ZIP comment is a uint16 length, so the EOCD sits within this of the end. */
const MAX_COMMENT = 0xffff;
/** uint32 saturation: the real value lives in a ZIP64 extra field. */
const ZIP64_SENTINEL = 0xffffffff;
/** General-purpose flag bit 3: sizes follow the entry data, not the header. */
const DATA_DESCRIPTOR_FLAG = 0x0008;

const utf8 = new TextDecoder('utf-8', { fatal: false });

/**
 * Read an archive's central directory.
 *
 * Returns `null` when the buffer is not a readable ZIP — the caller decides
 * whether that is a rejection or simply "not an archive".
 *
 * TRUST MODEL — metadata inspection, not decompression safety. This reads
 * what the archive *claims*: the central directory's declared sizes and
 * offsets, structurally validated (every entry must have a local file header
 * with the right signature at its claimed offset, the directory must fit
 * inside the file, the EOCD's directory size must be consistent, and the
 * bytes the directory walk actually consumes must equal the size the EOCD
 * declares — a non-empty directory declaring zero bytes is rejected). What
 * it cannot do is prove the claims true. A producer that declares 4 bytes and
 * writes 400 MB — or sets flag bit 3 and zeroes the sizes, which is exactly
 * what streaming writers do — passes inspection with declared totals that
 * mean nothing. Enforcement at real decompression time (a inflater that caps
 * bytes emitted per entry and per archive) is the consumer's job; this module
 * gives it the numbers to enforce against and the `hasDataDescriptor` flag to
 * decide when those numbers are lies.
 */
export function inspectZip(buffer: Uint8Array): ZipInspection | null {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const eocd = findEocd(view, buffer.byteLength);
  if (eocd < 0) return null;

  const entryCount = view.getUint16(eocd + 10, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  const directorySize = view.getUint32(eocd + 12, true);
  if (directoryOffset >= buffer.byteLength) return null;
  // The EOCD records the central directory's byte size, and the directory
  // sits immediately before the EOCD record (a ZIP64 archive places its
  // 56-byte ZIP64 EOCD between them, so "before the EOCD" is the correct
  // upper bound, not "before the file"). Checking only against the file
  // length let a directory that overlapped the EOCD itself pass.
  if (directoryOffset + directorySize > eocd) return null;
  // A non-empty directory declaring zero size: the entry count says records
  // follow, the directory size says none of them have room. The two fields
  // contradict each other, and the walk below would read entryCount records
  // (≥46 bytes each) out of a directory that claims no bytes at all.
  if (entryCount > 0 && directorySize === 0) return null;

  const entries: ZipEntry[] = [];
  let cursor = directoryOffset;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > buffer.byteLength) return null;
    if (view.getUint32(cursor, true) !== CENTRAL_SIGNATURE) return null;

    const flags = view.getUint16(cursor + 8, true);
    const compressedBytes = view.getUint32(cursor + 20, true);
    const uncompressedBytes = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const nameEnd = cursor + 46 + nameLength;
    if (nameEnd > buffer.byteLength) return null;

    // Structural validation the old version skipped entirely: the entry must
    // point at a real local file header. Without this, a central directory
    // full of entries whose offsets point anywhere — into the middle of
    // another entry, past EOF, at the EOCD — inspected fine, and whatever
    // consumed the offsets downstream read garbage.
    if (localOffset + 30 > buffer.byteLength) return null;
    if (view.getUint32(localOffset, true) !== LOCAL_SIGNATURE) return null;

    entries.push({
      name: utf8.decode(buffer.subarray(cursor + 46, nameEnd)),
      compressedBytes,
      uncompressedBytes,
      hasDataDescriptor: (flags & DATA_DESCRIPTOR_FLAG) !== 0,
    });

    cursor = nameEnd + extraLength + commentLength;
  }

  // A trailing entry whose extra/comment fields run past the buffer would
  // otherwise be accepted: the loop only bounds-checks the *next* iteration.
  if (cursor > buffer.byteLength) return null;
  // Validate the CONSUMED bytes against the declared directory size. The
  // walk started at directoryOffset and ended at `cursor`, so the entries it
  // read span exactly `cursor - directoryOffset` bytes; a conforming
  // producer's central directory is exactly that span (a ZIP64 record, when
  // present, sits after it and is not part of the directory). A disagreement
  // means the EOCD lies about its own contents: a declared size too small
  // and the walk reads bytes the directory does not own — the ZIP64 EOCD or
  // the EOCD record itself — a declared size too large and bytes the
  // directory claims to cover belong to no entry at all.
  if (cursor - directoryOffset !== directorySize) return null;
  // An empty central directory sits exactly where the EOCD says it starts,
  // which for an empty directory is the EOCD record itself. The explicit
  // bounds guard is belt-and-braces: the consistency check above already
  // forces directoryOffset ≤ eocd, but this read must not be the thing that
  // throws a raw DataView RangeError if that ever changes.
  if (entryCount === 0) {
    if (directoryOffset + 4 > buffer.byteLength) return null;
    if (view.getUint32(directoryOffset, true) !== EOCD_SIGNATURE) return null;
  }

  const totalCompressed = entries.reduce((a, e) => a + e.compressedBytes, 0);
  const totalUncompressed = entries.reduce((a, e) => a + e.uncompressedBytes, 0);

  return {
    entries,
    totalCompressed,
    totalUncompressed,
    ratio: totalCompressed > 0 ? totalUncompressed / totalCompressed : 0,
  };
}

/** Scan backwards for the end-of-central-directory record. */
function findEocd(view: DataView, length: number): number {
  if (length < EOCD_MIN_SIZE) return -1;
  const earliest = Math.max(0, length - EOCD_MIN_SIZE - MAX_COMMENT);
  for (let i = length - EOCD_MIN_SIZE; i >= earliest; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) return i;
  }
  return -1;
}

/**
 * Reject an archive that would cost more to open than it costs to send.
 *
 * `label` names the file type in the error, so the caller is told which upload
 * was refused rather than getting a bare "invalid file".
 */
export function assertSafeArchive(
  buffer: Uint8Array,
  label: string,
  limits: ArchiveLimits = OFFICE_ARCHIVE_LIMITS,
): ZipInspection {
  // A NaN or negative limit compares false against every size, silently
  // disabling the check it was supposed to be — the same trap as a NaN
  // maxBytes. Invalid limits are an error, not "unlimited".
  for (const key of ['maxEntries', 'maxTotalBytes', 'maxEntryBytes', 'maxRatio'] as const) {
    const value = limits[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `Archive limit ${key} must be a positive finite number, got ${String(value)}.`,
        { details: { [key]: value } },
      );
    }
  }

  const zip = inspectZip(buffer);
  if (!zip) {
    throw new ToolkitError('MALFORMED_INPUT', `Could not read this ${label} file.`);
  }

  if (zip.entries.length > limits.maxEntries) {
    throw new ToolkitError(
      'ARCHIVE_BOMB',
      `This ${label} file contains too many parts to process safely.`,
      {
        details: { entries: zip.entries.length, maxEntries: limits.maxEntries },
      },
    );
  }

  for (const entry of zip.entries) {
    // ZIP64 sizes are not readable from the 32-bit fields, and an archive that
    // needs them is far outside anything this product accepts.
    if (entry.uncompressedBytes === ZIP64_SENTINEL || entry.compressedBytes === ZIP64_SENTINEL) {
      throw new ToolkitError('LIMIT_EXCEEDED', `This ${label} file is too large to process.`, {
        details: { entry: entry.name },
      });
    }
    if (entry.uncompressedBytes > limits.maxEntryBytes) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `This ${label} file expands to more data than we can process.`,
        {
          details: { entry: entry.name, uncompressedBytes: entry.uncompressedBytes },
        },
      );
    }
    if (isUnsafeEntryName(entry.name)) {
      // Nothing here writes archive entries to disk today, but a path that
      // escapes its directory has exactly one purpose, and the check costs a
      // comparison.
      throw new ToolkitError(
        'MALFORMED_INPUT',
        `This ${label} file contains an unsafe entry path.`,
        {
          details: { entry: entry.name },
        },
      );
    }
  }

  if (zip.totalUncompressed > limits.maxTotalBytes || zip.ratio > limits.maxRatio) {
    throw new ToolkitError(
      'ARCHIVE_BOMB',
      `This ${label} file expands to more data than we can process.`,
      {
        details: {
          totalUncompressed: zip.totalUncompressed,
          ratio: zip.ratio,
          maxTotalBytes: limits.maxTotalBytes,
          maxRatio: limits.maxRatio,
        },
      },
    );
  }

  return zip;
}

/** Absolute paths, drive letters, and traversal segments. */
function isUnsafeEntryName(name: string): boolean {
  const normalised = name.replace(/\\/g, '/');
  return (
    normalised.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalised) ||
    normalised.split('/').includes('..')
  );
}

/**
 * Everything `assertSafeArchive` does, plus proof that the archive really is
 * the office format it claims to be.
 *
 * A magic-byte check can only see "PK", which is equally true of a JAR, an
 * APK, or a ZIP with a spoofed extension. Requiring the manifest and the part
 * the parser is about to read is the difference between "starts with PK" and
 * "is a DOCX".
 */
export function assertOfficeArchive(
  buffer: Uint8Array,
  label: string,
  requiredEntries: string[],
  limits: ArchiveLimits = OFFICE_ARCHIVE_LIMITS,
): ZipInspection {
  const zip = assertSafeArchive(buffer, label, limits);
  const names = new Set(zip.entries.map((e) => e.name.replace(/\\/g, '/')));

  for (const required of requiredEntries) {
    if (!names.has(required)) {
      throw new ToolkitError(
        'UNSUPPORTED_FORMAT',
        `This does not look like a valid ${label} file.`,
        {
          details: { missing: required },
        },
      );
    }
  }

  return zip;
}

/** Parts every DOCX has. */
export const DOCX_REQUIRED_ENTRIES = ['[Content_Types].xml', 'word/document.xml'];
/** Parts every XLSX has. */
export const XLSX_REQUIRED_ENTRIES = ['[Content_Types].xml', 'xl/workbook.xml'];
