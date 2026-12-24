/**
 * Browser FFmpeg runner — a wrapper around a caller-supplied `@ffmpeg/ffmpeg`
 * instance (optional peer, never imported or bundled by this package).
 *
 * The caller owns the engine setup: they install `@ffmpeg/ffmpeg`, create the
 * instance, and point it at self-hosted core URLs (never a third-party CDN;
 * the caller satisfies any obligations of the core they host, not this MIT
 * package). The single-threaded core needs no SharedArrayBuffer, so no
 * COOP/COEP headers are required.
 *
 * Concurrency & lifecycle model:
 * - Operations are explicitly serialized per runner instance (FIFO queue): at
 *   most one run uses the shared `ffmpeg` engine at a time so concurrent runs
 *   cannot overwrite, delete, or terminate each other's virtual files or
 *   worker. Distinct runner instances remain independent.
 * - Queued runs honor their own `AbortSignal` and `timeoutMs`: aborting or
 *   timing out while queued rejects immediately with `ABORTED` / `TIMEOUT`
 *   without disturbing the active run.
 * - Failed initialization (`load()`) is not cached, so a subsequent run retries
 *   `load()`.
 * - Active cancellation or timeout calls `terminate()` to interrupt the WASM
 *   worker, resets loaded state, and invalidates stale load generations so the
 *   next run calls `load()` again rather than writing to a dead worker.
 *
 * Output limits & progress:
 * - Injects `-fs <maxOutputBytes>` before the output path so FFmpeg stops
 *   writing early where supported, and checks `bytes.byteLength` before
 *   returning. Note: `ffmpeg.readFile()` may still allocate the output buffer
 *   in browser memory before the post-read size check runs.
 * - Emits progress when the peer exposes `on('progress', ...)` / `off(...)`;
 *   listener cleanup always runs in `finally` and callback exceptions are
 *   ignored.
 */
import {
  type BinaryInput,
  createAbortContext,
  isToolkitError,
  type ProgressEvent,
  ToolkitError,
  throwIfAbortedWithContext,
  toUint8Array,
} from '@leviro/toolkit-core';
import {
  assertPlainObject,
  errorDetail,
  substitutePlanArgs,
  validateAndPrepareRun,
  validateRunnerDefaults,
} from './runner-utils.js';
import { type DeviceHints, maxInputBytes as tierMaxInputBytes } from './tiers.js';

export interface FfmpegProgressEvent {
  progress: number;
  time: number;
}

/**
 * Structural view of `@ffmpeg/ffmpeg` 0.12's `FFmpeg` class — the subset this
 * wrapper uses. Declaring it here (instead of importing the peer's types)
 * keeps the package installable without the peer and keeps the wrapper
 * testable against a fake.
 */
export interface FfmpegInstanceLike {
  readonly loaded?: boolean;
  // biome-ignore lint/suspicious/noConfusingVoidType: structural peer accepts both Promise<boolean> (@ffmpeg/ffmpeg 0.12) and Promise<void> fakes
  load(config?: unknown): Promise<boolean | void>;
  // biome-ignore lint/suspicious/noConfusingVoidType: structural peer accepts both Promise<boolean> (@ffmpeg/ffmpeg 0.12) and Promise<void> fakes
  writeFile(name: string, data: Uint8Array): Promise<boolean | void>;
  exec(args: string[]): Promise<number>;
  readFile(name: string): Promise<Uint8Array | ArrayBufferView | ArrayBuffer | string>;
  // biome-ignore lint/suspicious/noConfusingVoidType: structural peer accepts sync/async void fakes and @ffmpeg/ffmpeg Promise<boolean>
  deleteFile?(name: string): Promise<boolean | void> | boolean | void;
  terminate?(): void;
  on?(event: 'progress', callback: (event: FfmpegProgressEvent) => void): void;
  off?(event: 'progress', callback: (event: FfmpegProgressEvent) => void): void;
}

export interface BrowserFfmpegRunnerOptions {
  /** The caller-constructed `@ffmpeg/ffmpeg` instance. */
  ffmpeg: FfmpegInstanceLike;
  /** Config passed to `ffmpeg.load()` on first use (and after termination/failed init). */
  loadConfig?: unknown;
  defaults?: {
    maxInputBytes?: number;
    maxOutputBytes?: number;
    timeoutMs?: number;
  };
}

export interface FfmpegRunOptions {
  plan: { readonly args: readonly string[]; readonly outputExt?: string };
  input: BinaryInput;
  inputExt: string;
  outputExt?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: ProgressEvent) => void;
  limits?: { maxInputBytes?: number; maxOutputBytes?: number };
}

/**
 * Default caps: the reduced tier unless the caller overrides. Conservative on
 * purpose — see the tier comment in `tiers.ts`. Callers that read device
 * hints should pass `tierMaxInputBytes(hints)` explicitly.
 */
const DEFAULT_MAX_INPUT_BYTES = tierMaxInputBytes({ hasWasm: true });
const DEFAULT_MAX_OUTPUT_BYTES = 250 * 1024 * 1024;

function randomName(prefix: string, ext: string): string {
  // 8 random bytes: collisions inside one engine instance are negligible, and
  // the name carries no caller input either way.
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}.${ext}`;
}

async function deleteVirtualFile(
  ffmpeg: FfmpegInstanceLike,
  name: string,
  signal: AbortSignal,
  rethrowAbort: boolean,
): Promise<void> {
  if (typeof ffmpeg.deleteFile !== 'function') return;
  try {
    await raceWithAbort(
      Promise.resolve().then(() => ffmpeg.deleteFile?.(name)),
      signal,
    );
  } catch (error) {
    if (rethrowAbort && signal.aborted) {
      throwIfAbortedWithContext(signal);
      throw error;
    }
    // Best-effort cleanup; a missing file or dead engine must not mask the result.
  }
}

function abortErrorFromSignal(signal: AbortSignal): never {
  throwIfAbortedWithContext(signal);
  throw new ToolkitError('ABORTED', 'Operation was aborted.');
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  throwIfAbortedWithContext(signal);
  // Prevent unhandled rejection if abort wins the race and the engine rejects later.
  promise.catch(() => {});
  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      try {
        abortErrorFromSignal(signal);
      } catch (error) {
        reject(error);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function normalizeReadOutput(data: unknown, maxOutputBytes: number): Uint8Array {
  if (typeof data === 'string') {
    if (data.length === 0) {
      throw new ToolkitError('PROCESSING_FAILED', 'FFmpeg produced empty output.');
    }
    // UTF-8 byte length is always >= UTF-16 code unit count; reject oversized
    // strings before TextEncoder allocates a full buffer.
    if (data.length > maxOutputBytes) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Output of at least ${data.length} bytes exceeds the limit of ${maxOutputBytes} bytes.`,
        { details: { size: data.length, maxOutputBytes } },
      );
    }
    return new TextEncoder().encode(data);
  }
  if (data instanceof Uint8Array) {
    return data;
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (
    data instanceof ArrayBuffer ||
    (typeof SharedArrayBuffer !== 'undefined' && data instanceof SharedArrayBuffer)
  ) {
    return new Uint8Array(data);
  }
  throw new ToolkitError(
    'PROCESSING_FAILED',
    `FFmpeg readFile returned an invalid value (${data === null ? 'null' : typeof data}).`,
  );
}

export function createBrowserFfmpegRunner(options: BrowserFfmpegRunnerOptions): {
  run(runOptions: FfmpegRunOptions): Promise<Uint8Array>;
} {
  assertPlainObject(options, 'createBrowserFfmpegRunner options');
  const { ffmpeg } = options;
  if (
    ffmpeg === null ||
    typeof ffmpeg !== 'object' ||
    typeof ffmpeg.load !== 'function' ||
    typeof ffmpeg.writeFile !== 'function' ||
    typeof ffmpeg.exec !== 'function' ||
    typeof ffmpeg.readFile !== 'function'
  ) {
    throw new ToolkitError(
      'INVALID_INPUT',
      'createBrowserFfmpegRunner expects { ffmpeg } with load, writeFile, exec, and readFile.',
    );
  }
  const defaults = validateRunnerDefaults(options.defaults);

  let tail: Promise<void> = Promise.resolve();
  let loaded = ffmpeg.loaded === true;
  let loadGeneration = 0;

  async function acquireTurn(signal: AbortSignal): Promise<() => void> {
    throwIfAbortedWithContext(signal);
    let release!: () => void;
    const nextTurn = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prevTurn = tail;
    tail = nextTurn;

    let acquired = false;
    try {
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          try {
            abortErrorFromSignal(signal);
          } catch (error) {
            reject(error);
          }
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        prevTurn.then(() => {
          signal.removeEventListener('abort', onAbort);
          if (signal.aborted) {
            onAbort();
          } else {
            acquired = true;
            resolve();
          }
        });
      });
      return release;
    } catch (error) {
      // Wait for the previous holder before advancing the chain so subsequent
      // queued runs never overlap with the still-active run.
      if (!acquired) {
        prevTurn.then(release);
      }
      throw error;
    }
  }

  function invalidateAndTerminate(): void {
    loaded = false;
    loadGeneration++;
    try {
      ffmpeg.terminate?.();
    } catch {
      // Already gone.
    }
  }

  return {
    async run(runOptions: FfmpegRunOptions): Promise<Uint8Array> {
      const prepared = validateAndPrepareRun(
        runOptions,
        defaults,
        DEFAULT_MAX_INPUT_BYTES,
        DEFAULT_MAX_OUTPUT_BYTES,
      );
      const { inputExt, outputExt, maxInputBytes, maxOutputBytes, timeoutMs, planArgs } = prepared;

      const ctx = createAbortContext({ signal: runOptions.signal, timeoutMs });
      try {
        const input = await toUint8Array(runOptions.input, {
          maxBytes: maxInputBytes,
          signal: ctx.signal,
        });

        const release = await acquireTurn(ctx.signal);
        const inputName = randomName('input', inputExt);
        let outputName = randomName('output', outputExt);
        if (outputName === inputName) {
          outputName = randomName('output2', outputExt);
        }

        let progressActive = false;
        let progressListener: ((event: FfmpegProgressEvent) => void) | undefined;
        let terminatedInRun = false;

        const onAbort = (): void => {
          // terminate() is the only reliable interrupt for an in-flight WASM
          // transcode; reset load state so the next run reloads cleanly.
          terminatedInRun = true;
          invalidateAndTerminate();
        };
        ctx.signal.addEventListener('abort', onAbort, { once: true });

        try {
          throwIfAbortedWithContext(ctx.signal);

          if (!loaded || ffmpeg.loaded === false) {
            const gen = loadGeneration;
            let loadErr: unknown;
            try {
              await raceWithAbort(
                Promise.resolve().then(() => ffmpeg.load(options.loadConfig)),
                ctx.signal,
              );
            } catch (error) {
              loadErr = error;
            }
            throwIfAbortedWithContext(ctx.signal);
            if (loadErr !== undefined) {
              loaded = false;
              throw new ToolkitError(
                'PROCESSING_FAILED',
                `FFmpeg load failed: ${errorDetail(loadErr)}.`,
                { cause: loadErr },
              );
            }
            if (gen === loadGeneration) {
              loaded = ffmpeg.loaded !== false;
            }
          }

          await deleteVirtualFile(ffmpeg, inputName, ctx.signal, true);
          await deleteVirtualFile(ffmpeg, outputName, ctx.signal, true);
          throwIfAbortedWithContext(ctx.signal);

          let writeErr: unknown;
          try {
            await raceWithAbort(
              Promise.resolve().then(() => ffmpeg.writeFile(inputName, input)),
              ctx.signal,
            );
          } catch (error) {
            writeErr = error;
          }
          throwIfAbortedWithContext(ctx.signal);
          if (writeErr !== undefined) {
            throw new ToolkitError(
              'PROCESSING_FAILED',
              `FFmpeg writeFile failed: ${errorDetail(writeErr)}.`,
              { cause: writeErr },
            );
          }

          // Delete outputName right before exec so an exec returning 0 without
          // writing cannot surface stale bytes.
          await deleteVirtualFile(ffmpeg, outputName, ctx.signal, true);
          throwIfAbortedWithContext(ctx.signal);

          if (runOptions.onProgress !== undefined && typeof ffmpeg.on === 'function') {
            const onProgress = runOptions.onProgress;
            progressActive = true;
            progressListener = (event: FfmpegProgressEvent): void => {
              if (!progressActive || event === null || typeof event !== 'object') return;
              const ratio =
                typeof event.progress === 'number' && Number.isFinite(event.progress)
                  ? Math.min(1, Math.max(0, event.progress))
                  : undefined;
              const completed =
                typeof event.time === 'number' && Number.isFinite(event.time) && event.time >= 0
                  ? event.time / 1_000_000
                  : undefined;
              if (ratio === undefined && completed === undefined) return;
              try {
                onProgress({
                  phase: 'process',
                  ...(ratio !== undefined ? { ratio } : {}),
                  ...(completed !== undefined ? { completed } : {}),
                });
              } catch {
                // Progress is advisory.
              }
            };
            try {
              ffmpeg.on('progress', progressListener);
            } catch {
              progressActive = false;
              progressListener = undefined;
            }
          }

          const args = substitutePlanArgs(planArgs, inputName, outputName, maxOutputBytes);
          let exitCode: unknown;
          let execErr: unknown;
          try {
            exitCode = await raceWithAbort(
              Promise.resolve().then(() => ffmpeg.exec(args)),
              ctx.signal,
            );
          } catch (error) {
            execErr = error;
          }
          throwIfAbortedWithContext(ctx.signal);
          if (execErr !== undefined) {
            if (isToolkitError(execErr)) throw execErr;
            throw new ToolkitError(
              'PROCESSING_FAILED',
              `FFmpeg exec failed: ${errorDetail(execErr)}.`,
              { cause: execErr },
            );
          }
          if (typeof exitCode !== 'number' || !Number.isInteger(exitCode) || exitCode !== 0) {
            throw new ToolkitError(
              'PROCESSING_FAILED',
              `FFmpeg exited with code ${String(exitCode)}.`,
              { details: { exitCode } },
            );
          }

          let rawOutput: unknown;
          let readErr: unknown;
          try {
            rawOutput = await raceWithAbort(
              Promise.resolve().then(() => ffmpeg.readFile(outputName)),
              ctx.signal,
            );
          } catch (error) {
            readErr = error;
          }
          throwIfAbortedWithContext(ctx.signal);
          if (readErr !== undefined) {
            if (isToolkitError(readErr)) throw readErr;
            throw new ToolkitError(
              'PROCESSING_FAILED',
              `FFmpeg readFile failed: ${errorDetail(readErr)}.`,
              { cause: readErr },
            );
          }

          const bytes = normalizeReadOutput(rawOutput, maxOutputBytes);
          if (bytes.byteLength === 0) {
            throw new ToolkitError('PROCESSING_FAILED', 'FFmpeg produced empty output.');
          }
          if (bytes.byteLength > maxOutputBytes) {
            throw new ToolkitError(
              'LIMIT_EXCEEDED',
              `Output of ${bytes.byteLength} bytes exceeds the limit of ${maxOutputBytes} bytes.`,
              { details: { size: bytes.byteLength, maxOutputBytes } },
            );
          }
          throwIfAbortedWithContext(ctx.signal);
          return bytes;
        } finally {
          try {
            progressActive = false;
            if (progressListener !== undefined) {
              try {
                ffmpeg.off?.('progress', progressListener);
              } catch {
                // Ignore listener cleanup errors on a terminated engine.
              }
            }
            if (!terminatedInRun && loaded && ffmpeg.loaded !== false && !ctx.signal.aborted) {
              await deleteVirtualFile(ffmpeg, inputName, ctx.signal, false);
              await deleteVirtualFile(ffmpeg, outputName, ctx.signal, false);
            }
            ctx.signal.removeEventListener('abort', onAbort);
          } finally {
            release();
          }
        }
      } finally {
        ctx.cleanup();
      }
    },
  };
}

/**
 * Read what this browser will tell us about the device. Safe to call during render; every field is
 * optional because most browsers withhold most of them. DOM-only — this is
 * why it lives in the browser subpath and the root entry stays DOM-free.
 */
export function readDeviceHints(): DeviceHints {
  const nav = globalThis.navigator as
    | { deviceMemory?: number; userAgentData?: { mobile?: boolean } }
    | undefined;
  let coarsePointer = false;
  try {
    coarsePointer =
      typeof globalThis.matchMedia === 'function' &&
      globalThis.matchMedia('(pointer: coarse)').matches;
  } catch {
    // matchMedia can throw in exotic embedding contexts; absence is "unknown".
  }
  return {
    deviceMemoryGb: typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : undefined,
    coarsePointer,
    hasWasm: typeof WebAssembly !== 'undefined',
  };
}
