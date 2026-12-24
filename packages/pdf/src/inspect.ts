/**
 * PDF inspection: page count, per-page geometry, version, metadata, and an
 * encrypted verdict — without mutating anything.
 *
 * Encrypted documents are reported, not rejected: `inspectPdf` is the tool
 * that tells the user WHY the other operations refuse the file. Encryption
 * is detected structurally — pdf-lib parses the trailer, finds `/Encrypt`,
 * and raises its own error (mapped to `ENCRYPTED_INPUT` by `loadPdf`) — so
 * an encrypted document comes back as
 * `{ encrypted: true, pageCount: null, pages: [], metadata: null }` with
 * the byte size and header version still sniffed from the raw bytes: an
 * honest "I can see it is a PDF, it is locked, and nothing more is
 * readable" rather than a thrown error or a fabricated page count. An
 * encrypted document so damaged that parsing fails before the trailer is
 * read is reported as `MALFORMED_INPUT` like any other unreadable file.
 *
 * Metadata is the document's ORIGINAL Info dict: the load passes
 * `updateMetadata: false`, because pdf-lib's default restamps ModDate and
 * Producer at load time and an inspection must report what the file says,
 * not what the parser wrote over it.
 */
import {
  createAbortContext,
  reportProgress,
  ToolkitError,
  throwIfAbortedWithContext,
} from '@leviro/toolkit-core';
import {
  enforceBytes,
  findPdfHeader,
  loadPdf,
  normalizeInput,
  resolveLimits,
  sniffVersion,
} from './internal.js';
import { assertOptionsObject, type PdfLimits } from './limits.js';

export interface PdfPageInfo {
  /** 0-based. */
  index: number;
  /** Points (1/72 inch), as stored — NOT accounting for rotation. */
  width: number;
  height: number;
  /** Page rotation in degrees, normalized to 0..359. */
  rotation: number;
}

export interface PdfMetadata {
  title?: string;
  author?: string;
  subject?: string;
  /** pdf-lib stores keywords as an array but reads them back space-joined. */
  keywords?: string;
  creator?: string;
  producer?: string;
  /** ISO-8601 UTC. */
  creationDate?: string;
  modificationDate?: string;
}

export interface PdfInspection {
  /** Input size in bytes. */
  byteSize: number;
  /** Header version like "1.7", or null when no valid header was found. */
  version: string | null;
  encrypted: boolean;
  /** 0 when the document has no pages; null when encrypted (unreadable). */
  pageCount: number | null;
  /** Per-page geometry; empty when encrypted. */
  pages: PdfPageInfo[];
  /** Only the fields the document actually carries; null when encrypted. */
  metadata: PdfMetadata | null;
}

export interface InspectPdfOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: import('@leviro/toolkit-core').ProgressEvent) => void;
  limits?: Partial<PdfLimits>;
}

export async function inspectPdf(
  input: Uint8Array | ArrayBuffer | ArrayBufferView | Blob,
  options: InspectPdfOptions = {},
): Promise<PdfInspection> {
  assertOptionsObject(options);
  const limits = resolveLimits(options.limits);
  const ctx = createAbortContext({ signal: options.signal, timeoutMs: options.timeoutMs });
  try {
    throwIfAbortedWithContext(ctx.signal);
    const bytes = await normalizeInput(input, limits, ctx.signal);
    throwIfAbortedWithContext(ctx.signal);
    enforceBytes(bytes.byteLength, limits.maxTotalBytes, 'PDF', 'input');

    const version = sniffVersion(bytes);
    if (findPdfHeader(bytes) === -1) {
      throw new ToolkitError(
        'MALFORMED_INPUT',
        'PDF is not a PDF: no %PDF header found in the first 1024 bytes.',
      );
    }

    let doc: import('pdf-lib').PDFDocument;
    try {
      ({ doc } = await loadPdf(bytes, limits));
    } catch (error) {
      if (error instanceof ToolkitError && error.code === 'ENCRYPTED_INPUT') {
        // Cancellation lands BEFORE the encrypted verdict is returned: an
        // abort or timeout that fires during the parse must not come back
        // as a successful inspection result.
        throwIfAbortedWithContext(ctx.signal);
        return {
          byteSize: bytes.byteLength,
          version,
          encrypted: true,
          pageCount: null,
          pages: [],
          metadata: null,
        };
      }
      throw error;
    }
    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'decode', ratio: 0.5 });

    const pageCount = doc.getPageCount();
    const pages: PdfPageInfo[] = [];
    for (let i = 0; i < pageCount; i++) {
      throwIfAbortedWithContext(ctx.signal);
      const page = doc.getPage(i);
      const angle = ((page.getRotation().angle % 360) + 360) % 360;
      pages.push({ index: i, width: page.getWidth(), height: page.getHeight(), rotation: angle });
    }

    const metadata: PdfMetadata = {};
    const put = (key: keyof PdfMetadata, value: string | undefined): void => {
      if (value === undefined || value === '') return;
      metadata[key] = value;
    };
    const putDate = (
      key: 'creationDate' | 'modificationDate',
      read: () => Date | undefined,
    ): void => {
      let value: Date | undefined;
      try {
        value = read();
      } catch {
        return;
      }
      if (value instanceof Date && !Number.isNaN(value.getTime())) {
        metadata[key] = value.toISOString();
      }
    };
    put('title', doc.getTitle());
    put('author', doc.getAuthor());
    put('subject', doc.getSubject());
    put('keywords', doc.getKeywords());
    put('creator', doc.getCreator());
    put('producer', doc.getProducer());
    putDate('creationDate', () => doc.getCreationDate());
    putDate('modificationDate', () => doc.getModificationDate());

    throwIfAbortedWithContext(ctx.signal);
    reportProgress(options.onProgress, { phase: 'complete', ratio: 1, completed: 1, total: 1 });
    return {
      byteSize: bytes.byteLength,
      version,
      encrypted: false,
      pageCount,
      pages,
      metadata: Object.keys(metadata).length > 0 ? metadata : null,
    };
  } finally {
    ctx.cleanup();
  }
}
