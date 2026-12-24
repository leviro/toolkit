import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

function concatBytes(parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

/**
 * Deterministic RGB8 PNG fixture (valid CRC32 + zlib IDAT + IEND).
 */
export function buildPng({ width = 4, height = 3 } = {}) {
  const signature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = new Uint8Array(1 + width * 3);
  const raw = new Uint8Array(row.length * height);
  for (let y = 0; y < height; y++) raw.set(row, y * row.length);
  return concatBytes([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', new Uint8Array(deflateSync(raw))),
    pngChunk('IEND', new Uint8Array()),
  ]);
}

/**
 * Deterministic RGBA PNG with distinct quadrants (red/green/blue/yellow) or
 * a transparent right half for matte/background checks.
 */
export function buildPatternPng({ width = 16, height = 16, transparent = false } = {}) {
  const signature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rowLength = 1 + width * 4;
  const raw = new Uint8Array(rowLength * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowLength;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const off = rowStart + 1 + x * 4;
      const right = x >= width / 2;
      if (transparent) {
        if (right) {
          raw.set([20, 200, 20, 0], off);
        } else {
          raw.set([220, 30, 30, 255], off);
        }
        continue;
      }
      const bottom = y >= height / 2;
      if (!bottom && !right) raw.set([220, 30, 30, 255], off);
      else if (!bottom && right) raw.set([30, 200, 30, 255], off);
      else if (bottom && !right) raw.set([30, 30, 220, 255], off);
      else raw.set([220, 200, 30, 255], off);
    }
  }
  return concatBytes([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', new Uint8Array(deflateSync(raw))),
    pngChunk('IEND', new Uint8Array()),
  ]);
}

function jpegSegment(marker, payload) {
  const out = new Uint8Array(4 + payload.length);
  const dv = new DataView(out.buffer);
  out[0] = 0xff;
  out[1] = marker;
  dv.setUint16(2, payload.length + 2);
  out.set(payload, 4);
  return out;
}

function buildExifOrientation(orientation) {
  const out = new Uint8Array(26);
  const dv = new DataView(out.buffer);
  out[0] = 0x49;
  out[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);
  dv.setUint16(8, 1, true);
  dv.setUint16(10, 0x0112, true);
  dv.setUint16(12, 3, true);
  dv.setUint32(14, 1, true);
  dv.setUint16(18, orientation, true);
  dv.setUint32(22, 0, true);
  return out;
}

/**
 * Deterministic baseline JPEG fixture with optional EXIF orientation and COM segment.
 */
export function buildJpeg({ width = 8, height = 6, orientation, com } = {}) {
  const jfifPayload = new Uint8Array(14);
  jfifPayload.set([0x4a, 0x46, 0x49, 0x46, 0x00], 0);
  const jfifDv = new DataView(jfifPayload.buffer);
  jfifDv.setUint16(5, 0x0102);
  jfifPayload[7] = 1;
  jfifDv.setUint16(8, 300);
  jfifDv.setUint16(10, 300);

  const dqt = new Uint8Array(65);
  for (let i = 1; i < dqt.length; i++) dqt[i] = i & 0xff;

  const sof0 = new Uint8Array(15);
  const sofDv = new DataView(sof0.buffer);
  sof0[0] = 8;
  sofDv.setUint16(1, height);
  sofDv.setUint16(3, width);
  sof0[5] = 3;
  for (let i = 0; i < 3; i++) {
    sof0[6 + i * 3] = i + 1;
    sof0[6 + i * 3 + 1] = 0x11;
    sof0[6 + i * 3 + 2] = 0x00;
  }

  const dht = new Uint8Array(17);
  const sosHeader = Uint8Array.of(3, 1, 0x00, 2, 0x11, 3, 0x11);
  const scan = Uint8Array.of(0x11, 0x22, 0xff, 0x00, 0x33, 0x44, 0xff, 0x00);

  const parts = [Uint8Array.of(0xff, 0xd8), jpegSegment(0xe0, jfifPayload)];
  if (orientation !== undefined) {
    parts.push(
      jpegSegment(
        0xe1,
        concatBytes([
          Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0x00, 0x00),
          buildExifOrientation(orientation),
        ]),
      ),
    );
  }
  if (com !== undefined) {
    const comBytes = new Uint8Array(com.length);
    for (let i = 0; i < com.length; i++) comBytes[i] = com.charCodeAt(i);
    parts.push(jpegSegment(0xfe, comBytes));
  }
  parts.push(
    jpegSegment(0xdb, dqt),
    jpegSegment(0xc0, sof0),
    jpegSegment(0xc4, dht),
    concatBytes([jpegSegment(0xda, sosHeader), scan]),
    Uint8Array.of(0xff, 0xd9),
  );
  return concatBytes(parts);
}

/**
 * Load checked-in deterministic repository fixtures (PDFs and licensed test fonts).
 */
export function loadRepoFixtures(rootDir) {
  return {
    nativePdf: new Uint8Array(
      readFileSync(join(rootDir, 'packages', 'pdf', 'test', 'fixtures', 'native.pdf')),
    ),
    tajawalRegular: new Uint8Array(
      readFileSync(
        join(rootDir, 'packages', 'documents', 'test', 'fixtures', 'Tajawal-Regular.ttf'),
      ),
    ),
    tajawalBold: new Uint8Array(
      readFileSync(join(rootDir, 'packages', 'documents', 'test', 'fixtures', 'Tajawal-Bold.ttf')),
    ),
  };
}

/**
 * Reusable inline-friendly helper snippet for generated consumer scripts that
 * exercise @leviro/toolkit-image/browser and @leviro/toolkit-video/browser-ffmpeg
 * without requiring a browser DOM or WASM binary.
 */
export const CONSUMER_MOCK_HELPERS = `
function makeBrowserImageDom(width = 8, height = 6, encodedBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
  const canvases = [];
  return {
    canvases,
    dom: {
      async createImageBitmap() {
        return { width, height, close() {} };
      },
      createCanvas(w, h) {
        const calls = [];
        const rec = { width: w, height: h, calls, blobArgs: null };
        canvases.push(rec);
        const ctx = {
          fillRect() { calls.push('fillRect'); },
          translate() { calls.push('translate'); },
          rotate() { calls.push('rotate'); },
          scale() { calls.push('scale'); },
          drawImage() { calls.push('drawImage'); },
        };
        return {
          width: w,
          height: h,
          getContext: () => ctx,
          toBlob(cb, type, quality) {
            rec.blobArgs = [type, quality];
            const body = type === 'image/jpeg'
              ? new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])
              : type === 'image/webp'
                ? new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
                : encodedBytes;
            cb(new Blob([body], { type: type || 'image/png' }));
          },
        };
      },
    },
  };
}

function makeFakeBrowserFfmpeg(outputBytes = new Uint8Array([1, 2, 3, 4])) {
  const files = new Map();
  const execCalls = [];
  return {
    execCalls,
    ffmpeg: {
      loaded: false,
      async load() { this.loaded = true; return true; },
      async writeFile(name, data) { files.set(name, data); return true; },
      async exec(args) {
        execCalls.push([...args]);
        const out = args[args.length - 1];
        files.set(out, outputBytes);
        return 0;
      },
      async readFile(name) { return files.get(name); },
      async deleteFile(name) { files.delete(name); return true; },
      on() {},
      off() {},
    },
  };
}
`;
