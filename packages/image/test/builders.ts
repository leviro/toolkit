/**
 * Deterministic fixture builders for the toolkit-image test suite.
 *
 * Repo invariant #6: fixtures are generated, never committed as opaque
 * blobs. Every byte here is laid out by hand from the TIFF/EXIF/JPEG specs,
 * so a failing test points at a structure rather than at a blob nobody can
 * read — and the adversarial cases (truncations, oversized counts, pointer
 * loops) are mutations OF a known-good build, which is the only way to be
 * sure the failure is the mutation and not the fixture.
 */

export const T_ASCII = 2;
export const T_SHORT = 3;
export const T_LONG = 4;
export const T_RATIONAL = 5;

export interface TiffEntry {
  tag: number;
  type: number;
  /**
   * ASCII: the string. SHORT/LONG: a number or number array. RATIONAL: a
   * flat [numerator, denominator, …] array.
   */
  value: string | number[] | number;
  /** Declared element count; derived from the value when omitted. */
  count?: number;
}

export interface TiffOptions {
  /** Byte order. Default little-endian ('II'). */
  little?: boolean;
  ifd0?: TiffEntry[];
  /** Exif sub-IFD; an 0x8769 pointer entry is added to IFD0 automatically. */
  exif?: TiffEntry[];
  /** GPS IFD; an 0x8825 pointer entry is added to IFD0 automatically. */
  gps?: TiffEntry[];
  /**
   * Overrides for the auto-generated pointer entries (adversarial tests:
   * point a pointer at IFD0 itself, or past the end of the buffer).
   */
  exifPointerOverride?: number;
  gpsPointerOverride?: number;
  /** Raw bytes appended after everything (adversarial: inflate the buffer). */
  trailing?: Uint8Array;
}

function declaredCount(entry: TiffEntry): number {
  if (entry.count !== undefined) return entry.count;
  if (entry.type === T_ASCII) return (entry.value as string).length + 1;
  if (entry.type === T_RATIONAL) return (entry.value as number[]).length / 2;
  return Array.isArray(entry.value) ? entry.value.length : 1;
}

function typeSize(type: number): number {
  if (type === T_SHORT) return 2;
  if (type === T_LONG) return 4;
  if (type === T_RATIONAL) return 8;
  return 1;
}

function valueBytes(entry: TiffEntry, little: boolean): Uint8Array {
  if (entry.type === T_ASCII) {
    const s = entry.value as string;
    const out = new Uint8Array(s.length + 1);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    out[s.length] = 0;
    return out;
  }
  if (entry.type === T_RATIONAL) {
    const nums = entry.value as number[];
    const count = nums.length / 2;
    const out = new Uint8Array(count * 8);
    const dv = new DataView(out.buffer);
    for (let i = 0; i < count; i++) {
      dv.setUint32(i * 8, nums[2 * i] ?? 0, little);
      dv.setUint32(i * 8 + 4, nums[2 * i + 1] ?? 1, little);
    }
    return out;
  }
  const nums = Array.isArray(entry.value) ? entry.value : [entry.value as number];
  const out = new Uint8Array(nums.length * typeSize(entry.type));
  const dv = new DataView(out.buffer);
  nums.forEach((n, i) => {
    if (entry.type === T_SHORT) dv.setUint16(i * 2, n, little);
    else dv.setUint32(i * 4, n >>> 0, little);
  });
  return out;
}

function ifdSize(entryCount: number): number {
  return 2 + entryCount * 12 + 4;
}

/**
 * Build a TIFF/EXIF payload (the bytes that follow "Exif\0\0" inside an
 * APP1 segment). Values larger than 4 bytes live in a data area appended
 * after the IFDs; small ones are inline, exactly per the TIFF spec.
 */
export function buildTiff(options: TiffOptions = {}): Uint8Array {
  const little = options.little ?? true;
  const ifd0: TiffEntry[] = [...(options.ifd0 ?? [])];
  if (options.exif !== undefined) {
    ifd0.push({
      tag: 0x8769,
      type: T_LONG,
      value: options.exifPointerOverride ?? 0, // patched after layout
    });
  }
  if (options.gps !== undefined) {
    ifd0.push({
      tag: 0x8825,
      type: T_LONG,
      value: options.gpsPointerOverride ?? 0, // patched after layout
    });
  }

  const ifds: TiffEntry[][] = [ifd0];
  if (options.exif !== undefined) ifds.push(options.exif);
  if (options.gps !== undefined) ifds.push(options.gps);

  // Layout: 8-byte header, then the IFDs back to back, then the data area.
  const offsets: number[] = [];
  let cursor = 8;
  for (const ifd of ifds) {
    offsets.push(cursor);
    cursor += ifdSize(ifd.length);
  }
  // Index-based, not position-based: the GPS IFD only sits at offsets[2]
  // when the Exif sub-IFD is also present.
  const exifOffset = options.exif !== undefined ? offsets[ifds.indexOf(options.exif)] : undefined;
  const gpsOffset = options.gps !== undefined ? offsets[ifds.indexOf(options.gps)] : undefined;

  // Serialize each IFD, collecting overflow values into the data area.
  const dataBytes: number[] = [];
  const ifdBlobs: Uint8Array[] = [];
  for (const ifd of ifds) {
    const buf = new Uint8Array(ifdSize(ifd.length));
    const dv = new DataView(buf.buffer);
    dv.setUint16(0, ifd.length, little);
    ifd.forEach((entry, i) => {
      const at = 2 + i * 12;
      const bytes = valueBytes(entry, little);
      const count = declaredCount(entry);
      dv.setUint16(at, entry.tag, little);
      dv.setUint16(at + 2, entry.type, little);
      dv.setUint32(at + 4, count, little);
      if (bytes.length <= 4) {
        buf.set(bytes, at + 8);
        return;
      }
      // Overflow: record the offset (relative to the TIFF header) and
      // append the bytes to the data area.
      const offset = cursor + dataBytes.length;
      dataBytes.push(...bytes);
      dv.setUint32(at + 8, offset, little);
    });
    // The "next IFD" u32 stays 0.
    ifdBlobs.push(buf);
  }

  // Patch the auto-generated sub-IFD pointers now that offsets are known.
  // This MUST happen before the blobs are copied into the output buffer —
  // patching `blob` afterwards mutates a copy nothing reads.
  const patchPointer = (ifd: TiffEntry[], tag: number, offset: number | undefined): void => {
    const entry = ifd.find((e) => e.tag === tag);
    if (!entry || offset === undefined) return;
    const at = 2 + ifd.indexOf(entry) * 12 + 8;
    const blob = ifdBlobs[ifds.indexOf(ifd)];
    if (!blob) return;
    new DataView(blob.buffer).setUint32(at, offset, little);
  };
  if (options.exif !== undefined) {
    patchPointer(ifd0, 0x8769, options.exifPointerOverride !== undefined ? undefined : exifOffset);
  }
  if (options.gps !== undefined) {
    patchPointer(ifd0, 0x8825, options.gpsPointerOverride !== undefined ? undefined : gpsOffset);
  }

  const total = cursor + dataBytes.length;
  const out = new Uint8Array(total);
  const header = new DataView(out.buffer);
  if (little) {
    out[0] = 0x49;
    out[1] = 0x49;
  } else {
    out[0] = 0x4d;
    out[1] = 0x4d;
  }
  header.setUint16(2, 42, little);
  header.setUint32(4, offsets[0] ?? 8, little);
  let pos = 8;
  for (const blob of ifdBlobs) {
    out.set(blob, pos);
    pos += blob.length;
  }
  out.set(new Uint8Array(dataBytes), pos);
  return out;
}

/** A GPS coordinate triple as flat rationals, e.g. deg(51, 30, 15). */
export function deg(d: number, m: number, s: number): number[] {
  return [d, 1, m, 1, s, 1];
}

export interface JpegOptions {
  /** TIFF payload for an APP1 Exif segment (omit for no Exif). */
  exif?: Uint8Array;
  /** Include a valid APP0/JFIF segment. Default true. */
  jfif?: boolean;
  /** Include a COM comment segment with this text. */
  com?: string;
  /** Raw APP2 payload (ICC-profile stand-in for adversarial tests). */
  app2?: Uint8Array;
  /** Raw extra segments inserted before SOS, as full segment bytes. */
  preScan?: Uint8Array[];
  precision?: number;
  components?: number;
  width?: number;
  height?: number;
  /** Entropy-coded stand-in; default contains 0xFF 0x00 stuffing on purpose. */
  scan?: Uint8Array;
  /** Emit SOS + scan + EOI but NO frame headers (malformed-stream test). */
  sosWithoutFrame?: boolean;
  /** Omit the trailing EOI (truncation tests). */
  omitEoi?: boolean;
  /** Stop emitting after the given segment count (truncation tests). */
  stopAfterSegments?: number;
}

/** One JPEG segment: marker + u16 length (inclusive) + payload. */
export function segment(marker: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  const dv = new DataView(out.buffer);
  out[0] = 0xff;
  out[1] = marker;
  dv.setUint16(2, payload.length + 2);
  out.set(payload, 4);
  return out;
}

export function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

// Entropy-data stand-in. The 0xFF 0x00 pairs are deliberate byte-stuffed
// markers: a stripper that "cleaned" or re-encoded them would change bytes
// and fail the losslessness assertions.
const DEFAULT_SCAN = Uint8Array.of(
  0x11,
  0x22,
  0xff,
  0x00,
  0x33,
  0x44,
  0x00,
  0x55,
  0x66,
  0x77,
  0x88,
  0x99,
  0xff,
  0x00,
);

function dqt(): Uint8Array {
  const payload = new Uint8Array(65);
  payload[0] = 0x00;
  for (let i = 1; i < payload.length; i++) payload[i] = i & 0xff;
  return segment(0xdb, payload);
}

function sof0(options: JpegOptions): Uint8Array {
  const precision = options.precision ?? 8;
  const components = options.components ?? 3;
  const width = options.width ?? 8;
  const height = options.height ?? 6;
  const payload = new Uint8Array(6 + components * 3);
  const dv = new DataView(payload.buffer);
  payload[0] = precision;
  dv.setUint16(1, height);
  dv.setUint16(3, width);
  payload[5] = components;
  for (let i = 0; i < components; i++) {
    payload[6 + i * 3] = i + 1;
    payload[6 + i * 3 + 1] = 0x11;
    payload[6 + i * 3 + 2] = 0x00;
  }
  return segment(0xc0, payload);
}

function dht(): Uint8Array {
  const payload = new Uint8Array(17);
  payload[0] = 0x00;
  return segment(0xc4, payload);
}

function sos(scan: Uint8Array): Uint8Array {
  // 3-component SOS header; the payload content is irrelevant to the strip
  // (everything from the SOS marker onward is kept byte-identical).
  const header = Uint8Array.of(3, 1, 0x00, 2, 0x11, 3, 0x11);
  return concat([segment(0xda, header), scan]);
}

function jfif(): Uint8Array {
  const payload = new Uint8Array(14);
  payload.set([0x4a, 0x46, 0x49, 0x46, 0x00], 0); // "JFIF\0"
  const dv = new DataView(payload.buffer);
  dv.setUint16(5, 0x0102); // version 1.02
  payload[7] = 1; // units: dpi
  dv.setUint16(8, 300);
  dv.setUint16(10, 300);
  payload[12] = 0; // thumbnail dims zero
  payload[13] = 0;
  return segment(0xe0, payload);
}

function com(text: string): Uint8Array {
  const payload = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) payload[i] = text.charCodeAt(i);
  return segment(0xfe, payload);
}

/**
 * Build a structurally valid baseline JPEG: SOI, [JFIF], [Exif APP1],
 * [APP2], [COM], DQT, SOF0, DHT, SOS, scan, EOI.
 */
export function buildJpeg(options: JpegOptions = {}): Uint8Array {
  const parts: Uint8Array[] = [Uint8Array.of(0xff, 0xd8)];
  let emitted = 0;
  const push = (bytes: Uint8Array): void => {
    if (options.stopAfterSegments !== undefined && emitted >= options.stopAfterSegments) return;
    parts.push(bytes);
    emitted++;
  };
  if (options.jfif !== false) push(jfif());
  if (options.exif !== undefined) {
    push(segment(0xe1, concat([Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0x00, 0x00), options.exif])));
  }
  if (options.app2 !== undefined) push(segment(0xe2, options.app2));
  if (options.com !== undefined) push(com(options.com));
  for (const extra of options.preScan ?? []) push(extra);
  if (!options.sosWithoutFrame) {
    push(dqt());
    push(sof0(options));
    push(dht());
  }
  push(sos(options.scan ?? DEFAULT_SCAN));
  if (!options.omitEoi) parts.push(Uint8Array.of(0xff, 0xd9));
  return concat(parts);
}

/** Absolute offset of a marker (e.g. 0xda) inside a JPEG, or -1. */
export function findMarker(bytes: Uint8Array, marker: number): number {
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === marker) return i;
  }
  return -1;
}

/** A valid PNG signature + 13-byte IHDR + CRC (defaults to 1×1); enough for header & magic-byte gates. */
export function fakePng(width = 1, height = 1): Uint8Array {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(8, 13, false); // IHDR length
  out.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  dv.setUint32(16, width >>> 0, false);
  dv.setUint32(20, height >>> 0, false);
  out[24] = 8; // bit depth
  out[25] = 2; // RGB color type
  return out;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  return out;
}

/** Build a PNG with IHDR, IDAT, optional eXIf (before or after IDAT), and IEND chunks. */
export function buildPng(
  options: { width?: number; height?: number; exif?: Uint8Array; exifAfterIdat?: boolean } = {},
): Uint8Array {
  const ihdrAndSig = fakePng(options.width ?? 10, options.height ?? 10);
  const idat = pngChunk('IDAT', Uint8Array.of(0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01));
  const iend = pngChunk('IEND', new Uint8Array(0));
  const exifChunk = options.exif !== undefined ? pngChunk('eXIf', options.exif) : undefined;
  const parts: Uint8Array[] = [ihdrAndSig];
  if (exifChunk && !options.exifAfterIdat) parts.push(exifChunk);
  parts.push(idat);
  if (exifChunk && options.exifAfterIdat) parts.push(exifChunk);
  parts.push(iend);
  return concat(parts);
}

/** Build a minimal GIF89a header with Logical Screen Descriptor dimensions. */
export function buildGif(
  width: number,
  height: number,
  signature: 'GIF87a' | 'GIF89a' = 'GIF89a',
): Uint8Array {
  const out = new Uint8Array(13);
  for (let i = 0; i < 6; i++) out[i] = signature.charCodeAt(i);
  const dv = new DataView(out.buffer);
  dv.setUint16(6, width, true);
  dv.setUint16(8, height, true);
  return out;
}

/** Build a minimal RIFF/WEBP VP8 (lossy) header with the given dimensions. */
export function buildWebpVp8(width: number, height: number, keyframe = true): Uint8Array {
  const out = new Uint8Array(30);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // "RIFF"
  const dv = new DataView(out.buffer);
  dv.setUint32(4, 22, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"
  out.set([0x56, 0x50, 0x38, 0x20], 12); // "VP8 "
  dv.setUint32(16, 10, true);
  out[20] = keyframe ? 0x00 : 0x01;
  out[23] = 0x9d;
  out[24] = 0x01;
  out[25] = 0x2a;
  dv.setUint16(26, width & 0x3fff, true);
  dv.setUint16(28, height & 0x3fff, true);
  return out;
}

/** Build a minimal RIFF/WEBP VP8L (lossless) header with the given dimensions. */
export function buildWebpVp8L(width: number, height: number): Uint8Array {
  const out = new Uint8Array(25);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(4, 17, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"
  out.set([0x56, 0x50, 0x38, 0x4c], 12); // "VP8L"
  dv.setUint32(16, 5, true);
  out[20] = 0x2f;
  const bits = (((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)) >>> 0;
  dv.setUint32(21, bits, true);
  return out;
}

/** Build a minimal RIFF/WEBP VP8X (extended) header with optional EXIF chunk. */
export function buildWebpVp8X(width: number, height: number, exifPayload?: Uint8Array): Uint8Array {
  const exifChunkSize = exifPayload ? 8 + exifPayload.length + (exifPayload.length & 1) : 0;
  const total = 30 + exifChunkSize;
  const out = new Uint8Array(total);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(4, total - 8, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"
  out.set([0x56, 0x50, 0x38, 0x58], 12); // "VP8X"
  dv.setUint32(16, 10, true);
  if (exifPayload) out[20] = 0x08; // EXIF flag
  const w1 = width - 1;
  const h1 = height - 1;
  out[24] = w1 & 0xff;
  out[25] = (w1 >> 8) & 0xff;
  out[26] = (w1 >> 16) & 0xff;
  out[27] = h1 & 0xff;
  out[28] = (h1 >> 8) & 0xff;
  out[29] = (h1 >> 16) & 0xff;
  if (exifPayload) {
    out.set([0x45, 0x58, 0x49, 0x46], 30); // "EXIF"
    dv.setUint32(34, exifPayload.length, true);
    out.set(exifPayload, 38);
  }
  return out;
}

/** Bytes that sniff as a PDF — a non-image for the format gates. */
export function fakePdf(): Uint8Array {
  return Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25);
}
