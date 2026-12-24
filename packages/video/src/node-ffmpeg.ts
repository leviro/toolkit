/**
 * Node FFmpeg runner — executes builder plans against an external FFmpeg
 * binary supplied by the caller.
 *
 * Security model:
 * - The binary is invoked with `spawn(path, args, { shell: false })` — there
 *   is no shell anywhere in this package, so argument values cannot become
 *   shell syntax.
 * - File names never come from the caller: the runner generates a temp
 *   directory and `input-<hex>.<ext>`/`output-<hex>.<ext>` names from
 *   `randomBytes`, and the plan tokens are substituted with those.
 *   `inputExt`/`outputExt` are validated to `/^[A-Za-z0-9]{1,5}$/` — no path
 *   separators, dots, or dashes can reach a file name.
 * - Input size is checked BEFORE the temp write. Output size is constrained as
 *   early as FFmpeg supports via `-fs <maxOutputBytes>` before the output
 *   path, checked via `stat()` before `readFile()`, and verified again on the
 *   read buffer length. Note: FFmpeg muxer buffering/trailers can still cause
 *   a file to exceed `-fs` on disk before `stat()` rejects it, and `readFile()`
 *   allocates the validated output buffer up to `maxOutputBytes`.
 * - stderr is capped (64 KB) and only a control-character-stripped tail is
 *   surfaced in errors, so an engine log cannot blow up memory or carry
 *   control sequences into a caller's UI.
 *
 * Cancellation honesty: a timeout never interrupts the engine by itself.
 * Aborting (or a timeout — which composes into the same signal) sends SIGTERM
 * to the child and SIGKILL after `killGraceMs` if it is still alive. The kill
 * is asynchronous; the promise settles once the process has exited and temp
 * cleanup completes.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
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
  assertNonNegativeSafeInt,
  assertPlainObject,
  errorDetail,
  substitutePlanArgs,
  validateAndPrepareRun,
  validateRunnerDefaults,
} from './runner-utils.js';

/** Structural re-declaration of the runner contract. */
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

export interface FfmpegRunner {
  run(options: FfmpegRunOptions): Promise<Uint8Array>;
}

export interface NodeFfmpegRunnerOptions {
  /**
   * Path to the FFmpeg binary. Default `'ffmpeg'` (PATH lookup). The binary
   * is the caller's responsibility — this package never bundles or downloads
   * one, and the caller satisfies any licensing obligations of the binary.
   */
  ffmpegPath?: string;
  /** SIGTERM → SIGKILL grace period in ms. Default 2000. */
  killGraceMs?: number;
  /** Defaults applied when a run does not override them. */
  defaults?: {
    maxInputBytes?: number;
    maxOutputBytes?: number;
    timeoutMs?: number;
  };
}

const MAX_STDERR_BYTES = 64 * 1024;
const STDERR_TAIL_FOR_ERRORS = 2 * 1024;
const MAX_PROGRESS_LINE_CHARS = 4 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;
const OUTPUT_OPEN_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
/** Conservative defaults; servers usually want to set their own. */
const DEFAULT_MAX_INPUT_BYTES = 250 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

/** Strip control characters so an engine log cannot carry terminal escapes. */
function sanitizeTail(text: string): string {
  // eslint-disable-next-line no-control-regex -- deliberately matching control chars
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').slice(-STDERR_TAIL_FOR_ERRORS);
}

function parseOutTimeLine(line: string): { key: 'us' | 'ms' | 'hms'; seconds: number } | undefined {
  const usMatch = /^out_time_us=(\d+)$/.exec(line);
  if (usMatch?.[1] !== undefined) {
    const seconds = Number(usMatch[1]) / 1_000_000;
    return Number.isFinite(seconds) && seconds >= 0 ? { key: 'us', seconds } : undefined;
  }
  const msMatch = /^out_time_ms=(\d+)$/.exec(line);
  if (msMatch?.[1] !== undefined) {
    const seconds = Number(msMatch[1]) / 1_000_000;
    return Number.isFinite(seconds) && seconds >= 0 ? { key: 'ms', seconds } : undefined;
  }
  const hmsMatch = /^out_time=(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)$/.exec(line);
  if (hmsMatch?.[1] !== undefined && hmsMatch[2] !== undefined && hmsMatch[3] !== undefined) {
    const seconds = Number(hmsMatch[1]) * 3600 + Number(hmsMatch[2]) * 60 + Number(hmsMatch[3]);
    return Number.isFinite(seconds) && seconds >= 0 ? { key: 'hms', seconds } : undefined;
  }
  return undefined;
}

function createProgressParser(onProgress: (event: ProgressEvent) => void): {
  push(chunk: Buffer): void;
  flush(): void;
} {
  const decoder = new StringDecoder('utf8');
  let lineCarry = '';
  let carryOverflowed = false;
  let pendingSeconds: number | undefined;
  let seenKeyInBlock: 'us' | 'ms' | 'hms' | undefined;

  const emitPending = (): void => {
    if (pendingSeconds === undefined) return;
    const completed = pendingSeconds;
    pendingSeconds = undefined;
    seenKeyInBlock = undefined;
    try {
      onProgress({ phase: 'process', completed });
    } catch {
      // Progress is advisory.
    }
  };

  const handleLine = (rawLine: string): void => {
    const line = rawLine.trim();
    if (line.length === 0) return;
    if (line.startsWith('progress=')) {
      emitPending();
      return;
    }
    const parsed = parseOutTimeLine(line);
    if (parsed !== undefined) {
      // Flush if the same time key repeats without an intervening progress= line.
      if (pendingSeconds !== undefined && seenKeyInBlock === parsed.key) {
        emitPending();
      }
      pendingSeconds = parsed.seconds;
      seenKeyInBlock = parsed.key;
    }
  };

  const feedText = (text: string): void => {
    let start = 0;
    while (start < text.length) {
      const nl = text.indexOf('\n', start);
      if (nl === -1) {
        const tail = text.slice(start);
        if (!carryOverflowed && lineCarry.length + tail.length <= MAX_PROGRESS_LINE_CHARS) {
          lineCarry += tail;
        } else {
          lineCarry = '';
          carryOverflowed = true;
        }
        break;
      }
      const segment = text.slice(start, nl);
      if (!carryOverflowed && lineCarry.length + segment.length <= MAX_PROGRESS_LINE_CHARS) {
        handleLine(lineCarry + segment);
      }
      lineCarry = '';
      carryOverflowed = false;
      start = nl + 1;
    }
  };

  return {
    push(chunk: Buffer): void {
      feedText(decoder.write(chunk));
    },
    flush(): void {
      const rest = decoder.end();
      if (rest.length > 0) feedText(rest);
      if (!carryOverflowed && lineCarry.length > 0) {
        handleLine(lineCarry);
      }
      lineCarry = '';
      carryOverflowed = false;
      emitPending();
    },
  };
}

function throwProcessingError(signal: AbortSignal, prefix: string, error: unknown): never {
  throwIfAbortedWithContext(signal);
  throw new ToolkitError('PROCESSING_FAILED', `${prefix}: ${errorDetail(error)}.`, {
    cause: error,
  });
}

async function readBoundedOutput(
  outputPath: string,
  maxOutputBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const fh = await open(outputPath, OUTPUT_OPEN_FLAGS).catch((error) =>
    throwProcessingError(signal, 'FFmpeg produced no output', error),
  );
  try {
    throwIfAbortedWithContext(signal);
    const info = await fh
      .stat()
      .catch((error) => throwProcessingError(signal, 'Failed to stat output', error));
    if (!info.isFile()) {
      throw new ToolkitError('PROCESSING_FAILED', 'FFmpeg output is not a regular file.');
    }
    if (info.size === 0) {
      throw new ToolkitError('PROCESSING_FAILED', 'FFmpeg produced empty output.');
    }
    if (info.size > maxOutputBytes) {
      throw new ToolkitError(
        'LIMIT_EXCEEDED',
        `Output of ${info.size} bytes exceeds limit ${maxOutputBytes}.`,
        { details: { size: info.size, maxOutputBytes } },
      );
    }

    let buf = new Uint8Array(info.size);
    let totalRead = 0;
    while (totalRead < buf.length) {
      throwIfAbortedWithContext(signal);
      const toRead = Math.min(READ_CHUNK_BYTES, buf.length - totalRead);
      const { bytesRead } = await fh
        .read(buf, totalRead, toRead, totalRead)
        .catch((error) => throwProcessingError(signal, 'Failed to read output', error));
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }

    // Probe for growth past info.size without allocating or reading beyond maxOutputBytes + 1.
    while (true) {
      throwIfAbortedWithContext(signal);
      const remaining = maxOutputBytes - totalRead;
      const probeLen = Math.min(READ_CHUNK_BYTES, remaining + 1);
      const probe = new Uint8Array(probeLen);
      const { bytesRead } = await fh
        .read(probe, 0, probeLen, totalRead)
        .catch((error) => throwProcessingError(signal, 'Failed to read output', error));
      if (bytesRead === 0) break;
      if (totalRead + bytesRead > maxOutputBytes) {
        throw new ToolkitError('LIMIT_EXCEEDED', `Output exceeds limit ${maxOutputBytes}.`, {
          details: { size: totalRead + bytesRead, maxOutputBytes },
        });
      }
      const next = new Uint8Array(totalRead + bytesRead);
      next.set(buf.subarray(0, totalRead), 0);
      next.set(probe.subarray(0, bytesRead), totalRead);
      buf = next;
      totalRead += bytesRead;
    }

    if (totalRead === 0) {
      throw new ToolkitError('PROCESSING_FAILED', 'FFmpeg produced empty output.');
    }
    throwIfAbortedWithContext(signal);
    return totalRead === buf.length ? buf : buf.slice(0, totalRead);
  } finally {
    await fh.close().catch(() => {});
  }
}

function mapSpawnError(error: NodeJS.ErrnoException, ffmpegPath: string): ToolkitError {
  if (error.code === 'ENOENT') {
    return new ToolkitError(
      'ENGINE_MISSING',
      `FFmpeg binary not found at ${JSON.stringify(ffmpegPath)}.`,
      { cause: error },
    );
  }
  return new ToolkitError('PROCESSING_FAILED', `Failed to start FFmpeg: ${error.message}.`, {
    cause: error,
  });
}

export function createNodeFfmpegRunner(options: NodeFfmpegRunnerOptions = {}): FfmpegRunner {
  assertPlainObject(options, 'createNodeFfmpegRunner options');
  const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
  if (
    typeof ffmpegPath !== 'string' ||
    ffmpegPath.trim().length === 0 ||
    ffmpegPath.includes('\0')
  ) {
    throw new ToolkitError('INVALID_INPUT', 'ffmpegPath must be a non-empty string.');
  }
  const killGraceMs = options.killGraceMs ?? 2000;
  assertNonNegativeSafeInt(killGraceMs, 'killGraceMs');
  const defaults = validateRunnerDefaults(options.defaults);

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
      let dir: string | undefined;
      let child: ChildProcess | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let killStarted = false;

      const clearKillTimer = (): void => {
        if (killTimer !== undefined) {
          clearTimeout(killTimer);
          killTimer = undefined;
        }
      };

      const triggerKill = (): void => {
        if (killStarted || child === undefined) return;
        killStarted = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // Already dead.
        }
        killTimer = setTimeout(() => {
          try {
            child?.kill('SIGKILL');
          } catch {
            // Already dead.
          }
        }, killGraceMs);
        (killTimer as { unref?: () => void }).unref?.();
      };

      ctx.signal.addEventListener('abort', triggerKill, { once: true });

      try {
        const input = await toUint8Array(runOptions.input, {
          maxBytes: maxInputBytes,
          signal: ctx.signal,
        });
        throwIfAbortedWithContext(ctx.signal);

        try {
          dir = await mkdtemp(join(tmpdir(), 'leviro-media-'));
        } catch (error) {
          throwProcessingError(ctx.signal, 'Failed to create temp directory', error);
        }

        const inputPath = join(dir, `input-${randomBytes(8).toString('hex')}.${inputExt}`);
        const outputPath = join(dir, `output-${randomBytes(8).toString('hex')}.${outputExt}`);

        const args: string[] = [
          '-hide_banner',
          '-nostdin',
          ...(runOptions.onProgress ? ['-progress', 'pipe:1', '-nostats'] : []),
          '-y',
          ...substitutePlanArgs(planArgs, inputPath, outputPath, maxOutputBytes),
        ];

        try {
          await writeFile(inputPath, input, { signal: ctx.signal });
        } catch (error) {
          throwProcessingError(ctx.signal, 'Failed to write temp input', error);
        }
        throwIfAbortedWithContext(ctx.signal);

        const bytes = await new Promise<Uint8Array>((resolve, reject) => {
          const rejectIfAborted = (): boolean => {
            if (!ctx.signal.aborted) return false;
            try {
              throwIfAbortedWithContext(ctx.signal);
            } catch (abortErr) {
              reject(abortErr);
            }
            return true;
          };

          let spawned: ChildProcess;
          try {
            spawned = spawn(ffmpegPath, args, {
              shell: false,
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
            });
          } catch (error) {
            if (rejectIfAborted()) return;
            reject(mapSpawnError(error as NodeJS.ErrnoException, ffmpegPath));
            return;
          }
          child = spawned;
          if (ctx.signal.aborted) triggerKill();

          const progressParser = runOptions.onProgress
            ? createProgressParser(runOptions.onProgress)
            : undefined;
          let stderrTail = '';
          let settled = false;

          spawned.stdout?.on('data', (chunk: Buffer) => {
            progressParser?.push(chunk);
          });

          spawned.stderr?.on('data', (chunk: Buffer) => {
            const text = chunk.toString('utf8');
            if (text.length >= MAX_STDERR_BYTES) {
              stderrTail = text.slice(-MAX_STDERR_BYTES);
            } else {
              stderrTail += text;
              if (stderrTail.length > MAX_STDERR_BYTES) {
                stderrTail = stderrTail.slice(-MAX_STDERR_BYTES);
              }
            }
          });

          spawned.on('error', (error: NodeJS.ErrnoException) => {
            clearKillTimer();
            if (settled) return;
            settled = true;
            if (rejectIfAborted()) return;
            reject(mapSpawnError(error, ffmpegPath));
          });

          spawned.on('close', (code, signal) => {
            clearKillTimer();
            progressParser?.flush();
            if (settled) return;
            settled = true;
            if (rejectIfAborted()) return;

            if (code !== 0) {
              const signalNote = signal !== null ? ` (signal ${signal})` : '';
              reject(
                new ToolkitError(
                  'PROCESSING_FAILED',
                  `FFmpeg exited with code ${String(code)}${signalNote}. ${sanitizeTail(stderrTail)}`.trim(),
                  { details: { exitCode: code, signal } },
                ),
              );
              return;
            }

            readBoundedOutput(outputPath, maxOutputBytes, ctx.signal).then(resolve, (error) => {
              reject(
                isToolkitError(error)
                  ? error
                  : new ToolkitError(
                      'PROCESSING_FAILED',
                      `Failed to finalize output: ${errorDetail(error)}.`,
                      { cause: error },
                    ),
              );
            });
          });
        });
        return bytes;
      } finally {
        ctx.signal.removeEventListener('abort', triggerKill);
        clearKillTimer();
        ctx.cleanup();
        if (dir !== undefined) {
          await rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      }
    },
  };
}
