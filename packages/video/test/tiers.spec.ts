import { describe, expect, it } from 'vitest';
import {
  asMegabytes,
  FULL_TIER_MAX_BYTES,
  maxInputBytes,
  mediaTier,
  REDUCED_TIER_MAX_BYTES,
} from '../src/index.js';

describe('mediaTier (Toolbay limits.ts parity)', () => {
  it('no WebAssembly → unsupported, zero budget', () => {
    expect(mediaTier({ hasWasm: false })).toBe('unsupported');
    expect(maxInputBytes({ hasWasm: false })).toBe(0);
  });

  it('deviceMemory <= 4 GiB → reduced (absence never raises the limit)', () => {
    expect(mediaTier({ hasWasm: true, deviceMemoryGb: 4 })).toBe('reduced');
    expect(mediaTier({ hasWasm: true, deviceMemoryGb: 2 })).toBe('reduced');
    expect(mediaTier({ hasWasm: true, deviceMemoryGb: 8 })).toBe('full');
    expect(mediaTier({ hasWasm: true })).toBe('full');
  });

  it('coarse pointer → reduced (the only signal Safari gives)', () => {
    expect(mediaTier({ hasWasm: true, coarsePointer: true })).toBe('reduced');
    expect(maxInputBytes({ hasWasm: true, coarsePointer: true })).toBe(REDUCED_TIER_MAX_BYTES);
  });

  it('budgets are the Toolbay numbers', () => {
    expect(FULL_TIER_MAX_BYTES).toBe(250 * 1024 * 1024);
    expect(REDUCED_TIER_MAX_BYTES).toBe(75 * 1024 * 1024);
    expect(maxInputBytes({ hasWasm: true })).toBe(FULL_TIER_MAX_BYTES);
    expect(asMegabytes(FULL_TIER_MAX_BYTES)).toBe(250);
    // Rounded down so the stated cap is real.
    expect(asMegabytes(FULL_TIER_MAX_BYTES - 1)).toBe(249);
  });
});
