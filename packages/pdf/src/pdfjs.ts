/**
 * Shared lazy loader + structural types for the OPTIONAL `pdfjs-dist` peer.
 *
 * The peer is Apache-2.0 and NEVER bundled: the root entry does not import
 * this module, and only `/browser-render` and `/text-extract` reach it, through
 * a literal dynamic `import()` so bundlers can split/resolve the optional peer
 * while Node/ESM runs resolve it lazily at call time. Absent peer → typed
 * `ENGINE_MISSING` naming `pdfjs-dist`.
 *
 * Why the `legacy/build/pdf.mjs` entry:
 * - Node: the non-legacy build uses browser-only APIs (e.g.
 *   `Uint8Array.prototype.toHex`) and emits a "use the legacy build" warning.
 * - Browsers: the legacy build is the same engine with conservative polyfills,
 *   so one specifier works in both runtimes and never duplicates a ~37 MB
 *   unpacked engine in a consumer bundle.
 *
 * The structural interfaces below are internal; no pdfjs type or class appears
 * in this package's public `.d.ts` surface.
 */
import { ToolkitError } from '@leviro/toolkit-core';

interface PromiseWithResolversResult<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

type PromiseWithResolversFn = <T>() => PromiseWithResolversResult<T>;

/**
 * pdfjs-dist v6 uses APIs newer than the package's Node 20 floor. The legacy
 * build polyfills most of them itself, but not these two:
 * - `Promise.withResolvers()` is called unconditionally at module evaluation
 *   and inside `PDFDocumentLoadingTask`.
 * - `ArrayBuffer.prototype.transferToFixedLength()` is called by the worker
 *   while compiling fonts (`compileFontInfo`), and Node 20 (V8 11.3) lacks it.
 *
 * ESM dynamic `import('pdfjs-dist/legacy/build/pdf.mjs')` evaluates in the
 * caller's JS realm, so a scoped non-global polyfill is not possible without
 * experimental VM loaders or replacing the peer. To minimize side effects:
 * - Shims are NEVER installed at import time or by the root entry.
 * - They are installed lazily on first `loadPdfjs()` call, ONLY when the host
 *   lacks them, as non-enumerable properties, without ever overwriting native
 *   implementations.
 * - Failures to install (e.g. frozen globals) map to a typed `ToolkitError`.
 */
function ensurePromiseWithResolvers(): void {
  const ctor = Promise as unknown as { withResolvers?: PromiseWithResolversFn };
  if (typeof ctor.withResolvers === 'function') return;
  Object.defineProperty(ctor, 'withResolvers', {
    value: function withResolvers<T>(): PromiseWithResolversResult<T> {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    },
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

interface ArrayBufferPrototypeShim {
  transferToFixedLength?: (newLength?: number) => ArrayBuffer;
}

type ByteLengthGetter = (this: ArrayBuffer) => number;

function toIndex(value: unknown): number {
  const number = Number(value);
  if (Number.isNaN(number)) return 0;
  if (!Number.isFinite(number)) throw new RangeError('Invalid array buffer length');
  const integer = Math.trunc(number);
  if (integer < 0 || integer > Number.MAX_SAFE_INTEGER) {
    throw new RangeError('Invalid array buffer length');
  }
  return integer === 0 ? 0 : integer;
}

function ensureArrayBufferTransfer(): void {
  const proto = ArrayBuffer.prototype as unknown as ArrayBufferPrototypeShim;
  if (typeof proto.transferToFixedLength === 'function') return;
  const byteLengthGetter = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')
    ?.get as ByteLengthGetter | undefined;
  const sliceMethod = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'slice')?.value as
    | ((this: ArrayBuffer, start?: number, end?: number) => ArrayBuffer)
    | undefined;
  if (!byteLengthGetter || typeof sliceMethod !== 'function') return;
  Object.defineProperty(proto, 'transferToFixedLength', {
    value: function transferToFixedLength(this: ArrayBuffer, newLength?: number): ArrayBuffer {
      // byteLength getter rejects non-ArrayBuffer receivers (including
      // SharedArrayBuffer); ArrayBuffer.prototype.slice rejects detached
      // buffers with TypeError and avoids Symbol.species overrides.
      const current = byteLengthGetter.call(this);
      const length = newLength === undefined ? current : toIndex(newLength);
      const prefix = sliceMethod.call(this, 0, Math.min(current, length));
      let result = prefix;
      if (prefix.byteLength !== length) {
        result = new ArrayBuffer(length);
        if (prefix.byteLength > 0) new Uint8Array(result).set(new Uint8Array(prefix));
      }
      const clone = (
        globalThis as {
          structuredClone?: (value: unknown, options: { transfer: ArrayBuffer[] }) => unknown;
        }
      ).structuredClone;
      if (typeof clone === 'function') clone(this, { transfer: [this] });
      return result;
    },
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

function ensurePdfjsCompatibility(): void {
  try {
    ensurePromiseWithResolvers();
    ensureArrayBufferTransfer();
  } catch (error) {
    if (error instanceof ToolkitError) throw error;
    throw new ToolkitError(
      'PROCESSING_FAILED',
      `Could not install runtime compatibility shims for pdfjs-dist: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export interface PdfjsTextItem {
  str: string;
  hasEOL?: boolean;
  transform?: unknown;
  width?: number;
  height?: number;
}

export interface PdfjsTextContent {
  items: ReadonlyArray<PdfjsTextItem | { str?: undefined; type?: unknown }>;
}

export interface PdfjsViewport {
  width: number;
  height: number;
}

export interface PdfjsRenderTask {
  promise: Promise<void>;
  cancel?: () => void;
}

export interface PdfjsPage {
  getViewport(params: { scale: number }): PdfjsViewport;
  getTextContent(): Promise<PdfjsTextContent>;
  render(params: Record<string, unknown>): PdfjsRenderTask;
  cleanup?: () => void;
}

export interface PdfjsDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfjsPage>;
}

export interface PdfjsLoadingTask {
  promise: Promise<PdfjsDocument>;
  destroy(): Promise<void>;
}

export interface PdfjsModule {
  getDocument(params: Record<string, unknown>): PdfjsLoadingTask;
  GlobalWorkerOptions?: { workerSrc?: string };
}

export type PdfjsSubpath = 'browser-render' | 'text-extract';

let pendingPdfjsImport: Promise<unknown> | null = null;

/** Load the optional peer, mapping any absence/shape failure to ENGINE_MISSING. */
export async function loadPdfjs(
  subpath: PdfjsSubpath,
  importModule: () => Promise<unknown> = () => import('pdfjs-dist/legacy/build/pdf.mjs'),
): Promise<PdfjsModule> {
  ensurePdfjsCompatibility();
  let mod: unknown;
  try {
    // Literal specifier on purpose: bundlers resolve/split the optional peer.
    // Coalesce concurrent in-flight imports without caching rejections.
    if (!pendingPdfjsImport) {
      pendingPdfjsImport = importModule().finally(() => {
        pendingPdfjsImport = null;
      });
    }
    mod = await pendingPdfjsImport;
  } catch (error) {
    throw new ToolkitError(
      'ENGINE_MISSING',
      `@leviro/toolkit-pdf/${subpath} requires the optional peer dependency "pdfjs-dist" (Apache-2.0, >=6.2.108 <7). Install it (e.g. \`npm install pdfjs-dist\`) or inject your own raster/text pipeline.`,
      { cause: error },
    );
  }
  const candidate = ((mod as { default?: unknown })?.default ?? mod) as Partial<PdfjsModule>;
  if (!candidate || typeof candidate.getDocument !== 'function') {
    throw new ToolkitError(
      'ENGINE_MISSING',
      `@leviro/toolkit-pdf/${subpath} could not use the installed "pdfjs-dist" package: it did not expose getDocument(). Install pdfjs-dist >=6.2.108 <7.`,
    );
  }
  return candidate as PdfjsModule;
}

/**
 * True only on real Node.js (used solely to decide whether a browser worker
 * URL is required). Mirrors PDF.js's own `isNodeJS` detection so the worker
 * decision cannot disagree with the engine in Electron/Node-like hosts.
 */
export function isNodeRuntime(): boolean {
  const proc = (
    globalThis as {
      process?: { versions?: { nw?: unknown; electron?: unknown }; type?: unknown };
    }
  ).process;
  if (typeof proc !== 'object' || proc === null || String(proc) !== '[object process]') {
    return false;
  }
  const versions = proc.versions;
  if (versions?.nw) return false;
  if (versions?.electron && proc.type && proc.type !== 'browser') return false;
  return true;
}

/**
 * Validate and apply an optional caller-supplied PDF.js worker URL in
 * non-Node runtimes, and enforce that browser runtimes have one configured.
 *
 * Node disables Web Workers in PDF.js and uses its fake-worker ESM loader
 * against `GlobalWorkerOptions.workerSrc` (`./pdf.worker.mjs` by default), so
 * overwriting it with a browser CDN/asset URL on Node would break ESM import.
 * In browsers, `GlobalWorkerOptions.workerSrc` is a module-global setting in
 * `pdfjs-dist`; callers invoke this synchronously immediately before
 * `getDocument()` so concurrent calls do not interleave worker creation.
 */
export function configurePdfjsWorker(
  pdfjs: PdfjsModule,
  workerSrc: unknown,
  subpath: PdfjsSubpath,
): void {
  const isNode = isNodeRuntime();
  if (workerSrc !== undefined) {
    if (typeof workerSrc !== 'string' || workerSrc.trim().length === 0) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `options.workerSrc must be a non-empty string, got ${String(workerSrc)}.`,
        { details: { workerSrc } },
      );
    }
    if (!pdfjs.GlobalWorkerOptions) {
      throw new ToolkitError(
        'PROCESSING_FAILED',
        'The installed pdfjs-dist build did not expose GlobalWorkerOptions.',
      );
    }
    if (!isNode) {
      pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
    }
  }
  if (
    !isNode &&
    !(
      typeof pdfjs.GlobalWorkerOptions?.workerSrc === 'string' &&
      pdfjs.GlobalWorkerOptions.workerSrc.trim().length > 0
    )
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `@leviro/toolkit-pdf/${subpath} needs a PDF.js worker in browsers: pass options.workerSrc (the URL of pdfjs-dist's pdf.worker.mjs resolved by your bundler or CDN).`,
    );
  }
}

export interface PdfjsErrorShape {
  name?: unknown;
  code?: unknown;
  message?: unknown;
}

/**
 * Map a pdfjs-dist rejection to the toolkit's stable error codes.
 * `throwIfAbortedWithContext` must be checked first by the caller (or here),
 * because an abort can surface as PDF.js's AbortException /
 * RenderingCancelledException.
 */
export function mapPdfjsError(
  error: unknown,
  signal: AbortSignal,
  label: string,
  throwIfAborted: (signal: AbortSignal) => void,
): ToolkitError {
  throwIfAborted(signal);
  if (error instanceof ToolkitError) return error;
  const err = (typeof error === 'object' && error !== null ? error : {}) as PdfjsErrorShape;
  const name = typeof err.name === 'string' ? err.name : '';
  const message = typeof err.message === 'string' ? err.message : String(error);
  if (name === 'PasswordException') {
    return new ToolkitError('ENCRYPTED_INPUT', `${label} is encrypted (password-protected).`, {
      cause: error,
    });
  }
  if (name === 'AbortException' || name === 'RenderingCancelledException') {
    return new ToolkitError('ABORTED', `${label} operation was aborted.`, { cause: error });
  }
  if (
    name === 'InvalidPDFException' ||
    name === 'FormatError' ||
    name === 'MissingPDFException' ||
    name === 'UnexpectedResponseException' ||
    name === 'ResponseException'
  ) {
    return new ToolkitError('MALFORMED_INPUT', `${label} could not be parsed: ${message}`, {
      cause: error,
    });
  }
  if (/workerSrc/i.test(message)) {
    return new ToolkitError(
      'INVALID_INPUT',
      `${label} could not start the PDF.js worker (${message}). Pass options.workerSrc in browsers.`,
      { cause: error },
    );
  }
  return new ToolkitError('PROCESSING_FAILED', `${label} processing failed: ${message}`, {
    cause: error,
  });
}
