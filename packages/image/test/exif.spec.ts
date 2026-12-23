import { describe, expect, it } from 'vitest';
import { parseExif } from '../src/exif.js';
import {
  buildJpeg,
  buildTiff,
  concat,
  deg,
  fakePng,
  segment,
  T_ASCII,
  T_RATIONAL,
  T_SHORT,
} from './builders.js';

const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

const fullExif = (little = true) =>
  buildTiff({
    little,
    ifd0: [
      { tag: 0x010f, type: T_ASCII, value: 'Canon' },
      { tag: 0x0110, type: T_ASCII, value: 'EOS 5D' },
      { tag: 0x0112, type: T_SHORT, value: 1 },
    ],
    exif: [
      { tag: 0x8827, type: T_SHORT, value: 200 },
      { tag: 0x9000, type: T_ASCII, value: '0231' },
      // Overflow value (>4 bytes) exercises the offset-validated read path.
      { tag: 0xa434, type: T_ASCII, value: 'EF 24-70mm f/2.8L USM' },
    ],
    gps: [
      { tag: 0x0001, type: T_ASCII, value: 'N' },
      { tag: 0x0002, type: T_RATIONAL, value: deg(51, 30, 15) },
      { tag: 0x0003, type: T_ASCII, value: 'E' },
      { tag: 0x0004, type: T_RATIONAL, value: deg(0, 7, 30) },
    ],
  });

describe('parseExif — happy paths', () => {
  it('reads IFD0, the Exif sub-IFD and GPS from a constructed JPEG', async () => {
    const jpeg = buildJpeg({ exif: fullExif() });
    const result = await parseExif(jpeg);
    expect(result.hasExif).toBe(true);
    expect(result.byteOrder).toBe('little');
    expect(result.version).toBe('0231');
    expect(result.ifd0.find((t) => t.label === 'Make')?.value).toBe('Canon');
    expect(result.ifd0.find((t) => t.label === 'Model')?.value).toBe('EOS 5D');
    expect(result.subIfd.find((t) => t.label === 'ISO')?.value).toEqual([200]);
    expect(result.subIfd.find((t) => t.label === 'LensModel')?.value).toBe('EF 24-70mm f/2.8L USM');
    expect(result.gps).not.toBeNull();
    expect(result.gps?.lat).toBeCloseTo(51 + 30 / 60 + 15 / 3600, 9);
    expect(result.gps?.lng).toBeCloseTo(0 + 7 / 60 + 30 / 3600, 9);
    expect(result.gps?.latRef).toBe('N');
  });

  it('big-endian TIFFs parse identically', async () => {
    const result = await parseExif(buildJpeg({ exif: fullExif(false) }));
    expect(result.byteOrder).toBe('big');
    expect(result.ifd0.find((t) => t.label === 'Make')?.value).toBe('Canon');
    expect(result.gps?.lat).toBeCloseTo(51.504166666, 6);
  });

  it('S/W references negate the coordinates', async () => {
    const tiff = buildTiff({
      ifd0: [],
      gps: [
        { tag: 0x0001, type: T_ASCII, value: 'S' },
        { tag: 0x0002, type: T_RATIONAL, value: deg(33, 0, 0) },
        { tag: 0x0003, type: T_ASCII, value: 'W' },
        { tag: 0x0004, type: T_RATIONAL, value: deg(36, 0, 0) },
      ],
    });
    const result = await parseExif(buildJpeg({ exif: tiff }));
    expect(result.gps?.lat).toBeCloseTo(-33, 9);
    expect(result.gps?.lng).toBeCloseTo(-36, 9);
  });

  it('a valid JPEG without an Exif segment is a clean hasExif:false, not an error', async () => {
    const result = await parseExif(buildJpeg({ jfif: true }));
    expect(result.hasExif).toBe(false);
    expect(result.gps).toBeNull();
  });

  it('unknown tags surface as hex labels', async () => {
    const tiff = buildTiff({ ifd0: [{ tag: 0x9286, type: T_SHORT, value: 7 }] });
    const result = await parseExif(buildJpeg({ exif: tiff }));
    expect(result.ifd0[0]?.label).toBe('0x9286');
    expect(result.ifd0[0]?.value).toEqual([7]);
  });
});

describe('parseExif — adversarial inputs (the Toolbay bounds bugs, closed)', () => {
  it('non-JPEG input is UNSUPPORTED_FORMAT, not a deep MALFORMED_INPUT', async () => {
    expect(await codeOf(() => parseExif(fakePng()))).toBe('UNSUPPORTED_FORMAT');
    expect(await codeOf(() => parseExif(Uint8Array.of()))).toBe('UNSUPPORTED_FORMAT');
  });

  it('a truncated APP1 segment is MALFORMED_INPUT, never a RangeError', async () => {
    const jpeg = buildJpeg({ exif: fullExif() });
    // Cut the buffer in the middle of the Exif APP1 segment.
    const truncated = jpeg.subarray(0, 40);
    expect(await codeOf(() => parseExif(truncated))).toBe('MALFORMED_INPUT');
  });

  it('a corrupt TIFF magic (not 42) is MALFORMED_INPUT', async () => {
    const tiff = fullExif();
    tiff[2] = 0x00; // destroy the magic in both orders
    expect(await codeOf(() => parseExif(buildJpeg({ exif: tiff })))).toBe('MALFORMED_INPUT');
  });

  it('an unknown byte order (not II/MM) is MALFORMED_INPUT', async () => {
    const tiff = fullExif();
    tiff[0] = 0x12;
    tiff[1] = 0x34;
    expect(await codeOf(() => parseExif(buildJpeg({ exif: tiff })))).toBe('MALFORMED_INPUT');
  });

  it('an IFD declaring more than 256 entries is rejected, not walked', async () => {
    const entries = Array.from({ length: 300 }, (_, i) => ({
      tag: 0x0100 + i,
      type: T_SHORT,
      value: i,
    }));
    const tiff = buildTiff({ ifd0: entries });
    expect(await codeOf(() => parseExif(buildJpeg({ exif: tiff })))).toBe('MALFORMED_INPUT');
  });

  it('a circular sub-IFD pointer is caught by the visited set', async () => {
    // Point the 0x8769 entry back at IFD0 itself (offset 8 from the header).
    const tiff = buildTiff({ ifd0: [], exif: [], exifPointerOverride: 8 });
    expect(await codeOf(() => parseExif(buildJpeg({ exif: tiff })))).toBe('MALFORMED_INPUT');
  });

  it('an overflow value pointing past the buffer is rejected before reading', async () => {
    const tiff = buildTiff({
      ifd0: [{ tag: 0x010f, type: T_ASCII, value: 'X'.repeat(64) }], // overflow path
    });
    // IFD0 sits at tiff+8; entry 0's offset field is at +2+8 = entry+8.
    const dv = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    dv.setUint32(8 + 2 + 8, 0xffff_ff00, true); // far past any plausible buffer
    expect(await codeOf(() => parseExif(buildJpeg({ exif: tiff })))).toBe('MALFORMED_INPUT');
  });

  it('a sub-IFD pointer past the buffer end is MALFORMED_INPUT', async () => {
    const tiff = buildTiff({ ifd0: [], exif: [], exifPointerOverride: 0x7ff0 });
    expect(await codeOf(() => parseExif(buildJpeg({ exif: tiff })))).toBe('MALFORMED_INPUT');
  });

  it('a garbage APP1 payload that is not "Exif\\0\\0" parses as no-Exif, not a crash', async () => {
    const jpeg = buildJpeg({
      preScan: [segment(0xe1, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8))],
    });
    const result = await parseExif(jpeg);
    expect(result.hasExif).toBe(false);
  });

  it('GPS with missing coordinate tags yields null, not NaN coordinates', async () => {
    const tiff = buildTiff({
      ifd0: [],
      gps: [{ tag: 0x0001, type: T_ASCII, value: 'N' }],
    });
    const result = await parseExif(buildJpeg({ exif: tiff }));
    expect(result.gps).toBeNull();
  });
});

describe('parseExif — budgets', () => {
  it('rejects a non-positive maxBytes with INVALID_INPUT', async () => {
    expect(await codeOf(() => parseExif(buildJpeg(), { maxBytes: 0 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => parseExif(buildJpeg(), { maxBytes: 1.5 }))).toBe('INVALID_INPUT');
  });

  it('enforces maxBytes with LIMIT_EXCEEDED', async () => {
    expect(await codeOf(() => parseExif(buildJpeg(), { maxBytes: 16 }))).toBe('LIMIT_EXCEEDED');
  });
});

describe('parseExif — concatenated-segment walk', () => {
  it('finds the Exif APP1 behind an APP2 and a COM', async () => {
    const jpeg = buildJpeg({
      exif: buildTiff({ ifd0: [{ tag: 0x010f, type: T_ASCII, value: 'Nikon' }] }),
      app2: Uint8Array.of(9, 9, 9),
      com: 'noise',
    });
    const result = await parseExif(jpeg);
    expect(result.ifd0.find((t) => t.label === 'Make')?.value).toBe('Nikon');
  });

  it('a stuffed-0xFF run before a marker does not derail the walk', async () => {
    // SOI + 0xFF fill + APP0-style segment: JPEG legal, walker must cope.
    const seg = segment(0xdb, Uint8Array.of(1, 2, 3, 4));
    const jpeg = concat([
      Uint8Array.of(0xff, 0xd8),
      Uint8Array.of(0xff, 0xff, 0xff),
      seg,
      Uint8Array.of(0xff, 0xd9),
    ]);
    const result = await parseExif(jpeg);
    expect(result.hasExif).toBe(false);
  });
});
