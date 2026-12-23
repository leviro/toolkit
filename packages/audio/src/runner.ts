/**
 * The engine-injection contract.
 *
 * This package deliberately ships NO FFmpeg engine: the argument builders are
 * pure, and execution belongs to a caller-provided `FfmpegRunner`. The
 * interface is structural — `@leviro/toolkit-video/node-ffmpeg` and
 * `@leviro/toolkit-video/browser-ffmpeg` satisfy it, and so does any
 * caller-owned implementation. Defining it here (instead of importing from
 * toolkit-video) keeps the audio package dependency-free and lets a browser
 * caller use one runner type everywhere.
 */
import type { BinaryInput, ProgressEvent } from '@leviro/toolkit-core';
import type { FfmpegPlan } from './args.js';

export interface FfmpegRunLimits {
  /** Reject the input before writing it (default: runner-specific). */
  maxInputBytes?: number;
  /** Reject an output larger than this (default: runner-specific). */
  maxOutputBytes?: number;
}

export interface FfmpegRunOptions {
  /** A plan from any builder in this package (tokens included). */
  plan: FfmpegPlan;
  /** The media to transcode. */
  input: BinaryInput;
  /**
   * Container extension of the input (e.g. `mp4`, `wav`). Used ONLY as a
   * file-name suffix on a runner-generated temp path; validated to
   * `/^[A-Za-z0-9]{1,5}$/` — path segments, dots, and dashes are rejected.
   */
  inputExt: string;
  /**
   * Container extension for the output when the plan does not carry one
   * (stream-copy trims). Same validation as `inputExt`.
   */
  outputExt?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: ProgressEvent) => void;
  limits?: FfmpegRunLimits;
}

/**
 * Executes one plan and returns the produced media bytes.
 *
 * Honesty contract (ported from Toolbay's `useFfmpeg.ts`): cancelling is the
 * ONLY reliable way to interrupt an in-flight transcode — a timeout alone
 * does not stop the engine. Node runners kill the child process (SIGTERM,
 * then SIGKILL after a grace period); browser runners terminate the worker,
 * which destroys the engine instance (a terminated instance is not reusable).
 */
export interface FfmpegRunner {
  run(options: FfmpegRunOptions): Promise<Uint8Array>;
}
