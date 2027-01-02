import { describe, expect, it } from 'vitest';
import {
  allowsSwappedDimensions,
  inspectImage,
  inspectImageDimensions,
  readExifOrientation,
} from '../src/index.js';
import {
  buildGif,
  buildJpeg,
  buildPng,
  buildTiff,
  buildWebpVp8,
  buildWebpVp8L,
  buildWebpVp8X,
  concat,
  fakePdf,
  fakePng,
  T_SHORT,
} from './builders.js';

const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  return 'NO_THROW';
};

function riffChunk(type: string, payload: Uint8Array): Uint8Array {
  const pad = payload.length & 1;
  const out = new Uint8Array(8 + payload.length + pad);
  for (let i = 0; i < 4; i++) out[i] = type.charCodeAt(i);
  new DataView(out.buffer).setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

function buildRiffWebp(chunks: Uint8Array[]): Uint8Array {
  const body = concat([Uint8Array.of(0x57, 0x45, 0x42, 0x50), ...chunks]);
  const header = new Uint8Array(8);
  header.set([0x52, 0x49, 0x46, 0x46], 0);
  new DataView(header.buffer).setUint32(4, body.length, true);
  return concat([header, body]);
}

function writeU24LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >> 8) & 0xff;
  buf[offset + 2] = (value >> 16) & 0xff;
}

function buildVp8xChunk(width: number, height: number, flags: number): Uint8Array {
  const payload = new Uint8Array(10);
  payload[0] = flags;
  writeU24LE(payload, 4, width - 1);
  writeU24LE(payload, 7, height - 1);
  return riffChunk('VP8X', payload);
}

function buildAnimChunk(loopCount = 0): Uint8Array {
  const payload = new Uint8Array(6);
  new DataView(payload.buffer).setUint16(4, loopCount, true);
  return riffChunk('ANIM', payload);
}

function vp8lSubChunk(width: number, height: number, alpha = false): Uint8Array {
  const payload = new Uint8Array(5);
  payload[0] = 0x2f;
  const bits =
    (((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14) | (alpha ? 0x1000_0000 : 0)) >>> 0;
  new DataView(payload.buffer).setUint32(1, bits, true);
  return riffChunk('VP8L', payload);
}

function buildAnmfChunk(options: {
  x: number;
  y: number;
  width: number;
  height: number;
  durationMs: number;
  flags?: number;
  parts?: Uint8Array[];
}): Uint8Array {
  const header = new Uint8Array(16);
  writeU24LE(header, 0, options.x / 2);
  writeU24LE(header, 3, options.y / 2);
  writeU24LE(header, 6, options.width - 1);
  writeU24LE(header, 9, options.height - 1);
  writeU24LE(header, 12, options.durationMs);
  header[15] = options.flags ?? 0;
  const parts = options.parts ?? [vp8lSubChunk(options.width, options.height)];
  return riffChunk('ANMF', concat([header, ...parts]));
}

interface GifFrameSpec {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** Delay in centiseconds; omit to omit Graphic Control Extension. */
  delayCs?: number;
  transparent?: boolean;
  localColorTableBits?: number;
}

function buildFullGif(
  width: number,
  height: number,
  frames: GifFrameSpec[],
  options: {
    signature?: 'GIF87a' | 'GIF89a';
    globalColorTableBits?: number;
    loopCount?: number;
    omitTrailer?: boolean;
  } = {},
): Uint8Array {
  const header = buildGif(width, height, options.signature ?? 'GIF89a');
  const parts: Uint8Array[] = [header];
  if (options.globalColorTableBits !== undefined) {
    header[10] = 0x80 | (options.globalColorTableBits & 7);
    parts.push(new Uint8Array(3 * (1 << ((options.globalColorTableBits & 7) + 1))));
  }
  if (options.loopCount !== undefined) {
    const ext = new Uint8Array(19);
    ext[0] = 0x21;
    ext[1] = 0xff;
    ext[2] = 11;
    const app = 'NETSCAPE2.0';
    for (let i = 0; i < 11; i++) ext[3 + i] = app.charCodeAt(i);
    ext[14] = 3;
    ext[15] = 1;
    new DataView(ext.buffer).setUint16(16, options.loopCount, true);
    ext[18] = 0;
    parts.push(ext);
  }
  for (const frame of frames) {
    if (frame.delayCs !== undefined || frame.transparent) {
      const gce = new Uint8Array(8);
      gce[0] = 0x21;
      gce[1] = 0xf9;
      gce[2] = 4;
      gce[3] = frame.transparent ? 0x01 : 0x00;
      new DataView(gce.buffer).setUint16(4, frame.delayCs ?? 0, true);
      gce[7] = 0;
      parts.push(gce);
    }
    const desc = new Uint8Array(10);
    desc[0] = 0x2c;
    const dv = new DataView(desc.buffer);
    dv.setUint16(1, frame.x ?? 0, true);
    dv.setUint16(3, frame.y ?? 0, true);
    dv.setUint16(5, frame.width ?? width, true);
    dv.setUint16(7, frame.height ?? height, true);
    if (frame.localColorTableBits !== undefined) {
      desc[9] = 0x80 | (frame.localColorTableBits & 7);
    }
    parts.push(desc);
    if (frame.localColorTableBits !== undefined) {
      parts.push(new Uint8Array(3 * (1 << ((frame.localColorTableBits & 7) + 1))));
    }
    // LZW min code size (2) + one 2-byte sub-block + zero terminator.
    parts.push(Uint8Array.of(2, 2, 0x4c, 0x01, 0));
  }
  if (!options.omitTrailer) parts.push(Uint8Array.of(0x3b));
  return concat(parts);
}

describe('inspectImageDimensions & readExifOrientation (auto-sniffed root exports)', () => {
  it('sniffs PNG, JPEG, GIF, and WebP without an explicit mime argument', () => {
    expect(inspectImageDimensions(fakePng(64, 32))).toEqual({ width: 64, height: 32 });
    expect(inspectImageDimensions(buildJpeg({ width: 120, height: 80 }))).toEqual({
      width: 120,
      height: 80,
    });
    expect(inspectImageDimensions(buildGif(64, 64))).toEqual({ width: 64, height: 64 });
    expect(inspectImageDimensions(buildWebpVp8(32, 32))).toEqual({ width: 32, height: 32 });
    expect(inspectImageDimensions(buildWebpVp8L(48, 24))).toEqual({ width: 48, height: 24 });
    expect(inspectImageDimensions(buildWebpVp8X(512, 512))).toEqual({ width: 512, height: 512 });
  });

  it('reads EXIF orientation from JPEG, PNG eXIf, and WebP EXIF without explicit mime', () => {
    const rot6 = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 6 }] });
    expect(readExifOrientation(buildJpeg({ exif: rot6 }))).toBe(6);
    expect(allowsSwappedDimensions(buildJpeg({ exif: rot6 }))).toBe(true);
    expect(readExifOrientation(buildPng({ width: 20, height: 10, exif: rot6 }))).toBe(6);
    expect(readExifOrientation(buildWebpVp8X(20, 10, rot6))).toBe(6);
    expect(readExifOrientation(fakePng(20, 10))).toBeUndefined();
    expect(readExifOrientation(fakePdf())).toBeUndefined();
  });

  it('rejects non-Uint8Array and non-image inputs cleanly', () => {
    expect(codeOf(() => inspectImageDimensions(null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => readExifOrientation(null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => inspectImageDimensions(fakePdf()))).toBe('UNSUPPORTED_FORMAT');
    expect(codeOf(() => inspectImageDimensions(new TextEncoder().encode('hello')))).toBe(
      'UNSUPPORTED_FORMAT',
    );
  });
});

describe('inspectImage — static PNG, JPEG, GIF, and WebP', () => {
  it('inspects static PNG and JPEG with optional EXIF orientation and alpha', () => {
    const rot6 = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 6 }] });
    const rgbaPng = fakePng(64, 32);
    rgbaPng[25] = 6; // RGBA
    expect(inspectImage(rgbaPng)).toEqual({
      format: 'png',
      mime: 'image/png',
      width: 64,
      height: 32,
      alpha: true,
      animated: false,
      frameCount: 1,
      durationMs: 0,
    });
    expect(inspectImage(buildPng({ width: 20, height: 10, exif: rot6 }))).toEqual({
      format: 'png',
      mime: 'image/png',
      width: 20,
      height: 10,
      orientation: 6,
      alpha: false,
      animated: false,
      frameCount: 1,
      durationMs: 0,
    });
    expect(inspectImage(buildJpeg({ width: 64, height: 32, exif: rot6 }))).toEqual({
      format: 'jpeg',
      mime: 'image/jpeg',
      width: 64,
      height: 32,
      orientation: 6,
      alpha: false,
      animated: false,
      frameCount: 1,
      durationMs: 0,
    });
  });

  it('inspects static VP8, VP8L (alpha & opaque), and VP8X WebP', () => {
    expect(inspectImage(buildWebpVp8(32, 32))).toEqual({
      format: 'webp',
      mime: 'image/webp',
      width: 32,
      height: 32,
      alpha: false,
      animated: false,
      frameCount: 1,
      durationMs: 0,
    });
    const vp8lAlpha = buildRiffWebp([vp8lSubChunk(32, 32, true)]);
    expect(inspectImage(vp8lAlpha)).toEqual({
      format: 'webp',
      mime: 'image/webp',
      width: 32,
      height: 32,
      alpha: true,
      animated: false,
      frameCount: 1,
      durationMs: 0,
    });
    const rot8 = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 8 }] });
    const vp8xStatic = buildRiffWebp([
      buildVp8xChunk(512, 512, 0x18), // alpha + EXIF
      vp8lSubChunk(512, 512, true),
      riffChunk('EXIF', rot8),
    ]);
    expect(inspectImage(vp8xStatic)).toEqual({
      format: 'webp',
      mime: 'image/webp',
      width: 512,
      height: 512,
      orientation: 8,
      alpha: true,
      animated: false,
      frameCount: 1,
      durationMs: 0,
    });
  });

  it('ignores trailing bytes after RIFF size and rejects missing final byte (Levix cases)', () => {
    const valid = buildWebpVp8(512, 512);
    const withTrailing = concat([valid, new TextEncoder().encode('xyz')]);
    expect(inspectImage(withTrailing).width).toBe(512);
    expect(codeOf(() => inspectImage(valid.subarray(0, -1)))).toBe('MALFORMED_INPUT');
    expect(codeOf(() => inspectImage(valid.subarray(0, 16)))).toBe('MALFORMED_INPUT');
  });
});

describe('inspectImage — animated WebP (Levix sticker-media cases)', () => {
  it('parses animated WebP frames, durationMs, loopCount, blend, and dispose flags', () => {
    const blendFixture = buildRiffWebp([
      buildVp8xChunk(4, 4, 0x12), // alpha + anim
      buildAnimChunk(0),
      buildAnmfChunk({ x: 0, y: 0, width: 4, height: 4, durationMs: 100, flags: 0 }),
      buildAnmfChunk({ x: 2, y: 0, width: 2, height: 2, durationMs: 150, flags: 0 }),
    ]);
    const info = inspectImage(blendFixture);
    expect(info).toEqual({
      format: 'webp',
      mime: 'image/webp',
      width: 4,
      height: 4,
      alpha: true,
      animated: true,
      frameCount: 2,
      durationMs: 250,
      loopCount: 0,
      frames: [
        { x: 0, y: 0, width: 4, height: 4, durationMs: 100, blend: true, dispose: false },
        { x: 2, y: 0, width: 2, height: 2, durationMs: 150, blend: true, dispose: false },
      ],
    });

    const disposalFixture = buildRiffWebp([
      buildVp8xChunk(4, 4, 0x12),
      buildAnimChunk(3),
      buildAnmfChunk({ x: 0, y: 0, width: 4, height: 4, durationMs: 100, flags: 0x03 }), // no-blend + dispose
      buildAnmfChunk({ x: 2, y: 0, width: 2, height: 2, durationMs: 100, flags: 0x00 }),
    ]);
    const disposed = inspectImage(disposalFixture);
    expect(disposed.loopCount).toBe(3);
    expect(disposed.frames?.[0]?.dispose).toBe(true);
    expect(disposed.frames?.[0]?.blend).toBe(false);
    expect(disposed.frames?.[1]?.dispose).toBe(false);
    expect(disposed.frames?.[1]?.blend).toBe(true);
  });

  it('enforces WebP chunk, frame, and ANMF sub-chunk caps (Levix adversarial cases)', () => {
    const vp8Chunk = buildWebpVp8(32, 32).subarray(12);
    const excessChunks = buildRiffWebp([
      vp8Chunk,
      ...Array.from({ length: 10_040 }, () => riffChunk('JUNK', new Uint8Array(0))),
    ]);
    expect(codeOf(() => inspectImage(excessChunks))).toBe('LIMIT_EXCEEDED');

    const excessFrameParts = buildRiffWebp([
      buildVp8xChunk(4, 4, 0x12),
      buildAnimChunk(0),
      buildAnmfChunk({
        x: 0,
        y: 0,
        width: 4,
        height: 4,
        durationMs: 100,
        parts: [
          ...Array.from({ length: 8 }, () => riffChunk('JUNK', new Uint8Array(0))),
          vp8lSubChunk(4, 4),
        ],
      }),
    ]);
    expect(codeOf(() => inspectImage(excessFrameParts))).toBe('LIMIT_EXCEEDED');

    const manyFrames = buildRiffWebp([
      buildVp8xChunk(4, 4, 0x12),
      buildAnimChunk(0),
      ...Array.from({ length: 6 }, () =>
        buildAnmfChunk({ x: 0, y: 0, width: 4, height: 4, durationMs: 50 }),
      ),
    ]);
    expect(codeOf(() => inspectImage(manyFrames, { maxFrames: 5 }))).toBe('LIMIT_EXCEEDED');
    expect(inspectImage(manyFrames, { maxFrames: 6 }).frameCount).toBe(6);
  });

  it('rejects malformed animated/static WebP containers', () => {
    // Static VP8X with no VP8/VP8L chunk.
    expect(codeOf(() => inspectImage(buildWebpVp8X(16, 16)))).toBe('MALFORMED_INPUT');
    // Animated VP8X missing ANIM chunk.
    expect(
      codeOf(() =>
        inspectImage(
          buildRiffWebp([
            buildVp8xChunk(4, 4, 0x02),
            buildAnmfChunk({ x: 0, y: 0, width: 4, height: 4, durationMs: 100 }),
          ]),
        ),
      ),
    ).toBe('MALFORMED_INPUT');
    // Animated VP8X with 0 frames.
    expect(
      codeOf(() => inspectImage(buildRiffWebp([buildVp8xChunk(4, 4, 0x02), buildAnimChunk(0)]))),
    ).toBe('MALFORMED_INPUT');
    // ANMF frame outside canvas bounds.
    expect(
      codeOf(() =>
        inspectImage(
          buildRiffWebp([
            buildVp8xChunk(4, 4, 0x02),
            buildAnimChunk(0),
            buildAnmfChunk({ x: 2, y: 0, width: 4, height: 4, durationMs: 100 }),
          ]),
        ),
      ),
    ).toBe('MALFORMED_INPUT');
    // ANMF missing VP8/VP8L sub-chunk.
    expect(
      codeOf(() =>
        inspectImage(
          buildRiffWebp([
            buildVp8xChunk(4, 4, 0x02),
            buildAnimChunk(0),
            buildAnmfChunk({
              x: 0,
              y: 0,
              width: 4,
              height: 4,
              durationMs: 100,
              parts: [riffChunk('ALPH', new Uint8Array(4))],
            }),
          ]),
        ),
      ),
    ).toBe('MALFORMED_INPUT');
  });
});

describe('inspectImage — GIF frame and duration parsing (Levix gifInfo cases)', () => {
  it('inspects static 1-frame GIF and multi-frame animated GIF with GCE delays, GCT/LCT, and loopCount', () => {
    const single = buildFullGif(64, 32, [{}], { signature: 'GIF87a' });
    expect(inspectImage(single)).toEqual({
      format: 'gif',
      mime: 'image/gif',
      width: 64,
      height: 32,
      alpha: false,
      animated: false,
      frameCount: 1,
      durationMs: 0,
    });

    const animated = buildFullGif(
      64,
      64,
      [
        { delayCs: 20, transparent: true }, // 200 ms
        { x: 4, y: 8, width: 32, height: 16, delayCs: 0, localColorTableBits: 1 }, // clamped to 20 ms
        {}, // default 100 ms when GCE omitted
      ],
      { globalColorTableBits: 2, loopCount: 0 },
    );
    expect(inspectImage(animated)).toEqual({
      format: 'gif',
      mime: 'image/gif',
      width: 64,
      height: 64,
      alpha: true,
      animated: true,
      frameCount: 3,
      durationMs: 320,
      loopCount: 0,
      frames: [
        { x: 0, y: 0, width: 64, height: 64, durationMs: 200 },
        { x: 4, y: 8, width: 32, height: 16, durationMs: 20 },
        { x: 0, y: 0, width: 64, height: 64, durationMs: 100 },
      ],
    });
  });

  it('rejects malformed, empty, truncated, and frame-limit-exceeding GIFs', () => {
    // Header only (no frames).
    expect(codeOf(() => inspectImage(buildGif(16, 16)))).toBe('MALFORMED_INPUT');
    // Unknown block type.
    const badBlock = concat([buildGif(16, 16), Uint8Array.of(0x99)]);
    expect(codeOf(() => inspectImage(badBlock))).toBe('MALFORMED_INPUT');
    // Truncated sub-block.
    const valid = buildFullGif(16, 16, [{ delayCs: 10 }, { delayCs: 10 }]);
    expect(codeOf(() => inspectImage(valid.subarray(0, valid.length - 3)))).toBe('MALFORMED_INPUT');
    // Frame cap.
    const fiveFrames = buildFullGif(
      16,
      16,
      Array.from({ length: 5 }, () => ({ delayCs: 10 })),
    );
    expect(codeOf(() => inspectImage(fiveFrames, { maxFrames: 4 }))).toBe('LIMIT_EXCEEDED');
  });
});

describe('inspectImage — budgets and validation', () => {
  it('enforces maxBytes, maxPixels, and rejects invalid inputs/options', () => {
    const png = fakePng(64, 32);
    expect(codeOf(() => inspectImage(png, { maxBytes: 16 }))).toBe('LIMIT_EXCEEDED');
    expect(codeOf(() => inspectImage(fakePng(5000, 5000), { maxPixels: 4096 * 4096 }))).toBe(
      'PIXEL_LIMIT_EXCEEDED',
    );
    expect(codeOf(() => inspectImage(fakePdf()))).toBe('UNSUPPORTED_FORMAT');
    expect(codeOf(() => inspectImage(null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => inspectImage(png, null as never))).toBe('INVALID_INPUT');
    expect(codeOf(() => inspectImage(png, { maxFrames: 0 }))).toBe('INVALID_INPUT');
    expect(codeOf(() => inspectImage(png, { maxChunks: -1 }))).toBe('INVALID_INPUT');
    expect(codeOf(() => inspectImage(png, { maxFrameParts: 1.5 }))).toBe('INVALID_INPUT');
  });
});
