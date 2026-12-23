import { describe, expect, it } from 'vitest';
import { jpegForPdf, stripJpegMetadata } from '../src/jpeg.js';
import { buildJpeg, buildTiff, concat, fakePng, findMarker, segment, T_SHORT } from './builders.js';

const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  throw new Error('expected a throw');
};

const reasonOf = async (fn: () => Promise<unknown>): Promise<unknown> => {
  try {
    await fn();
  } catch (err) {
    return (err as { details?: { reason?: string } }).details?.reason;
  }
  throw new Error('expected a throw');
};

const basic = buildJpeg();

describe('stripJpegMetadata — lossless strip', () => {
  it('keeps the scan data byte-identical and reports orientation 1', async () => {
    const jpeg = buildJpeg({ exif: buildTiff({ ifd0: [] }) });
    const { bytes, orientation } = await stripJpegMetadata(jpeg);
    const sos = findMarker(jpeg, 0xda);
    expect(sos).toBeGreaterThan(-1);
    expect(Buffer.from(bytes.subarray(bytes.length - (jpeg.length - sos)))).toEqual(
      Buffer.from(jpeg.subarray(sos)),
    );
    expect(orientation).toBe(1);
    expect(bytes.length).toBeLessThan(jpeg.length);
  });

  it('removes the Exif APP1, COM comments and non-JFIF APP segments', async () => {
    const secret = 'GPS: 51.5, -0.1';
    // APP2 is refused outright (ICC), so a droppable APP segment goes through
    // preScan (0xed = APP13, outside the Exif check).
    const withDroppable = buildJpeg({
      exif: buildTiff({ ifd0: [{ tag: 0x010f, type: 2, value: 'Canon' }] }),
      com: secret,
      preScan: [segment(0xed, Uint8Array.from([1, 2, 3, 4, 5]))],
    });
    const { bytes } = await stripJpegMetadata(withDroppable);
    const text = String.fromCharCode(...bytes);
    expect(text).not.toContain('Exif');
    expect(text).not.toContain('Canon');
    expect(text).not.toContain(secret);
  });

  it('truncates a JFIF header with an embedded thumbnail to its basic form', async () => {
    // A 30-byte APP0 payload: the 14-byte basic header plus a 3×4 thumbnail
    // declaration and junk. The strip keeps the first 12 payload bytes and
    // zeroes the thumbnail dimensions.
    const payload = new Uint8Array(30);
    payload.set([0x4a, 0x46, 0x49, 0x46, 0x00], 0);
    payload.set([0x01, 0x02], 5);
    payload[7] = 1;
    payload[12] = 3; // x thumbnail
    payload[13] = 4; // y thumbnail
    payload.fill(0xab, 14);
    const jpeg = buildJpeg({ jfif: false, preScan: [segment(0xe0, payload)] });
    const { bytes } = await stripJpegMetadata(jpeg);
    const at = findMarker(bytes, 0xe0);
    expect(at).toBeGreaterThanOrEqual(0);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(dv.getUint16(at + 2)).toBe(16); // segment declares 14 payload bytes
    expect(at + 4 + 14).toBeLessThanOrEqual(bytes.length);
    expect(String.fromCharCode(...bytes.subarray(at + 4, at + 9))).toBe('JFIF\0');
    expect(bytes[at + 4 + 12]).toBe(0); // thumbnail dims zeroed
    expect(bytes[at + 4 + 13]).toBe(0);
  });

  it('keeps codec tables and frame headers (DQT/SOF0/DHT survive)', async () => {
    const jpeg = buildJpeg();
    const { bytes } = await stripJpegMetadata(jpeg);
    expect(findMarker(bytes, 0xdb)).toBeGreaterThan(-1); // DQT
    expect(findMarker(bytes, 0xc0)).toBeGreaterThan(-1); // SOF0
    expect(findMarker(bytes, 0xc4)).toBeGreaterThan(-1); // DHT
  });
});

describe('stripJpegMetadata — fails CLOSED (never returns the input)', () => {
  it('a rotated Exif orientation is refused, not silently kept or dropped', async () => {
    const tiff = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 6 }] });
    const jpeg = buildJpeg({ exif: tiff });
    expect(await reasonOf(() => stripJpegMetadata(jpeg))).toBe('rotated-exif');
    expect(await codeOf(() => stripJpegMetadata(jpeg))).toBe('UNSUPPORTED_FORMAT');
  });

  it('ICC (APP2) and Adobe (APP14) segments are refused — dropping shifts colours', async () => {
    const icc = new TextEncoder().encode('ICC_PROFILE\0');
    expect(await reasonOf(() => stripJpegMetadata(buildJpeg({ app2: icc })))).toBe(
      'icc-or-adobe-segment',
    );
    expect(
      await reasonOf(() => stripJpegMetadata(buildJpeg({ preScan: [segment(0xee, icc)] }))),
    ).toBe('icc-or-adobe-segment');
  });

  it('unusual SOF components (CMYK/4-component) are refused', async () => {
    const jpeg = buildJpeg({ components: 4 });
    expect(await codeOf(() => stripJpegMetadata(jpeg))).toBe('UNSUPPORTED_FORMAT');
  });

  it('a non-JPEG is UNSUPPORTED_FORMAT', async () => {
    expect(await codeOf(() => stripJpegMetadata(fakePng()))).toBe('UNSUPPORTED_FORMAT');
    expect(await reasonOf(() => stripJpegMetadata(Uint8Array.of(1, 2, 3, 4)))).toBe('not-a-jpeg');
  });
});

describe('stripJpegMetadata — malformed streams are typed, never RangeError', () => {
  it('garbage between markers is MALFORMED_INPUT', async () => {
    const jpeg = concat([
      Uint8Array.of(0xff, 0xd8),
      segment(0xdb, Uint8Array.of(1, 2, 3, 4)),
      Uint8Array.of(0x00, 0x99, 0x00, 0x00), // not a 0xFF marker prefix
    ]);
    expect(await reasonOf(() => stripJpegMetadata(jpeg))).toBe('garbage-between-markers');
  });

  it('SOS without a frame header is MALFORMED_INPUT', async () => {
    expect(await reasonOf(() => stripJpegMetadata(buildJpeg({ sosWithoutFrame: true })))).toBe(
      'sos-without-frame',
    );
  });

  it('no start of scan before EOI/end is MALFORMED_INPUT', async () => {
    expect(await reasonOf(() => stripJpegMetadata(buildJpeg({ stopAfterSegments: 1 })))).toBe(
      'missing-start-of-scan',
    );
  });

  it('a segment declaring itself past the buffer end is MALFORMED_INPUT', async () => {
    const jpeg = buildJpeg();
    // Corrupt the JFIF length field to 0xFFFF (past the end).
    new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength).setUint16(4, 0xffff);
    expect(await reasonOf(() => stripJpegMetadata(jpeg))).toBe('truncated-segment');
  });

  it('a stream truncated inside the marker walk is MALFORMED_INPUT', async () => {
    const jpeg = buildJpeg();
    // SOI + JFIF marker + a single length byte, then nothing: the walk runs
    // out of buffer mid-segment.
    expect(await codeOf(() => stripJpegMetadata(jpeg.subarray(0, 6)))).toBe('MALFORMED_INPUT');
  });

  it('a malformed JFIF (no JFIF\\0 signature) is refused', async () => {
    const bad = segment(0xe0, new Uint8Array(14));
    const jpeg = buildJpeg({ jfif: false, preScan: [bad] });
    expect(await reasonOf(() => stripJpegMetadata(jpeg))).toBe('malformed-jfif');
  });
});

describe('stripJpegMetadata — budgets and abort', () => {
  it('rejects non-positive maxBytes with INVALID_INPUT', async () => {
    expect(await codeOf(() => stripJpegMetadata(basic, { maxBytes: 0 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => stripJpegMetadata(basic, { maxBytes: 2.5 }))).toBe('INVALID_INPUT');
  });

  it('enforces maxBytes with LIMIT_EXCEEDED', async () => {
    expect(await codeOf(() => stripJpegMetadata(basic, { maxBytes: 16 }))).toBe('LIMIT_EXCEEDED');
  });

  it('an aborted signal yields ABORTED', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await codeOf(() => stripJpegMetadata(basic, { signal: controller.signal }))).toBe(
      'ABORTED',
    );
  });
});

describe('jpegForPdf — Toolbay null-means-fallback contract', () => {
  it('returns the stripped bytes for a strippable JPEG', async () => {
    const out = await jpegForPdf(buildJpeg({ com: 'note' }));
    expect(out).not.toBeNull();
    expect(String.fromCharCode(...(out as Uint8Array))).not.toContain('note');
  });

  it('returns null (never the original) when the strip fails closed', async () => {
    const tiff = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 3 }] });
    expect(await jpegForPdf(buildJpeg({ exif: tiff }))).toBeNull();
    expect(await jpegForPdf(fakePng())).toBeNull();
    expect(await jpegForPdf(buildJpeg({ sosWithoutFrame: true }))).toBeNull();
  });
});
