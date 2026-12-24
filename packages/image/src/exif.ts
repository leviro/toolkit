/**
 * Bounds-hardened EXIF reader for JPEG APP1.
 *
 * `parseExif` (L53–164) WITH the
 * hardening the plan mandates (QUALITY-SECURITY "Malformed Binary Offsets":
 * the original has bounds bugs at ExifRemover.tsx:79–102 — every `dv.getUint*`
 * there runs on file-controlled offsets with no length checks, so a crafted
 * APP1 throws a raw `RangeError` or reads past the segment). Here:
 *
 * - every DataView read goes through a bounds-checked reader → typed
 *   `ToolkitError('MALFORMED_INPUT')`, never `RangeError`;
 * - IFD entry counts are capped at 256 (the TIFF spec maximum) — a declared
 *   65,535 is rejected instead of walked;
 * - sub-IFD pointers are cycle-guarded (a visited set), so a crafted
 *   pointer loop cannot spin;
 * - TIFF values larger than 4 bytes are validated against the buffer before
 *   they are read;
 * - byte order (II/MM) and the TIFF magic (42) are validated; the Exif
 *   version tag (0x9000) is surfaced when present.
 *
 * JPEG-only: the APP1/Exif segment walk is the supported path; a non-JPEG
 * input is `UNSUPPORTED_FORMAT` from the parse path (other formats land with
 * the runtime adapters).
 */
import { type BinaryInput, ToolkitError, toUint8Array } from '@leviro/toolkit-core';
import { DEFAULT_MAX_INPUT_BYTES, MAX_IFD_ENTRIES, resolvePositiveInt } from './limits.js';

export interface ExifTag {
  /** TIFF tag id (e.g. 0x010f = Make). */
  tag: number;
  /** Known label (Make, Model, ISO, …) or the hex tag id when unknown. */
  label: string;
  /** TIFF value type id. */
  type: number;
  /** Declared element count. */
  count: number;
  /** ASCII string, or numbers (rationals resolved to float). */
  value: string | number[];
}

export interface GpsCoordinates {
  /** Decimal degrees, south negative. */
  lat: number;
  /** Decimal degrees, west negative. */
  lng: number;
  latRef: string;
  lngRef: string;
}

export interface ExifResult {
  /** True when the JPEG carries an APP1 Exif segment (even if it parses empty). */
  hasExif: boolean;
  byteOrder: 'little' | 'big' | null;
  /** Exif version tag (0x9000) when present, e.g. `'0231'`. */
  version?: string;
  ifd0: ExifTag[];
  /** The Exif sub-IFD (0x8769) — camera settings. */
  subIfd: ExifTag[];
  gps: GpsCoordinates | null;
}

export interface ParseExifOptions {
  /** Input size cap (default 25 MB). */
  maxBytes?: number;
  signal?: AbortSignal;
}

/** Component size in bytes per TIFF type id. Unknown types count as 1 byte. */
const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

const IFD0_TAGS: Record<number, string> = {
  271: 'Make',
  272: 'Model',
  274: 'Orientation',
  305: 'Software',
  306: 'DateTime',
};

const EXIF_TAGS: Record<number, string> = {
  33434: 'ExposureTime',
  33437: 'FNumber',
  34855: 'ISO',
  36864: 'ExifVersion',
  36867: 'DateTimeOriginal',
  37386: 'FocalLength',
  40962: 'PixelXDimension',
  40963: 'PixelYDimension',
  42036: 'LensModel',
};

// GPS tags are resolved to decimal degrees (with S/W negation) rather than
// surfaced as labelled tags, so there is no GPS label table here.

/** Bounds-checked DataView facade: every read validates offset+size first. */
interface Reader {
  byteLength: number;
  u8(offset: number): number;
  u16(offset: number, little: boolean): number;
  u32(offset: number, little: boolean): number;
  assertRange(offset: number, size: number): void;
}

function malformed(detail: string, offset?: number): ToolkitError {
  return new ToolkitError(
    'MALFORMED_INPUT',
    `Malformed EXIF data: ${detail}.`,
    offset === undefined ? { details: { detail } } : { details: { detail, offset } },
  );
}

function makeReader(dv: DataView): Reader {
  const assertRange = (offset: number, size: number): void => {
    if (
      !Number.isInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(size) ||
      size < 0 ||
      offset + size > dv.byteLength
    ) {
      throw malformed(`read of ${size} byte(s) at ${String(offset)} is outside the buffer`, offset);
    }
  };
  return {
    byteLength: dv.byteLength,
    assertRange,
    u8(offset) {
      assertRange(offset, 1);
      return dv.getUint8(offset);
    },
    u16(offset, little) {
      assertRange(offset, 2);
      return dv.getUint16(offset, little);
    },
    u32(offset, little) {
      assertRange(offset, 4);
      return dv.getUint32(offset, little);
    },
  };
}

interface SegmentWalk {
  /** Absolute offset of the TIFF header inside the APP1 payload, or -1. */
  tiff: number;
}

/**
 * Walk JPEG markers from the SOI to the first Exif APP1 (or SOS/EOI).
 * Bounds-checked throughout; a segment that declares itself past the end of
 * the buffer is truncated input, not something to read around.
 */
function walkJpegSegments(r: Reader): SegmentWalk {
  if (r.byteLength < 4) return { tiff: -1 };
  if (r.u16(0, false) !== 0xffd8) throw malformed('input does not start with a JPEG SOI marker', 0);

  let offset = 2;
  while (offset + 4 <= r.byteLength) {
    if (r.u8(offset) !== 0xff) throw malformed('expected a 0xFF marker prefix', offset);
    // JPEG allows stuffed 0xFF fill bytes between the prefix and the marker.
    while (offset + 1 < r.byteLength && r.u8(offset + 1) === 0xff) offset++;
    const marker = r.u8(offset + 1);
    // Standalone markers carry no length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2;
      continue;
    }
    if (offset + 4 > r.byteLength) throw malformed('truncated marker length field', offset);
    const length = r.u16(offset + 2, false);
    if (length < 2)
      throw malformed(`segment length ${String(length)} is below the minimum of 2`, offset);
    // FF <marker> | LEN(2) | payload… — the payload starts four bytes after
    // the 0xFF prefix, not three (an earlier off-by-one here read the length
    // field's low byte and no APP1 was ever recognised).
    const payloadStart = offset + 4;
    const segmentEnd = offset + 2 + length;
    if (segmentEnd > r.byteLength) {
      throw malformed(
        `segment 0xFF${marker.toString(16)} declares ${String(length)} bytes but only ${String(r.byteLength - offset)} remain`,
        offset,
      );
    }
    if (marker === 0xda) break; // start of scan — everything after is entropy data
    if (marker === 0xe1 && payloadStart + 6 <= segmentEnd) {
      // "Exif\0\0"
      if (r.u32(payloadStart, false) === 0x45786966 && r.u16(payloadStart + 4, false) === 0x0000) {
        return { tiff: payloadStart + 6 };
      }
    }
    offset = segmentEnd;
  }
  return { tiff: -1 };
}

function readTiffValue(r: Reader, tiff: number, entry: number, little: boolean): string | number[] {
  const type = r.u16(entry + 2, little);
  const count = r.u32(entry + 4, little);
  const size = (TYPE_SIZE[type] ?? 1) * count;
  // The load-bearing fix over the original: values larger than the
  // 4-byte inline slot live at a FILE-CONTROLLED offset. Validate the whole
  // span before reading a single byte of it.
  const valOff = size > 4 ? tiff + r.u32(entry + 8, little) : entry + 8;
  r.assertRange(valOff, size);

  if (type === 2) {
    let s = '';
    for (let i = 0; i < count; i++) {
      const c = r.u8(valOff + i);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s.trim();
  }
  const nums: number[] = [];
  for (let i = 0; i < count; i++) {
    if (type === 3) nums.push(r.u16(valOff + i * 2, little));
    else if (type === 4 || type === 9) nums.push(r.u32(valOff + i * 4, little));
    else if (type === 5 || type === 10) {
      const n = r.u32(valOff + i * 8, little);
      const d = r.u32(valOff + i * 8 + 4, little);
      nums.push(d ? n / d : 0);
    } else nums.push(r.u8(valOff + i));
  }
  return nums;
}

function stringifyValue(value: string | number[]): string {
  return Array.isArray(value)
    ? value.map((n) => (Number.isInteger(n) ? String(n) : n.toFixed(3))).join(', ')
    : value;
}

interface IfdScan {
  tags: ExifTag[];
  /** Exif sub-IFD pointer (tag 0x8769), absolute. */
  exifPointer: number | null;
  /** GPS IFD pointer (tag 0x8825), absolute. */
  gpsPointer: number | null;
}

function readIfd(
  r: Reader,
  tiff: number,
  ifdOff: number,
  little: boolean,
  tagNames: Record<number, string>,
): IfdScan {
  r.assertRange(ifdOff, 2);
  const count = r.u16(ifdOff, little);
  // Spec cap: >256 entries is a crafted file, not a big photo.
  if (count > MAX_IFD_ENTRIES) {
    throw malformed(
      `IFD declares ${String(count)} entries, above the TIFF maximum of ${String(MAX_IFD_ENTRIES)}`,
      ifdOff,
    );
  }
  const out: IfdScan = { tags: [], exifPointer: null, gpsPointer: null };
  for (let i = 0; i < count; i++) {
    const entry = ifdOff + 2 + i * 12;
    r.assertRange(entry, 12);
    const tag = r.u16(entry, little);
    if (tag === 0x8769) {
      out.exifPointer = tiff + r.u32(entry + 8, little);
      continue;
    }
    if (tag === 0x8825) {
      out.gpsPointer = tiff + r.u32(entry + 8, little);
      continue;
    }
    const label = tagNames[tag] ?? `0x${tag.toString(16).padStart(4, '0')}`;
    const value = readTiffValue(r, tiff, entry, little);
    const str = stringifyValue(value);
    if (str !== '')
      out.tags.push({
        tag,
        label,
        type: r.u16(entry + 2, little),
        count: r.u32(entry + 4, little),
        value,
      });
  }
  return out;
}

function readGps(r: Reader, tiff: number, gpsOff: number, little: boolean): GpsCoordinates | null {
  r.assertRange(gpsOff, 2);
  const count = r.u16(gpsOff, little);
  if (count > MAX_IFD_ENTRIES) {
    throw malformed(`GPS IFD declares ${String(count)} entries`, gpsOff);
  }
  let latRef = 'N';
  let lngRef = 'E';
  let lat: number[] = [];
  let lng: number[] = [];
  for (let i = 0; i < count; i++) {
    const entry = gpsOff + 2 + i * 12;
    r.assertRange(entry, 12);
    const tag = r.u16(entry, little);
    const value = readTiffValue(r, tiff, entry, little);
    if (tag === 1) latRef = String(value);
    else if (tag === 2 && Array.isArray(value)) lat = value;
    else if (tag === 3) lngRef = String(value);
    else if (tag === 4 && Array.isArray(value)) lng = value;
  }
  const toDeg = (a: number[]): number =>
    a.length === 3 ? a[0]! + a[1]! / 60 + a[2]! / 3600 : Number.NaN;
  const la = toDeg(lat);
  const lo = toDeg(lng);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  return {
    lat: latRef.toUpperCase() === 'S' ? -la : la,
    lng: lngRef.toUpperCase() === 'W' ? -lo : lo,
    latRef,
    lngRef,
  };
}

/**
 * Parse raw TIFF/EXIF bytes (without JPEG APP1 framing).
 */
export function parseTiffBytes(bytes: Uint8Array): ExifResult {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const r = makeReader(dv);
  return readTiffAt(r, 0);
}

function readTiffAt(r: ReturnType<typeof makeReader>, tiff: number): ExifResult {
  r.assertRange(tiff, 8);
  const order = r.u16(tiff, false);
  let little: boolean;
  if (order === 0x4949) little = true;
  else if (order === 0x4d4d) little = false;
  else throw malformed(`unknown TIFF byte order 0x${order.toString(16)}`, tiff);
  if (r.u16(tiff + 2, little) !== 0x002a) {
    throw malformed('TIFF header magic is not 42', tiff + 2);
  }

  // TIFF IFD offsets are RELATIVE to the TIFF header; every reader in this
  // file works on ABSOLUTE buffer offsets (the header sits inside a JPEG
  // APP1, not at offset 0), so the relative value must be rebased here —
  // exactly like the sub-IFD pointers below.
  const ifd0Off = tiff + r.u32(tiff + 4, little);
  const ifd0 = readIfd(r, tiff, ifd0Off, little, IFD0_TAGS);

  // Sub-IFD pointers (Exif, GPS) are file-controlled: cycle-guard them so a
  // crafted self-reference cannot loop, and bounds-check before reading.
  const visited = new Set<number>([ifd0Off]);
  let subIfd: ExifTag[] = [];
  let version: string | undefined;
  let gps: GpsCoordinates | null = null;

  const subOffsets: number[] = [];
  if (ifd0.exifPointer !== null) subOffsets.push(ifd0.exifPointer);
  for (const off of subOffsets) {
    if (visited.has(off)) throw malformed('circular sub-IFD pointer', off);
    visited.add(off);
    const scan = readIfd(r, tiff, off, little, EXIF_TAGS);
    subIfd = scan.tags;
    const versionTag = scan.tags.find((t) => t.tag === 0x9000);
    if (versionTag && typeof versionTag.value === 'string') version = versionTag.value;
  }
  if (ifd0.gpsPointer !== null) {
    const off = ifd0.gpsPointer;
    if (!visited.has(off)) {
      visited.add(off);
      gps = readGps(r, tiff, off, little);
    }
  }

  return {
    hasExif: true,
    byteOrder: little ? 'little' : 'big',
    ...(version !== undefined ? { version } : {}),
    ifd0: ifd0.tags,
    subIfd,
    gps,
  };
}

/**
 * Parse EXIF from an already-normalized JPEG. Synchronous core shared by the
 * public `parseExif` and the JPEG stripper (which needs the orientation).
 */
export function parseExifBytes(bytes: Uint8Array, options?: ParseExifOptions): ExifResult {
  void options;
  // The documented contract: a non-JPEG input is UNSUPPORTED_FORMAT, not a
  // MALFORMED_INPUT from deep inside the marker walk. Checked here so the
  // synchronous core (shared with the JPEG stripper) keeps the same typing.
  if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new ToolkitError(
      'UNSUPPORTED_FORMAT',
      'parseExif expects JPEG input (missing the FFD8 start-of-image marker).',
    );
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const r = makeReader(dv);
  const { tiff } = walkJpegSegments(r);
  const empty: ExifResult = {
    hasExif: false,
    byteOrder: null,
    ifd0: [],
    subIfd: [],
    gps: null,
  };
  if (tiff < 0) return empty;
  return readTiffAt(r, tiff);
}

/**
 * Parse EXIF (and GPS coordinates) from JPEG bytes.
 *
 * A valid JPEG without an Exif segment is a clean `hasExif: false` result,
 * not an error. A structurally broken file throws
 * `ToolkitError('MALFORMED_INPUT')` — never a raw `RangeError`. A non-JPEG
 * input throws `ToolkitError('UNSUPPORTED_FORMAT')`.
 */
export async function parseExif(
  input: BinaryInput,
  options?: ParseExifOptions,
): Promise<ExifResult> {
  const maxBytes = resolvePositiveInt(options?.maxBytes, DEFAULT_MAX_INPUT_BYTES, 'maxBytes');
  const bytes = await toUint8Array(input, { maxBytes, signal: options?.signal });
  return parseExifBytes(bytes);
}
