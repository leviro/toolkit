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
  it('sets workerSrc on Node and does not require it there', async () => {
    const { configurePdfjsWorker, isNodeRuntime } = await import('../src/pdfjs.js');
    expect(isNodeRuntime()).toBe(true);
    const module = asPdfjs({ getDocument: () => ({}), GlobalWorkerOptions: { workerSrc: '' } });
    expect(() => configurePdfjsWorker(module, undefined, 'text-extract')).not.toThrow();
    expect(() =>
      configurePdfjsWorker(module, 'https://x/worker.mjs', 'text-extract'),
    ).not.toThrow();
    expect(module.GlobalWorkerOptions.workerSrc).toBe('https://x/worker.mjs');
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
