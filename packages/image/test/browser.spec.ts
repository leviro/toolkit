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
import { buildJpeg, buildPng, buildTiff, fakePdf, fakePng, T_SHORT } from './builders.js';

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
  drawImageCalls: unknown[][];
  fillRectCalls: number[][];
  fillStyles: Array<string | undefined>;
  transforms: Array<{ op: string; args: number[] }>;
  blobArgs?: [string, number | undefined];
}

interface FakeDomOptions {
  /** Override blob.type reported by toBlob (defaults to requested type). */
  blobType?: string;
  /** Override blob payload bytes (defaults to 5 bytes). */
  blobBytes?: Uint8Array;
  /** Override blob.size reported BEFORE arrayBuffer() is read. */
  fakeBlobSize?: number;
  /** Return null from toBlob. */
  nullBlob?: boolean;
  /** Return null from getContext('2d'). */
  nullContext?: boolean;
  /** Reject createImageBitmap with an error. */
  decodeError?: Error;
  /** Delay before createImageBitmap resolves (for cancellation tests). */
  decodeHook?: (controller?: AbortController) => Promise<void> | void;
  /** Delay/hook inside toBlob before callback fires. */
  toBlobHook?: () => void;
}

/**
 * A fully injected fake DOM: records Canvas2D operations, drawImage/fillRect/transform
 * arguments, and bitmap.close() lifecycle.
 */
function fakeDom(bitmap: { width: number; height: number }, opts: FakeDomOptions = {}) {
  const canvases: CanvasRecord[] = [];
  let decodeCalls = 0;
  let closeCalls = 0;
  let arrayBufferCalls = 0;

  const dom: ImageDom = {
    createImageBitmap: async (): Promise<DecodedBitmap> => {
      decodeCalls++;
      if (opts.decodeHook) await opts.decodeHook();
      if (opts.decodeError) throw opts.decodeError;
      return {
        width: bitmap.width,
        height: bitmap.height,
        close() {
          closeCalls++;
        },
      };
    },
    createCanvas(width: number, height: number): CanvasLike {
      const rec: CanvasRecord = {
        width,
        height,
        calls: [],
        drawImageCalls: [],
        fillRectCalls: [],
        fillStyles: [],
        transforms: [],
      };
      canvases.push(rec);
      const ctx: Canvas2DLike = {
        fillRect: (x, y, w, h) => {
          rec.calls.push('fillRect');
          rec.fillRectCalls.push([x, y, w, h]);
          rec.fillStyles.push(ctx.fillStyle);
        },
        translate: (x, y) => {
          rec.calls.push('translate');
          rec.transforms.push({ op: 'translate', args: [x, y] });
        },
        rotate: (rad) => {
          rec.calls.push('rotate');
          rec.transforms.push({ op: 'rotate', args: [rad] });
        },
        scale: (sx, sy) => {
          rec.calls.push('scale');
          rec.transforms.push({ op: 'scale', args: [sx, sy] });
        },
        drawImage: (...args: unknown[]) => {
          rec.calls.push('drawImage');
          rec.drawImageCalls.push(args);
        },
      };
      return {
        width,
        height,
        getContext: () => (opts.nullContext ? null : ctx),
        toBlob(callback, type, quality) {
          rec.blobArgs = [type as string, quality];
          opts.toBlobHook?.();
          if (opts.nullBlob) {
            callback(null);
            return;
          }
          const defaultBytesForType = (mime: string): Uint8Array => {
            if (mime === 'image/jpeg') return Uint8Array.of(0xff, 0xd8, 0xff, 0xe0);
            if (mime === 'image/webp') {
              return Uint8Array.of(
                0x52,
                0x49,
                0x46,
                0x46,
                0x04,
                0x00,
                0x00,
                0x00,
                0x57,
                0x45,
                0x42,
                0x50,
              );
            }
            return Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
          };
          const declaredType = opts.blobType !== undefined ? opts.blobType : (type ?? '');
          const payload =
            opts.blobBytes ?? defaultBytesForType(declaredType || (type ?? 'image/png'));
          const realBlob = new Blob(
            [Uint8Array.from(payload)],
            declaredType ? { type: declaredType } : undefined,
          );
          if (opts.fakeBlobSize !== undefined) {
            const fakeBlob = {
              size: opts.fakeBlobSize,
              type: declaredType,
              arrayBuffer: async () => {
                arrayBufferCalls++;
                return realBlob.arrayBuffer();
              },
            } as unknown as Blob;
            callback(fakeBlob);
            return;
          }
          const origArrayBuffer = realBlob.arrayBuffer.bind(realBlob);
          Object.defineProperty(realBlob, 'arrayBuffer', {
            value: async () => {
              arrayBufferCalls++;
              return origArrayBuffer();
            },
          });
          callback(realBlob);
        },
      };
    },
  };
  return {
    dom,
    canvases,
    get decodeCalls() {
      return decodeCalls;
    },
    get closeCalls() {
      return closeCalls;
    },
    get arrayBufferCalls() {
      return arrayBufferCalls;
    },
  };
}

describe('browser adapter — resizeImage', () => {
  it('sizes the output canvas to the fit target, passes full source→target drawImage args, and encodes in source format', async () => {
    const state = fakeDom({ width: 100, height: 50 });
    await resizeImage(fakePng(100, 50), { width: 50 }, { dom: state.dom });
    expect(state.canvases).toHaveLength(1);
    expect(state.canvases[0]).toMatchObject({ width: 50, height: 25 });
    expect(state.canvases[0]?.blobArgs).toEqual(['image/png', undefined]);
    expect(state.canvases[0]?.calls).toContain('drawImage');
    // Must scale full source (0,0,100,50) into output (0,0,50,25) — not drawImage(src,0,0).
    expect(state.canvases[0]?.drawImageCalls[0]?.slice(1)).toEqual([0, 0, 100, 50, 0, 0, 50, 25]);
    expect(state.closeCalls).toBe(1);
  });

  it('cover mode crops centred without stretching', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(fakePng(100, 50), { width: 50, height: 50, mode: 'cover' }, { dom });
    expect(canvases[0]).toMatchObject({ width: 50, height: 50 });
    // Centered 50×50 crop from 100×50 at x=25, y=0 drawn into 50×50.
    expect(canvases[0]?.drawImageCalls[0]?.slice(1)).toEqual([25, 0, 50, 50, 0, 0, 50, 50]);
  });

  it('exact mode stretches full source to target dimensions', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(fakePng(100, 50), { width: 30, height: 40, mode: 'exact' }, { dom });
    expect(canvases[0]).toMatchObject({ width: 30, height: 40 });
    expect(canvases[0]?.drawImageCalls[0]?.slice(1)).toEqual([0, 0, 100, 50, 0, 0, 30, 40]);
  });

  it('upscaling draws source scaled to the larger target', async () => {
    const { dom, canvases } = fakeDom({ width: 10, height: 10 });
    await resizeImage(fakePng(10, 10), { width: 40, height: 40 }, { dom });
    expect(canvases[0]).toMatchObject({ width: 40, height: 40 });
    expect(canvases[0]?.drawImageCalls[0]?.slice(1)).toEqual([0, 0, 10, 10, 0, 0, 40, 40]);
  });

  it('JPEG output gets a matte fill before drawImage (transparency would be black)', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(buildJpeg({ width: 100, height: 50 }), { width: 50 }, { dom, quality: 70 });
    expect(canvases[0]?.calls).toEqual(['fillRect', 'drawImage']);
    expect(canvases[0]?.fillRectCalls).toEqual([[0, 0, 50, 25]]);
    expect(canvases[0]?.fillStyles).toEqual(['#ffffff']);
    expect(canvases[0]?.blobArgs).toEqual(['image/jpeg', 70]);
  });

  it('a custom background colour is passed through', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(buildJpeg({ width: 100, height: 50 }), {}, { dom, background: '#000000' });
    expect(canvases[0]?.fillStyles).toEqual(['#000000']);
    expect(canvases[0]?.blobArgs?.[0]).toBe('image/jpeg');
  });

  it('rotations swap the canvas axes before the output is drawn', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(fakePng(100, 50), {}, { dom, rotate: 90 });
    // Bake canvas: transformed size (50×100); output canvas: same (no resize target).
    expect(canvases).toHaveLength(2);
    expect(canvases[0]).toMatchObject({ width: 50, height: 100 });
    expect(canvases[0]?.calls).toEqual(['translate', 'rotate', 'drawImage']);
    expect(canvases[0]?.drawImageCalls[0]?.slice(1)).toEqual([0, 0, 100, 50]);
    expect(canvases[1]).toMatchObject({ width: 50, height: 100 });
    expect(canvases[1]?.drawImageCalls[0]?.slice(1)).toEqual([0, 0, 50, 100, 0, 0, 50, 100]);
  });

  it('a horizontal flip mirrors via scale(-1,1) without changing dimensions', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(fakePng(100, 50), {}, { dom, flipH: true });
    expect(canvases[0]?.calls).toEqual(['translate', 'scale', 'drawImage']);
    expect(canvases[0]).toMatchObject({ width: 100, height: 50 });
  });

  it('combined rotate + flipH/flipV applies output-space flips before rotation in CTM order', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await resizeImage(
      fakePng(100, 50),
      { width: 25, height: 50 },
      { dom, rotate: 90, flipH: true },
    );
    // Transformed bake canvas is 50×100: output-space flipH translates by (50, 0) & scales (-1, 1),
    // then rotate 90 translates by (50, 0) & rotates +PI/2.
    expect(canvases[0]?.transforms).toEqual([
      { op: 'translate', args: [50, 0] },
      { op: 'scale', args: [-1, 1] },
      { op: 'translate', args: [50, 0] },
      { op: 'rotate', args: [Math.PI / 2] },
    ]);
    expect(canvases[1]).toMatchObject({ width: 25, height: 50 });
    expect(canvases[1]?.drawImageCalls[0]?.slice(1)).toEqual([0, 0, 50, 100, 0, 0, 25, 50]);
  });
});

describe('browser adapter — compressImage reports the honest ratio', () => {
  it('ratio = bytes / originalBytes, and drawImage scales into constrained dimensions', async () => {
    const input = fakePng(100, 50);
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    const result = await compressImage(input, { dom, maxWidth: 50 });
    expect(result.originalBytes).toBe(input.length);
    expect(result.bytes.length).toBe(8);
    expect(result.ratio).toBe(8 / input.length);
    expect(result.ratio).toBeLessThan(1);
    expect(canvases[0]?.drawImageCalls[0]?.slice(1)).toEqual([0, 0, 100, 50, 0, 0, 50, 25]);
  });

  it('a box larger than the source never upscales and handles single-axis large maxWidth', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    await compressImage(fakePng(100, 50), { dom, maxWidth: 400, maxHeight: 400 });
    expect(canvases[0]).toMatchObject({ width: 100, height: 50 });

    const { dom: dom2, canvases: c2 } = fakeDom({ width: 100, height: 50 });
    await compressImage(fakePng(100, 50), { dom: dom2, maxWidth: 400, maxPixels: 5_000 });
    expect(c2[0]).toMatchObject({ width: 100, height: 50 });
  });
});

describe('browser adapter — format and input gates', () => {
  it('converts to any encodable format requested', async () => {
    const { dom, canvases } = fakeDom({ width: 10, height: 10 });
    await convertImage(fakePng(10, 10), { dom, format: 'image/webp', quality: 0.6 });
    expect(canvases[0]?.blobArgs).toEqual(['image/webp', 0.6]);
  });

  it('a format the canvas cannot encode (GIF) is UNSUPPORTED_FORMAT before decode', async () => {
    const domState = fakeDom({ width: 10, height: 10 });
    expect(
      await codeOf(() =>
        convertImage(fakePng(10, 10), { dom: domState.dom, format: 'image/gif' as 'image/png' }),
      ),
    ).toBe('UNSUPPORTED_FORMAT');
    expect(domState.decodeCalls).toBe(0);
  });

  it('non-image input never reaches the DOM', async () => {
    const domState = fakeDom({ width: 10, height: 10 });
    expect(await codeOf(() => resizeImage(fakePdf(), { width: 5 }, { dom: domState.dom }))).toBe(
      'UNSUPPORTED_FORMAT',
    );
    expect(domState.decodeCalls).toBe(0);
    expect(domState.canvases).toHaveLength(0);
  });
});

describe('browser adapter — resource protection', () => {
  it('pre-decode pixel bomb is rejected BEFORE createImageBitmap is called', async () => {
    const domState = fakeDom({ width: 10_000, height: 10_000 });
    expect(
      await codeOf(() =>
        resizeImage(
          fakePng(10_000, 10_000),
          { width: 10 },
          { dom: domState.dom, maxPixels: 1_000_000 },
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(domState.decodeCalls).toBe(0);
    expect(domState.canvases).toHaveLength(0);
  });

  it('malformed PNG/JPEG headers are rejected BEFORE createImageBitmap is called', async () => {
    const domState = fakeDom({ width: 10, height: 10 });
    expect(
      await codeOf(() =>
        resizeImage(fakePng(10, 10).subarray(0, 20), { width: 5 }, { dom: domState.dom }),
      ),
    ).toBe('MALFORMED_INPUT');
    expect(
      await codeOf(() =>
        resizeImage(buildJpeg({ sosWithoutFrame: true }), { width: 5 }, { dom: domState.dom }),
      ),
    ).toBe('MALFORMED_INPUT');
    expect(domState.decodeCalls).toBe(0);
  });

  it('post-decode giant bitmap is rejected BEFORE any canvas exists and bitmap.close() runs', async () => {
    const domState = fakeDom({ width: 100_000, height: 100_000 });
    expect(
      await codeOf(() =>
        resizeImage(fakePng(10, 10), { width: 10 }, { dom: domState.dom, maxPixels: 1_000_000 }),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(domState.canvases).toHaveLength(0);
    expect(domState.closeCalls).toBe(1);
  });

  it('forwards maxPixels overrides > 40 MP for fit, cover, and rotate 90', async () => {
    const bigPng = fakePng(7000, 7000);
    for (const spec of [
      { target: { width: 100, height: 100, mode: 'fit' as const }, options: {} },
      { target: { width: 100, height: 100, mode: 'cover' as const }, options: {} },
      {
        target: { width: 100, height: 100, mode: 'fit' as const },
        options: { rotate: 90 as const },
      },
    ]) {
      const domState = fakeDom({ width: 7000, height: 7000 });
      const out = await resizeImage(bigPng, spec.target, {
        ...spec.options,
        maxPixels: 50_000_000,
        dom: domState.dom,
      });
      expect(out.byteLength).toBeGreaterThan(0);
      expect(domState.closeCalls).toBe(1);
    }
  });

  it('post-decode dimension mismatch is MALFORMED_INPUT and closes bitmap (except EXIF 5..8)', async () => {
    const domState = fakeDom({ width: 20, height: 10 });
    expect(
      await codeOf(() => resizeImage(fakePng(10, 20), { width: 5 }, { dom: domState.dom })),
    ).toBe('MALFORMED_INPUT');
    expect(domState.closeCalls).toBe(1);

    // JPEG with EXIF orientation 6 (90° CW) legitimately swaps axes during createImageBitmap.
    const rot6 = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 6 }] });
    const exifDom = fakeDom({ width: 10, height: 20 });
    await resizeImage(
      buildJpeg({ width: 20, height: 10, exif: rot6 }),
      { width: 5 },
      { dom: exifDom.dom },
    );
    expect(exifDom.closeCalls).toBe(1);

    // PNG with eXIf orientation 6 also legitimately swaps axes during createImageBitmap.
    const pngExifDom = fakeDom({ width: 10, height: 20 });
    await resizeImage(
      buildPng({ width: 20, height: 10, exif: rot6 }),
      { width: 5 },
      { dom: pngExifDom.dom },
    );
    expect(pngExifDom.closeCalls).toBe(1);
  });

  it('the ceiling bounds the OUTPUT too, not just the input, and closes bitmap', async () => {
    const domState = fakeDom({ width: 10, height: 10 });
    expect(
      await codeOf(() =>
        resizeImage(fakePng(10, 10), { width: 10_000 }, { dom: domState.dom, maxPixels: 1_000 }),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(domState.canvases).toHaveLength(0);
    expect(domState.closeCalls).toBe(1);
  });

  it('a non-positive maxPixels / maxBytes / maxOutputBytes is INVALID_INPUT', async () => {
    const { dom } = fakeDom({ width: 10, height: 10 });
    expect(await codeOf(() => resizeImage(fakePng(10, 10), {}, { dom, maxPixels: 0 }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => resizeImage(fakePng(10, 10), {}, { dom, maxOutputBytes: 0 }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => resizeImage(fakePng(10, 10), {}, { dom, maxOutputBytes: NaN }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => resizeImage(fakePng(10, 10), {}, { dom, maxOutputBytes: 1.5 }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => resizeImage(fakePng(10, 10), {}, { dom, maxBytes: 2 }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('enforces maxOutputBytes against blob.size BEFORE allocating ArrayBuffer and closes bitmap', async () => {
    const domState = fakeDom(
      { width: 10, height: 10 },
      { fakeBlobSize: 1000, blobBytes: new Uint8Array([1, 2, 3, 4, 5]) },
    );
    expect(
      await codeOf(() =>
        resizeImage(fakePng(10, 10), {}, { dom: domState.dom, maxOutputBytes: 500 }),
      ),
    ).toBe('LIMIT_EXCEEDED');
    expect(domState.arrayBufferCalls).toBe(0);
    expect(domState.closeCalls).toBe(1);
  });

  it('enforces maxOutputBytes after reading ArrayBuffer if blob.size under-reported', async () => {
    const domState = fakeDom(
      { width: 10, height: 10 },
      { fakeBlobSize: 2, blobBytes: new Uint8Array(20) },
    );
    expect(
      await codeOf(() =>
        resizeImage(fakePng(10, 10), {}, { dom: domState.dom, maxOutputBytes: 10 }),
      ),
    ).toBe('LIMIT_EXCEEDED');
    expect(domState.arrayBufferCalls).toBe(1);
    expect(domState.closeCalls).toBe(1);
  });

  it('rejects MIME mismatch (e.g. WebP silently encoded as PNG) and empty blob.type without returning mislabeled bytes', async () => {
    const fallbackDom = fakeDom({ width: 10, height: 10 }, { blobType: 'image/png' });
    expect(
      await codeOf(() =>
        convertImage(fakePng(10, 10), { dom: fallbackDom.dom, format: 'image/webp' }),
      ),
    ).toBe('UNSUPPORTED_FORMAT');
    expect(fallbackDom.arrayBufferCalls).toBe(0);
    expect(fallbackDom.closeCalls).toBe(1);

    const emptyTypeDom = fakeDom({ width: 10, height: 10 }, { blobType: '' });
    expect(
      await codeOf(() =>
        convertImage(fakePng(10, 10), { dom: emptyTypeDom.dom, format: 'image/png' }),
      ),
    ).toBe('PROCESSING_FAILED');
    expect(emptyTypeDom.closeCalls).toBe(1);

    // Even if blob.type lies, sniffed magic bytes mismatch is caught.
    const lyingDom = fakeDom(
      { width: 10, height: 10 },
      { blobType: 'image/webp', blobBytes: fakePng(10, 10) },
    );
    expect(
      await codeOf(() =>
        convertImage(fakePng(10, 10), { dom: lyingDom.dom, format: 'image/webp' }),
      ),
    ).toBe('PROCESSING_FAILED');
    expect(lyingDom.closeCalls).toBe(1);

    // 0-byte output with matching blob.type must fail with PROCESSING_FAILED.
    const emptyBytesDom = fakeDom(
      { width: 10, height: 10 },
      { blobType: 'image/png', blobBytes: new Uint8Array(0) },
    );
    expect(
      await codeOf(() =>
        convertImage(fakePng(10, 10), { dom: emptyBytesDom.dom, format: 'image/png' }),
      ),
    ).toBe('PROCESSING_FAILED');
    expect(emptyBytesDom.closeCalls).toBe(1);

    // Lying non-zero blob.size with empty arrayBuffer() must fail with PROCESSING_FAILED.
    const lyingSizeEmptyDom = fakeDom(
      { width: 10, height: 10 },
      { blobType: 'image/png', fakeBlobSize: 10, blobBytes: new Uint8Array(0) },
    );
    expect(
      await codeOf(() =>
        convertImage(fakePng(10, 10), { dom: lyingSizeEmptyDom.dom, format: 'image/png' }),
      ),
    ).toBe('PROCESSING_FAILED');
    expect(lyingSizeEmptyDom.closeCalls).toBe(1);

    // Corrupt / unrecognizable magic bytes with matching blob.type must fail with PROCESSING_FAILED.
    const corruptDom = fakeDom(
      { width: 10, height: 10 },
      { blobType: 'image/png', blobBytes: Uint8Array.of(1, 2, 3, 4, 5) },
    );
    expect(
      await codeOf(() =>
        convertImage(fakePng(10, 10), { dom: corruptDom.dom, format: 'image/png' }),
      ),
    ).toBe('PROCESSING_FAILED');
    expect(corruptDom.closeCalls).toBe(1);
  });

  it('closes bitmap on getContext failure, null blob, decode errors, and cancellation across async boundaries', async () => {
    const noCtx = fakeDom({ width: 10, height: 10 }, { nullContext: true });
    expect(await codeOf(() => resizeImage(fakePng(10, 10), {}, { dom: noCtx.dom }))).toBe(
      'RUNTIME_UNSUPPORTED',
    );
    expect(noCtx.closeCalls).toBe(1);

    const nullBlob = fakeDom({ width: 10, height: 10 }, { nullBlob: true });
    expect(await codeOf(() => resizeImage(fakePng(10, 10), {}, { dom: nullBlob.dom }))).toBe(
      'PROCESSING_FAILED',
    );
    expect(nullBlob.closeCalls).toBe(1);

    const badDecode = fakeDom({ width: 10, height: 10 }, { decodeError: new Error('corrupt') });
    expect(await codeOf(() => resizeImage(fakePng(10, 10), {}, { dom: badDecode.dom }))).toBe(
      'MALFORMED_INPUT',
    );

    // Abort right after decode resolves: bitmap MUST still be closed.
    const ac1 = new AbortController();
    const afterDecode = fakeDom(
      { width: 10, height: 10 },
      {
        decodeHook: () => {
          ac1.abort();
        },
      },
    );
    expect(
      await codeOf(() =>
        resizeImage(fakePng(10, 10), {}, { dom: afterDecode.dom, signal: ac1.signal }),
      ),
    ).toBe('ABORTED');
    expect(afterDecode.closeCalls).toBe(1);

    // Abort inside toBlob: bitmap MUST be closed and ABORTED returned.
    const ac2 = new AbortController();
    const duringBlob = fakeDom(
      { width: 10, height: 10 },
      {
        toBlobHook: () => {
          ac2.abort();
        },
      },
    );
    expect(
      await codeOf(() =>
        resizeImage(fakePng(10, 10), {}, { dom: duringBlob.dom, signal: ac2.signal }),
      ),
    ).toBe('ABORTED');
    expect(duringBlob.closeCalls).toBe(1);
  });
});

describe('browser adapter — runtime resolution', () => {
  it('with no DOM injected and no globals, the failure is typed RUNTIME_UNSUPPORTED', async () => {
    // Node has Blob but no createImageBitmap — exactly the stripped-runtime case.
    expect(await codeOf(() => resizeImage(fakePng(10, 10), { width: 5 }))).toBe(
      'RUNTIME_UNSUPPORTED',
    );
  });

  it('stripImageMetadata re-encodes (the lossy but always-possible route)', async () => {
    const { dom, canvases } = fakeDom({ width: 100, height: 50 });
    const out = await stripImageMetadata(buildJpeg({ width: 100, height: 50, com: 'secret' }), {
      dom,
    });
    expect(out.length).toBe(4);
    expect(canvases[0]?.blobArgs?.[0]).toBe('image/jpeg');
  });
});
