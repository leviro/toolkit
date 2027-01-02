/**
 * Lossless JPEG metadata stripping.
 *
 * (`jpegForPdf` + `unrotatedExif`). The strategy keeps ordinary JPEG scan
 * data byte-identical, drops application metadata (Exif — including GPS and
 * thumbnails — comments, and non-JFIF APP segments), keeps the codec tables
 * and frame headers, and truncates a JFIF header to its basic 12-byte form so
 * the optional embedded thumbnail goes with the metadata.
 *
 * Toolkit changes:
 *
 * - `stripJpegMetadata` FAILS CLOSED: it never returns unstripped bytes on
 *   any error (for example rotated Exif, ICC profile, unusual SOF, or a
 *   truncated stream that cannot be stripped losslessly). Instead of
 *   shipping the original photo with its GPS metadata, it throws a typed
 *   `ToolkitError` — the caller must re-encode (see the `/browser` subpath).
 * - `jpegForPdf` keeps the `null`-means-fallback contract exactly
 *   (the PDF pipeline swaps in its lossless PNG fallback), by catching the
 *   typed errors.
 * - The orientation the strip verified is reported back, so a caller that
 *   needs to know what the photo claimed can.
 */
import { type BinaryInput, ToolkitError, toUint8Array } from '@leviro/toolkit-core';
import { parseExifBytes } from './exif.js';
import { DEFAULT_MAX_INPUT_BYTES, resolvePositiveInt } from './limits.js';

export interface JpegStripResult {
  /** Metadata-stripped JPEG. Scan data is byte-identical to the input. */
  bytes: Uint8Array;
  /**
   * Orientation tag the source claimed (1 = normal). A rotated Exif fails the
   * strip closed unless `allowRotated` is set; the Exif is removed either way,
   * so that caller must apply the reported rotation itself.
   */
  orientation: number;
}

export interface StripJpegOptions {
  /** Input size cap (default 25 MB). */
  maxBytes?: number;
  signal?: AbortSignal;
  /** Strip a photo with orientation 2..8 instead of refusing it. */
  allowRotated?: boolean;
}

function fail(
  code: 'MALFORMED_INPUT' | 'UNSUPPORTED_FORMAT',
  reason: string,
  detail?: Record<string, unknown>,
): ToolkitError {
  return new ToolkitError(code, `JPEG metadata strip failed (${reason}).`, {
    details: { reason, ...detail },
  });
}

/**
 * Strip Exif/APP/COM metadata from a JPEG without touching the scan data.
 *
 * Throws (never returns the input): `UNSUPPORTED_FORMAT` for a non-JPEG or
 * for a JPEG that cannot be stripped losslessly (rotated Exif, embedded ICC
 * profile, unusual sampling); `MALFORMED_INPUT` for a truncated or corrupt
 * stream. Re-encode via `/browser` when a lossless strip is not possible —
 * returning the original bytes would leak the very metadata being removed.
 */
export async function stripJpegMetadata(
  input: BinaryInput,
  options?: StripJpegOptions,
): Promise<JpegStripResult> {
  const maxBytes = resolvePositiveInt(options?.maxBytes, DEFAULT_MAX_INPUT_BYTES, 'maxBytes');
  const bytes = await toUint8Array(input, { maxBytes, signal: options?.signal });
  const stripped = stripJpegBytes(bytes, options?.allowRotated === true);
  return stripped;
}

function stripJpegBytes(bytes: Uint8Array, allowRotated: boolean): JpegStripResult {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw fail('UNSUPPORTED_FORMAT', 'not-a-jpeg');
  }
  let orientation = 1;
  const chunks: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;
  let frame = false;
  while (offset + 4 <= bytes.length) {
    const start = offset;
    if (bytes[offset++] !== 0xff)
      throw fail('MALFORMED_INPUT', 'garbage-between-markers', { offset: start });
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    // `marker === undefined` means the byte stream ended mid-marker; the
    // truncation guard below covers the same failure class.
    if (marker === undefined || offset + 2 > bytes.length)
      throw fail('MALFORMED_INPUT', 'truncated-marker-length', { offset });
    const length = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
    const end = offset + length;
    if (length < 2 || end > bytes.length) {
      throw fail('MALFORMED_INPUT', 'truncated-segment', { offset: start, length });
    }
    const payload = bytes.subarray(offset + 2, end);
    // ICC profiles and Adobe color transforms require the caller's decoder;
    // dropping them would shift colours, so the strip refuses (fail closed).
    if (marker === 0xe2 || marker === 0xee) {
      throw fail('UNSUPPORTED_FORMAT', 'icc-or-adobe-segment', { marker });
    }
    if (marker === 0xe1 && isExifPayload(payload)) {
      // The Exif IFD0 orientation decides: a rotated photo must keep its
      // orientation tag or render sideways, and keeping the tag means keeping
      // Exif. Refuse both ways rather than guess.
      const exif = parseExifBytes(bytes);
      const orientationTag = exif.ifd0.find((t) => t.tag === 0x0112);
      const claimed =
        orientationTag && Array.isArray(orientationTag.value) ? orientationTag.value[0] : undefined;
      const rotated = typeof claimed === 'number' && claimed >= 2 && claimed <= 8;
      if (typeof claimed === 'number' && claimed !== 1 && !(allowRotated && rotated)) {
        throw fail('UNSUPPORTED_FORMAT', 'rotated-exif', { orientation: claimed });
      }
      if (typeof claimed === 'number') orientation = claimed;
    }
    if (marker === 0xc0 || marker === 0xc2) {
      // 8-bit precision, 1 or 3 components: the shapes every browser and
      // pdf-lib decoder handles. Anything else (CMYK, 12-bit, progressive-adjacent
      // oddities) is left to the re-encode adapters.
      if (payload.length < 6 || payload[0] !== 8 || ![1, 3].includes(payload[5]!)) {
        throw fail('UNSUPPORTED_FORMAT', 'unusual-sof', { marker });
      }
      frame = true;
    } else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      throw fail('UNSUPPORTED_FORMAT', 'unusual-sof', { marker });
    }
    if (marker === 0xda) {
      if (!frame) throw fail('MALFORMED_INPUT', 'sos-without-frame');
      // Everything from the SOS onwards (entropy-coded scan + EOI) is kept
      // byte-identical — this is what makes the strip lossless.
      chunks.push(bytes.subarray(start));
      const output = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
      let written = 0;
      for (const chunk of chunks) {
        output.set(chunk, written);
        written += chunk.length;
      }
      return { bytes: output, orientation };
    }
    // Keep codec tables/frame headers; discard APP and COM metadata. JFIF's
    // basic header helps grayscale/RGB decoding; its optional thumbnail does
    // not, so the header is truncated to 12 payload bytes (18 total).
    if (marker === 0xe0) {
      if (payload.length < 14 || String.fromCharCode(...payload.subarray(0, 5)) !== 'JFIF\0') {
        throw fail('UNSUPPORTED_FORMAT', 'malformed-jfif');
      }
      const header = new Uint8Array(18);
      header.set([0xff, 0xe0, 0, 16]);
      header.set(payload.subarray(0, 12), 4);
      chunks.push(header);
    } else if (!(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe) {
      chunks.push(bytes.subarray(start, end));
    }
    offset = end;
  }
  // Reached EOI (or ran out) without a start of scan: nothing decodable.
  throw fail('MALFORMED_INPUT', 'missing-start-of-scan');
}

function isExifPayload(payload: Uint8Array): boolean {
  return payload.length >= 6 && String.fromCharCode(...payload.subarray(0, 6)) === 'Exif\0\0';
}

/**
 * PDF-embedding wrapper. Returns the stripped JPEG, or `null` when the input cannot be
 * embedded losslessly (non-JPEG, rotated Exif, ICC profile, unusual encoding,
 * corrupt stream) — the caller swaps in its lossless re-encode fallback.
 *
 * Never leaks: a `null` return means the ORIGINAL bytes must not be embedded.
 */
export async function jpegForPdf(
  input: BinaryInput,
  options?: StripJpegOptions,
): Promise<Uint8Array | null> {
  try {
    const { bytes } = await stripJpegMetadata(input, options);
    return bytes;
  } catch (err) {
    if (err instanceof ToolkitError) return null;
    throw err;
  }
}
