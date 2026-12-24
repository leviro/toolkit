import { describe, expect, it } from 'vitest';
import {
  allowsSwappedDimensions,
  inspectImageDimensions,
  readExifOrientation,
} from '../src/dimensions.js';
import {
  buildGif,
  buildJpeg,
  buildPng,
  buildTiff,
  buildWebpVp8,
  buildWebpVp8L,
  buildWebpVp8X,
  fakePng,
  T_LONG,
  T_RATIONAL,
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

describe('inspectImageDimensions — pre-decode header inspection', () => {
  it('parses valid PNG IHDR dimensions', () => {
    expect(inspectImageDimensions(fakePng(640, 480), 'image/png', 40_000_000)).toEqual({
      width: 640,
      height: 480,
    });
  });

  it('rejects truncated/malformed/zero-dim/overflow PNG IHDR', () => {
    expect(
      codeOf(() => inspectImageDimensions(fakePng(10, 10).subarray(0, 20), 'image/png', 1000)),
    ).toBe('MALFORMED_INPUT');
    expect(codeOf(() => inspectImageDimensions(fakePng(0, 10), 'image/png', 1000))).toBe(
      'MALFORMED_INPUT',
    );
    expect(codeOf(() => inspectImageDimensions(fakePng(0x8000_0000, 1), 'image/png', 1000))).toBe(
      'MALFORMED_INPUT',
    );
    const badChunk = fakePng(10, 10);
    badChunk[12] = 0x58; // 'XHDR'
    expect(codeOf(() => inspectImageDimensions(badChunk, 'image/png', 1000))).toBe(
      'MALFORMED_INPUT',
    );
  });

  it('rejects PNG pixel bombs with PIXEL_LIMIT_EXCEEDED using overflow-safe math', () => {
    expect(
      codeOf(() => inspectImageDimensions(fakePng(30_000, 30_000), 'image/png', 40_000_000)),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    // 0x7fffffff × 0x7fffffff exceeds Number.MAX_SAFE_INTEGER; must still reject cleanly.
    expect(
      codeOf(() =>
        inspectImageDimensions(fakePng(0x7fff_ffff, 0x7fff_ffff), 'image/png', 40_000_000),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
  });

  it('parses valid JPEG SOF dimensions across APP/DQT segments', () => {
    const jpeg = buildJpeg({ width: 1280, height: 720, com: 'meta' });
    expect(inspectImageDimensions(jpeg, 'image/jpeg', 40_000_000)).toEqual({
      width: 1280,
      height: 720,
    });
  });

  it('rejects malformed JPEG SOF (missing SOF, zero dims, truncated)', () => {
    expect(
      codeOf(() =>
        inspectImageDimensions(buildJpeg({ sosWithoutFrame: true }), 'image/jpeg', 40_000_000),
      ),
    ).toBe('MALFORMED_INPUT');
    expect(
      codeOf(() => inspectImageDimensions(buildJpeg({ width: 0, height: 10 }), 'image/jpeg', 1000)),
    ).toBe('MALFORMED_INPUT');
    expect(
      codeOf(() =>
        inspectImageDimensions(buildJpeg({ stopAfterSegments: 1 }), 'image/jpeg', 40_000_000),
      ),
    ).toBe('MALFORMED_INPUT');
  });

  it('rejects JPEG pixel bombs before decoding', () => {
    expect(
      codeOf(() =>
        inspectImageDimensions(
          buildJpeg({ width: 10_000, height: 10_000 }),
          'image/jpeg',
          40_000_000,
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
  });

  it('parses GIF87a and GIF89a headers and rejects malformed/oversize GIF', () => {
    expect(inspectImageDimensions(buildGif(320, 240, 'GIF87a'), 'image/gif', 40_000_000)).toEqual({
      width: 320,
      height: 240,
    });
    expect(inspectImageDimensions(buildGif(64, 32, 'GIF89a'), 'image/gif', 40_000_000)).toEqual({
      width: 64,
      height: 32,
    });
    expect(codeOf(() => inspectImageDimensions(buildGif(0, 10), 'image/gif', 1000))).toBe(
      'MALFORMED_INPUT',
    );
    expect(
      codeOf(() => inspectImageDimensions(buildGif(10, 10).subarray(0, 10), 'image/gif', 1000)),
    ).toBe('MALFORMED_INPUT');
    expect(
      codeOf(() => inspectImageDimensions(buildGif(10_000, 10_000), 'image/gif', 1_000_000)),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
  });

  it('parses WebP VP8, VP8L, and VP8X headers and rejects malformed/oversize WebP', () => {
    expect(inspectImageDimensions(buildWebpVp8(800, 600), 'image/webp', 40_000_000)).toEqual({
      width: 800,
      height: 600,
    });
    expect(inspectImageDimensions(buildWebpVp8L(123, 456), 'image/webp', 40_000_000)).toEqual({
      width: 123,
      height: 456,
    });
    expect(inspectImageDimensions(buildWebpVp8X(4000, 3000), 'image/webp', 40_000_000)).toEqual({
      width: 4000,
      height: 3000,
    });

    // Non-keyframe VP8, zero VP8 dims, bad VP8L magic, truncated VP8X, pixel-bomb VP8X.
    expect(
      codeOf(() => inspectImageDimensions(buildWebpVp8(10, 10, false), 'image/webp', 1000)),
    ).toBe('MALFORMED_INPUT');
    expect(codeOf(() => inspectImageDimensions(buildWebpVp8(0, 10), 'image/webp', 1000))).toBe(
      'MALFORMED_INPUT',
    );
    const badVp8L = buildWebpVp8L(10, 10);
    badVp8L[20] = 0x00;
    expect(codeOf(() => inspectImageDimensions(badVp8L, 'image/webp', 1000))).toBe(
      'MALFORMED_INPUT',
    );
    expect(
      codeOf(() =>
        inspectImageDimensions(buildWebpVp8X(10, 10).subarray(0, 24), 'image/webp', 1000),
      ),
    ).toBe('MALFORMED_INPUT');
    expect(
      codeOf(() => inspectImageDimensions(buildWebpVp8X(10_000, 10_000), 'image/webp', 40_000_000)),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
  });

  it('detects EXIF orientation 5..8 axis swaps for JPEG, WebP, and PNG eXIf chunks', () => {
    const rot5 = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 5 }] });
    const rot6 = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 6 }] });
    const rot1 = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 1 }] });
    expect(readExifOrientation(buildJpeg({ exif: rot5 }), 'image/jpeg')).toBe(5);
    expect(readExifOrientation(buildJpeg({ exif: rot6 }), 'image/jpeg')).toBe(6);
    expect(allowsSwappedDimensions(buildJpeg({ exif: rot5 }), 'image/jpeg')).toBe(true);
    expect(allowsSwappedDimensions(buildJpeg({ exif: rot6 }), 'image/jpeg')).toBe(true);
    expect(allowsSwappedDimensions(buildJpeg({ exif: rot1 }), 'image/jpeg')).toBe(false);
    expect(allowsSwappedDimensions(buildWebpVp8X(20, 10, rot6), 'image/webp')).toBe(true);
    expect(allowsSwappedDimensions(buildWebpVp8X(20, 10, rot1), 'image/webp')).toBe(false);
    expect(
      allowsSwappedDimensions(buildPng({ width: 20, height: 10, exif: rot6 }), 'image/png'),
    ).toBe(true);
    expect(
      allowsSwappedDimensions(
        buildPng({ width: 20, height: 10, exif: rot6, exifAfterIdat: true }),
        'image/png',
      ),
    ).toBe(true);
    expect(
      allowsSwappedDimensions(buildPng({ width: 20, height: 10, exif: rot1 }), 'image/png'),
    ).toBe(false);
    expect(allowsSwappedDimensions(fakePng(20, 10), 'image/png')).toBe(false);
  });

  it('ignores non-SHORT, multi-element, or out-of-range Orientation tags', () => {
    const rationalOrient = buildTiff({ ifd0: [{ tag: 0x0112, type: T_RATIONAL, value: [11, 2] }] });
    const longOrient = buildTiff({ ifd0: [{ tag: 0x0112, type: T_LONG, value: 6 }] });
    const multiShortOrient = buildTiff({
      ifd0: [{ tag: 0x0112, type: T_SHORT, value: [6, 1], count: 2 }],
    });
    const outOfRangeOrient = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 9 }] });

    for (const bad of [rationalOrient, longOrient, multiShortOrient, outOfRangeOrient]) {
      expect(readExifOrientation(buildJpeg({ exif: bad }), 'image/jpeg')).toBeUndefined();
      expect(allowsSwappedDimensions(buildJpeg({ exif: bad }), 'image/jpeg')).toBe(false);
      expect(
        allowsSwappedDimensions(buildPng({ width: 20, height: 10, exif: bad }), 'image/png'),
      ).toBe(false);
      expect(allowsSwappedDimensions(buildWebpVp8X(20, 10, bad), 'image/webp')).toBe(false);
    }
  });

  it('handles malformed or oversized PNG chunk bounds safely without throwing', () => {
    const badExif = buildPng({ width: 20, height: 10, exif: Uint8Array.of(0x00, 0x01, 0x02) });
    expect(allowsSwappedDimensions(badExif, 'image/png')).toBe(false);

    // Declared chunk length far beyond buffer bounds
    const oversizedChunk = buildPng({ width: 20, height: 10 });
    const dv = new DataView(oversizedChunk.buffer);
    dv.setUint32(33, 0x7fff_ffff, false); // overwrite chunk length after IHDR
    expect(allowsSwappedDimensions(oversizedChunk, 'image/png')).toBe(false);
  });
});
