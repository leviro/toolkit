/**
 * Pure, browser-safe container inspection for PNG, JPEG, GIF, and WebP.
 *
 * Bytes in, facts out: format, dimensions, EXIF orientation, alpha flag, and
 * animated GIF / WebP frame and duration info. Reuses the header dimension and
 * EXIF orientation parsers in `dimensions.ts` and never touches FFmpeg, canvas,
 * or sharp.
 */
import { sniffFormat, ToolkitError } from '@leviro/toolkit-core';
import { asciiAt, inspectImageDimensions, readExifOrientation } from './dimensions.js';
import { DEFAULT_MAX_INPUT_BYTES, DEFAULT_MAX_PIXELS, resolvePositiveInt } from './limits.js';

export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp';
export type ImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface ImageFrameInfo {
  x: number;
  y: number;
  width: number;
  height: number;
  durationMs: number;
  /** WebP ANMF alpha-blending flag (`true` = blend over canvas, `false` = overwrite). */
  blend?: boolean;
  /** WebP ANMF disposal flag (`true` = clear frame rect to transparent after display). */
  dispose?: boolean;
}

export interface ImageInfo {
  format: ImageFormat;
  mime: ImageMime;
  width: number;
  height: number;
  /** EXIF IFD0 Orientation tag (1..8) when present (JPEG, PNG eXIf, WebP EXIF). */
  orientation?: number;
  /** Whether container headers declare alpha/transparency. */
  alpha: boolean;
  animated: boolean;
  frameCount: number;
  durationMs: number;
  /** Loop count when declared by WebP ANIM or GIF NETSCAPE2.0 (0 = infinite). */
  loopCount?: number;
  /** Per-frame geometry and timing for animated GIF and WebP containers. */
  frames?: ImageFrameInfo[];
}

export interface InspectImageOptions {
  /** Input byte cap (default 25 MB). */
  maxBytes?: number;
  /** Maximum declared pixel count `width * height` (default 40 MP). */
  maxPixels?: number;
  /** Maximum animation frames to parse (default 10_000). */
  maxFrames?: number;
  /** Maximum top-level RIFF chunks to inspect in WebP (default max(10_032, maxFrames + 32)). */
  maxChunks?: number;
  /** Maximum sub-chunks inside a single WebP ANMF frame (default 8). */
  maxFrameParts?: number;
}

export const DEFAULT_MAX_FRAMES = 10_000;
export const DEFAULT_MAX_CHUNKS = 10_032;
export const DEFAULT_MAX_FRAME_PARTS = 8;

const MIME_TO_FORMAT: Record<string, ImageFormat> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

function malformed(reason: string, details?: Record<string, unknown>): ToolkitError {
  return new ToolkitError('MALFORMED_INPUT', `Malformed image container (${reason}).`, {
    details: { reason, ...details },
  });
}

function u24le(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16);
}

interface AnimationFacts {
  alpha: boolean;
  animated: boolean;
  frameCount: number;
  durationMs: number;
  loopCount?: number;
  frames?: ImageFrameInfo[];
}

function skipGifSubBlocks(bytes: Uint8Array, start: number, reason: string): number {
  let at = start;
  while (at < bytes.length) {
    const len = bytes[at++]!;
    if (len === 0) return at;
    if (len > bytes.length - at) throw malformed(reason, { offset: at, len });
    at += len;
  }
  throw malformed(reason, { offset: at });
}

function parseGifContainer(bytes: Uint8Array, maxFrames: number): AnimationFacts {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 13;
  if ((bytes[10]! & 0x80) !== 0) {
    at += 3 * (1 << ((bytes[10]! & 7) + 1));
    if (at > bytes.length) throw malformed('truncated-gif-gct', { offset: at });
  }

  const frames: ImageFrameInfo[] = [];
  let totalDuration = 0;
  let delay = 100;
  let alpha = false;
  let loopCount: number | undefined;

  while (at < bytes.length) {
    const type = bytes[at++]!;
    if (type === 0x3b) break; // trailer
    if (type === 0x21) {
      if (at >= bytes.length) throw malformed('truncated-gif-extension', { offset: at });
      const label = bytes[at++]!;
      if (label === 0xf9 && at + 5 < bytes.length && bytes[at] === 4) {
        // Graphic Control Extension: centiseconds -> ms, clamped to >= 20 ms
        // (matching browser/decoder conventions for 0/1-cs frames).
        if ((bytes[at + 1]! & 0x01) !== 0) alpha = true;
        delay = Math.max(20, dv.getUint16(at + 2, true) * 10);
      } else if (label === 0xff && at + 16 <= bytes.length && bytes[at] === 11) {
        const app = asciiAt(bytes, at + 1, 11);
        if (
          (app === 'NETSCAPE2.0' || app === 'ANIMEXTS1.0') &&
          bytes[at + 12] === 3 &&
          bytes[at + 13] === 1
        ) {
          loopCount = dv.getUint16(at + 14, true);
        }
      }
      at = skipGifSubBlocks(bytes, at, 'truncated-gif-extension-subblock');
    } else if (type === 0x2c) {
      if (at + 9 > bytes.length) throw malformed('truncated-gif-image-descriptor', { offset: at });
      const x = dv.getUint16(at, true);
      const y = dv.getUint16(at + 2, true);
      const width = dv.getUint16(at + 4, true);
      const height = dv.getUint16(at + 6, true);
      const packed = bytes[at + 8]!;
      at += 9;
      if ((packed & 0x80) !== 0) {
        at += 3 * (1 << ((packed & 7) + 1));
        if (at > bytes.length) throw malformed('truncated-gif-lct', { offset: at });
      }
      if (at >= bytes.length) throw malformed('truncated-gif-lzw', { offset: at });
      at++; // LZW minimum code size
      at = skipGifSubBlocks(bytes, at, 'truncated-gif-image-subblock');
      if (frames.length >= maxFrames) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `GIF frame count exceeds the limit of ${String(maxFrames)}.`,
          { details: { maxFrames } },
        );
      }
      frames.push({ x, y, width, height, durationMs: delay });
      totalDuration += delay;
      delay = 100;
    } else {
      throw malformed('invalid-gif-block', { type, offset: at - 1 });
    }
  }

  if (frames.length === 0) throw malformed('gif-no-frames');
  const animated = frames.length > 1;
  return {
    alpha,
    animated,
    frameCount: frames.length,
    durationMs: animated ? totalDuration : 0,
    ...(loopCount !== undefined ? { loopCount } : {}),
    ...(animated ? { frames } : {}),
  };
}

function parseWebpContainer(
  bytes: Uint8Array,
  canvasWidth: number,
  canvasHeight: number,
  maxFrames: number,
  maxChunks: number,
  maxFrameParts: number,
): AnimationFacts {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // RIFF size already validated by inspectImageDimensions; trailing bytes past
  // riffEnd are ignored per RIFF spec.
  const riffEnd = dv.getUint32(4, true) + 8;

  let alpha = false;
  let animated = false;
  let chunkCount = 0;
  let animDataStart = -1;
  let animDataLen = -1;
  let hasStaticBitstream = false;
  const anmfSpans: Array<{ start: number; len: number }> = [];

  for (let at = 12; at < riffEnd; ) {
    if (chunkCount >= maxChunks) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `WebP chunk count exceeds the limit of ${String(maxChunks)}.`,
        { details: { maxChunks } },
      );
    }
    if (at + 8 > riffEnd) throw malformed('truncated-webp-chunk-header', { offset: at });
    const type = asciiAt(bytes, at, 4);
    const len = dv.getUint32(at + 4, true);
    const dataStart = at + 8;
    const paddedLen = len + (len & 1);
    if (len > riffEnd - dataStart || paddedLen > riffEnd - dataStart) {
      throw malformed('truncated-webp-chunk-payload', { type, len, offset: at });
    }

    if (chunkCount === 0) {
      if (type === 'VP8X') {
        const flags = bytes[dataStart]!;
        alpha = (flags & 0x10) !== 0;
        animated = (flags & 0x02) !== 0;
      } else if (type === 'VP8L') {
        const bits = dv.getUint32(dataStart + 1, true);
        alpha = (bits & 0x1000_0000) !== 0;
      }
    }

    if (type === 'ANIM' && animDataStart < 0) {
      animDataStart = dataStart;
      animDataLen = len;
    } else if (type === 'ANMF') {
      anmfSpans.push({ start: dataStart, len });
    } else if (type === 'VP8 ' || type === 'VP8L') {
      hasStaticBitstream = true;
    }

    chunkCount++;
    at = dataStart + paddedLen;
  }

  if (!animated) {
    if (!hasStaticBitstream) throw malformed('webp-missing-bitstream');
    return { alpha, animated: false, frameCount: 1, durationMs: 0 };
  }

  if (animDataStart < 0 || animDataLen !== 6) {
    throw malformed('webp-invalid-anim-chunk', { animDataLen });
  }
  const loopCount = dv.getUint16(animDataStart + 4, true);
  const frames: ImageFrameInfo[] = [];
  let totalDuration = 0;

  for (const span of anmfSpans) {
    if (frames.length >= maxFrames) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `WebP frame count exceeds the limit of ${String(maxFrames)}.`,
        { details: { maxFrames } },
      );
    }
    if (span.len < 24) throw malformed('truncated-webp-anmf', { len: span.len });
    const d = span.start;
    const x = u24le(bytes, d) * 2;
    const y = u24le(bytes, d + 3) * 2;
    const w = u24le(bytes, d + 6) + 1;
    const h = u24le(bytes, d + 9) + 1;
    if (x + w > canvasWidth || y + h > canvasHeight) {
      throw malformed('webp-anmf-out-of-bounds', { x, y, w, h, canvasWidth, canvasHeight });
    }
    const durationMs = u24le(bytes, d + 12);
    const flags = bytes[d + 15]!;
    const blend = (flags & 0x02) === 0;
    const dispose = (flags & 0x01) !== 0;

    const subEnd = d + span.len;
    let parts = 0;
    let hasBitstream = false;
    for (let sub = d + 16; sub < subEnd; ) {
      if (parts >= maxFrameParts) {
        throw new ToolkitError(
          'LIMIT_EXCEEDED',
          `WebP ANMF sub-chunk count exceeds the limit of ${String(maxFrameParts)}.`,
          { details: { maxFrameParts } },
        );
      }
      if (sub + 8 > subEnd) throw malformed('truncated-webp-anmf-subchunk', { offset: sub });
      const subType = asciiAt(bytes, sub, 4);
      const subLen = dv.getUint32(sub + 4, true);
      const subData = sub + 8;
      const subPadded = subLen + (subLen & 1);
      if (subLen > subEnd - subData || subPadded > subEnd - subData) {
        throw malformed('truncated-webp-anmf-subchunk-payload', { subType, subLen });
      }
      if (subType === 'VP8 ' || subType === 'VP8L') hasBitstream = true;
      parts++;
      sub = subData + subPadded;
    }
    if (!hasBitstream) throw malformed('webp-anmf-missing-bitstream');
    frames.push({ x, y, width: w, height: h, durationMs, blend, dispose });
    totalDuration += durationMs;
  }

  if (frames.length === 0) throw malformed('webp-animated-no-frames');
  return {
    alpha,
    animated: true,
    frameCount: frames.length,
    durationMs: totalDuration,
    loopCount,
    frames,
  };
}

/**
 * Inspect PNG, JPEG, GIF, or WebP bytes without decoding pixels.
 *
 * Returns format, dimensions, EXIF orientation (when present), alpha flag, and
 * animated GIF / WebP frame and duration facts. Enforces byte, pixel, frame,
 * and chunk budgets before work runs.
 */
export function inspectImage(bytes: Uint8Array, options?: InspectImageOptions): ImageInfo {
  if (!(bytes instanceof Uint8Array)) {
    throw new ToolkitError('INVALID_INPUT', 'inspectImage expects a Uint8Array.');
  }
  if (
    options !== undefined &&
    (options === null || typeof options !== 'object' || Array.isArray(options))
  ) {
    throw new ToolkitError('INVALID_INPUT', 'inspectImage options must be a plain object.');
  }

  const maxBytes = resolvePositiveInt(options?.maxBytes, DEFAULT_MAX_INPUT_BYTES, 'maxBytes');
  const maxPixels = resolvePositiveInt(options?.maxPixels, DEFAULT_MAX_PIXELS, 'maxPixels');
  const maxFrames = resolvePositiveInt(options?.maxFrames, DEFAULT_MAX_FRAMES, 'maxFrames');
  const maxChunks = resolvePositiveInt(
    options?.maxChunks,
    Math.max(DEFAULT_MAX_CHUNKS, maxFrames + 32),
    'maxChunks',
  );
  const maxFrameParts = resolvePositiveInt(
    options?.maxFrameParts,
    DEFAULT_MAX_FRAME_PARTS,
    'maxFrameParts',
  );

  if (bytes.byteLength > maxBytes) {
    throw new ToolkitError(
      'LIMIT_EXCEEDED',
      `Input of ${String(bytes.byteLength)} bytes exceeds the limit of ${String(maxBytes)}.`,
      { details: { bytes: bytes.byteLength, maxBytes } },
    );
  }

  const detected = sniffFormat(bytes);
  const format = detected ? MIME_TO_FORMAT[detected.mime] : undefined;
  if (!detected || !format) {
    throw new ToolkitError(
      'UNSUPPORTED_FORMAT',
      `Unsupported image format "${String(detected?.mime ?? 'unknown')}".`,
      { details: { mime: detected?.mime ?? null } },
    );
  }
  const mime = detected.mime as ImageMime;
  const { width, height } = inspectImageDimensions(bytes, mime, maxPixels);
  const orientation = readExifOrientation(bytes, mime);

  let facts: AnimationFacts;
  if (format === 'gif') {
    facts = parseGifContainer(bytes, maxFrames);
  } else if (format === 'webp') {
    facts = parseWebpContainer(bytes, width, height, maxFrames, maxChunks, maxFrameParts);
  } else if (format === 'png') {
    // IHDR byte 25 is PNG color type: 4 = grayscale+alpha, 6 = RGBA.
    facts = {
      alpha: bytes[25] === 4 || bytes[25] === 6,
      animated: false,
      frameCount: 1,
      durationMs: 0,
    };
  } else {
    facts = { alpha: false, animated: false, frameCount: 1, durationMs: 0 };
  }

  return {
    format,
    mime,
    width,
    height,
    ...(orientation !== undefined ? { orientation } : {}),
    ...facts,
  };
}
