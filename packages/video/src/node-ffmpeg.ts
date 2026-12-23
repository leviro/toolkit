/**
 * Node FFmpeg runner — executes builder plans against an EXTERNAL FFmpeg
 * binary supplied by the caller (e.g. Levix passes its checksum-pinned
 * `FFMPEG_PATH`).
 *
 * Security model:
 * - The binary is invoked with `spawn(path, args, { shell: false })` — there
 *   is no shell anywhere in this package, so argument values cannot become
 *   shell syntax.
 * - File names never come from the caller: the runner generates a temp
 *   directory and `input.<ext>`/`output.<ext>` names from `randomBytes`, and
 *   the plan tokens are substituted with those. `inputExt`/`outputExt` are
 *   validated to `/^[A-Za-z0-9]{1,5}$/` — no path separators, dots, or
 *   dashes can reach a file name.
 * - Input size is checked BEFORE the temp write; output size before the read.
 * - stderr is capped (64 KB) and only a control-character-stripped tail is
 *   surfaced in errors, so an engine log cannot blow up memory or carry
 *   control sequences into a caller's UI.
 *
 * Cancellation honesty (the Toolbay `useFfmpeg.ts` finding, ported): a
 * timeout never interrupts the engine by itself. Aborting (or a timeout —
 * which composes into the same signal) sends SIGTERM to the child and
 * SIGKILL after `killGraceMs` if it is still alive. The kill is asynchronous;
 * the promise settles once the process has actually exited.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type BinaryInput,
  createAbortContext,
  type ProgressEvent,
  ToolkitError,
  throwIfAborted,
  throwIfAbortedWithContext,
  toUint8Array,
} from '@leviro/toolkit-core';

/** Structural re-declaration of the runner contract (audio package owns the canonical doc). */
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
   * Path to the FFmpeg binary. Default `'ffmpeg'` (PATH lookup). Levix passes
   * its checksum-pinned absolute path. The binary is the CALLER's
   * responsibility — this package never bundles or downloads one, and the
   * caller satisfies the engine's GPL/LGPL obligations.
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

const EXT_PATTERN = /^[A-Za-z0-9]{1,5}$/;
const MAX_STDERR_BYTES = 64 * 1024;
const STDERR_TAIL_FOR_ERRORS = 2 * 1024;
/** Conservative defaults; servers usually want to set their own. */
const DEFAULT_MAX_INPUT_BYTES = 250 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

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

/** Strip control characters so an engine log cannot carry terminal escapes. */
function sanitizeTail(text: string): string {
  // eslint-disable-next-line no-control-regex -- deliberately matching control chars
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').slice(-STDERR_TAIL_FOR_ERRORS);
}

export function createNodeFfmpegRunner(options: NodeFfmpegRunnerOptions = {}): FfmpegRunner {
  const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
  const killGraceMs = options.killGraceMs ?? 2000;
  if (typeof killGraceMs !== 'number' || !Number.isFinite(killGraceMs) || killGraceMs < 0) {
    throw new ToolkitError(
      'INVALID_INPUT',
      `killGraceMs must be a non-negative number, got ${String(killGraceMs)}.`,
    );
  }
  const defaults = options.defaults ?? {};

  return {
    async run(runOptions: FfmpegRunOptions): Promise<Uint8Array> {
      throwIfAborted(runOptions.signal);
      const inputExt = validateExt(runOptions.inputExt, 'inputExt');
      const planExt = runOptions.plan.outputExt;
      const outputExt = validateExt(planExt ?? runOptions.outputExt ?? inputExt, 'outputExt');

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

      const dir = await mkdtemp(join(tmpdir(), 'leviro-media-'));
      const inputPath = join(dir, `input-${randomBytes(8).toString('hex')}.${inputExt}`);
      const outputPath = join(dir, `output-${randomBytes(8).toString('hex')}.${outputExt}`);

      let child: ReturnType<typeof spawn> | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const abortListener = (): void => {
        // SIGTERM first — FFmpeg handles it and flushes; SIGKILL only if the
        // engine is wedged. Both are asynchronous; the promise settles on exit.
        child?.kill('SIGTERM');
        if (killTimer === undefined) {
          killTimer = setTimeout(() => {
            try {
              child?.kill('SIGKILL');
            } catch {
              // Already dead.
            }
          }, killGraceMs);
          (killTimer as { unref?: () => void }).unref?.();
        }
      };
      ctx.signal.addEventListener('abort', abortListener, { once: true });

      const args: string[] = [
        '-hide_banner',
        '-nostdin',
        ...(runOptions.onProgress ? ['-progress', 'pipe:1', '-nostats'] : []),
        '-y',
        '-i',
        inputPath,
        ...runOptions.plan.args.map((arg) =>
          arg === '%input%' ? inputPath : arg === '%output%' ? outputPath : arg,
        ),
      ];

      try {
        await writeFile(inputPath, input);
        throwIfAbortedWithContext(ctx.signal);

        const bytes = await new Promise<Uint8Array>((resolve, reject) => {
          child = spawn(ffmpegPath, args, {
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
          });

          let stderrTail = '';
          let stderrBytes = 0;
          let settled = false;

          child.stdout?.on('data', (chunk: Buffer) => {
            // Progress lines only; cap so a chatty engine cannot grow memory.
            if (chunk.length > 64 * 1024) return;
            const text = chunk.toString('utf8');
            for (const line of text.split('\n')) {
              const match = /^out_time_ms=(\d+)$/.exec(line.trim());
              if (match?.[1] !== undefined) {
                const seconds = Number(match[1]) / 1_000_000;
                try {
                  runOptions.onProgress?.({ phase: 'process', completed: seconds });
                } catch {
                  // Progress is advisory.
                }
              }
            }
          });

          child.stderr?.on('data', (chunk: Buffer) => {
            stderrBytes += chunk.length;
            if (stderrBytes <= MAX_STDERR_BYTES) {
              stderrTail += chunk.toString('utf8');
              if (stderrTail.length > MAX_STDERR_BYTES) {
                stderrTail = stderrTail.slice(-MAX_STDERR_BYTES);
              }
            }
          });

          child.on('error', (error: NodeJS.ErrnoException) => {
            if (settled) return;
            settled = true;
            if (error.code === 'ENOENT') {
              reject(
                new ToolkitError(
                  'ENGINE_MISSING',
                  `FFmpeg binary not found at ${JSON.stringify(ffmpegPath)}. Provide an installed binary via createNodeFfmpegRunner({ ffmpegPath }).`,
                  { cause: error },
                ),
              );
            } else {
              reject(
                new ToolkitError('PROCESSING_FAILED', `Failed to start FFmpeg: ${error.message}.`, {
                  cause: error,
                }),
              );
            }
          });

          child.on('close', (code) => {
            if (settled) return;
            settled = true;
            ctx.cleanup();
            if (ctx.signal.aborted) {
              // Maps to ABORTED (caller cancel) or TIMEOUT (budget) via the
              // core's single reason→code mapping.
              try {
                throwIfAbortedWithContext(ctx.signal);
              } catch (error) {
                reject(error);
              }
              return;
            }
            if (code !== 0) {
              reject(
                new ToolkitError(
                  'PROCESSING_FAILED',
                  `FFmpeg exited with code ${String(code)}. ${sanitizeTail(stderrTail)}`.trim(),
                  { details: { exitCode: code } },
                ),
              );
              return;
            }
            (async () => {
              try {
                throwIfAbortedWithContext(ctx.signal);
                const info = await stat(outputPath);
                if (info.size > maxOutputBytes) {
                  throw new ToolkitError(
                    'LIMIT_EXCEEDED',
                    `Output of ${info.size} bytes exceeds the limit of ${maxOutputBytes} bytes.`,
                    { details: { size: info.size, maxOutputBytes } },
                  );
                }
                const buffer = await readFile(outputPath);
                throwIfAbortedWithContext(ctx.signal);
                resolve(new Uint8Array(buffer));
              } catch (error) {
                reject(error);
              }
            })();
          });
        });
        return bytes;
      } finally {
        ctx.signal.removeEventListener('abort', abortListener);
        if (killTimer !== undefined) clearTimeout(killTimer);
        ctx.cleanup();
        await rm(dir, { recursive: true, force: true }).catch(() => {
          // Best-effort cleanup; a leftover temp dir must not mask the result.
        });
      }
    },
  };
}
