import { ToolkitError, throwIfAbortedWithContext } from '@leviro/toolkit-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mapPdfjsError, type PdfjsModule } from '../src/pdfjs.js';

const PDFJS_ENTRY = 'pdfjs-dist/legacy/build/pdf.mjs';

afterEach(() => {
  vi.doUnmock(PDFJS_ENTRY);
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('loadPdfjs', () => {
  it('returns the module (default export or namespace) when getDocument exists', async () => {
    const getDocument = () => ({});
    vi.resetModules();
    vi.doMock(PDFJS_ENTRY, () => ({ default: { getDocument } }));
    const { loadPdfjs } = await import('../src/pdfjs.js');
    const loaded = await loadPdfjs('text-extract');
    expect(loaded.getDocument).toBe(getDocument);

    // (The real pdfjs-dist legacy build has no default export; the fixture tests
    // exercise that namespace-shaped path.)
    const getDocument2 = () => ({});
    vi.doUnmock(PDFJS_ENTRY);
    vi.resetModules();
    vi.doMock(PDFJS_ENTRY, () => ({ default: { getDocument: getDocument2 } }));
    const mod = await import('../src/pdfjs.js');
    expect((await mod.loadPdfjs('browser-render')).getDocument).toBe(getDocument2);
  });

  it('maps load failure and wrong shape to ENGINE_MISSING naming pdfjs-dist', async () => {
    vi.resetModules();
    vi.doMock(PDFJS_ENTRY, () => {
      throw new Error('Cannot find package pdfjs-dist');
    });
    const { loadPdfjs } = await import('../src/pdfjs.js');
    let error: unknown;
    try {
      await loadPdfjs('browser-render');
    } catch (err) {
      error = err;
    }
    expect(error).toMatchObject({ code: 'ENGINE_MISSING' });
    expect((error as Error).message).toContain('pdfjs-dist');
    expect((error as Error).message).toContain('@leviro/toolkit-pdf/browser-render');

    vi.doUnmock(PDFJS_ENTRY);
    vi.resetModules();
    vi.doMock(PDFJS_ENTRY, () => ({ default: { notGetDocument: true } }));
    const second = await import('../src/pdfjs.js');
    await expect(second.loadPdfjs('text-extract')).rejects.toMatchObject({
      code: 'ENGINE_MISSING',
    });
  });

  it('installs a non-enumerable Promise.withResolvers shim when the host lacks it', async () => {
    const original = Object.getOwnPropertyDescriptor(Promise, 'withResolvers');
    try {
      Object.defineProperty(Promise, 'withResolvers', {
        value: undefined,
        writable: true,
        configurable: true,
        enumerable: true,
      });
      vi.resetModules();
      vi.doMock(PDFJS_ENTRY, () => ({
        default: {
          getDocument: () => {
            const withResolvers = (
              Promise as unknown as {
                withResolvers: <T>() => {
                  promise: Promise<T>;
                  resolve: (value: T) => void;
                  reject: (reason?: unknown) => void;
                };
              }
            ).withResolvers;
            // pdfjs-dist v6 calls withResolvers at module evaluation in real life;
            // call it here to prove the shim is installed before the import resolves.
            const deferred = withResolvers<number>();
            deferred.resolve(42);
            return deferred.promise.then(() => ({}));
          },
        },
      }));
      const { loadPdfjs } = await import('../src/pdfjs.js');
      await loadPdfjs('text-extract');
      expect(typeof (Promise as unknown as { withResolvers?: unknown }).withResolvers).toBe(
        'function',
      );
      const descriptor = Object.getOwnPropertyDescriptor(Promise, 'withResolvers');
      expect(descriptor?.enumerable).toBe(false);
      expect(descriptor?.configurable).toBe(true);

      const shim = (
        Promise as unknown as {
          withResolvers: <T>() => {
            promise: Promise<T>;
            resolve: (value: T | PromiseLike<T>) => void;
            reject: (reason?: unknown) => void;
          };
        }
      ).withResolvers;
      const ok = shim<string>();
      ok.resolve('done');
      await expect(ok.promise).resolves.toBe('done');
      const bad = shim<string>();
      bad.reject(new Error('nope'));
      await expect(bad.promise).rejects.toThrow('nope');
    } finally {
      if (original) Object.defineProperty(Promise, 'withResolvers', original);
      else delete (Promise as unknown as { withResolvers?: unknown }).withResolvers;
    }
  });

  it('installs an ArrayBuffer.transferToFixedLength shim when the host lacks it', async () => {
    type TransferFn = (this: ArrayBuffer, newLength?: number) => ArrayBuffer;
    type ShimmedArrayBuffer = ArrayBuffer & { resizable?: boolean };
    const original = Object.getOwnPropertyDescriptor(
      ArrayBuffer.prototype,
      'transferToFixedLength',
    );
    try {
      Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', {
        value: undefined,
        writable: true,
        configurable: true,
        enumerable: true,
      });
      vi.resetModules();
      vi.doMock(PDFJS_ENTRY, () => ({ default: { getDocument: () => ({}) } }));
      const { loadPdfjs } = await import('../src/pdfjs.js');
      await loadPdfjs('browser-render');

      const descriptor = Object.getOwnPropertyDescriptor(
        ArrayBuffer.prototype,
        'transferToFixedLength',
      );
      expect(typeof descriptor?.value).toBe('function');
      expect(descriptor?.enumerable).toBe(false);
      expect(descriptor?.configurable).toBe(true);
      expect(descriptor?.writable).toBe(true);

      const transfer = descriptor?.value as TransferFn;
      const source = new ArrayBuffer(8);
      new Uint8Array(source).set([1, 2, 3, 4, 5, 6, 7, 8]);
      const shrunk = transfer.call(source, 4);
      expect([...new Uint8Array(shrunk)]).toEqual([1, 2, 3, 4]);
      expect(shrunk.byteLength).toBe(4);
      expect((shrunk as ShimmedArrayBuffer).resizable).toBe(false);
      expect(source.byteLength).toBe(0);

      const grown = transfer.call(new ArrayBuffer(2), 4);
      expect(grown.byteLength).toBe(4);
      expect([...new Uint8Array(grown)]).toEqual([0, 0, 0, 0]);

      const detached = new ArrayBuffer(4);
      structuredClone(detached, { transfer: [detached] });
      expect(() => transfer.call(detached, 2)).toThrow(TypeError);
      expect(() => transfer.call({} as ArrayBuffer, 2)).toThrow(TypeError);
      expect(() => transfer.call(new ArrayBuffer(4), -1)).toThrow(RangeError);
    } finally {
      if (original) {
        Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', original);
      } else {
        delete (ArrayBuffer.prototype as unknown as { transferToFixedLength?: unknown })
          .transferToFixedLength;
      }
    }
  });
});

type TestPdfjsModule = PdfjsModule & { GlobalWorkerOptions: { workerSrc?: string } };
const asPdfjs = (value: unknown): TestPdfjsModule => value as TestPdfjsModule;

describe('configurePdfjsWorker and runtime detection', () => {
  it('validates workerSrc on Node without mutating GlobalWorkerOptions and does not require it there', async () => {
    const { configurePdfjsWorker, isNodeRuntime } = await import('../src/pdfjs.js');
    expect(isNodeRuntime()).toBe(true);
    const module = asPdfjs({
      getDocument: () => ({}),
      GlobalWorkerOptions: { workerSrc: './pdf.worker.mjs' },
    });
    expect(() => configurePdfjsWorker(module, undefined, 'text-extract')).not.toThrow();
    expect(() =>
      configurePdfjsWorker(module, 'https://x/worker.mjs', 'text-extract'),
    ).not.toThrow();
    expect(module.GlobalWorkerOptions.workerSrc).toBe('./pdf.worker.mjs');
  });

  it('requires workerSrc in browsers unless GlobalWorkerOptions.workerSrc is configured', async () => {
    const { configurePdfjsWorker, isNodeRuntime } = await import('../src/pdfjs.js');
    vi.stubGlobal('process', undefined);
    expect(isNodeRuntime()).toBe(false);

    const unset = asPdfjs({ getDocument: () => ({}), GlobalWorkerOptions: { workerSrc: '' } });
    expect(() => configurePdfjsWorker(unset, undefined, 'browser-render')).toThrowError(
      /workerSrc/,
    );
    try {
      configurePdfjsWorker(unset, undefined, 'browser-render');
    } catch (err) {
      expect((err as { code?: string }).code).toBe('INVALID_INPUT');
    }
    const preset = asPdfjs({
      getDocument: () => ({}),
      GlobalWorkerOptions: { workerSrc: 'already-set' },
    });
    expect(() => configurePdfjsWorker(preset, undefined, 'browser-render')).not.toThrow();
    const withUrl = asPdfjs({
      getDocument: () => ({}),
      GlobalWorkerOptions: { workerSrc: 'already-set' },
    });
    expect(() => configurePdfjsWorker(withUrl, 'new-url', 'text-extract')).not.toThrow();
    expect(withUrl.GlobalWorkerOptions.workerSrc).toBe('new-url');
  });

  it('treats NW.js/Electron paths per PDF.js isNodeJS rules', async () => {
    const { isNodeRuntime } = await import('../src/pdfjs.js');
    const fakeProcess = (fields: Record<string, unknown>) => ({
      ...fields,
      toString: () => '[object process]',
    });
    vi.stubGlobal('process', fakeProcess({ versions: {} }));
    expect(isNodeRuntime()).toBe(true);
    vi.stubGlobal('process', fakeProcess({ versions: { nw: '1' } }));
    expect(isNodeRuntime()).toBe(false);
    vi.stubGlobal('process', fakeProcess({ versions: { electron: '1' }, type: 'browser' }));
    expect(isNodeRuntime()).toBe(true);
    vi.stubGlobal('process', fakeProcess({ versions: { electron: '1' }, type: 'renderer' }));
    expect(isNodeRuntime()).toBe(false);
    vi.stubGlobal('process', undefined);
    expect(isNodeRuntime()).toBe(false);
  });

  it('rejects junk workerSrc values and modules without GlobalWorkerOptions', async () => {
    const { configurePdfjsWorker } = await import('../src/pdfjs.js');
    const module = asPdfjs({ getDocument: () => ({}), GlobalWorkerOptions: { workerSrc: '' } });
    for (const workerSrc of ['', '   ', 42, null]) {
      expect(() => configurePdfjsWorker(module, workerSrc, 'text-extract')).toThrowError(
        /non-empty string/,
      );
    }
    expect(() =>
      configurePdfjsWorker(asPdfjs({ getDocument: () => ({}) }), 'https://x/w.js', 'text-extract'),
    ).toThrowError(/GlobalWorkerOptions/);
  });
});

describe('mapPdfjsError', () => {
  const mapError = (error: unknown, signal: AbortSignal) =>
    mapPdfjsError(error, signal, 'PDF', throwIfAbortedWithContext);

  it('checks cancellation first and maps timeout reasons to TIMEOUT', () => {
    const aborted = new AbortController();
    aborted.abort();
    expect(() => mapError({ name: 'PasswordException' }, aborted.signal)).toThrow();
    try {
      mapError({ name: 'PasswordException' }, aborted.signal);
    } catch (err) {
      expect((err as ToolkitError).code).toBe('ABORTED');
    }

    const timedOut = new AbortController();
    timedOut.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    try {
      mapError(new Error('anything'), timedOut.signal);
    } catch (err) {
      expect((err as ToolkitError).code).toBe('TIMEOUT');
    }
  });

  it('passes ToolkitError through untouched', () => {
    const original = new ToolkitError('INVALID_INPUT', 'keep me');
    expect(mapError(original, new AbortController().signal)).toBe(original);
  });

  it('maps password, parse, cancellation, worker, and unknown failures', () => {
    const cases: Array<[unknown, string]> = [
      [{ name: 'PasswordException', message: 'pw' }, 'ENCRYPTED_INPUT'],
      [{ name: 'InvalidPDFException', message: 'bad' }, 'MALFORMED_INPUT'],
      [{ name: 'FormatError', message: 'bad' }, 'MALFORMED_INPUT'],
      [{ name: 'MissingPDFException', message: 'bad' }, 'MALFORMED_INPUT'],
      [{ name: 'UnexpectedResponseException', message: 'bad' }, 'MALFORMED_INPUT'],
      [{ name: 'ResponseException', message: 'bad' }, 'MALFORMED_INPUT'],
      [{ name: 'AbortException', message: 'stopped' }, 'ABORTED'],
      [{ name: 'RenderingCancelledException', message: 'stopped' }, 'ABORTED'],
      [new Error('Setting up fake worker failed: workerSrc is missing'), 'INVALID_INPUT'],
      [new Error('plain boom'), 'PROCESSING_FAILED'],
      ['string failure', 'PROCESSING_FAILED'],
      [null, 'PROCESSING_FAILED'],
    ];
    for (const [input, expected] of cases) {
      const err = mapError(input, new AbortController().signal);
      expect(err.code, String(input)).toBe(expected);
      expect(err).toBeInstanceOf(ToolkitError);
      expect(err.message).toContain('PDF');
    }
    expect(mapError(new Error('plain boom'), new AbortController().signal).message).toContain(
      'plain boom',
    );
  });
});

type WithResolversFn = <T>() => {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};
type TransferFn = (this: ArrayBuffer, newLength?: number) => ArrayBuffer;

describe('runtime isolation, shim safety, and absent peer checks', () => {
  it('never overwrites existing native Promise.withResolvers or transferToFixedLength', async () => {
    const promiseCtor = Promise as unknown as { withResolvers?: WithResolversFn };
    const abProto = ArrayBuffer.prototype as unknown as { transferToFixedLength?: TransferFn };
    const nativeWithResolvers = promiseCtor.withResolvers;
    const nativeDesc = Object.getOwnPropertyDescriptor(Promise, 'withResolvers');
    const nativeTransfer = abProto.transferToFixedLength;
    const nativeTransferDesc = Object.getOwnPropertyDescriptor(
      ArrayBuffer.prototype,
      'transferToFixedLength',
    );
    vi.resetModules();
    vi.doMock(PDFJS_ENTRY, () => ({ default: { getDocument: () => ({}) } }));
    const { loadPdfjs } = await import('../src/pdfjs.js');
    await loadPdfjs('text-extract');
    expect(promiseCtor.withResolvers).toBe(nativeWithResolvers);
    expect(Object.getOwnPropertyDescriptor(Promise, 'withResolvers')).toEqual(nativeDesc);
    expect(abProto.transferToFixedLength).toBe(nativeTransfer);
    expect(Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'transferToFixedLength')).toEqual(
      nativeTransferDesc,
    );
  });

  it('supports PromiseLike resolution and full transferToFixedLength spec edge cases', async () => {
    const origWr = Object.getOwnPropertyDescriptor(Promise, 'withResolvers');
    const origTr = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'transferToFixedLength');
    try {
      Object.defineProperty(Promise, 'withResolvers', {
        value: undefined,
        writable: true,
        configurable: true,
        enumerable: true,
      });
      Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', {
        value: undefined,
        writable: true,
        configurable: true,
        enumerable: true,
      });
      vi.resetModules();
      vi.doMock(PDFJS_ENTRY, () => ({ default: { getDocument: () => ({}) } }));
      const { loadPdfjs } = await import('../src/pdfjs.js');
      await loadPdfjs('text-extract');

      const withResolvers = (Promise as unknown as { withResolvers: WithResolversFn })
        .withResolvers;
      const { promise, resolve } = withResolvers<string>();
      const thenable: PromiseLike<string> = {
        // biome-ignore lint/suspicious/noThenProperty: intentional PromiseLike test
        then(onFulfilled) {
          return Promise.resolve(
            onFulfilled ? onFulfilled('from-thenable') : ('from-thenable' as never),
          );
        },
      };
      resolve(thenable);
      await expect(promise).resolves.toBe('from-thenable');

      const transfer = (ArrayBuffer.prototype as unknown as { transferToFixedLength: TransferFn })
        .transferToFixedLength;
      const buf = new ArrayBuffer(4);
      new Uint8Array(buf).set([10, 20, 30, 40]);
      const same = transfer.call(buf);
      expect(buf.byteLength).toBe(0);
      expect([...new Uint8Array(same)]).toEqual([10, 20, 30, 40]);

      const nanLen = transfer.call(new ArrayBuffer(4), Number.NaN);
      expect(nanLen.byteLength).toBe(0);
      expect(() => transfer.call(new ArrayBuffer(4), Number.POSITIVE_INFINITY)).toThrow(RangeError);
      expect(() => transfer.call(new ArrayBuffer(4), Symbol('x') as never)).toThrow(TypeError);
      expect(() => transfer.call(new SharedArrayBuffer(4) as never, 2)).toThrow(TypeError);
    } finally {
      if (origWr) Object.defineProperty(Promise, 'withResolvers', origWr);
      else delete (Promise as unknown as { withResolvers?: unknown }).withResolvers;
      if (origTr) Object.defineProperty(ArrayBuffer.prototype, 'transferToFixedLength', origTr);
      else {
        delete (ArrayBuffer.prototype as unknown as { transferToFixedLength?: unknown })
          .transferToFixedLength;
      }
    }
  });

  it('maps shim installation failure on non-configurable globals to typed ToolkitError', async () => {
    const { execFileSync } = await import('node:child_process');
    const { join } = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const textExtractUrl = pathToFileURL(
      join(import.meta.dirname, '..', 'dist', 'text-extract.mjs'),
    ).href;
    // Freeze Promise.withResolvers as undefined in an isolated child process so
    // the current Vitest worker's global Promise is never permanently altered.
    const script = `
      Object.defineProperty(Promise, 'withResolvers', {
        value: undefined,
        writable: false,
        configurable: false,
      });
      const { extractPdfText } = await import(${JSON.stringify(textExtractUrl)});
      let err;
      try {
        await extractPdfText(new TextEncoder().encode('%PDF-1.7\\n'));
      } catch (e) {
        err = e;
      }
      if (!err || err.name !== 'ToolkitError' || typeof err.code !== 'string') {
        throw new Error('Expected typed ToolkitError, got ' + String(err?.name) + ':' + String(err?.code));
      }
      console.log(err.code);
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
    });
    expect(out.trim()).toBe('PROCESSING_FAILED');
  });

  it('coalesces concurrent in-flight loadPdfjs calls and does not cache rejections on retry', async () => {
    vi.resetModules();
    const { loadPdfjs, configurePdfjsWorker } = await import('../src/pdfjs.js');

    let calls = 0;
    let resolveDeferred!: (mod: unknown) => void;
    const deferred = new Promise((res) => {
      resolveDeferred = res;
    });
    const fakeMod = { default: { getDocument: () => ({}) } };
    const p1 = loadPdfjs('text-extract', () => {
      calls++;
      return deferred;
    });
    const p2 = loadPdfjs('browser-render', () => {
      calls++;
      return deferred;
    });
    expect(calls).toBe(1);
    resolveDeferred(fakeMod);
    const [a, b] = await Promise.all([p1, p2]);
    expect(a).toBe(b);
    expect(calls).toBe(1);

    // Failed loadPdfjs rejection must not be cached on subsequent retry.
    let attempts = 0;
    const retryLoader = async (): Promise<unknown> => {
      attempts++;
      if (attempts === 1) throw new Error('transient import error');
      return fakeMod;
    };
    await expect(loadPdfjs('text-extract', retryLoader)).rejects.toMatchObject({
      code: 'ENGINE_MISSING',
    });
    const recovered = await loadPdfjs('text-extract', retryLoader);
    expect(recovered).toBe(fakeMod.default);
    expect(attempts).toBe(2);

    // Browser mode rejects whitespace-only preconfigured GlobalWorkerOptions.workerSrc.
    vi.stubGlobal('process', {
      ...process,
      versions: { ...process.versions, nw: '1' },
      toString: () => '[object process]',
    });
    try {
      expect(() =>
        configurePdfjsWorker(
          {
            getDocument: () => ({ promise: Promise.resolve({} as never), destroy: async () => {} }),
            GlobalWorkerOptions: { workerSrc: '   ' },
          },
          undefined,
          'text-extract',
        ),
      ).toThrow(/worker/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('applies per-call workerSrc synchronously before getDocument in browser mode for concurrent calls', async () => {
    const seenWorkerSrcs: string[] = [];
    vi.resetModules();
    vi.stubGlobal('process', {
      ...process,
      versions: { ...process.versions, nw: '1' },
      toString: () => '[object process]',
    });
    const mockPdfjs = {
      GlobalWorkerOptions: { workerSrc: '' },
      getDocument() {
        seenWorkerSrcs.push(mockPdfjs.GlobalWorkerOptions.workerSrc);
        const doc = {
          numPages: 1,
          async getPage() {
            return {
              async getTextContent() {
                return { items: [{ str: 'ok' }] };
              },
              cleanup() {},
            };
          },
        };
        return {
          promise: Promise.resolve(doc),
          async destroy() {},
        };
      },
    };
    vi.doMock(PDFJS_ENTRY, () => ({ default: mockPdfjs }));
    const { extractPdfText } = await import('../src/text-extract.js');
    const pdf = new TextEncoder().encode('%PDF-1.7\n');
    await Promise.all([
      extractPdfText(pdf, { workerSrc: 'https://cdn.example/worker-a.mjs' }),
      extractPdfText(pdf, { workerSrc: 'https://cdn.example/worker-b.mjs' }),
    ]);
    expect(seenWorkerSrcs).toEqual([
      'https://cdn.example/worker-a.mjs',
      'https://cdn.example/worker-b.mjs',
    ]);
  });

  it('root import and invalid-input subpath calls produce zero global mutations, and absent peer yields ENGINE_MISSING via real ESM loader', async () => {
    const { execFileSync } = await import('node:child_process');
    const { join } = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const distDir = join(import.meta.dirname, '..', 'dist');
    const rootUrl = pathToFileURL(join(distDir, 'index.mjs')).href;
    const textExtractUrl = pathToFileURL(join(distDir, 'text-extract.mjs')).href;
    const browserRenderUrl = pathToFileURL(join(distDir, 'browser-render.mjs')).href;

    const sideEffectScript = `
      const snap = (obj) => new Set(Object.getOwnPropertyNames(obj));
      const g0 = snap(globalThis), p0 = snap(Promise), a0 = snap(ArrayBuffer.prototype);
      const root = await import(${JSON.stringify(rootUrl)});
      root.parsePageRanges('1-2', { pageCount: 3 });
      const te = await import(${JSON.stringify(textExtractUrl)});
      const br = await import(${JSON.stringify(browserRenderUrl)});
      await te.extractPdfText(new Uint8Array([1, 2, 3])).catch(() => {});
      await br.renderPdfPages(new Uint8Array([1, 2, 3]), { createCanvas: () => ({ width: 0, height: 0, getContext: () => ({}) }) }).catch(() => {});
      const diff = (before, after) => [...after].filter((k) => !before.has(k));
      const added = [...diff(g0, snap(globalThis)), ...diff(p0, snap(Promise)), ...diff(a0, snap(ArrayBuffer.prototype))];
      if (added.length > 0) throw new Error('Added globals: ' + added.join(','));
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', sideEffectScript], {
      stdio: 'pipe',
    });

    const loaderCode = `export async function resolve(specifier, context, nextResolve) {
      if (specifier === 'pdfjs-dist/legacy/build/pdf.mjs') {
        const err = new Error("Cannot find package 'pdfjs-dist'");
        err.code = 'ERR_MODULE_NOT_FOUND';
        throw err;
      }
      return nextResolve(specifier, context);
    }`;
    const loaderUrl = `data:text/javascript;base64,${Buffer.from(loaderCode).toString('base64')}`;
    const absentScript = `
      import { register } from 'node:module';
      register(${JSON.stringify(loaderUrl)});
      const { extractPdfText } = await import(${JSON.stringify(textExtractUrl)});
      const { renderPdfPages } = await import(${JSON.stringify(browserRenderUrl)});
      const pdf = new TextEncoder().encode('%PDF-1.7\\n');
      for (const fn of [
        () => extractPdfText(pdf),
        () => renderPdfPages(pdf, { createCanvas: () => ({ width: 0, height: 0, getContext: () => ({}) }) }),
      ]) {
        let code = '';
        try { await fn(); } catch (e) { code = e?.code ?? ''; }
        if (code !== 'ENGINE_MISSING') throw new Error('Expected ENGINE_MISSING, got ' + code);
      }
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', absentScript], {
      stdio: 'pipe',
    });
  });

  it('extracts real PDF in a Node 20-simulated process lacking Promise.withResolvers and transferToFixedLength', async () => {
    const { execFileSync } = await import('node:child_process');
    const { join } = await import('node:path');
    const { pathToFileURL } = await import('node:url');
    const textExtractUrl = pathToFileURL(
      join(import.meta.dirname, '..', 'dist', 'text-extract.mjs'),
    ).href;
    const fixturePath = join(import.meta.dirname, 'fixtures', 'native.pdf');
    const script = `
      import { readFileSync } from 'node:fs';
      delete Promise.withResolvers;
      delete ArrayBuffer.prototype.transferToFixedLength;
      const { extractPdfText } = await import(${JSON.stringify(textExtractUrl)});
      const res = await extractPdfText(new Uint8Array(readFileSync(${JSON.stringify(fixturePath)})));
      if (!res.text.includes('NATIVE SEARCHABLE PDF FIXTURE')) {
        throw new Error('Unexpected text: ' + res.text);
      }
      if (Object.getOwnPropertyDescriptor(Promise, 'withResolvers')?.enumerable !== false) {
        throw new Error('Promise.withResolvers should be non-enumerable');
      }
      if (Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'transferToFixedLength')?.enumerable !== false) {
        throw new Error('transferToFixedLength should be non-enumerable');
      }
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { stdio: 'pipe' });
  }, 30_000);
});
