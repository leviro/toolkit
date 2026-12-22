/**
 * Magic-byte format sniffing.
 *
 * Deliberately minimal: enough to reject "not what the extension claims"
 * before a parser allocates, not a full content-type database. Each package
 * layers its own stricter validation on top; this is the first gate.
 */

export interface FormatDetection {
  category: string;
  mime: string;
  ext: string;
}

interface Signature {
  category: string;
  mime: string;
  ext: string;
  /** Byte pattern; `null` means "match anything" at this offset. */
  bytes: Array<number | null>;
  /** Optional ASCII string that must appear at `stringOffset`. */
  stringAt?: { offset: number; value: string };
}

const SIGNATURES: Signature[] = [
  { category: 'pdf', mime: 'application/pdf', ext: '.pdf', bytes: [0x25, 0x50, 0x44, 0x46] }, // %PDF
  {
    category: 'png',
    mime: 'image/png',
    ext: '.png',
    bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  },
  { category: 'jpeg', mime: 'image/jpeg', ext: '.jpg', bytes: [0xff, 0xd8, 0xff] },
  { category: 'gif', mime: 'image/gif', ext: '.gif', bytes: [0x47, 0x49, 0x46, 0x38] }, // GIF8
  { category: 'zip', mime: 'application/zip', ext: '.zip', bytes: [0x50, 0x4b, 0x03, 0x04] },
  { category: 'gzip', mime: 'application/gzip', ext: '.gz', bytes: [0x1f, 0x8b] },
  {
    category: 'webp',
    mime: 'image/webp',
    ext: '.webp',
    bytes: [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50],
  },
];

/**
 * Detect a format from leading bytes. Returns `null` for unknown formats —
 * callers decide whether unknown is an error or simply "no match".
 *
 * ZIP-family office formats (docx/xlsx/pptx) all sniff as `zip` here; the
 * office-specific check is `assertOfficeArchive` in `./zip.js`, which verifies
 * the required parts rather than guessing from the extension.
 */
export function sniffFormat(bytes: Uint8Array): FormatDetection | null {
  for (const sig of SIGNATURES) {
    if (bytes.length < sig.bytes.length) continue;
    let match = true;
    for (let i = 0; i < sig.bytes.length; i++) {
      const expected = sig.bytes[i];
      if (expected !== null && bytes[i] !== expected) {
        match = false;
        break;
      }
    }
    if (match) return { category: sig.category, mime: sig.mime, ext: sig.ext };
  }
  return null;
}
