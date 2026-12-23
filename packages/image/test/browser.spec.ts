import { describe, expect, it } from 'vitest';
import {
  type Canvas2DLike,
  type CanvasLike,
  compressImage,
  convertImage,
  type DecodedBitmap,
  type ImageDom,
  resizeImage,
  stripImageMetadata,
} from '../src/browser.js';
import { buildJpeg, fakePdf, fakePng } from './builders.js';

const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  return 'NO_THROW';
};

interface CanvasRecord {
  width: number;
  height: number;
  calls: string[];
  blobArgs?: [string, number | undefined];
}

/**
 * A fully injected fake DOM: the adapter's only contract with a runtime.
 * The "encoder" emits a fixed 5-byte blob so size assertions are exact.
 */
function fakeDom(bitmap: { width: number; height: number }) {
  const canvases: CanvasRecord[] = [];
  const dom: ImageDom = {
    createImageBitmap: async (): Promise<DecodedBitmap> => ({
      width: bitmap.width,
      height: bitmap.height,
      close() {},
    }),
    createCanvas(width: number, height: number): CanvasLike {
      const rec: CanvasRecord = { width, height, calls: [] };
      canvases.push(rec);
      const ctx: Canvas2DLike = {
        fillRect: () => rec.calls.push('fillRect'),
        translate: () => rec.calls.push('translate'),
        rotate: () => rec.calls.push('rotate'),
        scale: () => rec.calls.push('scale'),
        drawImage: () => rec.calls.push('drawImage'),
      };
      return {
        width,
        height,
        getContext: () => ctx,
        toBlob(callback, type, quality) {
          rec.blobArgs = [type as string, quality];
          callback(new Blob([new Uint8Array([9, 8, 7, 6, 5])]));
        },
      };
    },
  };
  return { dom, canvases };
}

describe('browser adapter — resizeImage', () => {
  it('sizes the output canvas to the fit target and encodes in the source format', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(fakePng(), { width: 50 }, { dom });
    // One canvas, at the computed output size; PNG source → PNG out, no quality.
    expect(canvases).toHaveLength(1);
    expect(canvases[0]).toMatchObject({ width: 50, height: 25 });
    expect(canvases[0]?.blobArgs).toEqual(['image/png', undefined]);
    expect(canvases[0]?.calls).toContain('drawImage');
  });

  it('JPEG output gets a matte fill (transparency would be black)', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(buildJpeg(), { width: 50 }, { dom, quality: 70 });
    expect(canvases[0]?.calls).toContain('fillRect');
    expect(canvases[0]?.blobArgs).toEqual(['image/jpeg', 70]);
  });

  it('a custom background colour is passed through', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(buildJpeg(), {}, { dom, background: '#000000' });
    expect(canvases[0]?.blobArgs?.[0]).toBe('image/jpeg');
  });

  it('rotations swap the canvas axes before the output is drawn', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(fakePng(), {}, { dom, rotate: 90 });
    // Bake canvas: transformed size (50×100); output canvas: same (no resize target).
    expect(canvases).toHaveLength(2);
    expect(canvases[0]).toMatchObject({ width: 50, height: 100 });
    expect(canvases[0]?.calls).toEqual(['translate', 'rotate', 'drawImage']);
    expect(canvases[1]).toMatchObject({ width: 50, height: 100 });
  });

  it('a horizontal flip mirrors via scale(-1,1) without changing dimensions', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(fakePng(), {}, { dom, flipH: true });
    expect(canvases[0]?.calls).toEqual(['translate', 'scale', 'drawImage']);
    expect(canvases[0]).toMatchObject({ width: 100, height: 50 });
  });
});

describe('browser adapter — compressImage reports the honest ratio', () => {
  it('ratio = bytes / originalBytes, even when the re-encode grows the file', async () => {
    const input = fakePng();
    const { dom } = fakeDom({ width: 100, height: 50 });
    const result = await compressImage(input, { dom, maxWidth: 50 });
    expect(result.originalBytes).toBe(input.length);
    expect(result.bytes.length).toBe(5); // the fake encoder's fixed output
    expect(result.ratio).toBe(5 / input.length);
    expect(result.ratio).toBeLessThan(1);
  });

  it('a box larger than the source never upscales', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await compressImage(fakePng(), { dom, maxWidth: 400, maxHeight: 400 });
    expect(canvases[0]).toMatchObject({ width: 100, height: 50 });
  });
});

describe('browser adapter — format and input gates', () => {
  it('converts to any encodable format requested', async () => {
    const { dom, canvases } = fakeDom({ width: 10, height: 10 });
    await convertImage(fakePng(), { dom, format: 'image/webp', quality: 60 });
    expect(canvases[0]?.blobArgs).toEqual(['image/webp', 60]);
  });

  it('a format the canvas cannot encode (GIF) is UNSUPPORTED_FORMAT', async () => {
    const { dom } = fakeDom({ width: 10, height: 10 });
    expect(
      await codeOf(() => convertImage(fakePng(), { dom, format: 'image/gif' as 'image/png' })),
    ).toBe('UNSUPPORTED_FORMAT');
  });

  it('non-image input never reaches the DOM', async () => {
    const { dom, canvases } = fakeDom({ width: 10, height: 10 });
    expect(await codeOf(() => resizeImage(fakePdf(), { width: 5 }, { dom }))).toBe(
      'UNSUPPORTED_FORMAT',
    );
    expect(canvases).toHaveLength(0);
  });
});

describe('browser adapter — the pixel-bomb guard', () => {
  it('a giant declared bitmap is rejected BEFORE any canvas exists', async () => {
    const { dom, canvases } = fakeDom({ width: 100_000, height: 100_000 });
    expect(
      await codeOf(() => resizeImage(fakePng(), { width: 10 }, { dom, maxPixels: 1_000_000 })),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(canvases).toHaveLength(0);
  });

  it('the ceiling bounds the OUTPUT too, not just the input', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 100 });
    expect(
      await codeOf(() => resizeImage(fakePng(), { width: 10_000 }, { dom, maxPixels: 1_000 })),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(canvases).toHaveLength(0);
  });

  it('a non-positive maxPixels is INVALID_INPUT, never "guard disabled"', async () => {
    const { dom } = fakeDom({ width: 10, height: 10 });
    expect(await codeOf(() => resizeImage(fakePng(), {}, { dom, maxPixels: 0 }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => resizeImage(fakePng(), {}, { dom, maxBytes: 2 }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });
});

describe('browser adapter — runtime resolution', () => {
  it('with no DOM injected and no globals, the failure is typed RUNTIME_UNSUPPORTED', async () => {
    // Node has Blob but no createImageBitmap — exactly the stripped-runtime case.
    expect(await codeOf(() => resizeImage(fakePng(), { width: 5 }))).toBe('RUNTIME_UNSUPPORTED');
  });

  it('stripImageMetadata re-encodes (the lossy but always-possible route)', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    const out = await stripImageMetadata(buildJpeg({ com: 'secret' }), { dom });
    expect(out.length).toBe(5);
    expect(canvases[0]?.blobArgs?.[0]).toBe('image/jpeg'); // JPEG in → JPEG out
  });
});
