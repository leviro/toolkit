import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PdfRenderCanvas } from '../src/browser-render.js';
import { fixture } from './helpers.js';
import { renderPng } from './image-builders.js';

const PDFJS_ENTRY = 'pdfjs-dist/legacy/build/pdf.mjs';

const codeOf = async (fn: () => Promise<unknown>): Promise<string> => {
  try {
    await fn();
  } catch (err) {
    return (err as { code?: string }).code ?? 'NO_CODE';
  }
  return 'NO_THROW';
};

afterEach(() => {
  vi.doUnmock(PDFJS_ENTRY);
  vi.resetModules();
});

interface MockPageHooks {
  getViewport?: (
    params: { scale: number },
    pageNumber: number,
  ) => { width: number; height: number };
  render?: (
    params: { canvas: unknown; viewport: { width: number; height: number } },
    pageNumber: number,
  ) => { promise: Promise<void>; cancel?: () => void };
  getTextContent?: (pageNumber: number) => Promise<unknown>;
}

function createMockPdfjs(
  options: {
    pageCount?: number;
    pageSizes?: Array<[number, number]>;
    hooks?: MockPageHooks;
    loadingReject?: unknown;
    getDocumentReject?: unknown;
  } = {},
) {
  const pageCount = options.pageCount ?? 2;
  const pageSizes =
    options.pageSizes ??
    Array.from({ length: pageCount }, (_, i) => [100 + i * 10, 200] as [number, number]);
  const calls = {
    getDocument: 0,
    getPage: [] as number[],
    destroyed: 0,
    createCanvas: [] as Array<[number, number]>,
    cancels: 0,
    cleanups: [] as number[],
    params: null as Record<string, unknown> | null,
    ctx: null as string | null,
  };
  const pages = new Map<number, Record<string, unknown>>();

  const doc = {
    numPages: pageCount,
    async getPage(pageNumber: number) {
      calls.getPage.push(pageNumber);
      if (pageNumber < 1 || pageNumber > pageCount) {
        throw Object.assign(new Error('page out of range'), { name: 'InvalidPDFException' });
      }
      let page = pages.get(pageNumber);
      if (!page) {
        const [baseW, baseH] = pageSizes[pageNumber - 1] ?? [100, 200];
        page = {
          getViewport(params: { scale: number }) {
            return (
              options.hooks?.getViewport?.(params, pageNumber) ?? {
                width: baseW * params.scale,
                height: baseH * params.scale,
              }
            );
          },
          cleanup() {
            calls.cleanups.push(pageNumber);
          },
          getTextContent: async () => options.hooks?.getTextContent?.(pageNumber) ?? { items: [] },
          render(params: { canvas: unknown; viewport: { width: number; height: number } }) {
            if (options.hooks?.render) return options.hooks.render(params, pageNumber);
            return {
              promise: Promise.resolve(),
              cancel() {
                calls.cancels++;
              },
            };
          },
        };
        pages.set(pageNumber, page);
      }
      return page;
    },
  };

  let loadingPromise: Promise<typeof doc>;
  if (options.loadingReject !== undefined) {
    loadingPromise = Promise.reject(options.loadingReject);
    // Mock promise exists before the consuming code awaits it; attach a noop
    // handler so Vitest does not report a spurious unhandled rejection.
    loadingPromise.catch(() => {});
  } else {
    loadingPromise = Promise.resolve(doc);
  }
  const loadingTask = {
    promise: loadingPromise,
    async destroy() {
      calls.destroyed++;
    },
  };

  const module = {
    GlobalWorkerOptions: { workerSrc: '' as string },
    getDocument(params: Record<string, unknown>) {
      calls.getDocument++;
      calls.params = params;
      if (options.getDocumentReject !== undefined) throw options.getDocumentReject;
      return loadingTask;
    },
  };

  return { module, calls, doc };
}

async function withMockedPdfjs<T>(
  mock: unknown | (() => never),
  run: (mod: typeof import('../src/browser-render.js')) => Promise<T>,
): Promise<T> {
  vi.resetModules();
  if (typeof mock === 'function') {
    vi.doMock(PDFJS_ENTRY, mock as never);
  } else {
    vi.doMock(PDFJS_ENTRY, () => ({ default: mock }));
  }
  try {
    const mod = await import('../src/browser-render.js');
    return await run(mod);
  } finally {
    vi.doUnmock(PDFJS_ENTRY);
    vi.resetModules();
  }
}

function fakeCanvasFactory(
  encode: (width: number, height: number, canvas: Record<string, unknown>) => unknown = (
    width,
    height,
  ) => renderPng(width, height),
): {
  calls: Array<[number, number]>;
  canvases: Array<Record<string, unknown>>;
  createCanvas: (width: number, height: number) => PdfRenderCanvas;
} {
  const calls: Array<[number, number]> = [];
  const canvases: Array<Record<string, unknown>> = [];
  return {
    calls,
    canvases,
    createCanvas(width: number, height: number) {
      calls.push([width, height]);
      const canvas: Record<string, unknown> = {
        width: 0,
        height: 0,
        getContext(contextId: string) {
          return { contextId };
        },
        toBuffer(mime: string) {
          expect(mime).toBe('image/png');
          return encode(width, height, canvas);
        },
      };
      canvases.push(canvas);
      return canvas as unknown as PdfRenderCanvas;
    },
  };
}

const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n% mock document\n');

describe('renderPdfPages — options and input validation', () => {
  it('requires createCanvas and validates encodePng, ranges, workerSrc, scale', async () => {
    expect(
      await codeOf(() =>
        withMockedPdfjs(createMockPdfjs().module, async ({ renderPdfPages }) =>
          renderPdfPages(PDF_BYTES, {} as never),
        ),
      ),
    ).toBe('INVALID_INPUT');
    expect(
      await codeOf(() =>
        withMockedPdfjs(createMockPdfjs().module, async ({ renderPdfPages }) =>
          renderPdfPages(PDF_BYTES, {
            createCanvas: fakeCanvasFactory().createCanvas,
            encodePng: 'nope' as never,
          }),
        ),
      ),
    ).toBe('INVALID_INPUT');
    expect(
      await codeOf(() =>
        withMockedPdfjs(createMockPdfjs().module, async ({ renderPdfPages }) =>
          renderPdfPages(PDF_BYTES, {
            createCanvas: fakeCanvasFactory().createCanvas,
            ranges: 5 as never,
          }),
        ),
      ),
    ).toBe('INVALID_INPUT');
    for (const workerSrc of ['', '   ', 42]) {
      expect(
        await codeOf(() =>
          withMockedPdfjs(createMockPdfjs().module, async ({ renderPdfPages }) =>
            renderPdfPages(PDF_BYTES, {
              createCanvas: fakeCanvasFactory().createCanvas,
              workerSrc: workerSrc as never,
            }),
          ),
        ),
      ).toBe('INVALID_INPUT');
    }
    for (const scale of [0, -1, NaN, Infinity]) {
      expect(
        await codeOf(() =>
          withMockedPdfjs(createMockPdfjs().module, async ({ renderPdfPages }) =>
            renderPdfPages(PDF_BYTES, {
              createCanvas: fakeCanvasFactory().createCanvas,
              scale,
            }),
          ),
        ),
      ).toBe('INVALID_INPUT');
    }
  });

  it('rejects non-PDF input BEFORE loading pdfjs-dist', async () => {
    const mock = () => {
      throw new Error('Cannot find module pdfjs-dist (should not be loaded)');
    };
    expect(
      await codeOf(() =>
        withMockedPdfjs(mock, async ({ renderPdfPages }) =>
          renderPdfPages(new TextEncoder().encode('not a pdf'), {
            createCanvas: fakeCanvasFactory().createCanvas,
          }),
        ),
      ),
    ).toBe('MALFORMED_INPUT');
    expect(
      await codeOf(() =>
        withMockedPdfjs(mock, async ({ renderPdfPages }) => {
          const ac = new AbortController();
          ac.abort();
          return renderPdfPages(PDF_BYTES, {
            createCanvas: fakeCanvasFactory().createCanvas,
            signal: ac.signal,
          });
        }),
      ),
    ).toBe('ABORTED');
  });

  it('maps absent/wrong-shape pdfjs-dist to ENGINE_MISSING naming the peer', async () => {
    let message = '';
    try {
      await withMockedPdfjs(
        () => {
          throw new Error('Cannot find module pdfjs-dist');
        },
        ({ renderPdfPages }) =>
          renderPdfPages(PDF_BYTES, { createCanvas: fakeCanvasFactory().createCanvas }),
      );
    } catch (err) {
      expect((err as { code?: string }).code).toBe('ENGINE_MISSING');
      message = (err as Error).message;
    }
    expect(message).toContain('pdfjs-dist');

    expect(
      await codeOf(() =>
        withMockedPdfjs({ notGetDocument: true }, ({ renderPdfPages }) =>
          renderPdfPages(PDF_BYTES, { createCanvas: fakeCanvasFactory().createCanvas }),
        ),
      ),
    ).toBe('ENGINE_MISSING');
  });

  it('enforces maxPages before any page is rendered', async () => {
    const mock = createMockPdfjs({ pageCount: 3 });
    const factory = fakeCanvasFactory();
    expect(
      await codeOf(() =>
        withMockedPdfjs(mock.module, ({ renderPdfPages }) =>
          renderPdfPages(PDF_BYTES, {
            createCanvas: factory.createCanvas,
            limits: { maxPages: 2 },
          }),
        ),
      ),
    ).toBe('LIMIT_EXCEEDED');
    expect(factory.calls).toHaveLength(0);
    expect(mock.calls.getPage).toHaveLength(0);
    expect(mock.calls.destroyed).toBe(1);
  });

  it('enforces byte cap and validates getDocument copy/options', async () => {
    const mock = createMockPdfjs();
    expect(
      await codeOf(() =>
        withMockedPdfjs(mock.module, ({ renderPdfPages }) =>
          renderPdfPages(PDF_BYTES, {
            createCanvas: fakeCanvasFactory().createCanvas,
            limits: { maxFileBytes: 4 },
          }),
        ),
      ),
    ).toBe('LIMIT_EXCEEDED');
    expect(mock.calls.getDocument).toBe(0);

    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      await renderPdfPages(PDF_BYTES, {
        createCanvas: fakeCanvasFactory().createCanvas,
        workerSrc: 'https://cdn.example/pdf.worker.mjs',
      });
      expect(mock.calls.getDocument).toBe(1);
      const params = mock.calls.params as {
        data: Uint8Array;
        verbosity: number;
        disableFontFace: boolean;
      };
      expect(params.data).toBeInstanceOf(Uint8Array);
      expect(params.data).not.toBe(PDF_BYTES);
      expect(params.verbosity).toBe(0);
      expect(params.disableFontFace).toBe(true);
      // Node preserves GlobalWorkerOptions.workerSrc; browser sets it.
      expect(mock.module.GlobalWorkerOptions.workerSrc).toBe('');

      vi.stubGlobal('process', {
        ...process,
        versions: { ...process.versions, nw: '1' },
        toString: () => '[object process]',
      });
      try {
        await renderPdfPages(PDF_BYTES, {
          createCanvas: fakeCanvasFactory().createCanvas,
          workerSrc: 'https://cdn.example/pdf.worker.mjs',
        });
        expect(mock.module.GlobalWorkerOptions.workerSrc).toBe(
          'https://cdn.example/pdf.worker.mjs',
        );
      } finally {
        vi.unstubAllGlobals();
      }
    });
    // The caller's buffer was never detached/mutated by the fake engine.
    expect(PDF_BYTES.byteLength).toBeGreaterThan(0);
  });
});

describe('renderPdfPages — rendering, ranges, and encoding', () => {
  it('renders each page at ceil(viewport), invokes cleanup, destroys the task, and reports progress', async () => {
    const mock = createMockPdfjs({
      pageCount: 2,
      pageSizes: [
        [100.2, 50.1],
        [40, 30],
      ],
    });
    const factory = fakeCanvasFactory();
    const events: Array<{ phase: string; completed?: number; total?: number; ratio?: number }> = [];
    const rendered = await withMockedPdfjs(mock.module, ({ renderPdfPages }) =>
      renderPdfPages(PDF_BYTES, {
        createCanvas: factory.createCanvas,
        onProgress: (event) => events.push(event as never),
      }),
    );
    expect(factory.calls).toEqual([
      [101, 51],
      [40, 30],
    ]);
    expect(rendered).toHaveLength(2);
    expect(rendered[0]).toMatchObject({ pageNumber: 1, width: 101, height: 51 });
    expect(rendered[1]).toMatchObject({ pageNumber: 2, width: 40, height: 30 });
    expect(rendered.every((p) => p.bytes instanceof Uint8Array)).toBe(true);
    expect(mock.calls.cleanups).toEqual([1, 2]);
    expect(mock.calls.destroyed).toBe(1);
    expect(events.map((e) => e.phase)).toEqual(['validate', 'process', 'process', 'complete']);
    expect(events.filter((e) => e.phase === 'process')).toEqual([
      { phase: 'process', completed: 1, total: 2, ratio: 0.5 },
      { phase: 'process', completed: 2, total: 2, ratio: 1 },
    ]);
  });

  it('applies scale, page ranges in requested order (duplicates allowed), and tolerant mode', async () => {
    const mock = createMockPdfjs({
      pageCount: 3,
      pageSizes: [
        [100, 100],
        [120, 80],
        [60, 90],
      ],
    });
    const factory = fakeCanvasFactory();
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      const ordered = await renderPdfPages(PDF_BYTES, {
        ranges: '3,1,1',
        scale: 0.5,
        createCanvas: factory.createCanvas,
      });
      expect(ordered.map((p) => p.pageNumber)).toEqual([3, 1, 1]);
      expect(factory.calls).toEqual([
        [30, 45],
        [50, 50],
        [50, 50],
      ]);

      // Strict mode rejects an out-of-range page.
      factory.calls.length = 0;
      await expect(
        renderPdfPages(PDF_BYTES, {
          ranges: '4',
          createCanvas: factory.createCanvas,
        }),
      ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
      expect(factory.calls).toHaveLength(0);

      // Tolerant mode silently drops out-of-range chunks.
      const tolerant = await renderPdfPages(PDF_BYTES, {
        ranges: '4,2',
        tolerant: true,
        createCanvas: factory.createCanvas,
      });
      expect(tolerant.map((p) => p.pageNumber)).toEqual([2]);
      expect(factory.calls).toEqual([[120, 80]]);
    });
    expect(mock.calls.destroyed).toBe(3);
  });

  it('supports convertToBlob and toBlob default encoders plus a custom encodePng', async () => {
    const mock = createMockPdfjs({ pageCount: 1, pageSizes: [[10, 20]] });
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      let convertArgs: unknown;
      const convertCanvas = (w: number, h: number): PdfRenderCanvas => {
        const bytes = renderPng(w, h);
        return {
          width: 0,
          height: 0,
          getContext: () => ({}),
          convertToBlob: async (opts: { type: string }) => {
            convertArgs = opts;
            return { arrayBuffer: async () => bytes.buffer };
          },
        } as never;
      };
      const viaConvert = await renderPdfPages(PDF_BYTES, {
        createCanvas: convertCanvas,
      });
      expect(convertArgs).toEqual({ type: 'image/png' });
      expect(viaConvert[0]?.bytes).toBeInstanceOf(Uint8Array);

      let toBlobArgs: unknown[] = [];
      const toBlobCanvas = (w: number, h: number): PdfRenderCanvas => {
        const bytes = renderPng(w, h);
        return {
          width: 0,
          height: 0,
          getContext: () => ({}),
          toBlob: (cb: (blob: unknown) => void, type?: string, quality?: number) => {
            toBlobArgs = [type, quality];
            cb({ arrayBuffer: async () => bytes.buffer });
          },
        } as never;
      };
      const viaToBlob = await renderPdfPages(PDF_BYTES, {
        createCanvas: toBlobCanvas,
      });
      expect(toBlobArgs).toEqual(['image/png', undefined]);
      expect(viaToBlob[0]?.bytes).toBeInstanceOf(Uint8Array);

      const encoderInfos: Array<{ pageNumber: number; width: number; height: number }> = [];
      let seenCanvas: unknown;
      const viaCustom = await renderPdfPages(PDF_BYTES, {
        createCanvas: () => {
          const canvas: Record<string, unknown> = {
            width: 0,
            height: 0,
            getContext: () => ({}),
          };
          return canvas as unknown as PdfRenderCanvas;
        },
        encodePng: async (canvas, info) => {
          seenCanvas = canvas;
          encoderInfos.push(info);
          return renderPng(info.width, info.height);
        },
      });
      expect(seenCanvas).toBeDefined();
      expect(encoderInfos).toEqual([{ pageNumber: 1, width: 10, height: 20 }]);
      expect(viaCustom).toHaveLength(1);
    });
  });

  it('rejects canvases without a serializer and invalid/foreign encoder output', async () => {
    const mock = createMockPdfjs({ pageCount: 1, pageSizes: [[10, 20]] });
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      const bareCanvas = (): PdfRenderCanvas => ({
        width: 0,
        height: 0,
        getContext: () => ({}),
      });

      await expect(renderPdfPages(PDF_BYTES, { createCanvas: bareCanvas })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });

      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: bareCanvas,
          encodePng: async () => 'not-bytes' as never,
        }),
      ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: bareCanvas,
          encodePng: async () => renderPng(99, 99),
        }),
      ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: bareCanvas,
          encodePng: async () => Uint8Array.of(1, 2, 3),
        }),
      ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

      const notPng = renderPng(10, 20);
      notPng[0] = 0;
      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: bareCanvas,
          encodePng: async () => notPng,
        }),
      ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

      const noIhdr = renderPng(10, 20);
      noIhdr.set([0x74, 0x45, 0x58, 0x74], 12);
      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: bareCanvas,
          encodePng: async () => noIhdr,
        }),
      ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: bareCanvas,
          encodePng: async () => {
            throw new Error('encoder exploded');
          },
        }),
      ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

      const { ToolkitError } = await import('@leviro/toolkit-core');
      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: bareCanvas,
          encodePng: async () => {
            throw new ToolkitError('ENCRYPTED_INPUT', 'custom');
          },
        }),
      ).rejects.toMatchObject({ code: 'ENCRYPTED_INPUT', message: 'custom' });
    });
  });

  it('enforces per-page and cumulative output byte caps', async () => {
    const mock = createMockPdfjs({
      pageCount: 2,
      pageSizes: [
        [10, 20],
        [10, 20],
      ],
    });
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      const factory = fakeCanvasFactory(() => renderPng(10, 20, 64));
      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: factory.createCanvas,
          limits: { maxOutputBytes: 40 },
        }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
      expect(factory.calls).toHaveLength(1);
      expect(mock.calls.cleanups).toEqual([1]);

      factory.calls.length = 0;
      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: factory.createCanvas,
          limits: { maxOutputBytes: 100, maxTotalOutputBytes: 100 },
        }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
      expect(factory.calls).toHaveLength(2);

      // Exact fit at each bound succeeds.
      const exact = await renderPdfPages(PDF_BYTES, {
        createCanvas: factory.createCanvas,
        limits: { maxOutputBytes: 64, maxTotalOutputBytes: 128 },
      });
      expect(exact).toHaveLength(2);
    });
  });
});

describe('renderPdfPages — canvas, geometry, and error mapping', () => {
  it('rejects a page whose rendered pixel count exceeds maxPixels BEFORE createCanvas', async () => {
    const mock = createMockPdfjs({ pageCount: 1, pageSizes: [[100, 100]] });
    const factory = fakeCanvasFactory();
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: factory.createCanvas,
          scale: 10,
          limits: { maxPixels: 10_000 },
        }),
      ).rejects.toMatchObject({ code: 'PIXEL_LIMIT_EXCEEDED' });
    });
    expect(factory.calls).toHaveLength(0);
    expect(mock.calls.cleanups).toEqual([1]);
    expect(mock.calls.destroyed).toBe(1);
  });

  it('rejects invalid page geometry, bad canvas factories, and read-only canvases', async () => {
    const badViewport = createMockPdfjs({
      pageCount: 1,
      hooks: { getViewport: () => ({ width: 0, height: 10 }) },
    });
    expect(
      await codeOf(() =>
        withMockedPdfjs(badViewport.module, ({ renderPdfPages }) =>
          renderPdfPages(PDF_BYTES, { createCanvas: fakeCanvasFactory().createCanvas }),
        ),
      ),
    ).toBe('MALFORMED_INPUT');

    const mock = createMockPdfjs({ pageCount: 1, pageSizes: [[10, 20]] });
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: () => null as never,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: () => ({ width: 0, height: 0 }),
        } as never),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: () => {
            throw new Error('canvas alloc failed');
          },
        }),
      ).rejects.toMatchObject({ code: 'PROCESSING_FAILED' });

      const readOnly = {
        width: 0,
        height: 0,
        getContext: () => ({}),
        toBuffer: () => renderPng(10, 20),
      };
      Object.defineProperty(readOnly, 'width', {
        get: () => 10,
        set: () => {
          throw new TypeError('read only');
        },
      });
      await expect(
        renderPdfPages(PDF_BYTES, { createCanvas: () => readOnly as never }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

      const clamped = {
        width: 0,
        height: 0,
        getContext: () => ({}),
        toBuffer: () => renderPng(10, 20),
      };
      let realWidth = 0;
      Object.defineProperty(clamped, 'width', {
        get: () => realWidth,
        set: () => {
          realWidth = 5;
        },
      });
      await expect(
        renderPdfPages(PDF_BYTES, { createCanvas: () => clamped as never }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    });
  });

  it('maps loading-task rejections to stable error codes', async () => {
    const cases: Array<[unknown, string]> = [
      [{ name: 'PasswordException', message: 'needs password' }, 'ENCRYPTED_INPUT'],
      [{ name: 'InvalidPDFException', message: 'bad' }, 'MALFORMED_INPUT'],
      [{ name: 'FormatError', message: 'bad' }, 'MALFORMED_INPUT'],
      [{ name: 'MissingPDFException', message: 'gone' }, 'MALFORMED_INPUT'],
      [{ name: 'UnexpectedResponseException', message: 'http' }, 'MALFORMED_INPUT'],
      [{ name: 'ResponseException', message: 'http' }, 'MALFORMED_INPUT'],
      [{ name: 'AbortException', message: 'aborted' }, 'ABORTED'],
      [new Error('Setting up fake worker failed: workerSrc missing'), 'INVALID_INPUT'],
      [new Error('engine exploded'), 'PROCESSING_FAILED'],
    ];
    for (const [rejection, expected] of cases) {
      const mock = createMockPdfjs({ loadingReject: rejection });
      expect(
        await codeOf(() =>
          withMockedPdfjs(mock.module, ({ renderPdfPages }) =>
            renderPdfPages(PDF_BYTES, { createCanvas: fakeCanvasFactory().createCanvas }),
          ),
        ),
        String(rejection),
      ).toBe(expected);
    }

    // getDocument throwing synchronously is mapped the same way.
    const sync = createMockPdfjs({
      getDocumentReject: { name: 'PasswordException', message: 'sync password' },
    });
    expect(
      await codeOf(() =>
        withMockedPdfjs(sync.module, ({ renderPdfPages }) =>
          renderPdfPages(PDF_BYTES, { createCanvas: fakeCanvasFactory().createCanvas }),
        ),
      ),
    ).toBe('ENCRYPTED_INPUT');
  });

  it('maps render failures, always cleans up the page, and destroys the task', async () => {
    for (const [rejection, expected] of [
      [{ name: 'RenderingCancelledException', message: 'cancel' }, 'ABORTED'],
      [{ name: 'InvalidPDFException', message: 'broken content' }, 'MALFORMED_INPUT'],
      [new Error('boom'), 'PROCESSING_FAILED'],
    ] as const) {
      const mock = createMockPdfjs({
        pageCount: 2,
        hooks: {
          render: () => ({ promise: Promise.reject(rejection) }),
        },
      });
      expect(
        await codeOf(() =>
          withMockedPdfjs(mock.module, ({ renderPdfPages }) =>
            renderPdfPages(PDF_BYTES, { createCanvas: fakeCanvasFactory().createCanvas }),
          ),
        ),
      ).toBe(expected);
      expect(mock.calls.cleanups).toEqual([1]);
      expect(mock.calls.destroyed).toBe(1);
    }
  });
});

describe('renderPdfPages — cancellation and timeouts', () => {
  it('aborts between pages without allocating the next canvas', async () => {
    const mock = createMockPdfjs({
      pageCount: 3,
      pageSizes: [
        [10, 20],
        [10, 20],
        [10, 20],
      ],
    });
    const factory = fakeCanvasFactory();
    const ac = new AbortController();
    let first = true;
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: factory.createCanvas,
          signal: ac.signal,
          onProgress: (event) => {
            if (event.phase === 'process' && event.completed === 1 && first) {
              first = false;
              ac.abort();
            }
          },
        }),
      ).rejects.toMatchObject({ code: 'ABORTED' });
    });
    expect(factory.calls).toHaveLength(1);
    expect(mock.calls.cleanups).toEqual([1]);
    expect(mock.calls.destroyed).toBe(1);
  });

  it('calls renderTask.cancel() on abort and surfaces ABORTED', async () => {
    const ac = new AbortController();
    let cancelCalls = 0;
    const mock = createMockPdfjs({
      pageCount: 1,
      pageSizes: [[10, 20]],
      hooks: {
        render: () => {
          let rejectRender!: (reason: unknown) => void;
          let timer: ReturnType<typeof setTimeout> | undefined;
          const promise = new Promise<void>((resolve, reject) => {
            rejectRender = reject;
            timer = setTimeout(resolve, 500);
          });
          return {
            promise,
            cancel() {
              cancelCalls++;
              if (timer !== undefined) clearTimeout(timer);
              rejectRender(
                Object.assign(new Error('render cancelled'), {
                  name: 'RenderingCancelledException',
                }),
              );
            },
          };
        },
      },
    });
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      const pending = renderPdfPages(PDF_BYTES, {
        createCanvas: fakeCanvasFactory().createCanvas,
        signal: ac.signal,
      });
      setTimeout(() => ac.abort(), 5);
      await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    });
    expect(cancelCalls).toBe(1);
    expect(mock.calls.cleanups).toEqual([1]);
    expect(mock.calls.destroyed).toBe(1);
  });

  it('maps a timeout during page loading to TIMEOUT', async () => {
    let rejectGetPage!: (reason: unknown) => void;
    const mock = createMockPdfjs({ pageCount: 1, pageSizes: [[10, 20]] });
    // Make getPage block longer than the timeout.
    (mock.doc as { getPage: (n: number) => Promise<unknown> }).getPage = () =>
      new Promise((_, reject) => {
        rejectGetPage = reject;
        setTimeout(
          () => rejectGetPage(Object.assign(new Error('aborted'), { name: 'AbortException' })),
          200,
        );
      });
    expect(
      await codeOf(() =>
        withMockedPdfjs(mock.module, ({ renderPdfPages }) =>
          renderPdfPages(PDF_BYTES, {
            createCanvas: fakeCanvasFactory().createCanvas,
            timeoutMs: 5,
          }),
        ),
      ),
    ).toBe('TIMEOUT');
    expect(mock.calls.destroyed).toBe(1);
  });
});

describe('renderPdfPages — real pdfjs-dist + canvas engine', () => {
  let napiCanvas: {
    createCanvas: (
      width: number,
      height: number,
    ) => PdfRenderCanvas & {
      toBuffer?: (mime: string) => Uint8Array;
    };
  } | null = null;
  try {
    const requireFromPdfjs = createRequire(import.meta.resolve('pdfjs-dist/package.json'));
    napiCanvas = requireFromPdfjs('@napi-rs/canvas') as typeof napiCanvas;
  } catch {
    napiCanvas = null;
  }

  it('renders native.pdf to a verified PNG', async () => {
    const { renderPdfPages } = await import('../src/browser-render.js');
    const results = await renderPdfPages(fixture('native.pdf'), {
      scale: 0.5,
      createCanvas: (width, height) => napiCanvas!.createCanvas(width, height),
    });
    expect(results).toHaveLength(1);
    const page = results[0]!;
    expect(page.pageNumber).toBe(1);
    expect(page.width).toBeGreaterThan(50);
    expect(page.height).toBeGreaterThan(50);
    expect(page.bytes.byteLength).toBeGreaterThan(500);
    expect([...page.bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const dv = new DataView(page.bytes.buffer, page.bytes.byteOffset, page.bytes.byteLength);
    expect(dv.getUint32(16, false)).toBe(page.width);
    expect(dv.getUint32(20, false)).toBe(page.height);
  }, 30_000);

  it('renders requested page order and supports a custom PNG encoder', async () => {
    const { renderPdfPages } = await import('../src/browser-render.js');
    const results = await renderPdfPages(fixture('ordered-pages.pdf'), {
      ranges: '3,1',
      scale: 0.25,
      createCanvas: (width, height) => napiCanvas!.createCanvas(width, height),
      encodePng: async (canvas, info) => {
        expect(info.width).toBeGreaterThan(0);
        const withBuffer = canvas as PdfRenderCanvas & { toBuffer?: (mime: string) => Uint8Array };
        return new Uint8Array(withBuffer.toBuffer!('image/png'));
      },
    });
    expect(results.map((p) => p.pageNumber)).toEqual([3, 1]);
    for (const page of results) {
      expect(page.width).toBeGreaterThan(20);
      expect(page.height).toBeGreaterThan(20);
      const dv = new DataView(page.bytes.buffer, page.bytes.byteOffset, page.bytes.byteLength);
      expect(dv.getUint32(16, false)).toBe(page.width);
      expect(dv.getUint32(20, false)).toBe(page.height);
    }
  }, 30_000);
});

describe('renderPdfPages — resource, cancellation, and isolation regressions', () => {
  it('enforces maxPages even when tolerant range truncation exceeds maxIndices', async () => {
    const mock = createMockPdfjs({ pageCount: 3 });
    const factory = fakeCanvasFactory();
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      await expect(
        renderPdfPages(PDF_BYTES, {
          createCanvas: factory.createCanvas,
          ranges: '1-3,1',
          tolerant: true,
          limits: { maxPages: 3 },
        }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
      expect(mock.calls.getPage).toHaveLength(0);
      expect(factory.calls).toHaveLength(0);
    });
  });

  it('maps abort/timeout during createCanvas and encodePng to ABORTED/TIMEOUT instead of PROCESSING_FAILED', async () => {
    const mock = createMockPdfjs({ pageCount: 1, pageSizes: [[10, 20]] });
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      const ac = new AbortController();
      await expect(
        renderPdfPages(PDF_BYTES, {
          signal: ac.signal,
          createCanvas: async () => {
            ac.abort();
            throw new Error('aborted during canvas alloc');
          },
        }),
      ).rejects.toMatchObject({ code: 'ABORTED' });

      await expect(
        renderPdfPages(PDF_BYTES, {
          timeoutMs: 5,
          createCanvas: fakeCanvasFactory().createCanvas,
          encodePng: () =>
            new Promise((_, reject) => {
              setTimeout(() => reject(new Error('late encode failure')), 30);
            }),
        }),
      ).rejects.toMatchObject({ code: 'TIMEOUT' });

      // Abort while async createCanvas / encodePng resolves invalid values must still surface ABORTED.
      const acCanvas = new AbortController();
      await expect(
        renderPdfPages(PDF_BYTES, {
          signal: acCanvas.signal,
          createCanvas: async () => {
            acCanvas.abort();
            return null as never;
          },
        }),
      ).rejects.toMatchObject({ code: 'ABORTED' });

      const acEncode = new AbortController();
      await expect(
        renderPdfPages(PDF_BYTES, {
          signal: acEncode.signal,
          createCanvas: fakeCanvasFactory().createCanvas,
          encodePng: async () => {
            acEncode.abort();
            return null as never;
          },
        }),
      ).rejects.toMatchObject({ code: 'ABORTED' });
    });
  });

  it('does not leak unhandled rejection when aborted while loadingTask.promise rejects', async () => {
    const ac = new AbortController();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const mock = createMockPdfjs({ pageCount: 1 });
      mock.module.getDocument = () => {
        ac.abort();
        return {
          promise: Promise.reject(new Error('late load failure')),
          async destroy() {},
        };
      };
      await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
        await expect(
          renderPdfPages(PDF_BYTES, {
            createCanvas: fakeCanvasFactory().createCanvas,
            signal: ac.signal,
          }),
        ).rejects.toMatchObject({ code: 'ABORTED' });
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('keeps caller buffers intact when pdfjs detaches params.data.buffer', async () => {
    const mock = createMockPdfjs({ pageCount: 1, pageSizes: [[10, 20]] });
    const origGetDocument = mock.module.getDocument;
    mock.module.getDocument = (params: Record<string, unknown>) => {
      const data = params.data as Uint8Array;
      structuredClone(data, { transfer: [data.buffer] });
      return origGetDocument(params);
    };
    await withMockedPdfjs(mock.module, async ({ renderPdfPages }) => {
      const input = new Uint8Array(PDF_BYTES);
      const rendered = await renderPdfPages(input, {
        createCanvas: fakeCanvasFactory().createCanvas,
      });
      expect(rendered).toHaveLength(1);
      expect(input.byteLength).toBe(PDF_BYTES.byteLength);
      expect(input).toEqual(PDF_BYTES);
    });
  });
});
