/**
 * Shared load/save plumbing for every PDF operation.
 *
 * Order of checks, cheapest and most decisive first:
 *
 * 1. `%PDF` magic within the first 1024 bytes (ISO 32000-1:10.2) — a
 *    non-PDF never reaches the parser.
 * 2. `PDFDocument.load` with encryption rejection LEFT ON (no
 *    `ignoreEncryption`): pdf-lib parses the trailer, finds `/Encrypt`, and
 *    throws its own `EncryptedPDFError` — the structured, parser-level
 *    detection. No raw-byte token scanning is needed and none is done.
 *    pdf-lib 1.17.1's ES5 emit breaks `instanceof` for `EncryptedPDFError`
 *    (the compiled constructor extends `Error` via `.call`, which returns a
 *    fresh object, so the thrown value is a plain `Error`), so the check is
 *    `instanceof` first (correct if/when upstream fixes the emit) with a
 *    match on the error's fixed message as the working path. An encrypted
 *    document whose parse fails before the trailer is read surfaces as
 *    `MALFORMED_INPUT` — still rejected, with the engine cause attached.
 * 3. `updateMetadata: false` on load: pdf-lib's default RESTAMPS the Info
 *    dictionary at load time (ModDate/Producer), which would corrupt the
 *    "original metadata" an inspection must report. `save()` does NOT
 *    restamp (verified in pdf-lib 1.17.1 source); documents created with
 *    `PDFDocument.create()` are stamped once at creation — inherent to
 *    output documents, not to this wrapper.
 * 4. Page-count budget, before any copying allocates.
 */

import { ToolkitError, toUint8Array } from '@leviro/toolkit-core';
import { EncryptedPDFError, PDFDocument } from 'pdf-lib';
import { enforceBytes, enforcePages, type PdfLimits, resolveLimits } from './limits.js';

export const PDF_MAGIC = '%PDF';
/** ISO 32000-1 §7.5.2: the header must appear within the first 1024 bytes. */
const HEADER_SEARCH_WINDOW = 1024;

/**
 * pdf-lib 1.17.1's compiled `EncryptedPDFError` fails `instanceof` (see the
 * module doc), so also match the fixed sentence its constructor emits. The
 * match is the full phrase, not a loose /encrypted/i, so a malformed
 * document whose parse error happens to mention encryption is not
 * misclassified.
 */
const ENCRYPTED_MESSAGE = 'Input document to `PDFDocument.load` is encrypted.';

export function isEncryptedPdfError(error: unknown): boolean {
  if (error instanceof EncryptedPDFError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(ENCRYPTED_MESSAGE);
}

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
  let doc: PDFDocument;
  let pageCount: number;
  try {
    doc = await PDFDocument.load(input, {
      // Encryption rejection deliberately NOT bypassed: pdf-lib's own
      // trailer-level check (its `EncryptedPDFError`) is the detection
      // mechanism, mapped to ENCRYPTED_INPUT below.
      // updateMetadata:false keeps the document's ORIGINAL Info dict
      // readable — pdf-lib's default restamps ModDate/Producer at load.
      updateMetadata: false,
    });
    // getPageCount is INSIDE the try: pdf-lib "repairs" some stub documents
    // (e.g. a header-only file) into a doc with no Pages tree, and the raw
    // TypeError from reading `.Pages` must still come out as a typed error.
    pageCount = doc.getPageCount();
  } catch (error) {
    if (error instanceof ToolkitError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (isEncryptedPdfError(error)) {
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
