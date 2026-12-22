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
 * The timeout is a real `setTimeout` over an internal `AbortController`, not
 * `AbortSignal.timeout`: the earlier version's timer could not be cancelled,
 * so `cleanup()` was a no-op and a context cleaned up at t=0 still aborted at
 * t=timeoutMs — every caller that finished in time and then checked its own
 * signal got a phantom TIMEOUT. `cleanup()` now clears the timer (idempotently)
 * and the signal stays un-aborted forever after.
 *
 * When the timeout does fire, the abort reason is a `DOMException` named
 * `TimeoutError` so `throwIfAbortedWithContext` can distinguish it from a
 * caller cancellation (`ABORTED`).
 *
 * `timeoutMs`, when provided, must be a positive finite number. The old
 * `timeoutMs > 0` guard silently disabled the timeout for `NaN`, `-1`, and
 * `0` — a typo in a budget became "no budget at all".
 */
export function createAbortContext(options?: {
  signal?: AbortSignal;
  timeoutMs?: number;
}): AbortContext {
  const { signal, timeoutMs } = options ?? {};
  throwIfAborted(signal);

  if (timeoutMs !== undefined) {
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new ToolkitError(
        'INVALID_INPUT',
        `timeoutMs must be a positive finite number, got ${String(timeoutMs)}.`,
        { details: { timeoutMs } },
      );
    }
  }

  if (timeoutMs === undefined) {
    return { signal: signal ?? new AbortController().signal, cleanup: () => {} };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
  }, timeoutMs);
  // Node only; browsers return a number from setTimeout. A timeout must not
  // keep the process alive on its own.
  (timer as { unref?: () => void }).unref?.();

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timer);
  };

  const composed =
    typeof AbortSignal.any === 'function'
      ? signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal
      : composeWithoutAny(signal, controller);

  return { signal: composed, cleanup };
}

/**
 * Fallback for hosts without `AbortSignal.any` (pre-2023 runtimes): wire the
 * caller's abort into the timeout controller manually. The caller's reason is
 * preserved so `throwIfAbortedWithContext` still sees an `AbortError`.
 */
function composeWithoutAny(
  signal: AbortSignal | undefined,
  controller: AbortController,
): AbortSignal {
  if (!signal) return controller.signal;
  if (signal.aborted) controller.abort(signal.reason);
  else signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  return controller.signal;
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
