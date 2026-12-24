/**
 * Engine-free PDF header inspection.
 *
 * Kept separate from `internal.ts` so optional-peer subpaths (`/browser-render`,
 * `/text-extract`) can reject non-PDF inputs before loading `pdfjs-dist`
 * without pulling `pdf-lib` into their bundle closure.
 */

export const PDF_MAGIC = '%PDF';

/** ISO 32000-1 §7.5.2: the `%PDF` header must appear within the first 1024 bytes. */
export const HEADER_SEARCH_WINDOW = 1024;

/** Find `%PDF` in the first 1024 bytes. Returns the byte offset, or -1. */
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

/** Sniff the PDF version from the header, e.g. `"1.7"`. Null when absent. */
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
