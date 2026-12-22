/**
 * Cancellation, progress, and timeout contracts shared by every Toolkit API.
 *
 * Honesty note (ported from Toolbay's `safe-image.ts`): a timeout never
 * interrupts an in-flight native/WASM call by itself. Synchronous JS loops
 * check the signal between units of work; native subprocess adapters kill the
 * child process; browser worker adapters terminate the worker. What this
 * module provides is the *contract* — a composed signal every layer honors.
 */

import { throwIfAborted } from './binary.js';
import { ToolkitError } from './errors.js';

export interface ProgressEvent {
  phase: 'validate' | 'decode' | 'process' | 'encode' | 'complete';
  /** 0..1 when deterministic; omitted when indeterminate. */
  ratio?: number;
  completed?: number;
  total?: number;
}

export interface ExecutionOptions<TLimits = Record<string, number>> {
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: ProgressEvent) => void;
  limits?: Partial<TLimits>;
}

export interface AbortContext {
  /** Composed signal to pass down; already includes any timeout. */
  signal: AbortSignal;
  /** Call when the operation finishes to stop the timeout timer. */
  cleanup: () => void;
}

/**
 * Compose the caller's signal with an optional timeout.
 *
 * Uses `AbortSignal.any` + `AbortSignal.timeout` (Node 20+, all evergreen
 * browsers). When the timeout fires the error carries `TIMEOUT` in its reason
 * so `throwIfAborted` can distinguish it from a caller cancellation.
 */
export function createAbortContext(options?: {
  signal?: AbortSignal;
  timeoutMs?: number;
}): AbortContext {
  const { signal, timeoutMs } = options ?? {};
  throwIfAborted(signal);

  const timeout =
    timeoutMs !== undefined && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;

  if (!timeout) return { signal: signal ?? new AbortController().signal, cleanup: () => {} };

  const composed =
    typeof AbortSignal.any === 'function'
      ? AbortSignal.any(signal ? [signal, timeout] : [timeout])
      : timeout;

  let cleanupTimer: NodeJS.Timeout | undefined;
  const cleanup = () => {
    // AbortSignal.timeout timers are GC-eligible; nothing to clear. Kept as a
    // seam for hosts where the polyfill holds a real timer.
    cleanupTimer?.unref?.();
  };

  return { signal: composed, cleanup };
}

/**
 * Check a signal, mapping a timeout reason to `TIMEOUT` instead of `ABORTED`
 * so consumers can tell "user cancelled" from "took too long".
 */
export function throwIfAbortedWithContext(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const reason = signal.reason as { name?: string } | undefined;
  const timedOut = reason?.name === 'TimeoutError';
  throw new ToolkitError(
    timedOut ? 'TIMEOUT' : 'ABORTED',
    timedOut ? 'Operation timed out.' : 'Operation aborted.',
    {
      details: { reason: signal.reason },
    },
  );
}

/** Emit a progress event, tolerating a throwing listener. */
export function reportProgress(
  onProgress: ((event: ProgressEvent) => void) | undefined,
  event: ProgressEvent,
): void {
  try {
    onProgress?.(event);
  } catch {
    // Progress is advisory; a broken listener must not fail the operation.
  }
}
