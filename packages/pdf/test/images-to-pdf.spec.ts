import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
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

async function readPageContent(bytes: Uint8Array, pageIndex = 0): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(pageIndex);
  const contents = page.node.get(PDFName.of('Contents'));
  const resolved = contents ? doc.context.lookup(contents) : undefined;
  const streams: PDFRawStream[] = [];
  if (resolved instanceof PDFRawStream) {
    streams.push(resolved);
  } else if (resolved instanceof PDFArray) {
    for (let i = 0; i < resolved.size(); i++) {
      const item = doc.context.lookup(resolved.get(i));
      if (item instanceof PDFRawStream) streams.push(item);
    }
  }
  const decoder = new TextDecoder('latin1');
  return streams.map((s) => decoder.decode(decodePDFRawStream(s).decode())).join('\n');
}

async function readPageImageMatrix(
  bytes: Uint8Array,
  pageIndex = 0,
): Promise<[number, number, number, number, number, number]> {
  const content = await readPageContent(bytes, pageIndex);
  const match = content.match(
    /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+cm\s+\/\S+\s+Do/,
  );
  if (!match) {
    throw new Error(`No image cm + Do operator found in content stream:\n${content}`);
  }
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  ];
}

function applyCtm(
  m: readonly [number, number, number, number, number, number],
  u: number,
  v: number,
): [number, number] {
  return [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];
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

  it('needs an engine for CMYK, ICC/Adobe, 12-bit, oversized JPEGs, and unsupported containers', async () => {
    expect(
      await codeOf(() =>
        imagesToPdf([buildJpeg({ width: 8, height: 6, components: 4, orientation: 6 })]),
      ),
    ).toBe('ENGINE_MISSING');
    expect(
      await codeOf(() =>
        imagesToPdf([buildJpeg({ width: 8, height: 6, icc: true, orientation: 6 })]),
      ),
    ).toBe('ENGINE_MISSING');
    expect(
      await codeOf(() =>
        imagesToPdf([buildJpeg({ width: 8, height: 6, adobe: true, orientation: 6 })]),
      ),
    ).toBe('ENGINE_MISSING');
    expect(
      await codeOf(() =>
        imagesToPdf([buildJpeg({ width: 8, height: 6, precision: 12, orientation: 6 })]),
      ),
    ).toBe('ENGINE_MISSING');
    expect(
      await codeOf(() =>
        imagesToPdf([buildJpeg({ width: 20, height: 10, orientation: 6 })], {
          budget: { width: 5 },
        }),
      ),
    ).toBe('ENGINE_MISSING');
    expect(await codeOf(() => imagesToPdf([buildTiff()]))).toBe('ENGINE_MISSING');
    expect(await codeOf(() => imagesToPdf([buildWebp('VP8 ', 10, 20)]))).toBe('ENGINE_MISSING');
  });

  it('applies all 8 EXIF orientations as PDF transforms without an engine or re-encoding', async () => {
    // Raw stored JPEG is 20x10; margin = 5.
    // Orientations 1..4 display as 20x10 inside [5..25] x [5..15] on a 30x20 page.
    // Orientations 5..8 display as 10x20 inside [5..15] x [5..25] on a 20x30 page.
    const rawW = 20;
    const rawH = 10;
    const margin = 5;
    const scanMarker = Uint8Array.of(0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88);

    // Stored corners in PDF unit-square coordinates:
    // TL=(0,1) [0th row, 0th col], TR=(1,1), BL=(0,0), BR=(1,0).
    // Expected visual page coordinates for each stored corner:
    const cases: Array<{
      orientation: number;
      pageSize: [number, number];
      matrix: [number, number, number, number, number, number];
      // Expected page coordinates for [TL, TR, BL, BR] of stored image:
      corners: [[number, number], [number, number], [number, number], [number, number]];
    }> = [
      {
        // 1: Normal (0th row=top, 0th col=left)
        orientation: 1,
        pageSize: [30, 20],
        matrix: [20, 0, 0, 10, 5, 5],
        corners: [
          [5, 15],
          [25, 15],
          [5, 5],
          [25, 5],
        ],
      },
      {
        // 2: Flip H (0th row=top, 0th col=right)
        orientation: 2,
        pageSize: [30, 20],
        matrix: [-20, 0, 0, 10, 25, 5],
        corners: [
          [25, 15],
          [5, 15],
          [25, 5],
          [5, 5],
        ],
      },
      {
        // 3: Rotate 180 (0th row=bottom, 0th col=right)
        orientation: 3,
        pageSize: [30, 20],
        matrix: [-20, 0, 0, -10, 25, 15],
        corners: [
          [25, 5],
          [5, 5],
          [25, 15],
          [5, 15],
        ],
      },
      {
        // 4: Flip V (0th row=bottom, 0th col=left)
        orientation: 4,
        pageSize: [30, 20],
        matrix: [20, 0, 0, -10, 5, 15],
        corners: [
          [5, 5],
          [25, 5],
          [5, 15],
          [25, 15],
        ],
      },
      {
        // 5: Transpose (0th row=left, 0th col=top)
        orientation: 5,
        pageSize: [20, 30],
        matrix: [0, -20, -10, 0, 15, 25],
        corners: [
          [5, 25],
          [5, 5],
          [15, 25],
          [15, 5],
        ],
      },
      {
        // 6: Rotate 90 CW (0th row=right, 0th col=top)
        orientation: 6,
        pageSize: [20, 30],
        matrix: [0, -20, 10, 0, 5, 25],
        corners: [
          [15, 25],
          [15, 5],
          [5, 25],
          [5, 5],
        ],
      },
      {
        // 7: Transverse (0th row=right, 0th col=bottom)
        orientation: 7,
        pageSize: [20, 30],
        matrix: [0, 20, 10, 0, 5, 5],
        corners: [
          [15, 5],
          [15, 25],
          [5, 5],
          [5, 25],
        ],
      },
      {
        // 8: Rotate 90 CCW (0th row=left, 0th col=bottom)
        orientation: 8,
        pageSize: [20, 30],
        matrix: [0, 20, -10, 0, 15, 5],
        corners: [
          [5, 5],
          [5, 25],
          [15, 5],
          [15, 25],
        ],
      },
    ];

    let engineCalls = 0;
    const unexpectedEngine = async () => {
      engineCalls++;
      return buildJpeg();
    };

    for (const c of cases) {
      const jpeg = buildJpeg({
        width: rawW,
        height: rawH,
        orientation: c.orientation,
        com: 'strip-me-comment',
        scan: scanMarker,
      });
      const out = await imagesToPdf([jpeg], { margin, autoOrient: true, engine: unexpectedEngine });
      expect(await pdfPageSizes(out), `orientation ${c.orientation} page size`).toEqual([
        c.pageSize,
      ]);
      const matrix = await readPageImageMatrix(out);
      expect(matrix, `orientation ${c.orientation} CTM`).toEqual(c.matrix);
      const [tl, tr, bl, br] = c.corners;
      expect(applyCtm(matrix, 0, 1), `orientation ${c.orientation} TL`).toEqual(tl);
      expect(applyCtm(matrix, 1, 1), `orientation ${c.orientation} TR`).toEqual(tr);
      expect(applyCtm(matrix, 0, 0), `orientation ${c.orientation} BL`).toEqual(bl);
      expect(applyCtm(matrix, 1, 0), `orientation ${c.orientation} BR`).toEqual(br);

      // Metadata stripped losslessly and original entropy scan preserved untouched.
      const latin1 = new TextDecoder('latin1').decode(out);
      expect(latin1).not.toContain('strip-me-comment');
      expect(latin1).not.toContain('Exif');
      expect(latin1).toContain(new TextDecoder('latin1').decode(scanMarker));
    }
    expect(engineCalls).toBe(0);

    // Grayscale and JFIF-less oriented phone JPEGs also pass through without an engine.
    const noJfif = buildJpeg({ width: 12, height: 8, orientation: 6, jfif: false, components: 1 });
    const noJfifPdf = await imagesToPdf([noJfif], { autoOrient: true });
    expect(await pdfPageSizes(noJfifPdf)).toEqual([[8, 12]]);
    expect(await readPageImageMatrix(noJfifPdf)).toEqual([0, -12, 8, 0, 0, 12]);
  });

  it('uses displayed dimensions (swapped for 5..8) for fixed pageSize presets and imageFit modes', async () => {
    // Stored 20x10 with orientation 6 -> displayed 10x20 (portrait).
    const smallPortrait = buildJpeg({ width: 20, height: 10, orientation: 6 });
    const [a4W, a4H] = PDF_PAGE_PRESETS.a4;

    // contain on A4: scales up to fill A4 height (841.89 / 20), drawW = 420.945, drawH = 841.89.
    const containPdf = await imagesToPdf([smallPortrait], {
      pageSize: 'a4',
      imageFit: 'contain',
      autoOrient: true,
    });
    const containM = await readPageImageMatrix(containPdf);
    const expectedScale = a4H / 20;
    const expectedW = 10 * expectedScale;
    const expectedH = 20 * expectedScale;
    const expectedX = (a4W - expectedW) / 2;
    expect(containM[0]).toBeCloseTo(0, 6);
    expect(containM[1]).toBeCloseTo(-expectedH, 3);
    expect(containM[2]).toBeCloseTo(expectedW, 3);
    expect(containM[3]).toBeCloseTo(0, 6);
    expect(containM[4]).toBeCloseTo(expectedX, 3);
    expect(containM[5]).toBeCloseTo(expectedH, 3);

    // scale-down on A4 for small 10x20: never upscales above 1 pt/px.
    const smallDownPdf = await imagesToPdf([smallPortrait], {
      pageSize: 'a4',
      imageFit: 'scale-down',
      autoOrient: true,
    });
    const smallDownM = await readPageImageMatrix(smallDownPdf);
    expect(smallDownM[0]).toBeCloseTo(0, 6);
    expect(smallDownM[1]).toBeCloseTo(-20, 4);
    expect(smallDownM[2]).toBeCloseTo(10, 4);
    expect(smallDownM[3]).toBeCloseTo(0, 6);
    expect(smallDownM[4]).toBeCloseTo((a4W - 10) / 2, 4);
    expect(smallDownM[5]).toBeCloseTo((a4H - 20) / 2 + 20, 4);

    // Large stored 1000x400 with orientation 8 -> displayed 400x1000 on a4-landscape with margin 20.
    const largePortrait = buildJpeg({ width: 1000, height: 400, orientation: 8 });
    const [landW, landH] = PDF_PAGE_PRESETS['a4-landscape'];
    const margin = 20;
    const boxW = landW - margin * 2;
    const boxH = landH - margin * 2;
    const downScale = Math.min(1, boxW / 400, boxH / 1000);
    const drawW = 400 * downScale;
    const drawH = 1000 * downScale;
    const x = margin + (boxW - drawW) / 2;
    const y = margin + (boxH - drawH) / 2;
    const landPdf = await imagesToPdf([largePortrait], {
      pageSize: 'a4-landscape',
      imageFit: 'scale-down',
      margin,
      autoOrient: true,
    });
    const landM = await readPageImageMatrix(landPdf);
    // Orientation 8 CTM: [0, h, -w, 0, x + w, y]
    expect(landM[0]).toBeCloseTo(0, 6);
    expect(landM[1]).toBeCloseTo(drawH, 3);
    expect(landM[2]).toBeCloseTo(-drawW, 3);
    expect(landM[3]).toBeCloseTo(0, 6);
    expect(landM[4]).toBeCloseTo(x + drawW, 3);
    expect(landM[5]).toBeCloseTo(y, 3);
  });

  it('still calls an injected engine for CMYK JPEGs with orientation 6', async () => {
    const requests: RasterEncodeRequest[] = [];
    const cmyk = buildJpeg({ width: 12, height: 8, components: 4, orientation: 6 });
    const out = await imagesToPdf([cmyk], {
      engine: async (_input, request) => {
        requests.push(request);
        return buildJpeg({ width: request.width ?? 8, height: request.height ?? 12 });
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ width: 8, height: 12, orientation: 6, format: 'jpeg' });
    expect(await pdfPageSizes(out)).toEqual([[8, 12]]);
    // Engine already baked rotation into the returned orientation-1 JPEG.
    expect(await readPageImageMatrix(out)).toEqual([8, 0, 0, 12, 0, 0]);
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

  it('keeps stored pixels unless asked, and turns clockwise on request', async () => {
    const rotatedExif = buildJpeg({ width: 20, height: 10, orientation: 6 });
    const plain = await imagesToPdf([rotatedExif]);
    expect(await pdfPageSizes(plain)).toEqual([[20, 10]]);
    expect(await readPageImageMatrix(plain)).toEqual([20, 0, 0, 10, 0, 0]);

    const upright = buildJpeg({ width: 20, height: 10 });
    const quarter = await imagesToPdf([upright], { rotate: 90 });
    const exifSix = await imagesToPdf([rotatedExif], { autoOrient: true });
    expect(await readPageImageMatrix(quarter)).toEqual(await readPageImageMatrix(exifSix));
    expect(await pdfPageSizes(quarter)).toEqual([[10, 20]]);
    expect(await readPageImageMatrix(await imagesToPdf([upright], { rotate: -270 }))).toEqual(
      await readPageImageMatrix(quarter),
    );
    // A quarter turn on top of a quarter turn is a half turn.
    expect(
      await readPageImageMatrix(await imagesToPdf([rotatedExif], { autoOrient: true, rotate: 90 })),
    ).toEqual(await readPageImageMatrix(await imagesToPdf([upright], { rotate: 180 })));

    expect(await codeOf(() => imagesToPdf([upright], { rotate: 45 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => imagesToPdf([upright], { autoOrient: 1 as never }))).toBe(
      'INVALID_INPUT',
    );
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

  it('applies EXIF orientation returned by decodeImage', async () => {
    const oriented = buildJpeg({ width: 20, height: 10, orientation: 6 });
    const out = await imagesToPdf([oriented], {
      decodeImage: async (input) => input,
      autoOrient: true,
    });
    expect(await pdfPageSizes(out)).toEqual([[10, 20]]);
    expect(await readPageImageMatrix(out)).toEqual([0, -20, 10, 0, 0, 20]);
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
