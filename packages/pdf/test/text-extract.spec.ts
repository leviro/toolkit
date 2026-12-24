import { afterEach, describe, expect, it, vi } from 'vitest';
import { fixture } from './helpers.js';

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

const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n% mock document\n');

interface MockTextHooks {
  getTextContent?: (pageNumber: number) => Promise<unknown>;
  getPage?: (pageNumber: number) => Promise<unknown>;
  destroy?: () => Promise<void>;
}

function createMockTextPdfjs(
  options: {
    pageCount?: number;
    itemsByPage?: Record<number, unknown[]>;
    hooks?: MockTextHooks;
    loadingReject?: unknown;
    getDocumentReject?: unknown;
  } = {},
) {
  const pageCount = options.pageCount ?? 2;
  const calls = {
    getDocument: 0,
    getPage: [] as number[],
    destroyed: 0,
    cleanups: [] as number[],
    params: null as Record<string, unknown> | null,
  };
  const pages = new Map<number, Record<string, unknown>>();
  const doc = {
    numPages: pageCount,
    async getPage(pageNumber: number) {
      calls.getPage.push(pageNumber);
      if (options.hooks?.getPage) return options.hooks.getPage(pageNumber);
      if (pageNumber < 1 || pageNumber > pageCount) {
        throw Object.assign(new Error('page out of range'), { name: 'InvalidPDFException' });
      }
      let page = pages.get(pageNumber);
      if (!page) {
        page = {
          async getTextContent() {
            if (options.hooks?.getTextContent) return options.hooks.getTextContent(pageNumber);
            return { items: options.itemsByPage?.[pageNumber] ?? [] };
          },
          cleanup() {
            calls.cleanups.push(pageNumber);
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
      if (options.hooks?.destroy) await options.hooks.destroy();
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
  run: (mod: typeof import('../src/text-extract.js')) => Promise<T>,
): Promise<T> {
  vi.resetModules();
  if (typeof mock === 'function') {
    vi.doMock(PDFJS_ENTRY, mock as never);
  } else {
    vi.doMock(PDFJS_ENTRY, () => ({ default: mock }));
  }
  try {
    const mod = await import('../src/text-extract.js');
    return await run(mod);
  } finally {
    vi.doUnmock(PDFJS_ENTRY);
    vi.resetModules();
  }
}

describe('extractPdfText — option and input validation', () => {
  it('rejects junk options and limits before loading the engine', async () => {
    const missing = () => {
      throw new Error('Cannot find module pdfjs-dist (should not be loaded)');
    };
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ranges: 5 }, 'INVALID_INPUT'],
      [{ workerSrc: '' }, 'INVALID_INPUT'],
      [{ workerSrc: '   ' }, 'INVALID_INPUT'],
      [{ workerSrc: 7 }, 'INVALID_INPUT'],
      [{ timeoutMs: 0 }, 'INVALID_INPUT'],
      [{ timeoutMs: -5 }, 'INVALID_INPUT'],
      [{ timeoutMs: NaN }, 'INVALID_INPUT'],
      [{ limits: { maxTextChars: 0 } }, 'INVALID_INPUT'],
      [{ limits: { maxPages: 1.5 } }, 'INVALID_INPUT'],
    ];
    for (const [options, expected] of cases) {
      expect(
        await codeOf(() =>
          withMockedPdfjs(missing, ({ extractPdfText }) =>
            extractPdfText(PDF_BYTES, options as never),
          ),
        ),
        JSON.stringify(options),
      ).toBe(expected);
    }
  });

  it('rejects non-PDF bytes and pre-aborted signals BEFORE loading pdfjs-dist', async () => {
    const missing = () => {
      throw new Error('Cannot find module pdfjs-dist (should not be loaded)');
    };
    expect(
      await codeOf(() =>
        withMockedPdfjs(missing, ({ extractPdfText }) =>
          extractPdfText(new TextEncoder().encode('not a pdf')),
        ),
      ),
    ).toBe('MALFORMED_INPUT');
    expect(
      await codeOf(() =>
        withMockedPdfjs(missing, ({ extractPdfText }) => {
          const ac = new AbortController();
          ac.abort();
          return extractPdfText(PDF_BYTES, { signal: ac.signal });
        }),
      ),
    ).toBe('ABORTED');
    expect(
      await codeOf(() =>
        withMockedPdfjs(missing, ({ extractPdfText }) =>
          extractPdfText(PDF_BYTES, { limits: { maxFileBytes: 4 } }),
        ),
      ),
    ).toBe('LIMIT_EXCEEDED');
  });

  it('maps an absent or wrong-shape pdfjs-dist to ENGINE_MISSING', async () => {
    let message = '';
    try {
      await withMockedPdfjs(
        () => {
          throw new Error('Cannot find module pdfjs-dist');
        },
        ({ extractPdfText }) => extractPdfText(PDF_BYTES),
      );
    } catch (err) {
      expect((err as { code?: string }).code).toBe('ENGINE_MISSING');
      message = (err as Error).message;
    }
    expect(message).toContain('pdfjs-dist');
    expect(
      await codeOf(() =>
        withMockedPdfjs({ shape: 'wrong' }, ({ extractPdfText }) => extractPdfText(PDF_BYTES)),
      ),
    ).toBe('ENGINE_MISSING');
  });

  it('passes copied bytes and options to pdfjs.getDocument and configures workerSrc in browsers without clobbering Node', async () => {
    const mock = createMockTextPdfjs({
      pageCount: 1,
      itemsByPage: { 1: [{ str: 'hello' }] },
    });
    await withMockedPdfjs(mock.module, async ({ extractPdfText }) => {
      const input = new Uint8Array(PDF_BYTES);
      const result = await extractPdfText(input, {
        workerSrc: 'https://cdn.example/pdf.worker.mjs',
      });
      expect(result.text).toBe('hello');
      expect(mock.calls.getDocument).toBe(1);
      // On Node, GlobalWorkerOptions.workerSrc is preserved so browser URLs do not
      // break PDF.js's fake-worker ESM loader.
      expect(mock.module.GlobalWorkerOptions.workerSrc).toBe('');
      const params = mock.calls.params as {
        data: Uint8Array;
        verbosity: number;
        useSystemFonts: boolean;
        disableFontFace: boolean;
      };
      expect(params.data).toBeInstanceOf(Uint8Array);
      expect(params.data).not.toBe(input);
      expect(params.data).toEqual(input);
      expect(params.verbosity).toBe(0);
      expect(params.useSystemFonts).toBe(true);
      expect(params.disableFontFace).toBe(true);
      expect(input.byteLength).toBe(PDF_BYTES.byteLength);

      // In browser runtimes (e.g. NW.js/browser host where isNodeRuntime() is false),
      // workerSrc is applied to GlobalWorkerOptions.
      vi.stubGlobal('process', {
        ...process,
        versions: { ...process.versions, nw: '1' },
        toString: () => '[object process]',
      });
      try {
        await extractPdfText(input, {
          workerSrc: 'https://cdn.example/pdf.worker.mjs',
        });
        expect(mock.module.GlobalWorkerOptions.workerSrc).toBe(
          'https://cdn.example/pdf.worker.mjs',
        );
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });
});

describe('extractPdfText — extraction semantics', () => {
  it('builds per-page text, appends newlines for hasEOL, skips non-string items, and joins pages', async () => {
    const mock = createMockTextPdfjs({
      pageCount: 2,
      itemsByPage: {
        1: [
          { str: 'Hello' },
          { str: '' },
          { type: 'beginMarkedContent' },
          { str: ' world' },
          { str: '!', hasEOL: true },
          { str: 'Second line' },
        ],
        2: [{ str: 'Page two' }],
      },
    });
    const result = await withMockedPdfjs(mock.module, ({ extractPdfText }) =>
      extractPdfText(PDF_BYTES),
    );
    expect(result.pageCount).toBe(2);
    expect(result.extractedPageCount).toBe(2);
    expect(result.pages).toEqual([
      { pageNumber: 1, text: 'Hello world!\nSecond line', itemCount: 5 },
      { pageNumber: 2, text: 'Page two', itemCount: 1 },
    ]);
    expect(result.text).toBe('Hello world!\nSecond line\n\nPage two');
    expect(mock.calls.cleanups).toEqual([1, 2]);
    expect(mock.calls.destroyed).toBe(1);
  });

  it('extracts requested page ranges in order, with duplicates, and tolerant skipping', async () => {
    const mock = createMockTextPdfjs({
      pageCount: 3,
      itemsByPage: {
        1: [{ str: 'one' }],
        2: [{ str: 'two' }],
        3: [{ str: 'three' }],
      },
    });
    await withMockedPdfjs(mock.module, async ({ extractPdfText }) => {
      const ordered = await extractPdfText(PDF_BYTES, { ranges: '3,1,1' });
      expect(ordered.pageCount).toBe(3);
      expect(ordered.extractedPageCount).toBe(3);
      expect(ordered.pages.map((p) => p.pageNumber)).toEqual([3, 1, 1]);
      expect(ordered.pages.map((p) => p.text)).toEqual(['three', 'one', 'one']);
      expect(ordered.text).toBe('three\n\none\n\none');

      await expect(extractPdfText(PDF_BYTES, { ranges: '4' })).rejects.toMatchObject({
        code: 'MALFORMED_INPUT',
      });
      const tolerant = await extractPdfText(PDF_BYTES, { ranges: '4,2', tolerant: true });
      expect(tolerant.pages.map((p) => p.pageNumber)).toEqual([2]);
      expect(tolerant.text).toBe('two');
    });
  });

  it('returns an empty result for a zero-page document and tolerant all-invalid ranges', async () => {
    const zero = createMockTextPdfjs({ pageCount: 0 });
    await withMockedPdfjs(zero.module, async ({ extractPdfText }) => {
      expect(await extractPdfText(PDF_BYTES)).toEqual({
        text: '',
        pages: [],
        pageCount: 0,
        extractedPageCount: 0,
      });
    });
    const mock = createMockTextPdfjs({ pageCount: 1, itemsByPage: { 1: [{ str: 'x' }] } });
    await withMockedPdfjs(mock.module, async ({ extractPdfText }) => {
      const result = await extractPdfText(PDF_BYTES, { ranges: 'nope', tolerant: true });
      expect(result.pages).toEqual([]);
      expect(result.text).toBe('');
    });
  });

  it('reports progress after each page and completes', async () => {
    const mock = createMockTextPdfjs({
      pageCount: 2,
      itemsByPage: { 1: [{ str: 'a' }], 2: [{ str: 'b' }] },
    });
    const events: Array<{ phase: string; completed?: number; total?: number; ratio?: number }> = [];
    await withMockedPdfjs(mock.module, ({ extractPdfText }) =>
      extractPdfText(PDF_BYTES, { onProgress: (event) => events.push(event as never) }),
    );
    expect(events.map((e) => e.phase)).toEqual(['validate', 'process', 'process', 'complete']);
    expect(events.filter((e) => e.phase === 'process')).toEqual([
      { phase: 'process', completed: 1, total: 2, ratio: 0.5 },
      { phase: 'process', completed: 2, total: 2, ratio: 1 },
    ]);
  });

  it('ignores a rejecting destroy() during cleanup without masking the result', async () => {
    const mock = createMockTextPdfjs({
      pageCount: 1,
      itemsByPage: { 1: [{ str: 'ok' }] },
      hooks: {
        destroy: async () => {
          throw new Error('destroy failed');
        },
      },
    });
    const result = await withMockedPdfjs(mock.module, ({ extractPdfText }) =>
      extractPdfText(PDF_BYTES),
    );
    expect(result.text).toBe('ok');
    expect(mock.calls.destroyed).toBe(1);
  });
});

describe('extractPdfText — limits', () => {
  it('enforces maxPages before reading pages', async () => {
    const mock = createMockTextPdfjs({ pageCount: 3, itemsByPage: { 1: [{ str: 'x' }] } });
    expect(
      await codeOf(() =>
        withMockedPdfjs(mock.module, ({ extractPdfText }) =>
          extractPdfText(PDF_BYTES, { limits: { maxPages: 2 } }),
        ),
      ),
    ).toBe('LIMIT_EXCEEDED');
    expect(mock.calls.getPage).toHaveLength(0);
    expect(mock.calls.destroyed).toBe(1);
  });

  it('enforces maxTextChars while accumulating across items and pages', async () => {
    const mock = createMockTextPdfjs({
      pageCount: 2,
      itemsByPage: {
        1: [{ str: '12345' }],
        2: [{ str: '6789' }, { str: 'abc' }],
      },
    });
    await withMockedPdfjs(mock.module, async ({ extractPdfText }) => {
      // Page 1 (5) + "\n\n" (2) + Page 2 item 1 (4) + Page 2 item 2 (3) = 14 chars.
      let details: Record<string, unknown> | undefined;
      try {
        await extractPdfText(PDF_BYTES, { limits: { maxTextChars: 11 } });
      } catch (err) {
        expect((err as { code?: string }).code).toBe('LIMIT_EXCEEDED');
        details = (err as { details?: Record<string, unknown> }).details;
      }
      expect(details).toMatchObject({
        chars: 14,
        maxTextChars: 11,
        pageNumber: 2,
      });

      const exact = await extractPdfText(PDF_BYTES, { limits: { maxTextChars: 14 } });
      expect(exact.text).toBe('12345\n\n6789abc');
      expect(exact.pages[1]?.text).toBe('6789abc');

      // Empty EOL item still counts its newline towards the cap.
      const eol = createMockTextPdfjs({
        pageCount: 1,
        itemsByPage: { 1: [{ str: 'ab', hasEOL: true }] },
      });
      expect(
        await codeOf(() =>
          withMockedPdfjs(eol.module, ({ extractPdfText }) =>
            extractPdfText(PDF_BYTES, { limits: { maxTextChars: 2 } }),
          ),
        ),
      ).toBe('LIMIT_EXCEEDED');
    });
  });

  it('enforces maxOutputBytes on the final UTF-8 text', async () => {
    const mock = createMockTextPdfjs({
      pageCount: 1,
      itemsByPage: { 1: [{ str: 'héllo' }] }, // 5 UTF-16 chars, 6 UTF-8 bytes
    });
    await withMockedPdfjs(mock.module, async ({ extractPdfText }) => {
      await expect(
        extractPdfText(PDF_BYTES, { limits: { maxOutputBytes: 5 } }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
      const fine = await extractPdfText(PDF_BYTES, { limits: { maxOutputBytes: 6 } });
      expect(fine.text).toBe('héllo');
    });
  });
});

describe('extractPdfText — failures, cancellation, and timeouts', () => {
  it('maps loading-task and page failures to stable error codes', async () => {
    const loadingCases: Array<[unknown, string]> = [
      [{ name: 'PasswordException', message: 'needs password' }, 'ENCRYPTED_INPUT'],
      [{ name: 'InvalidPDFException', message: 'bad' }, 'MALFORMED_INPUT'],
      [{ name: 'FormatError', message: 'bad' }, 'MALFORMED_INPUT'],
      [{ name: 'MissingPDFException', message: 'gone' }, 'MALFORMED_INPUT'],
      [{ name: 'AbortException', message: 'aborted' }, 'ABORTED'],
      [new Error('workerSrc is not configured'), 'INVALID_INPUT'],
      [new Error('unknown failure'), 'PROCESSING_FAILED'],
    ];
    for (const [rejection, expected] of loadingCases) {
      const mock = createMockTextPdfjs({ loadingReject: rejection });
      expect(
        await codeOf(() =>
          withMockedPdfjs(mock.module, ({ extractPdfText }) => extractPdfText(PDF_BYTES)),
        ),
        String(rejection),
      ).toBe(expected);
    }

    const sync = createMockTextPdfjs({
      getDocumentReject: { name: 'PasswordException', message: 'sync' },
    });
    expect(
      await codeOf(() =>
        withMockedPdfjs(sync.module, ({ extractPdfText }) => extractPdfText(PDF_BYTES)),
      ),
    ).toBe('ENCRYPTED_INPUT');

    const pageFail = createMockTextPdfjs({
      pageCount: 2,
      hooks: {
        getTextContent: async (pageNumber) => {
          if (pageNumber === 2) {
            throw Object.assign(new Error('broken'), { name: 'FormatError' });
          }
          return { items: [{ str: 'one' }] };
        },
      },
    });
    expect(
      await codeOf(() =>
        withMockedPdfjs(pageFail.module, ({ extractPdfText }) => extractPdfText(PDF_BYTES)),
      ),
    ).toBe('MALFORMED_INPUT');
    expect(pageFail.calls.cleanups).toEqual([1, 2]);
    expect(pageFail.calls.destroyed).toBe(1);

    const weirdContent = createMockTextPdfjs({
      pageCount: 1,
      hooks: { getTextContent: async () => ({}) },
    });
    expect(
      await codeOf(() =>
        withMockedPdfjs(weirdContent.module, ({ extractPdfText }) => extractPdfText(PDF_BYTES)),
      ),
    ).toBe('PROCESSING_FAILED');
  });

  it('stops between pages when aborted in progress and cleans up', async () => {
    const mock = createMockTextPdfjs({
      pageCount: 3,
      itemsByPage: { 1: [{ str: 'a' }], 2: [{ str: 'b' }], 3: [{ str: 'c' }] },
    });
    const ac = new AbortController();
    let abortedOnce = false;
    await withMockedPdfjs(mock.module, async ({ extractPdfText }) => {
      await expect(
        extractPdfText(PDF_BYTES, {
          signal: ac.signal,
          onProgress: (event) => {
            if (event.phase === 'process' && event.completed === 1 && !abortedOnce) {
              abortedOnce = true;
              ac.abort();
            }
          },
        }),
      ).rejects.toMatchObject({ code: 'ABORTED' });
    });
    expect(mock.calls.getPage).toEqual([1]);
    expect(mock.calls.cleanups).toEqual([1]);
    expect(mock.calls.destroyed).toBe(1);
  });

  it('maps a timeout while reading a page to TIMEOUT and still cleans up', async () => {
    let rejectContent!: (reason: unknown) => void;
    const mock = createMockTextPdfjs({
      pageCount: 1,
      hooks: {
        getTextContent: () =>
          new Promise((_, reject) => {
            rejectContent = reject;
            setTimeout(
              () => rejectContent(Object.assign(new Error('aborted'), { name: 'AbortException' })),
              200,
            );
          }),
      },
    });
    expect(
      await codeOf(() =>
        withMockedPdfjs(mock.module, ({ extractPdfText }) =>
          extractPdfText(PDF_BYTES, { timeoutMs: 5 }),
        ),
      ),
    ).toBe('TIMEOUT');
    expect(mock.calls.destroyed).toBe(1);
  });
});

describe('extractPdfText — real pdfjs-dist extraction on fixtures', () => {
  it('extracts the real text layer of native.pdf', async () => {
    const { extractPdfText } = await import('../src/text-extract.js');
    const result = await extractPdfText(fixture('native.pdf'));
    expect(result.pageCount).toBe(1);
    expect(result.extractedPageCount).toBe(1);
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]).toMatchObject({ pageNumber: 1 });
    expect(result.pages[0]!.itemCount).toBeGreaterThan(0);
    expect(result.text).toContain('NATIVE SEARCHABLE PDF FIXTURE');
    expect(result.text).toContain('LEVIRO-10001');
    expect(result.text).toContain('extracted without OCR');
  }, 30_000);

  it('extracts table.pdf and returns empty text (0 items) for the scanned page', async () => {
    const { extractPdfText } = await import('../src/text-extract.js');
    const table = await extractPdfText(fixture('table.pdf'));
    expect(table.text).toContain('ORDER LINES');
    expect(table.text).toContain('Widget');
    expect(table.text).toContain('Grand total 67.23');
    expect(table.pages[0]!.itemCount).toBeGreaterThan(5);

    const scanned = await extractPdfText(fixture('scanned-arabic.pdf'));
    expect(scanned.pageCount).toBe(1);
    expect(scanned.text).toBe('');
    expect(scanned.pages).toEqual([{ pageNumber: 1, text: '', itemCount: 0 }]);
  }, 30_000);

  it('honors ranges and order on ordered-pages.pdf', async () => {
    const { extractPdfText } = await import('../src/text-extract.js');
    const ordered = await extractPdfText(fixture('ordered-pages.pdf'), { ranges: '3,1' });
    expect(ordered.pageCount).toBe(3);
    expect(ordered.extractedPageCount).toBe(2);
    expect(ordered.pages.map((p) => p.pageNumber)).toEqual([3, 1]);
    expect(ordered.pages[0]!.text).toContain('THIRD PAGE MARKER');
    expect(ordered.pages[1]!.text).toContain('FIRST PAGE MARKER');
    expect(ordered.text.startsWith('THIRD PAGE MARKER')).toBe(true);
    expect(ordered.text).toContain('\n\nFIRST PAGE MARKER');
  }, 30_000);

  it('rejects encrypted.pdf with ENCRYPTED_INPUT and non-PDF with MALFORMED_INPUT', async () => {
    const { extractPdfText } = await import('../src/text-extract.js');
    await expect(extractPdfText(fixture('encrypted.pdf'))).rejects.toMatchObject({
      code: 'ENCRYPTED_INPUT',
    });
    await expect(
      extractPdfText(new TextEncoder().encode('%PDF-1.7\nnot really a document')),
    ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
    await expect(
      extractPdfText(new TextEncoder().encode('plain text, no header')),
    ).rejects.toMatchObject({ code: 'MALFORMED_INPUT' });
  }, 30_000);

  it('applies maxPages and maxTextChars against real documents', async () => {
    const { extractPdfText } = await import('../src/text-extract.js');
    await expect(
      extractPdfText(fixture('ordered-pages.pdf'), { limits: { maxPages: 2 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    await expect(
      extractPdfText(fixture('native.pdf'), { limits: { maxTextChars: 10 } }),
    ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
  }, 30_000);
});

describe('extractPdfText — regression and boundary checks', () => {
  it('counts inserted \\n\\n page separators toward maxTextChars (including empty pages and duplicates)', async () => {
    const twoPages = createMockTextPdfjs({
      pageCount: 2,
      itemsByPage: {
        1: [{ str: 'abc' }],
        2: [{ str: 'de' }],
      },
    });
    await withMockedPdfjs(twoPages.module, async ({ extractPdfText }) => {
      // "abc\n\nde" is 7 chars: 7 passes, 6 fails on page 2 with chars: 7.
      const exact = await extractPdfText(PDF_BYTES, { limits: { maxTextChars: 7 } });
      expect(exact.text).toBe('abc\n\nde');
      expect(exact.text.length).toBe(7);

      let details: Record<string, unknown> | undefined;
      try {
        await extractPdfText(PDF_BYTES, { limits: { maxTextChars: 6 } });
      } catch (err) {
        expect((err as { code?: string }).code).toBe('LIMIT_EXCEEDED');
        details = (err as { details?: Record<string, unknown> }).details;
      }
      expect(details).toMatchObject({ chars: 7, maxTextChars: 6, pageNumber: 2 });

      // Duplicate ranges: "abc\n\nabc" is 8 chars.
      const dupExact = await extractPdfText(PDF_BYTES, {
        ranges: '1,1',
        limits: { maxTextChars: 8 },
      });
      expect(dupExact.text).toBe('abc\n\nabc');
      await expect(
        extractPdfText(PDF_BYTES, { ranges: '1,1', limits: { maxTextChars: 7 } }),
      ).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
        details: { chars: 8, maxTextChars: 7, pageNumber: 1 },
      });
    });

    // Empty second page still inserts "\n\n" (2 chars): "abc\n\n" is 5 chars.
    const emptySecond = createMockTextPdfjs({
      pageCount: 2,
      itemsByPage: { 1: [{ str: 'abc' }], 2: [] },
    });
    await withMockedPdfjs(emptySecond.module, async ({ extractPdfText }) => {
      const exact = await extractPdfText(PDF_BYTES, { limits: { maxTextChars: 5 } });
      expect(exact.text).toBe('abc\n\n');
      await expect(
        extractPdfText(PDF_BYTES, { limits: { maxTextChars: 4 } }),
      ).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
        details: { chars: 5, maxTextChars: 4, pageNumber: 2 },
      });
    });
  });

  it('enforces maxOutputBytes incrementally on UTF-8 bytes before reading later pages', async () => {
    // Page 1: Arabic "مرحبا" = 5 UTF-16 chars, 10 UTF-8 bytes.
    // Page 2 should NEVER be read when Page 1 already exceeds maxOutputBytes.
    const arabicMock = createMockTextPdfjs({
      pageCount: 2,
      itemsByPage: {
        1: [{ str: 'مرحبا' }],
        2: [{ str: 'later' }],
      },
    });
    await withMockedPdfjs(arabicMock.module, async ({ extractPdfText }) => {
      await expect(
        extractPdfText(PDF_BYTES, { limits: { maxOutputBytes: 9 } }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
      expect(arabicMock.calls.getPage).toEqual([1]);

      const exact = await extractPdfText(PDF_BYTES, {
        ranges: '1',
        limits: { maxOutputBytes: 10 },
      });
      expect(exact.text).toBe('مرحبا');
    });

    // Multi-page multibyte boundary: emoji (4B) + "\n\n" (2B) + combining e\u0301 (3B) = 9B.
    const multiMock = createMockTextPdfjs({
      pageCount: 2,
      itemsByPage: {
        1: [{ str: '😀' }],
        2: [{ str: 'e\u0301' }],
      },
    });
    await withMockedPdfjs(multiMock.module, async ({ extractPdfText }) => {
      const exact = await extractPdfText(PDF_BYTES, { limits: { maxOutputBytes: 9 } });
      expect(new TextEncoder().encode(exact.text).byteLength).toBe(9);
      await expect(
        extractPdfText(PDF_BYTES, { limits: { maxOutputBytes: 8 } }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    });

    // Surrogate pair split across adjacent items still matches concatenated UTF-8 length (4B).
    const splitSurrogate = createMockTextPdfjs({
      pageCount: 1,
      itemsByPage: {
        1: [{ str: '\uD83D' }, { str: '\uDE00' }],
      },
    });
    await withMockedPdfjs(splitSurrogate.module, async ({ extractPdfText }) => {
      const exact = await extractPdfText(PDF_BYTES, { limits: { maxOutputBytes: 4 } });
      expect(exact.text).toBe('😀');
    });

    // Empty item between split surrogates must preserve pending high surrogate (4B, not 6B).
    const splitWithEmpty = createMockTextPdfjs({
      pageCount: 1,
      itemsByPage: {
        1: [{ str: '\uD83D' }, { str: '' }, { str: '\uDE00' }],
      },
    });
    await withMockedPdfjs(splitWithEmpty.module, async ({ extractPdfText }) => {
      const exact = await extractPdfText(PDF_BYTES, { limits: { maxOutputBytes: 4 } });
      expect(exact.text).toBe('😀');
      await expect(
        extractPdfText(PDF_BYTES, { limits: { maxOutputBytes: 3 } }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    });
  });

  it('enforces maxPages even when tolerant range truncation exceeds maxIndices', async () => {
    const mock = createMockTextPdfjs({
      pageCount: 3,
      itemsByPage: { 1: [{ str: 'a' }], 2: [{ str: 'b' }], 3: [{ str: 'c' }] },
    });
    await withMockedPdfjs(mock.module, async ({ extractPdfText }) => {
      await expect(
        extractPdfText(PDF_BYTES, {
          ranges: '1-3,1',
          tolerant: true,
          limits: { maxPages: 3 },
        }),
      ).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
      expect(mock.calls.getPage).toHaveLength(0);
    });
  });

  it('rejects null options with typed INVALID_INPUT instead of raw TypeError', async () => {
    const mock = createMockTextPdfjs({ pageCount: 1 });
    await withMockedPdfjs(mock.module, async ({ extractPdfText }) => {
      await expect(extractPdfText(PDF_BYTES, null as never)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    });
  });

  it('keeps caller Uint8Array, subarray view, and SharedArrayBuffer intact when pdfjs detaches data', async () => {
    const mock = createMockTextPdfjs({ pageCount: 1, itemsByPage: { 1: [{ str: 'ok' }] } });
    const origGetDocument = mock.module.getDocument;
    mock.module.getDocument = (params: Record<string, unknown>) => {
      const data = params.data as Uint8Array;
      structuredClone(data, { transfer: [data.buffer] });
      return origGetDocument(params);
    };
    await withMockedPdfjs(mock.module, async ({ extractPdfText }) => {
      const backing = new Uint8Array(PDF_BYTES.byteLength + 8);
      backing.set(PDF_BYTES, 4);
      const view = backing.subarray(4, 4 + PDF_BYTES.byteLength);
      const res = await extractPdfText(view);
      expect(res.text).toBe('ok');
      expect(view.byteLength).toBe(PDF_BYTES.byteLength);
      expect(view).toEqual(PDF_BYTES);

      const sab = new SharedArrayBuffer(PDF_BYTES.byteLength);
      const sabView = new Uint8Array(sab);
      sabView.set(PDF_BYTES);
      const sabRes = await extractPdfText(sabView);
      expect(sabRes.text).toBe('ok');
      expect(sabView).toEqual(PDF_BYTES);
    });
  });

  it('allows browser-style https workerSrc in a fresh Node process without breaking real pdfjs-dist', async () => {
    const { execFileSync } = await import('node:child_process');
    const { join } = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const textExtractUrl = pathToFileURL(
      join(import.meta.dirname, '..', 'dist', 'text-extract.mjs'),
    ).href;
    const fixturePath = join(import.meta.dirname, 'fixtures', 'native.pdf');
    const script = `
      import { readFileSync } from 'node:fs';
      const { extractPdfText } = await import(${JSON.stringify(textExtractUrl)});
      const res = await extractPdfText(new Uint8Array(readFileSync(${JSON.stringify(fixturePath)})), {
        workerSrc: 'https://cdn.example/pdf.worker.mjs',
      });
      if (!res.text.includes('NATIVE SEARCHABLE PDF FIXTURE')) {
        throw new Error('Unexpected text: ' + res.text);
      }
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { stdio: 'pipe' });
  }, 30_000);

  it('does not leak unhandled rejection when aborted while loadingTask.promise rejects', async () => {
    const ac = new AbortController();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const mock = createMockTextPdfjs({ pageCount: 1 });
      mock.module.getDocument = () => {
        ac.abort();
        return {
          promise: Promise.reject(new Error('late load failure')),
          async destroy() {},
        };
      };
      await withMockedPdfjs(mock.module, async ({ extractPdfText }) => {
        await expect(extractPdfText(PDF_BYTES, { signal: ac.signal })).rejects.toMatchObject({
          code: 'ABORTED',
        });
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
