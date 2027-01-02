/**
 * Pre-decode header dimension inspection for PNG, JPEG, GIF, and WebP.
 *
 * Inspects raw container/frame headers before `createImageBitmap` or native
 * decoders allocate pixel buffers. Rejects truncated/corrupt headers and
 * invalid dimensions with `MALFORMED_INPUT`, and excessive pixel budgets with
 * `PIXEL_LIMIT_EXCEEDED` using overflow-safe arithmetic.
 */
import { sniffFormat, ToolkitError } from '@leviro/toolkit-core';
import { type ExifResult, parseExifBytes, parseTiffBytes } from './exif.js';
import type { Size } from './geometry.js';
import { assertPixelBudget, DEFAULT_MAX_PIXELS, resolvePositiveInt } from './limits.js';

function malformed(reason: string, details?: Record<string, unknown>): ToolkitError {
  return new ToolkitError('MALFORMED_INPUT', `Malformed image header (${reason}).`, {
    details: { reason, ...details },
  });
}

export function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return out;
}

function parsePngDimensions(bytes: Uint8Array): Size {
  // 8-byte PNG signature + 4-byte length + 4-byte "IHDR" + 13-byte IHDR + 4-byte CRC.
  if (bytes.length < 33) {
    throw malformed('truncated-png-ihdr', { length: bytes.length });
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrLen = dv.getUint32(8, false);
  if (ihdrLen !== 13 || asciiAt(bytes, 12, 4) !== 'IHDR') {
    throw malformed('missing-or-invalid-ihdr', { ihdrLen });
  }
  const width = dv.getUint32(16, false);
  const height = dv.getUint32(20, false);
  // PNG spec: width/height must be in [1, 2^31 - 1].
  if (width === 0 || height === 0 || width > 0x7fffffff || height > 0x7fffffff) {
    throw malformed('invalid-png-dimensions', { width, height });
  }
  return { width, height };
}

function parseGifDimensions(bytes: Uint8Array): Size {
  // 6-byte "GIF87a"/"GIF89a" + 7-byte Logical Screen Descriptor.
  if (bytes.length < 13) {
    throw malformed('truncated-gif-header', { length: bytes.length });
  }
  const sig = asciiAt(bytes, 0, 6);
  if (sig !== 'GIF87a' && sig !== 'GIF89a') {
    throw malformed('invalid-gif-signature', { sig });
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = dv.getUint16(6, true);
  const height = dv.getUint16(8, true);
  if (width === 0 || height === 0) {
    throw malformed('invalid-gif-dimensions', { width, height });
  }
  return { width, height };
}

function parseJpegDimensions(bytes: Uint8Array): Size {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw malformed('invalid-jpeg-soi');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      throw malformed('jpeg-expected-marker', { offset });
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) {
      throw malformed('jpeg-truncated-marker', { offset });
    }
    const marker = bytes[offset++]!;
    if (marker === 0x00) {
      throw malformed('jpeg-invalid-marker-00', { offset });
    }
    // Standalone markers with no length field.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    // EOI or SOS before any SOF frame header means no decodable dimensions.
    if (marker === 0xd9 || marker === 0xda) {
      throw malformed('jpeg-missing-sof', { marker });
    }
    if (offset + 2 > bytes.length) {
      throw malformed('jpeg-truncated-segment-length', { marker, offset });
    }
    const length = dv.getUint16(offset, false);
    if (length < 2 || length > bytes.length - offset) {
      throw malformed('jpeg-truncated-segment', { marker, offset, length });
    }
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (length < 8) {
        throw malformed('jpeg-truncated-sof', { marker, length });
      }
      const precision = bytes[offset + 2] ?? 0;
      const height = dv.getUint16(offset + 3, false);
      const width = dv.getUint16(offset + 5, false);
      const components = bytes[offset + 7] ?? 0;
      if (precision === 0 || components === 0 || width === 0 || height === 0) {
        throw malformed('invalid-jpeg-sof-dimensions', {
          marker,
          precision,
          components,
          width,
          height,
        });
      }
      return { width, height };
    }
    offset += length;
  }
  throw malformed('jpeg-missing-sof');
}

function parseWebpDimensions(bytes: Uint8Array): Size {
  // 12-byte "RIFF" + size + "WEBP", then at least an 8-byte chunk header.
  if (bytes.length < 20 || asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 4) !== 'WEBP') {
    throw malformed('truncated-or-invalid-webp-riff', { length: bytes.length });
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = dv.getUint32(4, true);
  if (riffSize < 12 || riffSize > bytes.length - 8) {
    throw malformed('invalid-webp-riff-size', { riffSize, length: bytes.length });
  }
  const fourcc = asciiAt(bytes, 12, 4);
  const chunkSize = dv.getUint32(16, true);
  const payloadOffset = 20;
  if (chunkSize > riffSize - 12 || chunkSize > bytes.length - payloadOffset) {
    throw malformed('truncated-webp-chunk', { fourcc, chunkSize });
  }

  if (fourcc === 'VP8 ') {
    if (chunkSize < 10) {
      throw malformed('truncated-webp-vp8', { chunkSize });
    }
    // Bit 0 of frame tag must be 0 (keyframe).
    if ((bytes[payloadOffset]! & 1) !== 0) {
      throw malformed('webp-vp8-not-keyframe');
    }
    if (
      bytes[payloadOffset + 3] !== 0x9d ||
      bytes[payloadOffset + 4] !== 0x01 ||
      bytes[payloadOffset + 5] !== 0x2a
    ) {
      throw malformed('invalid-webp-vp8-start-code');
    }
    const width = dv.getUint16(payloadOffset + 6, true) & 0x3fff;
    const height = dv.getUint16(payloadOffset + 8, true) & 0x3fff;
    if (width === 0 || height === 0) {
      throw malformed('invalid-webp-vp8-dimensions', { width, height });
    }
    return { width, height };
  }

  if (fourcc === 'VP8L') {
    if (chunkSize < 5 || bytes[payloadOffset] !== 0x2f) {
      throw malformed('invalid-webp-vp8l-header', { chunkSize });
    }
    const bits = dv.getUint32(payloadOffset + 1, true);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return { width, height };
  }

  if (fourcc === 'VP8X') {
    if (chunkSize !== 10) {
      throw malformed('invalid-webp-vp8x', { chunkSize });
    }
    const width =
      (bytes[payloadOffset + 4]! |
        (bytes[payloadOffset + 5]! << 8) |
        (bytes[payloadOffset + 6]! << 16)) +
      1;
    const height =
      (bytes[payloadOffset + 7]! |
        (bytes[payloadOffset + 8]! << 8) |
        (bytes[payloadOffset + 9]! << 16)) +
      1;
    return { width, height };
  }

  throw malformed('unsupported-webp-chunk', { fourcc });
}

function requireBytes(bytes: unknown, fn: string): asserts bytes is Uint8Array {
  if (!(bytes instanceof Uint8Array)) {
    throw new ToolkitError('INVALID_INPUT', `${fn} expects a Uint8Array.`);
  }
}

/**
 * Inspect raw header dimensions for PNG, JPEG, GIF, or WebP and verify the
 * pixel budget before any decoder allocates.
 *
 * When `mime` is omitted, the format is sniffed from leading magic bytes.
 */
export function inspectImageDimensions(
  bytes: Uint8Array,
  mime?: string,
  maxPixels: number = DEFAULT_MAX_PIXELS,
): Size {
  requireBytes(bytes, 'inspectImageDimensions');
  const resolvedMaxPixels = resolvePositiveInt(maxPixels, DEFAULT_MAX_PIXELS, 'maxPixels');
  const resolvedMime = mime ?? sniffFormat(bytes)?.mime;
  let size: Size;
  switch (resolvedMime) {
    case 'image/png':
      size = parsePngDimensions(bytes);
      break;
    case 'image/jpeg':
      size = parseJpegDimensions(bytes);
      break;
    case 'image/gif':
      size = parseGifDimensions(bytes);
      break;
    case 'image/webp':
      size = parseWebpDimensions(bytes);
      break;
    default:
      throw new ToolkitError(
        'UNSUPPORTED_FORMAT',
        `Unsupported image format "${String(resolvedMime ?? 'unknown')}".`,
        { details: { mime: resolvedMime ?? null } },
      );
  }
  assertPixelBudget(size.width, size.height, resolvedMaxPixels);
  return size;
}

/**
 * Same as `inspectImageDimensions`, but returns `null` for formats outside the
 * four pre-decode parsers (used by adapters that support additional codecs).
 */
export function inspectImageDimensionsIfKnown(
  bytes: Uint8Array,
  mime: string | undefined,
  maxPixels: number,
): Size | null {
  if (
    mime !== 'image/png' &&
    mime !== 'image/jpeg' &&
    mime !== 'image/gif' &&
    mime !== 'image/webp'
  ) {
    return null;
  }
  return inspectImageDimensions(bytes, mime, maxPixels);
}

function extractOrientation(exif: ExifResult): number | undefined {
  const tag = exif.ifd0.find((entry) => entry.tag === 0x0112);
  // TIFF Orientation (0x0112) is strictly a single SHORT (type 3, count 1) in 1..8;
  // libexif/sharp ignore non-SHORT, multi-element, or out-of-range tags.
  if (tag?.type !== 3 || tag.count !== 1) return undefined;
  if (!Array.isArray(tag.value) || tag.value.length !== 1) return undefined;
  const val = tag.value[0];
  if (typeof val !== 'number' || !Number.isInteger(val) || val < 1 || val > 8) {
    return undefined;
  }
  return val;
}

/**
 * Read the EXIF IFD0 Orientation tag (1..8) when present, or `undefined`.
 * Supports JPEG APP1, PNG `eXIf`, and WebP VP8X `EXIF` chunks.
 * When `mime` is omitted, the format is sniffed from leading magic bytes.
 * Never throws on malformed EXIF — used only for orientation hints.
 */
export function readExifOrientation(bytes: Uint8Array, mime?: string): number | undefined {
  requireBytes(bytes, 'readExifOrientation');
  const resolvedMime = mime ?? sniffFormat(bytes)?.mime;
  try {
    if (resolvedMime === 'image/jpeg') {
      return extractOrientation(parseExifBytes(bytes));
    }
    if (resolvedMime === 'image/png') {
      if (
        bytes.length < 33 ||
        bytes[0] !== 0x89 ||
        bytes[1] !== 0x50 ||
        bytes[2] !== 0x4e ||
        bytes[3] !== 0x47 ||
        bytes[4] !== 0x0d ||
        bytes[5] !== 0x0a ||
        bytes[6] !== 0x1a ||
        bytes[7] !== 0x0a
      ) {
        return undefined;
      }
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let offset = 8;
      while (offset + 12 <= bytes.length) {
        const chunkLength = dv.getUint32(offset, false);
        if (chunkLength > 0x7fffffff || chunkLength > bytes.length - offset - 12) break;
        const chunkType = asciiAt(bytes, offset + 4, 4);
        const dataStart = offset + 8;
        if (chunkType === 'eXIf') {
          let tiff = bytes.subarray(dataStart, dataStart + chunkLength);
          if (tiff.length >= 6 && asciiAt(tiff, 0, 6) === 'Exif\0\0') {
            tiff = tiff.subarray(6);
          }
          return extractOrientation(parseTiffBytes(tiff));
        }
        if (chunkType === 'IEND') break;
        offset += 12 + chunkLength;
      }
    }
    if (resolvedMime === 'image/webp' && bytes.length >= 30 && asciiAt(bytes, 12, 4) === 'VP8X') {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const riffEnd = Math.min(bytes.length, dv.getUint32(4, true) + 8);
      let offset = 12;
      while (offset + 8 <= riffEnd) {
        const fourcc = asciiAt(bytes, offset, 4);
        const chunkSize = dv.getUint32(offset + 4, true);
        const payloadStart = offset + 8;
        if (chunkSize > riffEnd - payloadStart) break;
        if (fourcc === 'EXIF') {
          let tiff = bytes.subarray(payloadStart, payloadStart + chunkSize);
          if (tiff.length >= 6 && asciiAt(tiff, 0, 6) === 'Exif\0\0') {
            tiff = tiff.subarray(6);
          }
          return extractOrientation(parseTiffBytes(tiff));
        }
        // RIFF chunks are padded to an even byte boundary.
        const padded = chunkSize + (chunkSize & 1);
        if (padded > riffEnd - payloadStart) break;
        offset = payloadStart + padded;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * True when EXIF orientation (5..8) swaps the width and height axes during
 * orientation-aware decoding (`createImageBitmap` with default `from-image`).
 */
export function allowsSwappedDimensions(bytes: Uint8Array, mime?: string): boolean {
  const orientation = readExifOrientation(bytes, mime);
  return orientation !== undefined && orientation >= 5 && orientation <= 8;
}
