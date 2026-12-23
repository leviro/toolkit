/**
 * Browser FFmpeg runner — a wrapper around a caller-supplied `@ffmpeg/ffmpeg`
 * instance (optional peer, never imported or bundled by this package).
 *
 * The caller owns the engine setup: they install `@ffmpeg/ffmpeg`, create the
 * instance, and point it at SELF-HOSTED core URLs (no CDN — Toolbay's
 * zero-CDN rule; the core is GPL-2.0, so the caller satisfies those
 * obligations, not this MIT package). The single-threaded core needs no
 * SharedArrayBuffer, so no COOP/COEP headers are required.
 *
 * What the wrapper adds:
 * - the token/extension validation and runner-generated file names the node
 *   runner uses (no caller string reaches the engine's virtual FS names);
 * - input/output byte caps checked BEFORE the work / BEFORE the read — the
 *   tier guidance in `mediaTier`/`maxInputBytes` exists because exceeding a
 *   WASM heap does not fail gracefully, it kills the tab;
 * - cancellation by `terminate()`, which is the ONLY way to interrupt a
 *   transcode already inside the WASM core. A terminated instance is not
 *   reusable — the next run pays the load cost again. That is the correct
 *   trade when the user pressed cancel.
 *
 * Honesty: this wrapper is contract-verified against a structural fake in the
 * test suite; the real WASM engine is verified in a real browser by the
 * consumer (see README "Limitations").
 */
import {
  type BinaryInput,
  createAbortContext,
  ToolkitError,
  throwIfAborted,
  throwIfAbortedWithContext,
  toUint8Array,
} from '@leviro/toolkit-core';
import { type DeviceHints, maxInputBytes as tierMaxInputBytes } from './tiers.js';

/**
 * Structural view of `@ffmpeg/ffmpeg`'s `FFmpeg` class — the subset this
 * wrapper uses. Declaring it here (instead of importing the peer's types)
 * keeps the package installable without the peer and keeps the wrapper
 * testable against a fake.
 */
export interface FfmpegInstanceLike {
  load(config?: unknown): Promise<void>;
  writeFile(name: string, data: Uint8Array): Promise<void>;
  exec(args: string[]): Promise<number>;
  readFile(name: string): Promise<Uint8Array | string>;
  deleteFile?(name: string): void;
  terminate?(): void;
}

export interface BrowserFfmpegRunnerOptions {
  /** The caller-constructed `@ffmpeg/ffmpeg` instance. */
  ffmpeg: FfmpegInstanceLike;
  /** Config passed to `ffmpeg.load()` on first use (self-hosted coreURL/wasmURL/workerURL). */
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
  onProgress?: (event: {
    phase: string;
    ratio?: number;
    completed?: number;
    total?: number;
  }) => void;
  limits?: { maxInputBytes?: number; maxOutputBytes?: number };
}

const EXT_PATTERN = /^[A-Za-z0-9]{1,5}$/;
/**
 * Default caps: the reduced tier unless the caller overrides. Conservative on
 * purpose — see the tier comment in `tiers.ts`. Callers that read device
 * hints should pass `tierMaxInputBytes(hints)` explicitly.
 */
const DEFAULT_MAX_INPUT_BYTES = tierMaxInputBytes({ hasWasm: true });
const DEFAULT_MAX_OUTPUT_BYTES = 250 * 1024 * 1024;

function validateExt(ext: unknown, label: string): string {
  if (typeof ext !== 'string' || !EXT_PATTERN.test(ext)) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `${label} must match /^[A-Za-z0-9]{1,5}$/, got ${JSON.stringify(String(ext))}.`,
      { details: { label } },
    );
  }
  return ext.toLowerCase();
}

function randomName(prefix: string, ext: string): string {
  // 8 random bytes: collisions inside one engine instance are irrelevant, and
  // the name carries no caller input either way.
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}.${ext}`;
}

export function createBrowserFfmpegRunner(options: BrowserFfmpegRunnerOptions): {
  run(runOptions: FfmpegRunOptions): Promise<Uint8Array>;
} {
  if (options === null || typeof options !== 'object' || options.ffmpeg == null) {
    throw new ToolkitError('INVALID_INPUT', 'createBrowserFfmpegRunner expects { ffmpeg }.');
  }
  const { ffmpeg } = options;
  const defaults = options.defaults ?? {};
  let loadPromise: Promise<void> | undefined;

  return {
    async run(runOptions: FfmpegRunOptions): Promise<Uint8Array> {
      throwIfAborted(runOptions.signal);
      const inputExt = validateExt(runOptions.inputExt, 'inputExt');
      const outputExt = validateExt(
        runOptions.plan.outputExt ?? runOptions.outputExt ?? inputExt,
        'outputExt',
      );

      const maxInputBytes =
        runOptions.limits?.maxInputBytes ?? defaults.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;
      const maxOutputBytes =
        runOptions.limits?.maxOutputBytes ?? defaults.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
      const timeoutMs = runOptions.timeoutMs ?? defaults.timeoutMs;

      const ctx = createAbortContext({ signal: runOptions.signal, timeoutMs });
      const input = await toUint8Array(runOptions.input, {
        maxBytes: maxInputBytes,
        signal: ctx.signal,
      });

      const inputName = randomName('input', inputExt);
      const outputName = randomName('output', outputExt);

      const onAbort = (): void => {
        // terminate() is the only reliable interrupt for an in-flight WASM
        // transcode; it rejects the exec and destroys the instance.
        try {
          ffmpeg.terminate?.();
        } catch {
          // Already gone.
        }
      };
      ctx.signal.addEventListener('abort', onAbort, { once: true });

      try {
        throwIfAbortedWithContext(ctx.signal);
        loadPromise ??= ffmpeg.load(options.loadConfig);
        await loadPromise;
        throwIfAbortedWithContext(ctx.signal);

        await ffmpeg.writeFile(inputName, input);
        throwIfAbortedWithContext(ctx.signal);

        const args = runOptions.plan.args.map((arg) =>
          arg === '%input%' ? inputName : arg === '%output%' ? outputName : arg,
        );
        let execError: unknown;
        try {
          await ffmpeg.exec(args);
        } catch (error) {
          execError = error;
        }
        throwIfAbortedWithContext(ctx.signal);
        if (execError !== undefined) {
          throw new ToolkitError('PROCESSING_FAILED', `FFmpeg exec failed: ${String(execError)}.`, {
            cause: execError,
          });
        }

        const data = await ffmpeg.readFile(outputName);
        const bytes =
          typeof data === 'string'
            ? new TextEncoder().encode(data)
            : data instanceof Uint8Array
              ? data
              : new Uint8Array(data as ArrayBufferLike);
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
        ctx.signal.removeEventListener('abort', onAbort);
        ctx.cleanup();
        // Best-effort cleanup of the engine's virtual FS.
        for (const name of [inputName, outputName]) {
          try {
            ffmpeg.deleteFile?.(name);
          } catch {
            // A dead engine cannot clean up; nothing to do.
          }
        }
      }
    },
  };
}

/**
 * Read what this browser will tell us about the device (Toolbay's
 * `readDeviceHints`, ported). Safe to call during render; every field is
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
