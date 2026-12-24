import { describe, expect, it, vi } from 'vitest';
import { buildJpeg, buildTiff, fakePng, T_LONG, T_RATIONAL, T_SHORT } from './builders.js';

const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  return 'NO_THROW';
};

/** A chainable fake sharp handle: records the call sequence, returns canned data. */
function fakeEngine(result: {
  metadata?: Record<string, unknown>;
  buffer?: Uint8Array;
  throwOn?: string;
  hangOn?: string;
}) {
  const calls: string[] = [];
  let destroyed = 0;
  const handle: Record<string, unknown> = {
    metadata: async () => {
      calls.push('metadata');
      if (result.hangOn === 'metadata') return new Promise(() => {});
      if (result.throwOn === 'metadata')
        throw new Error('Input buffer contains unsupported image format');
      return result.metadata ?? { format: 'png', width: 4, height: 2, hasAlpha: true };
    },
    resize: (...args: unknown[]) => {
      calls.push(`resize(${args.map((a) => JSON.stringify(a)).join(',')})`);
      return handle;
    },
    rotate: (a?: number) => {
      calls.push(a === undefined ? 'rotate()' : `rotate(${a})`);
      return handle;
    },
    flop: (on: boolean) => {
      calls.push(`flop(${on})`);
      return handle;
    },
    flip: (on: boolean) => {
      calls.push(`flip(${on})`);
      return handle;
    },
    toFormat: (format: string, opts?: Record<string, unknown>) => {
      calls.push(`toFormat(${JSON.stringify(format)},${JSON.stringify(opts ?? {})})`);
      return handle;
    },
    toBuffer: async () => {
      calls.push('toBuffer');
      if (result.hangOn === 'toBuffer') return new Promise(() => {});
      if (result.throwOn === 'toBuffer') throw new Error('encode failed');
      return result.buffer ?? Uint8Array.of(0x01, 0x02, 0x03);
    },
    destroy: () => {
      destroyed++;
      calls.push('destroy');
    },
  };
  const factory = () => {
    calls.push('open');
    if (result.throwOn === 'open') throw new Error('Input image exceeds pixel limit');
    return handle;
  };
  return {
    factory,
    calls,
    get destroyed() {
      return destroyed;
    },
  };
}

describe('node-sharp — engine resolution', () => {
  it('a missing sharp peer is a typed ENGINE_MISSING, not an import-time crash', async () => {
    vi.resetModules();
    vi.doMock('sharp', () => {
      throw new Error("Cannot find module 'sharp'");
    });
    const { openImage } = await import('../src/node-sharp.js');
    expect(await codeOf(() => openImage(fakePng()))).toBe('ENGINE_MISSING');
    vi.doUnmock('sharp');
    vi.resetModules();
  });

  it('an injected loadEngine that fails is ENGINE_MISSING', async () => {
    const { openImage } = await import('../src/node-sharp.js');
    expect(
      await codeOf(() =>
        openImage(fakePng(), {
          loadEngine: async () => {
            throw new Error('nope');
          },
        }),
      ),
    ).toBe('ENGINE_MISSING');
  });

  it('an injected loadEngine that is not a factory is INVALID_INPUT', async () => {
    const { openImage } = await import('../src/node-sharp.js');
    expect(
      await codeOf(() => openImage(fakePng(), { loadEngine: async () => 'not-a-function' })),
    ).toBe('INVALID_INPUT');
  });

  it("sharp's pixel-limit message maps to PIXEL_LIMIT_EXCEEDED", async () => {
    const { openImage } = await import('../src/node-sharp.js');
    const { factory } = fakeEngine({ throwOn: 'open' });
    expect(await codeOf(() => openImage(fakePng(), { loadEngine: async () => factory }))).toBe(
      'PIXEL_LIMIT_EXCEEDED',
    );
  });

  it('other engine failures are MALFORMED_INPUT, never raw errors', async () => {
    const { openImage } = await import('../src/node-sharp.js');
    const { factory } = fakeEngine({ throwOn: 'metadata' });
    const image = await openImage(fakePng(), { loadEngine: async () => factory });
    expect(await codeOf(() => image.metadata())).toBe('MALFORMED_INPUT');
    image.close();
  });
});

describe('node-sharp — bounded operations via an injected engine', () => {
  it('readImageMetadata returns dimensions, enforces pixel ceiling, and destroys handle', async () => {
    const { readImageMetadata } = await import('../src/node-sharp.js');
    const big = fakeEngine({ metadata: { width: 10_000, height: 10_000 } });
    expect(
      await codeOf(() =>
        readImageMetadata(fakePng(), {
          loadEngine: async () => big.factory,
          limitInputPixels: 1_000,
        }),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(big.destroyed).toBe(1);

    const ok = fakeEngine({ metadata: { width: 4, height: 2, format: 'png' } });
    await expect(
      readImageMetadata(fakePng(), { loadEngine: async () => ok.factory }),
    ).resolves.toMatchObject({ width: 4, height: 2, format: 'png' });
    expect(ok.destroyed).toBe(1);
  });

  it('metadata without dimensions is MALFORMED_INPUT and destroys handle', async () => {
    const { readImageMetadata } = await import('../src/node-sharp.js');
    const eng = fakeEngine({ metadata: {} });
    expect(
      await codeOf(() => readImageMetadata(fakePng(), { loadEngine: async () => eng.factory })),
    ).toBe('MALFORMED_INPUT');
    expect(eng.destroyed).toBe(1);
  });

  it('hasTransparency reports the alpha flag and destroys handle', async () => {
    const { hasTransparency } = await import('../src/node-sharp.js');
    const yes = fakeEngine({ metadata: { hasAlpha: true } });
    const no = fakeEngine({ metadata: { hasAlpha: false } });
    await expect(hasTransparency(fakePng(), { loadEngine: async () => yes.factory })).resolves.toBe(
      true,
    );
    await expect(hasTransparency(fakePng(), { loadEngine: async () => no.factory })).resolves.toBe(
      false,
    );
    expect(yes.destroyed).toBe(1);
    expect(no.destroyed).toBe(1);
  });

  it('transform chains resize → rotate → flips → toBuffer in order and destroys handle', async () => {
    const { transformImage } = await import('../src/node-sharp.js');
    const eng = fakeEngine({});
    const out = await transformImage(
      fakePng(),
      { width: 2, rotate: 90, flipH: true, format: 'webp', quality: 80 },
      { loadEngine: async () => eng.factory },
    );
    expect(Buffer.from(out)).toEqual(Buffer.from(Uint8Array.of(1, 2, 3)));
    // sharp ≥0.32: encoder options ride on toFormat, toBuffer takes nothing.
    expect(eng.calls).toEqual([
      'open',
      'resize(2)',
      'rotate(90)',
      'flop(true)',
      'toFormat("webp",{"quality":80})',
      'toBuffer',
      'destroy',
    ]);
    expect(eng.destroyed).toBe(1);
  });

  it('EXIF-rotated JPEG auto-orients before resize when no explicit rotate is specified', async () => {
    const { transformImage } = await import('../src/node-sharp.js');
    const rot6 = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 6 }] });
    const jpeg = buildJpeg({ width: 20, height: 10, exif: rot6 });
    const eng = fakeEngine({});
    await transformImage(jpeg, { width: 10 }, { loadEngine: async () => eng.factory });
    expect(eng.calls).toEqual(['open', 'rotate()', 'resize(10)', 'toBuffer', 'destroy']);
  });

  it("one-axis resize uses sharp's single-argument / options-object forms", async () => {
    const { transformImage } = await import('../src/node-sharp.js');
    const w = fakeEngine({});
    await transformImage(fakePng(), { width: 100 }, { loadEngine: async () => w.factory });
    expect(w.calls).toContain('resize(100)');
    const h = fakeEngine({});
    await transformImage(fakePng(), { height: 100 }, { loadEngine: async () => h.factory });
    expect(h.calls).toContain('resize({"height":100})');
  });

  it('quality 0 is valid; out-of-range or fractional quality is INVALID_INPUT', async () => {
    const { transformImage } = await import('../src/node-sharp.js');
    const zero = fakeEngine({ metadata: { format: 'png', width: 4, height: 2 } });
    await transformImage(fakePng(), { quality: 0 }, { loadEngine: async () => zero.factory });
    expect(zero.calls).toContain('toFormat("png",{"quality":0})');
    for (const bad of [101, -1, 50.5]) {
      const eng = fakeEngine({});
      expect(
        await codeOf(() =>
          transformImage(fakePng(), { quality: bad }, { loadEngine: async () => eng.factory }),
        ),
      ).toBe('INVALID_INPUT');
      expect(eng.destroyed).toBe(1);
    }
  });

  it('a zero or negative resize target is INVALID_INPUT before the engine resize call', async () => {
    const { transformImage } = await import('../src/node-sharp.js');
    const { factory, calls } = fakeEngine({});
    expect(
      await codeOf(() =>
        transformImage(fakePng(), { width: 0 }, { loadEngine: async () => factory }),
      ),
    ).toBe('INVALID_INPUT');
    expect(calls).toEqual(['open', 'destroy']);
  });

  it('budget validation happens before engine resolution', async () => {
    const { openImage } = await import('../src/node-sharp.js');
    expect(await codeOf(() => openImage(fakePng(), { maxBytes: 0 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => openImage(fakePng(), { limitInputPixels: -1 }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => openImage(fakePng(), { limitOutputPixels: 0 }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => openImage(fakePng(), { maxOutputBytes: NaN }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => openImage(fakePng(), { timeoutMs: 1.5 }))).toBe('INVALID_INPUT');
  });
});

describe('node-sharp — resource limits, disposal, and cancellation', () => {
  it('rejects pre-decode pixel bombs and malformed headers BEFORE loading sharp', async () => {
    const { openImage } = await import('../src/node-sharp.js');
    let loadCalls = 0;
    const loadEngine = async () => {
      loadCalls++;
      return fakeEngine({}).factory;
    };
    expect(
      await codeOf(() =>
        openImage(fakePng(10_000, 10_000), { limitInputPixels: 1_000_000, loadEngine }),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(await codeOf(() => openImage(fakePng(10, 10).subarray(0, 20), { loadEngine }))).toBe(
      'MALFORMED_INPUT',
    );
    expect(loadCalls).toBe(0);
  });

  it('enforces limitOutputPixels across single-axis resize, no-resize, EXIF auto-orient, and non-90° rotation before sharp calls', async () => {
    const { transformImage } = await import('../src/node-sharp.js');

    // Width-only upscale: 100×100 → 20,000×20,000 (400 MP > 40 MP)
    const widthEng = fakeEngine({});
    expect(
      await codeOf(() =>
        transformImage(
          fakePng(100, 100),
          { width: 20_000 },
          { loadEngine: async () => widthEng.factory },
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(widthEng.calls).toEqual(['open', 'destroy']);

    // Height-only upscale: 100×100 → 20,000×20,000 (400 MP > 40 MP)
    const heightEng = fakeEngine({});
    expect(
      await codeOf(() =>
        transformImage(
          fakePng(100, 100),
          { height: 20_000 },
          { loadEngine: async () => heightEng.factory },
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(heightEng.calls).toEqual(['open', 'destroy']);

    // No-resize transform with lower limitOutputPixels: 1000×1000 (1 MP > 100k)
    const noResizeEng = fakeEngine({});
    expect(
      await codeOf(() =>
        transformImage(
          fakePng(1000, 1000),
          { format: 'webp' },
          {
            limitInputPixels: 40_000_000,
            limitOutputPixels: 100_000,
            loadEngine: async () => noResizeEng.factory,
          },
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(noResizeEng.calls).toEqual(['open', 'destroy']);

    // Non-90° rotation bounding-box growth: 6000×6000 rotated 45° ≈ 72 MP > 40 MP
    const rotEng = fakeEngine({});
    expect(
      await codeOf(() =>
        transformImage(
          fakePng(6000, 6000),
          { rotate: 45 },
          { loadEngine: async () => rotEng.factory },
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(rotEng.calls).toEqual(['open', 'destroy']);

    // EXIF orientation 6 swaps axes (20×10 → 10×20), so width:1000 projects 1000×2000 (2 MP)
    const rot6 = buildTiff({ ifd0: [{ tag: 0x0112, type: T_SHORT, value: 6 }] });
    const exifJpeg = buildJpeg({ width: 20, height: 10, exif: rot6 });
    const exifExceeds = fakeEngine({});
    expect(
      await codeOf(() =>
        transformImage(
          exifJpeg,
          { width: 1000 },
          { limitOutputPixels: 1_500_000, loadEngine: async () => exifExceeds.factory },
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(exifExceeds.calls).toEqual(['open', 'destroy']);

    const exifFits = fakeEngine({});
    await transformImage(
      exifJpeg,
      { width: 800 },
      { limitOutputPixels: 1_500_000, loadEngine: async () => exifFits.factory },
    );
    expect(exifFits.calls).toEqual(['open', 'rotate()', 'resize(800)', 'toBuffer', 'destroy']);

    // Explicit rotate: 0 disables EXIF auto-orient and keeps header axes unswapped
    const explicitZeroEng = fakeEngine({});
    await transformImage(
      exifJpeg,
      { width: 1000, rotate: 0 },
      { limitOutputPixels: 1_500_000, loadEngine: async () => explicitZeroEng.factory },
    );
    expect(explicitZeroEng.calls).toEqual([
      'open',
      'resize(1000)',
      'rotate(0)',
      'toBuffer',
      'destroy',
    ]);

    // Non-SHORT EXIF Orientation tags (T_LONG / T_RATIONAL) must not trigger axis swap in projection
    for (const badType of [
      buildTiff({ ifd0: [{ tag: 0x0112, type: T_LONG, value: 6 }] }),
      buildTiff({ ifd0: [{ tag: 0x0112, type: T_RATIONAL, value: [11, 2] }] }),
    ]) {
      const badExifEng = fakeEngine({});
      expect(
        await codeOf(() =>
          transformImage(
            buildJpeg({ width: 10, height: 1000, exif: badType }),
            { width: 20_000 },
            { loadEngine: async () => badExifEng.factory },
          ),
        ),
      ).toBe('PIXEL_LIMIT_EXCEEDED');
      expect(badExifEng.calls).toEqual(['open', 'destroy']);
    }

    // Non-web codec fallback to raw.metadata() when header dimensions are null
    const avifStandIn = Uint8Array.from([
      0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66,
    ]);
    const nonWebEng = fakeEngine({ metadata: { format: 'avif', width: 6000, height: 6000 } });
    expect(
      await codeOf(() =>
        transformImage(avifStandIn, { rotate: 45 }, { loadEngine: async () => nonWebEng.factory }),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(nonWebEng.calls).toEqual(['open', 'metadata', 'destroy']);
  });

  it('enforces limitOutputPixels and maxOutputBytes, and destroys handle on failure', async () => {
    const { transformImage } = await import('../src/node-sharp.js');
    const pixEng = fakeEngine({});
    expect(
      await codeOf(() =>
        transformImage(
          fakePng(),
          { width: 2000, height: 2000 },
          { limitOutputPixels: 1_000_000, loadEngine: async () => pixEng.factory },
        ),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(pixEng.destroyed).toBe(1);

    const bytesEng = fakeEngine({ buffer: new Uint8Array(100) });
    expect(
      await codeOf(() =>
        transformImage(
          fakePng(),
          { width: 2 },
          { maxOutputBytes: 50, loadEngine: async () => bytesEng.factory },
        ),
      ),
    ).toBe('LIMIT_EXCEEDED');
    expect(bytesEng.destroyed).toBe(1);
  });

  it('validates rotate and format inputs', async () => {
    const { transformImage } = await import('../src/node-sharp.js');
    expect(
      await codeOf(() =>
        transformImage(
          fakePng(),
          { rotate: Number.NaN },
          { loadEngine: async () => fakeEngine({}).factory },
        ),
      ),
    ).toBe('INVALID_INPUT');
    expect(
      await codeOf(() =>
        transformImage(
          fakePng(),
          { format: 'bmp' as 'png' },
          { loadEngine: async () => fakeEngine({}).factory },
        ),
      ),
    ).toBe('UNSUPPORTED_FORMAT');
  });

  it('aborts promptly during loadEngine and in-flight toBuffer and destroys handle', async () => {
    const { openImage, transformImage } = await import('../src/node-sharp.js');
    const ac1 = new AbortController();
    expect(
      await codeOf(() =>
        openImage(fakePng(), {
          signal: ac1.signal,
          loadEngine: async () => {
            ac1.abort();
            return fakeEngine({}).factory;
          },
        }),
      ),
    ).toBe('ABORTED');

    const ac2 = new AbortController();
    const hangEng = fakeEngine({ hangOn: 'toBuffer' });
    setTimeout(() => ac2.abort(), 15);
    expect(
      await codeOf(() =>
        transformImage(
          fakePng(),
          { width: 2 },
          { signal: ac2.signal, timeoutMs: 10_000, loadEngine: async () => hangEng.factory },
        ),
      ),
    ).toBe('ABORTED');
    expect(hangEng.destroyed).toBe(1);
  });
});

describe('withImageTimeout', () => {
  it('resolves when the work beats the deadline', async () => {
    const { withImageTimeout } = await import('../src/node-sharp.js');
    await expect(withImageTimeout(Promise.resolve(7), 'work', 1_000)).resolves.toBe(7);
  });

  it('rejects with TIMEOUT when it does not (the caller is freed; libvips is not)', async () => {
    const { withImageTimeout } = await import('../src/node-sharp.js');
    const never = new Promise<never>(() => {});
    await expect(withImageTimeout(never, 'Encoding', 10)).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
  });

  it('rejects invalid timeoutMs with INVALID_INPUT', async () => {
    const { withImageTimeout } = await import('../src/node-sharp.js');
    await expect(withImageTimeout(Promise.resolve(1), 'work', 0)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});

// sharp's prebuilt libvips binaries are LGPL-3.0-or-later — hard-banned by
// scripts/license-check.mjs — so sharp is an OPTIONAL peer only and is never
// installed here (root .npmrc sets auto-install-peers=false). The real-engine
// test runs wherever a consumer (or a manually-installed sharp) makes it
// available, and skips otherwise; the injected-fake-engine suites above are
// the always-on coverage.
//
// The specifier is a non-literal on purpose: tsc must NOT try to resolve
// 'sharp' at compile time, since it is absent from this workspace's graph.
interface SharpLike {
  png(): { toBuffer(): Promise<Uint8Array> };
  metadata(): Promise<{ format?: string; width?: number }>;
}
const sharpSpecifier: string = 'sharp';
const sharpAvailable = await import(sharpSpecifier).then(() => true).catch(() => false);

describe.runIf(sharpAvailable)('node-sharp — real engine (when sharp is installed)', () => {
  it('decodes a real PNG: metadata, transparency and a WebP re-encode', async () => {
    const sharp = ((await import(sharpSpecifier)) as { default: (input: unknown) => SharpLike })
      .default;
    const png = await sharp({
      create: { width: 8, height: 4, channels: 3, background: { r: 200, g: 30, b: 30 } },
    })
      .png()
      .toBuffer();
    const { readImageMetadata, hasTransparency, transformImage } = await import(
      '../src/node-sharp.js'
    );
    const meta = await readImageMetadata(new Uint8Array(png));
    expect(meta).toMatchObject({ format: 'png', width: 8, height: 4 });
    await expect(hasTransparency(new Uint8Array(png))).resolves.toBe(false);
    const webp = await transformImage(new Uint8Array(png), { format: 'webp', width: 4 });
    expect(webp.length).toBeGreaterThan(0);
    const back = await sharp(webp).metadata();
    expect(back.format).toBe('webp');
    expect(back.width).toBe(4);
  }, 30_000);
});
