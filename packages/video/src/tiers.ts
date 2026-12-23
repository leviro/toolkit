/**
 * Browser media-tier limits — ported from Toolbay's
 * `apps/web/src/lib/ffmpeg/limits.ts` (provenance recorded in PROVENANCE.md).
 *
 * The reasoning is Toolbay's and worth keeping: a single-threaded ffmpeg WASM
 * core runs inside the tab, so the ceiling is the browser's own WASM heap, and
 * hitting it is not a graceful failure — the tab is killed, which on mobile
 * Safari reads as the page reloading itself after the user waited minutes. The
 * input size is therefore checked BEFORE the work starts, which is the only
 * moment a useful thing can be said about it.
 *
 * The numbers are deliberately conservative and deliberately not presented as
 * measurements: ffmpeg needs input, output, and working set resident at once,
 * and the heap a browser grants varies with the device and open tabs. A limit
 * too low costs one clear message; too high costs the user their work.
 *
 * This module is pure — it takes the hints the CALLER read from the DOM
 * (`readDeviceHints` lives in `/browser-ffmpeg`). The root entry stays
 * DOM-free so Node/SEA/Android bundlers never see browser globals.
 */

/** Signals a browser may or may not expose about the device. */
export interface DeviceHints {
  /**
   * `navigator.deviceMemory`, in GiB. **Chromium-only** — Safari and Firefox do
   * not implement it. Its absence means "unknown", never "plenty", which is
   * why it only ever lowers the limit and never raises it.
   */
  deviceMemoryGb?: number;
  /** A touch-first device, via `(pointer: coarse)`. Available everywhere. */
  coarsePointer?: boolean;
  /** `WebAssembly` is a hard requirement — there is no fallback path. */
  hasWasm: boolean;
}

export type MediaTier = 'full' | 'reduced' | 'unsupported';

const MB = 1024 * 1024;

/** Desktop-class default. Roughly a 4-minute 1080p clip. */
export const FULL_TIER_MAX_BYTES = 250 * MB;

/** Phones, tablets, and any device that admits to 4 GiB or less. */
export const REDUCED_TIER_MAX_BYTES = 75 * MB;

/** Below this much reported memory, assume the reduced budget. */
export const LOW_MEMORY_GB = 4;

export function mediaTier(hints: DeviceHints): MediaTier {
  if (!hints.hasWasm) return 'unsupported';
  if (hints.deviceMemoryGb !== undefined && hints.deviceMemoryGb <= LOW_MEMORY_GB) {
    return 'reduced';
  }
  // A coarse pointer is the only signal Safari gives us, and every device that
  // has one is a device whose heap is worth being careful with.
  if (hints.coarsePointer) return 'reduced';
  return 'full';
}

export function maxInputBytes(hints: DeviceHints): number {
  switch (mediaTier(hints)) {
    case 'unsupported':
      return 0;
    case 'reduced':
      return REDUCED_TIER_MAX_BYTES;
    default:
      return FULL_TIER_MAX_BYTES;
  }
}

/** Whole megabytes, for a message. Rounded down so the stated cap is real. */
export function asMegabytes(bytes: number): number {
  return Math.floor(bytes / MB);
}
