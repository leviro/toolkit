/**
 * Deterministic image fixture builders for the toolkit-pdf suite.
 *
 * Bytes are laid out by hand from the JPEG/PNG/WebP/GIF container specs (or
 * compressed with Node's zlib for a valid 1‑bit-free RGB PNG), so adversarial
 * cases are mutations of a known-good baseline rather than opaque blobs.
 */
import { deflateSync } from 'node:zlib';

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

function segment(marker: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  const dv = new DataView(out.buffer);
  out[0] = 0xff;
  out[1] = marker;
  dv.setUint16(2, payload.length + 2);
  out.set(payload, 4);
  return out;
}

/** Minimal little-endian TIFF/EXIF payload carrying only an orientation tag. */
export function buildExifOrientation(orientation: number): Uint8Array {
  const out = new Uint8Array(26);
  const dv = new DataView(out.buffer);
  out[0] = 0x49;
  out[1] = 0x49; // II
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true); // IFD0 offset
  dv.setUint16(8, 1, true); // 1 entry
  dv.setUint16(10, 0x0112, true); // Orientation
  dv.setUint16(12, 3, true); // SHORT
  dv.setUint32(14, 1, true); // count
  dv.setUint16(18, orientation, true); // inline value
  dv.setUint32(22, 0, true); // no next IFD
  return out;
}

export interface JpegOptions {
  width?: number;
  height?: number;
  precision?: number;
  components?: number;
  /** APP1 Exif orientation (omit for no Exif segment). */
  orientation?: number;
  jfif?: boolean;
  /** Include an APP2/ICC stand-in (forces a lossless strip refusal). */
  icc?: boolean;
  /** Include an APP14/Adobe stand-in (forces a lossless strip refusal). */
  adobe?: boolean;
  com?: string;
  /** Omit the trailing EOI (truncation test). */
  omitEoi?: boolean;
  sosWithoutFrame?: boolean;
  /** Append raw bytes before EOI (e.g. malformed scan data). */
  scan?: Uint8Array;
}

function jfifSegment(): Uint8Array {
  const payload = new Uint8Array(14);
  payload.set([0x4a, 0x46, 0x49, 0x46, 0x00], 0);
  const dv = new DataView(payload.buffer);
  dv.setUint16(5, 0x0102);
  payload[7] = 1;
  dv.setUint16(8, 300);
  dv.setUint16(10, 300);
  payload[12] = 0;
  payload[13] = 0;
  return segment(0xe0, payload);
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

function quantTable(): Uint8Array {
  const payload = new Uint8Array(65);
  payload[0] = 0;
  for (let i = 1; i < payload.length; i++) payload[i] = i & 0xff;
  return segment(0xdb, payload);
}

function huffmanTable(): Uint8Array {
  const payload = new Uint8Array(17);
  return segment(0xc4, payload);
}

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

/** Build a structurally complete baseline JPEG (with valid EOI unless omitted). */
export function buildJpeg(options: JpegOptions = {}): Uint8Array {
  const parts: Uint8Array[] = [Uint8Array.of(0xff, 0xd8)];
  if (options.jfif !== false) parts.push(jfifSegment());
  if (options.orientation !== undefined) {
    parts.push(
      segment(
        0xe1,
        concat([
          Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0x00, 0x00),
          buildExifOrientation(options.orientation),
        ]),
      ),
    );
  }
  if (options.icc) parts.push(segment(0xe2, Uint8Array.of(1, 2, 3, 4)));
  if (options.adobe) parts.push(segment(0xee, Uint8Array.of(0x41, 0x64, 0x6f, 0x62, 0x65, 0)));
  if (options.com !== undefined) {
    const payload = new Uint8Array(options.com.length);
    for (let i = 0; i < options.com.length; i++) payload[i] = options.com.charCodeAt(i);
    parts.push(segment(0xfe, payload));
  }
  if (!options.sosWithoutFrame) {
    parts.push(quantTable());
    parts.push(sof0(options));
    parts.push(huffmanTable());
  }
  const sosHeader = Uint8Array.of(3, 1, 0x00, 2, 0x11, 3, 0x11);
  parts.push(concat([segment(0xda, sosHeader), options.scan ?? DEFAULT_SCAN]));
  if (!options.omitEoi) parts.push(Uint8Array.of(0xff, 0xd9));
  return concat(parts);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] as number)) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

export interface PngOptions {
  width?: number;
  height?: number;
  /** Add an uncompressed tEXt chunk before IEND (PNG pass-through metadata check). */
  text?: string;
  omitIdat?: boolean;
  omitIend?: boolean;
}

/** Build a valid RGB8 PNG (solid black, valid CRC + zlib stream). */
export function buildPng(options: PngOptions = {}): Uint8Array {
  const width = options.width ?? 4;
  const height = options.height ?? 3;
  const signature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const row = new Uint8Array(1 + width * 3);
  const raw = new Uint8Array(row.length * height);
  for (let y = 0; y < height; y++) raw.set(row, y * row.length);
  const parts: Uint8Array[] = [signature, pngChunk('IHDR', ihdr)];
  if (options.text !== undefined) {
    const text = new Uint8Array(options.text.length);
    for (let i = 0; i < options.text.length; i++) text[i] = options.text.charCodeAt(i);
    parts.push(pngChunk('tEXt', text));
  }
  if (!options.omitIdat) parts.push(pngChunk('IDAT', new Uint8Array(deflateSync(raw))));
  if (!options.omitIend) parts.push(pngChunk('IEND', new Uint8Array()));
  return concat(parts);
}

/** Build a PNG-signed buffer with arbitrary declared dimensions (fast, for budget tests). */
export function fakePngHeader(width: number, height: number, extra = 0): Uint8Array {
  const out = new Uint8Array(33 + extra);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const dv = new DataView(out.buffer);
  dv.setUint32(8, 13, false);
  out.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  out[24] = 8;
  out[25] = 2;
  return out;
}

/** Structurally complete PNG chunks with arbitrary declared dimensions but a tiny IDAT. */
export function buildPngStub(width: number, height: number): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return concat([
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', Uint8Array.of(1)),
    pngChunk('IEND', new Uint8Array()),
  ]);
}

/** Build a RIFF/WEBP container with a VP8, VP8L, or VP8X payload. */
export function buildWebp(
  variant: 'VP8 ' | 'VP8L' | 'VP8X',
  width: number,
  height: number,
): Uint8Array {
  let payload: Uint8Array;
  if (variant === 'VP8 ') {
    payload = Uint8Array.of(
      0,
      0,
      0,
      0x9d,
      0x01,
      0x2a,
      width & 0xff,
      (width >> 8) & 0x3f,
      height & 0xff,
      (height >> 8) & 0x3f,
    );
  } else if (variant === 'VP8L') {
    const w = width - 1;
    const h = height - 1;
    payload = Uint8Array.of(
      0x2f,
      w & 0xff,
      ((w >> 8) & 0x3f) | ((h & 0x03) << 6),
      (h >> 2) & 0xff,
      (h >> 10) & 0x0f,
    );
  } else {
    payload = new Uint8Array(10);
    payload[4] = (width - 1) & 0xff;
    payload[5] = ((width - 1) >> 8) & 0xff;
    payload[6] = ((width - 1) >> 16) & 0xff;
    payload[7] = (height - 1) & 0xff;
    payload[8] = ((height - 1) >> 8) & 0xff;
    payload[9] = ((height - 1) >> 16) & 0xff;
  }
  const out = new Uint8Array(20 + payload.length);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  new DataView(out.buffer).setUint32(4, 4 + 8 + payload.length, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8);
  for (let i = 0; i < 4; i++) out[12 + i] = variant.charCodeAt(i);
  new DataView(out.buffer).setUint32(16, payload.length, true);
  out.set(payload, 20);
  return out;
}

export function buildGif(width: number, height: number): Uint8Array {
  const out = new Uint8Array(14);
  out.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  const dv = new DataView(out.buffer);
  dv.setUint16(6, width, true);
  dv.setUint16(8, height, true);
  return out;
}

export function buildTiff(): Uint8Array {
  return Uint8Array.of(0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0);
}

export function buildAvif(): Uint8Array {
  return Uint8Array.of(0, 0, 0, 4, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66);
}

/** Build a PNG-like buffer accepted by the render output verifier's signature/IHDR checks. */
export function renderPng(width: number, height: number, totalBytes = 64): Uint8Array {
  const size = Math.max(33, totalBytes);
  return fakePngHeader(width, height, size - 33);
}
