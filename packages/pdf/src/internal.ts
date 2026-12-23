/**
 * Shared load/save plumbing for every PDF operation.
 *
 * Order of checks, cheapest and most decisive first:
 *
 * 1. `%PDF` magic within the first 1024 bytes (ISO 32000-1:10.2) — a
 *    non-PDF never reaches the parser.
 * 2. Encryption scan — pdf-lib CANNOT parse encrypted documents (it throws
 *    its own error, and even `{ ignoreEncryption: true }` fails on real
 *    encrypted files because the string/object streams are ciphertext). So
 *    encryption is detected on the raw bytes BEFORE loading: the trailer's
 *    `/Encrypt N R` entry is always plain text (a trailer dictionary is
 *    never inside an object stream), and the token pattern requires
 *    whitespace + two integers + `R`, which rendered document text does not
 *    produce (pinned by a decoy test). A second safety net maps pdf-lib's
 *    own "is encrypted" error to the same code.
 * 3. `PDFDocument.load`, with every non-Toolkit failure mapped to
 *    `MALFORMED_INPUT` carrying the engine's error as `cause`.
 * 4. Page-count budget, before any copying allocates.
 */

import { ToolkitError, toUint8Array } from '@leviro/toolkit-core';
import { PDFDocument } from 'pdf-lib';
import { enforceBytes, enforcePages, type PdfLimits, resolveLimits } from './limits.js';

export const PDF_MAGIC = '%PDF';
/** ISO 32000-1 §7.5.2: the header must appear within the first 1024 bytes. */
const HEADER_SEARCH_WINDOW = 1024;
const ENCRYPT_TOKEN = '/Encrypt';

export type { PdfLimits };
export { enforceBytes, enforcePages, resolveLimits, toUint8Array };

/** Find `%PDF` in the first 1024 bytes. Returns the offset, or -1. */
export function findPdfHeader(bytes: Uint8Array): number {
  const limit = Math.min(bytes.length, HEADER_SEARCH_WINDOW);
  outer: for (let i = 0; i <= limit - PDF_MAGIC.length; i++) {
    for (let j = 0; j < PDF_MAGIC.length; j++) {
      if (bytes[i + j] !== PDF_MAGIC.charCodeAt(j)) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * Detect trailer encryption on raw bytes. `Buffer.indexOf` searches latin1
 * bytes without materialising a full string copy; the small window after the
 * token is validated with a regex requiring `/Encrypt <int> <int> R`.
 */
export function hasEncryptEntry(bytes: Uint8Array): boolean {
  const view = bytes;
  let from = 0;
  for (;;) {
    const at = indexOfAscii(view, ENCRYPT_TOKEN, from);
    if (at === -1) return false;
    const window = view.subarray(at, Math.min(view.length, at + ENCRYPT_TOKEN.length + 32));
    // \s+ int \s+ int \s+ R — the trailer's dict entry, not document text.
    if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(decodeAscii(window))) return true;
    from = at + ENCRYPT_TOKEN.length;
  }
}

function indexOfAscii(haystack: Uint8Array, needle: string, from: number): number {
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(haystack)) {
    return (haystack as Buffer).indexOf(needle, from);
  }
  // Browser path: no Buffer.indexOf. Linear scan; the needle is 8 bytes.
  const n0 = needle.charCodeAt(0);
  outer: for (let i = from; i <= haystack.length - needle.length; i++) {
    if (haystack[i] !== n0) continue;
    for (let j = 1; j < needle.length; j++) {
      if (haystack[i + j] !== needle.charCodeAt(j)) continue outer;
    }
    return i;
  }
  return -1;
}

/** Sniff the PDF version from the header, e.g. "1.7". Null when absent. */
export function sniffVersion(bytes: Uint8Array): string | null {
  const limit = Math.min(bytes.length, HEADER_SEARCH_WINDOW);
  const head =
    typeof Buffer !== 'undefined' && Buffer.isBuffer(bytes)
      ? bytes.subarray(0, limit).toString('latin1')
      : decodeAscii(bytes.subarray(0, limit));
  const m = /%PDF-(\d+\.\d+)/.exec(head);
  return m ? (m[1] as string) : null;
}

function decodeAscii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i] as number);
  return out;
}

export interface LoadedPdf {
  doc: PDFDocument;
  byteSize: number;
  version: string | null;
}

/**
 * Normalize, validate and parse a PDF input. Throws typed ToolkitErrors:
 * `INVALID_INPUT` (non-binary), `LIMIT_EXCEEDED` (byte/page budgets),
 * `MALFORMED_INPUT` (no header / parser failure), `ENCRYPTED_INPUT`.
 */
export async function loadPdf(
  input: Uint8Array,
  limits: PdfLimits,
  label = 'PDF',
): Promise<LoadedPdf> {
  const version = sniffVersion(input);
  if (findPdfHeader(input) === -1) {
    throw new ToolkitError(
      'MALFORMED_INPUT',
      `${label} is not a PDF: no %PDF header found in the first ${HEADER_SEARCH_WINDOW} bytes.`,
    );
  }
  if (hasEncryptEntry(input)) {
    throw new ToolkitError(
      'ENCRYPTED_INPUT',
      `${label} is encrypted (password-protected). Decrypt it first — the toolkit does not attempt to bypass passwords.`,
    );
  }
  let doc: PDFDocument;
  let pageCount: number;
  try {
    doc = await PDFDocument.load(input, {
      // Encrypted files never reach here (scanned above); this flag only
      // suppresses pdf-lib's own encrypted-input error for files whose
      // encryption marker our scan missed, which then fail parsing anyway
      // and surface as MALFORMED_INPUT via the catch below.
      ignoreEncryption: true,
    });
    // getPageCount is INSIDE the try: pdf-lib "repairs" some stub documents
    // (e.g. a header-only file) into a doc with no Pages tree, and the raw
    // TypeError from reading `.Pages` must still come out as a typed error.
    pageCount = doc.getPageCount();
  } catch (error) {
    if (error instanceof ToolkitError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/encrypted/i.test(message)) {
      throw new ToolkitError('ENCRYPTED_INPUT', `${label} is encrypted (password-protected).`, {
        cause: error,
      });
    }
    throw new ToolkitError('MALFORMED_INPUT', `${label} could not be parsed: ${message}`, {
      cause: error,
    });
  }
  enforcePages(pageCount, limits.maxPages, label);
  return { doc, byteSize: input.byteLength, version };
}

/** Normalize binary input with the per-file byte cap. */
export async function normalizeInput(input: unknown, limits: PdfLimits): Promise<Uint8Array> {
  return toUint8Array(input as never, { maxBytes: limits.maxFileBytes });
}

/** Save and enforce the output byte budget (post-allocation — see limits.ts). */
export async function savePdf(
  doc: PDFDocument,
  limits: PdfLimits,
  label = 'PDF',
): Promise<Uint8Array> {
  const bytes = await doc.save();
  enforceBytes(bytes.byteLength, limits.maxOutputBytes, label, 'output');
  return bytes;
}
