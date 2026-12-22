import { describe, expect, it } from 'vitest';
import type { ProgressEvent } from '../src/execution.js';
import { createAbortContext, reportProgress, throwIfAbortedWithContext } from '../src/execution.js';

describe('createAbortContext', () => {
  it('returns the caller signal when no timeout', () => {
    const controller = new AbortController();
    const ctx = createAbortContext({ signal: controller.signal });
    expect(ctx.signal).toBe(controller.signal);
    ctx.cleanup();
  });

  it('produces a signal that fires on timeout', async () => {
    const ctx = createAbortContext({ timeoutMs: 20 });
    await new Promise((r) => setTimeout(r, 60));
    expect(ctx.signal.aborted).toBe(true);
    ctx.cleanup();
  });

  it('propagates caller abort into the composed signal', () => {
    const controller = new AbortController();
    const ctx = createAbortContext({ signal: controller.signal, timeoutMs: 10_000 });
    controller.abort();
    expect(ctx.signal.aborted).toBe(true);
    ctx.cleanup();
  });

  it('throws immediately on a pre-aborted signal', () => {
    const controller = new AbortController();
    controller.abort();
    expect(() => createAbortContext({ signal: controller.signal })).toThrowError(
      expect.objectContaining({ code: 'ABORTED' }),
    );
  });
});

describe('throwIfAbortedWithContext', () => {
  it('maps a timeout signal to TIMEOUT', () => {
    const controller = new AbortController();
    controller.abort(new DOMException('timed out', 'TimeoutError'));
    expect(() => throwIfAbortedWithContext(controller.signal)).toThrowError(
      expect.objectContaining({ code: 'TIMEOUT' }),
    );
  });

  it('maps a plain abort to ABORTED', () => {
    const controller = new AbortController();
    controller.abort();
    expect(() => throwIfAbortedWithContext(controller.signal)).toThrowError(
      expect.objectContaining({ code: 'ABORTED' }),
    );
  });

  it('passes when not aborted or absent', () => {
    expect(() => throwIfAbortedWithContext()).not.toThrow();
    expect(() => throwIfAbortedWithContext(new AbortController().signal)).not.toThrow();
  });
});

describe('reportProgress', () => {
  it('delivers events', () => {
    const seen: ProgressEvent[] = [];
    reportProgress((e) => seen.push(e), { phase: 'process', ratio: 0.5 });
    expect(seen).toEqual([{ phase: 'process', ratio: 0.5 }]);
  });

  it('tolerates a throwing listener and a missing listener', () => {
    expect(() =>
      reportProgress(
        () => {
          throw new Error('listener bug');
        },
        { phase: 'complete' },
      ),
    ).not.toThrow();
    expect(() => reportProgress(undefined, { phase: 'complete' })).not.toThrow();
  });
});
