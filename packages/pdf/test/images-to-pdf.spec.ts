import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  type DecodedPdfImage,
  imagesToPdf,
  PDF_PAGE_PRESETS,
  type PdfImageDecodeContext,
} from '../src/images-to-pdf.js';
import type { RasterEncodeRequest } from '../src/raster.js';
import {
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

async function pdfPageSizes(bytes: Uint8Array): Promise<Array<[number, number]>> {
  const doc = await PDFDocument.load(bytes);
  return Array.from({ length: doc.getPageCount() }, (_, i) => {
    const page = doc.getPage(i);
    return [page.getWidth(), page.getHeight()] as [number, number];
  });
}

describe('imagesToPdf — validation and budgets', () => {
  it('requires at least one input and rejects non-array input', async () => {
    expect(await codeOf(() => imagesToPdf([]))).toBe('INVALID_INPUT');
    expect(await codeOf(() => imagesToPdf(null as never))).toBe('INVALID_INPUT');
    expect(await codeOf(() => imagesToPdf('x' as never))).toBe('INVALID_INPUT');
  });

  it('enforces maxFiles and maxPages before decoding', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(await codeOf(() => imagesToPdf([jpeg, jpeg], { limits: { maxFiles: 1 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(await codeOf(() => imagesToPdf([jpeg, jpeg], { limits: { maxPages: 1 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('rejects junk layout options and non-function decodeImage', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(await codeOf(() => imagesToPdf([jpeg], { pageSize: 'letter' as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => imagesToPdf([jpeg], { imageFit: 'cover' as never }))).toBe(
      'INVALID_INPUT',
    );
    for (const margin of [-1, 201, NaN, Infinity]) {
      expect(await codeOf(() => imagesToPdf([jpeg], { margin }))).toBe('INVALID_INPUT');
    }
    expect(await codeOf(() => imagesToPdf([jpeg], { decodeImage: 'nope' as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => imagesToPdf([jpeg], { limits: { maxFileBytes: 0 } }))).toBe(
      'INVALID_INPUT',
    );
    // Budget fields fail closed before decodeImage is reached.
    let decodeCalls = 0;
    for (const budget of [
      { width: 0 },
      { height: -1 },
      { width: 1.5 },
      { maxPixels: NaN },
      { maxPixels: Number.MAX_SAFE_INTEGER + 2 },
    ]) {
      expect(
        await codeOf(() =>
          imagesToPdf([jpeg], {
            budget,
            decodeImage: async () => {
              decodeCalls++;
              return jpeg;
            },
          }),
        ),
        JSON.stringify(budget),
      ).toBe('INVALID_INPUT');
    }
    expect(decodeCalls).toBe(0);
  });

  it('enforces per-file, cumulative input, and output byte caps', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(await codeOf(() => imagesToPdf([jpeg], { limits: { maxFileBytes: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg, jpeg], {
          limits: { maxTotalBytes: jpeg.byteLength + 5 },
        }),
      ),
    ).toBe('LIMIT_EXCEEDED');
    expect(await codeOf(() => imagesToPdf([jpeg], { limits: { maxOutputBytes: 10 } }))).toBe(
      'LIMIT_EXCEEDED',
    );
  });

  it('rejects non-image and corrupt inputs before embedding', async () => {
    const docBytes = new TextEncoder().encode('%PDF-1.7\nnot an image');
    expect(await codeOf(() => imagesToPdf([docBytes]))).toBe('UNSUPPORTED_FORMAT');
    expect(await codeOf(() => imagesToPdf([buildJpeg({ omitEoi: true })]))).toBe('MALFORMED_INPUT');
    expect(
      await codeOf(() => imagesToPdf([buildPng({ width: 4, height: 3, omitIdat: true })])),
    ).toBe('MALFORMED_INPUT');
    expect(
      await codeOf(() => imagesToPdf([buildPngStub(5000, 5000)], { limits: { maxPixels: 1000 } })),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
  });

  it('accepts ArrayBuffer and Blob inputs through the shared binary contract', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    const out = await imagesToPdf([
      jpeg.buffer.slice(jpeg.byteOffset, jpeg.byteOffset + jpeg.byteLength) as ArrayBuffer,
      new Blob([jpeg as BlobPart], { type: 'image/jpeg' }),
    ]);
    expect(await pdfPageSizes(out)).toEqual([
      [8, 6],
      [8, 6],
    ]);
  });
});

describe('imagesToPdf — pure JPEG/PNG assembly', () => {
  it('builds one fit-sized page per image in order with margin on every side', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    const png = buildPng({ width: 4, height: 3 });
    const out = await imagesToPdf([jpeg, png], { margin: 5 });
    expect(out).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder('latin1').decode(out.subarray(0, 5))).toBe('%PDF-');
    expect(await pdfPageSizes(out)).toEqual([
      [18, 16],
      [14, 13],
    ]);
  });

  it('strips JPEG metadata losslessly on the pure path (no engine)', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6, com: 'remove-this-comment' });
    const out = await imagesToPdf([jpeg]);
    expect(new TextDecoder('latin1').decode(out)).not.toContain('remove-this-comment');
    expect(await pdfPageSizes(out)).toEqual([[8, 6]]);
  });

  it('defaults to fit, and a4 / a4-landscape use ISO point presets with margins inside the sheet', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(await pdfPageSizes(await imagesToPdf([jpeg]))).toEqual([[8, 6]]);
    expect(await pdfPageSizes(await imagesToPdf([jpeg], { pageSize: 'a4', margin: 10 }))).toEqual([
      [...PDF_PAGE_PRESETS.a4],
    ]);
    expect(
      await pdfPageSizes(
        await imagesToPdf([jpeg], { pageSize: 'a4-landscape', imageFit: 'scale-down' }),
      ),
    ).toEqual([[...PDF_PAGE_PRESETS['a4-landscape']]]);
    expect(PDF_PAGE_PRESETS.a4).toEqual([595.28, 841.89]);
    expect(PDF_PAGE_PRESETS['a4-landscape']).toEqual([841.89, 595.28]);
  });

  it('needs an engine for rotated JPEGs and unsupported containers', async () => {
    expect(
      await codeOf(() => imagesToPdf([buildJpeg({ width: 8, height: 6, orientation: 6 })])),
    ).toBe('ENGINE_MISSING');
    expect(await codeOf(() => imagesToPdf([buildTiff()]))).toBe('ENGINE_MISSING');
    expect(await codeOf(() => imagesToPdf([buildWebp('VP8 ', 10, 20)]))).toBe('ENGINE_MISSING');
  });

  it('uses an injected raster engine, forwards quality and budget, and embeds the normalized result', async () => {
    const requests: RasterEncodeRequest[] = [];
    const engine = async (
      _input: Uint8Array,
      request: RasterEncodeRequest,
    ): Promise<Uint8Array> => {
      requests.push(request);
      return buildJpeg({ width: request.width ?? 10, height: request.height ?? 10 });
    };
    const rotated = buildJpeg({ width: 10, height: 12, orientation: 6 });
    const out = await imagesToPdf([rotated], {
      quality: 72,
      engine,
      budget: { width: 5 },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      width: 5,
      height: 4,
      format: 'jpeg',
      quality: 72,
      orientation: 6,
    });
    expect(await pdfPageSizes(out)).toEqual([[5, 4]]);

    // Unknown-dimension containers (TIFF) let the engine probe; returned PNG is verified and embedded.
    const tiffRequests: RasterEncodeRequest[] = [];
    const tiffOut = await imagesToPdf([buildTiff()], {
      engine: async (_input, request) => {
        tiffRequests.push(request);
        return buildPng({ width: 4, height: 3 });
      },
    });
    expect(tiffRequests).toHaveLength(1);
    expect(tiffRequests[0]).toMatchObject({ format: 'png', quality: undefined });
    expect(tiffRequests[0]?.width).toBeUndefined();
    expect(await pdfPageSizes(tiffOut)).toEqual([[4, 3]]);
  });
});

describe('imagesToPdf — injected decodeImage hook', () => {
  it('passes index, signal, budget, limits and accepts result objects', async () => {
    const contexts: PdfImageDecodeContext[] = [];
    const jpeg = buildJpeg({ width: 8, height: 6 });
    const decodeImage = async (
      input: Uint8Array,
      context: PdfImageDecodeContext,
    ): Promise<DecodedPdfImage> => {
      contexts.push(context);
      expect(input.byteLength).toBeGreaterThan(0);
      return { bytes: jpeg, format: 'jpeg' };
    };
    const out = await imagesToPdf([buildTiff(), buildGif(4, 3)], {
      decodeImage,
      budget: { maxPixels: 1000 },
      limits: { maxPages: 5 },
    });
    expect(contexts).toHaveLength(2);
    expect(contexts.map((c) => c.index)).toEqual([0, 1]);
    expect(contexts[0]?.budget).toEqual({ width: undefined, height: undefined, maxPixels: 1000 });
    expect(contexts[0]?.limits.maxPages).toBe(5);
    expect(contexts[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(await pdfPageSizes(out)).toEqual([
      [8, 6],
      [8, 6],
    ]);
  });

  it('accepts raw Uint8Array returns', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    const out = await imagesToPdf([jpeg], {
      decodeImage: async () => buildPng({ width: 4, height: 3 }),
    });
    expect(await pdfPageSizes(out)).toEqual([[4, 3]]);
  });

  it('rejects invalid decode results with typed errors', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(
      await codeOf(() => imagesToPdf([jpeg], { decodeImage: async () => 'not-bytes' as never })),
    ).toBe('PROCESSING_FAILED');
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg], {
          decodeImage: async () => ({ bytes: buildJpeg({ width: 8, height: 6 }) }),
        }),
      ),
    ).toBe('NO_THROW');
    // Declared format disagrees with bytes.
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg], {
          decodeImage: async () => ({
            bytes: buildJpeg({ width: 8, height: 6 }),
            format: 'png',
          }),
        }),
      ),
    ).toBe('MALFORMED_INPUT');
    // Non-embeddable format.
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg], {
          decodeImage: async () => ({ bytes: buildWebp('VP8 ', 10, 20) }),
        }),
      ),
    ).toBe('UNSUPPORTED_FORMAT');
    // Non-image bytes.
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg], {
          decodeImage: async () => new TextEncoder().encode('%PDF-1.7\n'),
        }),
      ),
    ).toBe('UNSUPPORTED_FORMAT');
  });

  it('enforces pixel and dimension budgets on decoded output', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg], {
          decodeImage: async () => buildJpeg({ width: 500, height: 500 }),
          limits: { maxPixels: 1000 },
        }),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg], {
          decodeImage: async () => buildJpeg({ width: 20, height: 10 }),
          budget: { width: 10 },
        }),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg], {
          decodeImage: async () => buildJpeg({ width: 20, height: 10 }),
          budget: { maxPixels: 150 },
        }),
      ),
    ).toBe('PIXEL_LIMIT_EXCEEDED');
    // Per-image decoded output bytes are capped before embedding.
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg], {
          decodeImage: async () => buildJpeg({ width: 20, height: 10, com: 'x'.repeat(4000) }),
          limits: { maxOutputBytes: 1000 },
        }),
      ),
    ).toBe('LIMIT_EXCEEDED');
  });

  it('wraps decodeImage exceptions and preserves ToolkitError codes', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg], {
          decodeImage: async () => {
            throw new Error('decoder exploded');
          },
        }),
      ),
    ).toBe('PROCESSING_FAILED');
    const { ToolkitError } = await import('@leviro/toolkit-core');
    await expect(
      imagesToPdf([jpeg], {
        decodeImage: async () => {
          throw new ToolkitError('ENCRYPTED_INPUT', 'locked image');
        },
      }),
    ).rejects.toMatchObject({ code: 'ENCRYPTED_INPUT', message: 'locked image' });
  });

  it('decodes page-by-page with progress, then encodes', async () => {
    const events: Array<{ phase: string; completed?: number; total?: number }> = [];
    const jpeg = buildJpeg({ width: 8, height: 6 });
    let decoded = 0;
    const out = await imagesToPdf([jpeg, jpeg], {
      decodeImage: async (input) => {
        decoded++;
        return input;
      },
      onProgress: (event) => events.push(event as never),
    });
    expect(decoded).toBe(2);
    expect(await pdfPageSizes(out)).toEqual([
      [8, 6],
      [8, 6],
    ]);
    expect(events.map((e) => e.phase)).toEqual([
      'validate',
      'decode',
      'process',
      'decode',
      'process',
      'encode',
      'complete',
    ]);
    expect(events.filter((e) => e.phase === 'decode').map((e) => e.completed)).toEqual([1, 2]);
  });
});

describe('imagesToPdf — cancellation and timeouts', () => {
  it('rejects an already-aborted signal before decoding', async () => {
    const controller = new AbortController();
    controller.abort();
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(await codeOf(() => imagesToPdf([jpeg], { signal: controller.signal }))).toBe('ABORTED');
  });

  it('stops before the next image when aborted during progress', async () => {
    const controller = new AbortController();
    const jpeg = buildJpeg({ width: 8, height: 6 });
    let decoded = 0;
    let progressAborted = false;
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg, jpeg, jpeg], {
          decodeImage: async (input) => {
            decoded++;
            return input;
          },
          onProgress: (event) => {
            if (event.phase === 'process' && event.completed === 1 && !progressAborted) {
              progressAborted = true;
              controller.abort();
            }
          },
          signal: controller.signal,
        }),
      ),
    ).toBe('ABORTED');
    expect(decoded).toBe(1);
  });

  it('maps a timeout while a decoder is pending to TIMEOUT', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(
      await codeOf(() =>
        imagesToPdf([jpeg], {
          timeoutMs: 5,
          decodeImage: async () =>
            new Promise<Uint8Array>((resolve) => {
              setTimeout(() => resolve(jpeg), 40);
            }),
        }),
      ),
    ).toBe('TIMEOUT');
  });

  it('rejects junk timeoutMs and non-object budget before decoding', async () => {
    const jpeg = buildJpeg({ width: 8, height: 6 });
    expect(await codeOf(() => imagesToPdf([jpeg], { timeoutMs: 0 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => imagesToPdf([jpeg], { budget: null as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => imagesToPdf([jpeg], { budget: 'bad' as never }))).toBe(
      'INVALID_INPUT',
    );
  });
});
