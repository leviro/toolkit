import { describe, expect, it } from 'vitest';
import {
  inspectImageHeader,
  jpegForPdf,
  planRasterWithinBudget,
  type RasterEncodeRequest,
  rasterWithinBudget,
} from '../src/raster.js';
import {
  buildAvif,
  buildGif,
  buildJpeg,
  buildPng,
  buildPngStub,
  buildTiff,
  buildWebp,
} from './image-builders.js';

const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  return 'NO_THROW';
};

describe('inspectImageHeader', () => {
  it('inspects JPEG dimensions and EXIF orientation (swapping axes for 5..8)', async () => {
    const normal = await inspectImageHeader(buildJpeg({ width: 8, height: 6 }));
    expect(normal).toEqual({
      format: 'jpeg',
      rawWidth: 8,
      rawHeight: 6,
      width: 8,
      height: 6,
      orientation: 1,
    });
    const rotated = await inspectImageHeader(buildJpeg({ width: 8, height: 6, orientation: 6 }));
    expect(rotated).toMatchObject({
      format: 'jpeg',
      rawWidth: 8,
      rawHeight: 6,
      width: 6,
      height: 8,
      orientation: 6,
    });
    const mirrored = await inspectImageHeader(buildJpeg({ width: 8, height: 6, orientation: 2 }));
    expect(mirrored).toMatchObject({ width: 8, height: 6, orientation: 2 });
  });

  it('inspects PNG dimensions and validates chunk structure', async () => {
    const header = await inspectImageHeader(buildPng({ width: 4, height: 3 }));
    expect(header).toEqual({
      format: 'png',
      rawWidth: 4,
      rawHeight: 3,
      width: 4,
      height: 3,
      orientation: 1,
    });
    expect(await codeOf(() => inspectImageHeader(buildPng({ omitIdat: true })))).toBe(
      'MALFORMED_INPUT',
    );
    expect(await codeOf(() => inspectImageHeader(buildPng({ omitIend: true })))).toBe(
      'MALFORMED_INPUT',
    );
  });

  it('inspects WebP lossy, lossless, and extended headers', async () => {
    expect(await inspectImageHeader(buildWebp('VP8 ', 10, 20))).toMatchObject({
      format: 'webp',
      width: 10,
      height: 20,
    });
    expect(await inspectImageHeader(buildWebp('VP8L', 300, 200))).toMatchObject({
      format: 'webp',
      width: 300,
      height: 200,
    });
    expect(await inspectImageHeader(buildWebp('VP8X', 256, 2))).toMatchObject({
      format: 'webp',
      width: 256,
      height: 2,
    });
  });

  it('inspects GIF/TIFF/AVIF and reports unknown dimensions for TIFF/AVIF', async () => {
    expect(await inspectImageHeader(buildGif(7, 9))).toMatchObject({
      format: 'gif',
      width: 7,
      height: 9,
    });
    expect(await inspectImageHeader(buildTiff())).toMatchObject({
      format: 'tiff',
      width: null,
      height: null,
    });
    expect(await inspectImageHeader(buildAvif())).toMatchObject({
      format: 'avif',
      width: null,
      height: null,
    });
  });

  it('rejects non-images and corrupt containers with typed errors', async () => {
    expect(await codeOf(() => inspectImageHeader(new Uint8Array()))).toBe('MALFORMED_INPUT');
    expect(
      await codeOf(() => inspectImageHeader(new TextEncoder().encode('%PDF-1.7\nnot an image'))),
    ).toBe('UNSUPPORTED_FORMAT');
    expect(await codeOf(() => inspectImageHeader(new TextEncoder().encode('plain text')))).toBe(
      'UNSUPPORTED_FORMAT',
    );
    // JPEG truncated before EOI.
    expect(await codeOf(() => inspectImageHeader(buildJpeg({ omitEoi: true })))).toBe(
      'MALFORMED_INPUT',
    );
    // JPEG start-of-scan before any frame header.
    expect(await codeOf(() => inspectImageHeader(buildJpeg({ sosWithoutFrame: true })))).toBe(
      'MALFORMED_INPUT',
    );
    // JPEG zero dimensions.
    expect(await codeOf(() => inspectImageHeader(buildJpeg({ width: 0, height: 6 })))).toBe(
      'MALFORMED_INPUT',
    );
    // Truncated WebP payload.
    expect(await codeOf(() => inspectImageHeader(buildWebp('VP8 ', 10, 20).subarray(0, 15)))).toBe(
      'MALFORMED_INPUT',
    );
    // GIF truncated header.
    expect(await codeOf(() => inspectImageHeader(buildGif(7, 9).subarray(0, 8)))).toBe(
      'MALFORMED_INPUT',
    );
  });

  it('rejects PNG with invalid IHDR values', async () => {
    const png = buildPng({ width: 4, height: 3 });
    const zeroWidth = new Uint8Array(png);
    new DataView(zeroWidth.buffer).setUint32(16, 0, false);
    expect(await codeOf(() => inspectImageHeader(zeroWidth))).toBe('MALFORMED_INPUT');
  });
});

describe('planRasterWithinBudget', () => {
  it('returns the source unchanged when it already fits', () => {
    expect(planRasterWithinBudget({ width: 100, height: 50 })).toEqual({
      width: 100,
      height: 50,
      originalWidth: 100,
      originalHeight: 50,
      resized: false,
    });
    expect(planRasterWithinBudget({ width: 100, height: 50 }, { width: 200, height: 200 })).toEqual(
      {
        width: 100,
        height: 50,
        originalWidth: 100,
        originalHeight: 50,
        resized: false,
      },
    );
  });

  it('fits width/height bounds while preserving aspect ratio and never upscaling', () => {
    expect(planRasterWithinBudget({ width: 400, height: 200 }, { width: 100 })).toEqual({
      width: 100,
      height: 50,
      originalWidth: 400,
      originalHeight: 200,
      resized: true,
    });
    expect(planRasterWithinBudget({ width: 400, height: 200 }, { height: 50 })).toEqual({
      width: 100,
      height: 50,
      originalWidth: 400,
      originalHeight: 200,
      resized: true,
    });
  });

  it('always satisfies maxPixels, including awkward prime budgets', () => {
    const plan = planRasterWithinBudget({ width: 100, height: 100 }, { maxPixels: 50 });
    expect(plan.width * plan.height).toBeLessThanOrEqual(50);
    expect(plan.resized).toBe(true);
    for (const maxPixels of [1, 17, 999, 12_345]) {
      const p = planRasterWithinBudget({ width: 4000, height: 3000 }, { maxPixels });
      expect(p.width * p.height).toBeLessThanOrEqual(maxPixels);
      expect(p.width).toBeGreaterThan(0);
      expect(p.height).toBeGreaterThan(0);
    }
  });

  it('rejects junk dimensions and budgets with INVALID_INPUT', () => {
    expect(() => planRasterWithinBudget({ width: 0, height: 10 })).toThrow(/positive safe integer/);
    expect(() => planRasterWithinBudget({ width: 10, height: 1.5 })).toThrow(
      /positive safe integer/,
    );
    expect(() => planRasterWithinBudget({ width: 10, height: 10 }, { maxPixels: 0 })).toThrow(
      /positive safe integer/,
    );
    expect(() => planRasterWithinBudget({ width: 10, height: 10 }, { width: NaN })).toThrow(
      /positive safe integer/,
    );
  });
});

function fakeEngine(
  produce: (
    request: RasterEncodeRequest,
  ) => Uint8Array | { bytes: Uint8Array; format?: 'jpeg' | 'png' },
): {
  calls: Array<{ input: Uint8Array; request: RasterEncodeRequest }>;
  engine: (input: Uint8Array, request: RasterEncodeRequest) => Promise<Uint8Array>;
} {
  const calls: Array<{ input: Uint8Array; request: RasterEncodeRequest }> = [];
  return {
    calls,
    engine: async (input, request) => {
      calls.push({ input, request });
      const result = produce(request);
      return result instanceof Uint8Array ? result : result.bytes;
    },
  };
}

describe('rasterWithinBudget — pure fast paths', () => {
  it('losslessly strips JPEG metadata when dimensions already fit', async () => {
    const input = buildJpeg({
      width: 8,
      height: 6,
      orientation: 1,
      com: 'secret-comment',
    });
    const result = await rasterWithinBudget(input);
    expect(result).toMatchObject({
      format: 'jpeg',
      mime: 'image/jpeg',
      width: 8,
      height: 6,
      originalWidth: 8,
      originalHeight: 6,
      resized: false,
    });
    expect(result.bytes).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder('latin1').decode(result.bytes)).not.toContain('secret-comment');
    expect(new TextDecoder('latin1').decode(result.bytes)).not.toContain('Exif');
  });

  it('passes a compliant PNG through untouched by default', async () => {
    const input = buildPng({ width: 4, height: 3 });
    const result = await rasterWithinBudget(input);
    expect(result).toMatchObject({
      format: 'png',
      mime: 'image/png',
      width: 4,
      height: 3,
      originalWidth: 4,
      originalHeight: 3,
      resized: false,
    });
    expect(result.bytes).toBe(input);
  });

  it('accepts options merged into the single arguments object', async () => {
    const input = buildJpeg({ width: 8, height: 6 });
    const result = await rasterWithinBudget(input, {
      width: 100,
      height: 100,
      format: 'jpeg',
      quality: 80,
      limits: { maxPixels: 40_000_000 },
    });
    expect(result.resized).toBe(false);
    expect(result.format).toBe('jpeg');
  });
});

describe('rasterWithinBudget — engine path, budgets, and cancellation', () => {
  it('requires an engine for rotated/oversized JPEGs and passes the plan to it', async () => {
    const rotated = buildJpeg({ width: 8, height: 6, orientation: 6 });
    expect(await codeOf(() => rasterWithinBudget(rotated))).toBe('ENGINE_MISSING');

    const { calls, engine } = fakeEngine((request) =>
      buildJpeg({ width: request.width ?? 6, height: request.height ?? 8 }),
    );
    const result = await rasterWithinBudget(rotated, { width: 4 }, { engine });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.request).toMatchObject({
      width: 4,
      height: 5,
      format: 'jpeg',
      orientation: 6,
      maxPixels: 40_000_000,
    });
    expect(result).toMatchObject({
      format: 'jpeg',
      width: 4,
      height: 5,
      originalWidth: 6,
      originalHeight: 8,
      resized: true,
    });
  });

  it('converts PNG to JPEG through an injected engine when requested', async () => {
    const input = buildPng({ width: 10, height: 10 });
    const { calls, engine } = fakeEngine((request) =>
      buildJpeg({ width: request.width ?? 10, height: request.height ?? 10 }),
    );
    const result = await rasterWithinBudget(input, { format: 'jpeg', engine });
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ format: 'jpeg', mime: 'image/jpeg', width: 10, height: 10 });
  });

  it('accepts an engine result object and still verifies its bytes', async () => {
    const input = buildJpeg({ width: 8, height: 6, orientation: 6 });
    const engine = async (): Promise<{ bytes: Uint8Array; format: 'jpeg' }> => ({
      bytes: buildJpeg({ width: 6, height: 8 }),
      format: 'jpeg',
    });
    const result = await rasterWithinBudget(input, {}, { engine });
    expect(result.width).toBe(6);
    expect(result.height).toBe(8);
  });

  it('rejects inputs over limits.maxPixels BEFORE calling the engine', async () => {
    const bomb = buildJpeg({ width: 5000, height: 5000 });
    const { calls, engine } = fakeEngine(() => buildJpeg());
    expect(
      await codeOf(() => rasterWithinBudget(bomb, { limits: { maxPixels: 1000 }, engine })),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(calls).toHaveLength(0);

    const pngBomb = buildPngStub(5000, 5000);
    expect(
      await codeOf(() => rasterWithinBudget(pngBomb, { limits: { maxPixels: 1000 }, engine })),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(calls).toHaveLength(0);
  });

  it('rejects engine output that violates format, bytes, or pixel budgets', async () => {
    const rotated = buildJpeg({ width: 8, height: 6, orientation: 6 });

    expect(
      await codeOf(() =>
        rasterWithinBudget(rotated, {}, { engine: async () => 'not-bytes' as never }),
      ),
    ).toBe('PROCESSING_FAILED');

    // Engine returns PNG while JPEG is required.
    expect(
      await codeOf(() =>
        rasterWithinBudget(rotated, {}, { engine: async () => buildPng({ width: 6, height: 8 }) }),
      ),
    ).toBe('PROCESSING_FAILED');

    // Engine returns truncated bytes.
    expect(
      await codeOf(() =>
        rasterWithinBudget(
          rotated,
          {},
          {
            engine: async () => buildJpeg({ width: 6, height: 8, omitEoi: true }),
          },
        ),
      ),
    ).toBe('MALFORMED_INPUT');

    // Engine ignores the requested budget and returns an oversized image.
    expect(
      await codeOf(() =>
        rasterWithinBudget(
          rotated,
          { width: 4, height: 4 },
          { engine: async () => buildJpeg({ width: 50, height: 50 }) },
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');

    // Output byte budget is enforced after encoding.
    expect(
      await codeOf(() =>
        rasterWithinBudget(
          rotated,
          { limits: { maxOutputBytes: 10 } },
          { engine: async () => buildJpeg({ width: 6, height: 8 }) },
        ),
      ),
    ).toBe('LIMIT_EXCEEDED');
  });

  it('surfaces sharp absence as typed ENGINE_MISSING naming what to install', async () => {
    const rotated = buildJpeg({ width: 8, height: 6, orientation: 6 });
    let code = '';
    let message = '';
    try {
      await rasterWithinBudget(rotated);
    } catch (err) {
      code = (err as { code?: string }).code ?? '';
      message = (err as Error).message;
    }
    expect(code).toBe('ENGINE_MISSING');
    expect(message).toContain('sharp');
  });

  it('works with an injected loadSharpEngine loader', async () => {
    const tiff = buildTiff();
    let count = 0;
    const handle: Record<string, unknown> = {
      metadata: async () => ({ format: 'tiff', width: 12, height: 9, orientation: 1 }),
      resize: () => {
        count++;
        return handle;
      },
      rotate: () => handle,
      flop: () => handle,
      flip: () => handle,
      toFormat: () => handle,
      toBuffer: async () => buildJpeg({ width: 12, height: 9 }),
    };
    const result = await rasterWithinBudget(
      tiff,
      { format: 'jpeg' },
      {
        loadSharpEngine: async () => () => handle,
      },
    );
    expect(count).toBe(1);
    expect(result).toMatchObject({
      format: 'jpeg',
      width: 12,
      height: 9,
      originalWidth: 12,
      originalHeight: 9,
      resized: false,
    });
  });

  it('wraps engine exceptions and preserves ToolkitError codes', async () => {
    const rotated = buildJpeg({ width: 8, height: 6, orientation: 6 });
    expect(
      await codeOf(() =>
        rasterWithinBudget(
          rotated,
          {},
          {
            engine: async () => {
              throw new Error('boom');
            },
          },
        ),
      ),
    ).toBe('PROCESSING_FAILED');
    const { ToolkitError } = await import('@leviro/toolkit-core');
    await expect(
      rasterWithinBudget(
        rotated,
        {},
        {
          engine: async () => {
            throw new ToolkitError('ENGINE_MISSING', 'custom');
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'ENGINE_MISSING', message: 'custom' });
  });

  it('rejects junk options before loading any engine', async () => {
    const input = buildJpeg({ width: 8, height: 6 });
    expect(await codeOf(() => rasterWithinBudget(input, { quality: 0 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => rasterWithinBudget(input, { quality: 101 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => rasterWithinBudget(input, { quality: 50.5 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => rasterWithinBudget(input, { maxPixels: -1 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => rasterWithinBudget(input, { format: 'webp' as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => rasterWithinBudget(input, { engine: 'nope' as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => rasterWithinBudget(input, { limits: { maxFileBytes: 0 } }))).toBe(
      'INVALID_INPUT',
    );
  });

  it('rejects non-image inputs and byte-cap violations before any engine', async () => {
    const { calls, engine } = fakeEngine(() => buildJpeg());
    expect(
      await codeOf(() => rasterWithinBudget(new TextEncoder().encode('%PDF-1.7\n'), { engine })),
    ).toBe('UNSUPPORTED_FORMAT');
    const input = buildJpeg({ width: 8, height: 6 });
    expect(
      await codeOf(() => rasterWithinBudget(input, { limits: { maxFileBytes: 10 }, engine })),
    ).toBe('LIMIT_EXCEEDED');
    expect(calls).toHaveLength(0);
  });

  it('honors abort and timeout at entry and after the engine returns', async () => {
    const input = buildJpeg({ width: 8, height: 6, orientation: 6 });
    const controller = new AbortController();
    controller.abort();
    expect(await codeOf(() => rasterWithinBudget(input, { signal: controller.signal }))).toBe(
      'ABORTED',
    );

    const mid = new AbortController();
    const { engine } = fakeEngine(() => {
      mid.abort();
      return buildJpeg({ width: 6, height: 8 });
    });
    expect(await codeOf(() => rasterWithinBudget(input, {}, { engine, signal: mid.signal }))).toBe(
      'ABORTED',
    );

    const slowEngine = async () =>
      new Promise<Uint8Array>((resolve) => {
        setTimeout(() => resolve(buildJpeg({ width: 6, height: 8 })), 30);
      });
    expect(
      await codeOf(() => rasterWithinBudget(input, { timeoutMs: 1 }, { engine: slowEngine })),
    ).toBe('TIMEOUT');
  });

  it('rejects invalid timeoutMs before touching the input or engine', async () => {
    const input = buildJpeg({ width: 8, height: 6 });
    const { calls, engine } = fakeEngine(() => buildJpeg());
    expect(await codeOf(() => rasterWithinBudget(input, { timeoutMs: 0 }, { engine }))).toBe(
      'INVALID_INPUT',
    );
    expect(calls).toHaveLength(0);
  });
});

describe('jpegForPdf wrapper', () => {
  it('returns a stripped JPEG for compliant JPEG inputs', async () => {
    const input = buildJpeg({ width: 8, height: 6, com: 'strip me' });
    const out = await jpegForPdf(input);
    expect(out).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder('latin1').decode(out)).not.toContain('strip me');
    expect((await inspectImageHeader(out)).format).toBe('jpeg');
  });

  it('requires an engine for PNG input and succeeds with an injected engine', async () => {
    const png = buildPng({ width: 4, height: 3 });
    expect(await codeOf(() => jpegForPdf(png))).toBe('ENGINE_MISSING');
    const { calls, engine } = fakeEngine((request) =>
      buildJpeg({ width: request.width ?? 4, height: request.height ?? 3 }),
    );
    const out = await jpegForPdf(png, { engine });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.request.format).toBe('jpeg');
    expect((await inspectImageHeader(out)).format).toBe('jpeg');
  });

  it('rejects non-image bytes as UNSUPPORTED_FORMAT', async () => {
    expect(await codeOf(() => jpegForPdf(new TextEncoder().encode('%PDF-1.7\n')))).toBe(
      'UNSUPPORTED_FORMAT',
    );
  });

  it('rejects null options/inputs/engine results with typed ToolkitError instead of raw TypeError', async () => {
    const { planRasterWithinBudget } = await import('../src/raster.js');
    expect(() => planRasterWithinBudget({ width: 10, height: 10 }, null as never)).toThrow(
      /budget/,
    );
    expect(() => planRasterWithinBudget(null as never)).toThrow(/source/);
    expect(await codeOf(() => inspectImageHeader(null as never))).toBe('INVALID_INPUT');
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(await codeOf(() => jpegForPdf(jpeg, null as never))).toBe('INVALID_INPUT');
    const rotated = buildJpeg({ width: 8, height: 6, orientation: 6 });
    expect(
      await codeOf(() => rasterWithinBudget(rotated, {}, { engine: async () => null as never })),
    ).toBe('PROCESSING_FAILED');
  });

  it('forwards budget dimensions & meta.orientation for TIFF sharp path and clamps by limits.maxPixels', async () => {
    const tiff = buildTiff();
    const resizeArgs: Array<[number, number]> = [];
    const rotateArgs: number[] = [];
    const handle: Record<string, unknown> = {
      metadata: async () => ({ format: 'tiff', width: 400, height: 300, orientation: 6 }),
      resize: (w: number, h: number) => {
        resizeArgs.push([w, h]);
        return handle;
      },
      rotate: (deg: number) => {
        rotateArgs.push(deg);
        return handle;
      },
      flop: () => handle,
      flip: () => handle,
      toFormat: () => handle,
      toBuffer: async () => buildPng({ width: 75, height: 100 }),
    };
    const result = await rasterWithinBudget(
      tiff,
      { width: 100, height: 100 },
      { loadSharpEngine: async () => () => handle },
    );
    // Orientation 6 swaps 400x300 -> 300x400; fit inside 100x100 -> 75x100;
    // sharp resizes before rotating, so pre-rotate resize is 100x75 + rotate(90).
    expect(resizeArgs).toEqual([[100, 75]]);
    expect(rotateArgs).toEqual([90]);
    expect(result).toMatchObject({
      width: 75,
      height: 100,
      originalWidth: 300,
      originalHeight: 400,
      resized: true,
    });

    // limits.maxPixels clamps budget.maxPixels post-encode even if budget.maxPixels is larger.
    const smallJpeg = buildJpeg({ width: 10, height: 10 });
    expect(
      await codeOf(() =>
        rasterWithinBudget(
          smallJpeg,
          { maxPixels: 1000, format: 'png' },
          {
            limits: { maxPixels: 100 },
            engine: async () => buildPng({ width: 20, height: 20 }),
          },
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
  });
});
