/**
 * `/qr` — real-engine tests against the installed `qrcode` devDep (MIT), the
 * honest ECC step-down reporting, payload caps, and typed ENGINE_MISSING when
 * the optional peer is absent (simulated with a throwing module mock).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_QR_PAYLOAD_BYTES,
  QR_ECC_LEVELS,
  qrDataUrl,
  qrMatrix,
  qrSvg,
  weakerEcc,
} from '../src/qr/generate.js';

// Duck-typed on purpose: these tests re-import the module after
// vi.resetModules(), so its ToolkitError comes from a DIFFERENT module
// instance than the one this file imported — instanceof/brand checks across
// the copies fail even though the error is exactly the typed one.
async function codeOf(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    return typeof code === 'string' ? code : `NON_TOOLKIT: ${String(e)}`;
  }
}

afterEach(() => {
  vi.doUnmock('qrcode');
  vi.resetModules();
});

describe('qr — real engine (qrcode devDep)', () => {
  it('encodes a matrix with finder patterns at the corners', async () => {
    const { result, ecc, requestedEcc, droppedTo } = await qrMatrix('https://leviro.dev');
    expect(result[0]?.length).toBe(result.length); // square matrix
    expect(result.length).toBeGreaterThanOrEqual(21); // version ≥ 1
    expect(ecc).toBe('M'); // default
    expect(requestedEcc).toBe('M');
    expect(droppedTo).toBeNull();
    // top-left finder pattern: 7×7 with a dark ring and dark centre
    const finder = [
      [1, 1, 1, 1, 1, 1, 1],
      [1, 0, 0, 0, 0, 0, 1],
      [1, 0, 1, 1, 1, 0, 1],
      [1, 0, 1, 1, 1, 0, 1],
      [1, 0, 1, 1, 1, 0, 1],
      [1, 0, 0, 0, 0, 0, 1],
      [1, 1, 1, 1, 1, 1, 1],
    ];
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        expect(result[y]?.[x]).toBe(finder[y]?.[x] === 1);
      }
    }
  });

  it('is deterministic — same text, same matrix', async () => {
    const a = (await qrMatrix('Leviro')).result;
    const b = (await qrMatrix('Leviro')).result;
    expect(a).toEqual(b);
  });

  it('renders SVG and a base64 SVG data URL', async () => {
    const svg = (await qrSvg('hello')).result;
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');
    const dataUrl = (await qrDataUrl('hello')).result;
    expect(dataUrl.startsWith('data:image/svg+xml;base64,')).toBe(true);
    const decoded = Buffer.from(
      dataUrl.slice('data:image/svg+xml;base64,'.length),
      'base64',
    ).toString('utf8');
    expect(decoded).toBe(svg);
  });

  it('svg colors are hex-validated before interpolation', async () => {
    expect(await codeOf(() => qrSvg('x', { dark: 'red' }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => qrSvg('x', { dark: { toString: () => '#000000' } as never }))).toBe(
      'INVALID_INPUT',
    );
    expect(await codeOf(() => qrSvg('x', { dark: '#000000"><script>' }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => qrSvg('x', { margin: -1 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => qrSvg('x', { width: 5 }))).toBe('INVALID_INPUT');
    const styled = (await qrSvg('x', { dark: '#123456', light: '#ffffff', margin: 0 })).result;
    expect(styled).toContain('#123456');
  });

  it('enforces the 2953-byte capacity with a typed LIMIT_EXCEEDED', async () => {
    expect(MAX_QR_PAYLOAD_BYTES).toBe(2953);
    expect(await codeOf(() => qrMatrix('a'.repeat(MAX_QR_PAYLOAD_BYTES + 1)))).toBe(
      'LIMIT_EXCEEDED',
    );
    expect(await codeOf(() => qrMatrix(''))).toBe('INVALID_INPUT');
    // just under the cap is accepted at some level
    expect(await codeOf(() => qrMatrix('a'.repeat(2900)))).toBeNull();
  });

  it('ECC step-down is reported honestly', async () => {
    // 2000 bytes cannot fit at H (max ~1273) — the level must step down and
    // the outcome must say so instead of silently weakening.
    const outcome = await qrMatrix('a'.repeat(2000), { ecc: 'H' });
    expect(outcome.requestedEcc).toBe('H');
    expect(outcome.droppedTo).not.toBeNull();
    expect(outcome.ecc).toBe(outcome.droppedTo);
    expect(QR_ECC_LEVELS).toEqual(['L', 'M', 'Q', 'H']);
    expect(outcome.ecc).not.toBe('H');
  });

  it('weakerEcc walks H→Q→M→L→null', () => {
    expect(weakerEcc('H')).toBe('Q');
    expect(weakerEcc('Q')).toBe('M');
    expect(weakerEcc('M')).toBe('L');
    expect(weakerEcc('L')).toBeNull();
  });

  it('rejects an unknown ECC level', async () => {
    expect(await codeOf(() => qrMatrix('x', { ecc: 'S' as never }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => qrMatrix('x', { version: 0 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => qrMatrix('x', { version: 41 }))).toBe('INVALID_INPUT');
  });
});

describe('qr — missing engine', () => {
  it('a missing qrcode peer is a typed ENGINE_MISSING, not an import-time crash', async () => {
    vi.resetModules();
    vi.doMock('qrcode', () => {
      throw new Error("Cannot find module 'qrcode'");
    });
    const mod = await import('../src/qr/generate.js');
    expect(await codeOf(() => mod.qrMatrix('x'))).toBe('ENGINE_MISSING');
    expect(await codeOf(() => mod.qrSvg('x'))).toBe('ENGINE_MISSING');
    expect(await codeOf(() => mod.qrDataUrl('x'))).toBe('ENGINE_MISSING');
  });

  it('input validation happens BEFORE the engine loads', async () => {
    vi.resetModules();
    vi.doMock('qrcode', () => {
      throw new Error('no engine here');
    });
    const mod = await import('../src/qr/generate.js');
    // Empty payload is the caller's bug even with no engine installed.
    expect(await codeOf(() => mod.qrMatrix(''))).toBe('INVALID_INPUT');
    expect(await codeOf(() => mod.qrMatrix(null as never))).toBe('INVALID_INPUT');
    expect(await codeOf(() => mod.qrMatrix('hello', { version: 99 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => mod.qrSvg('hello', { version: 99 }))).toBe('INVALID_INPUT');
    expect(await codeOf(() => mod.qrMatrix('hello', null as never))).toBe('INVALID_INPUT');
    expect(await codeOf(() => mod.qrSvg('hello', null as never))).toBe('INVALID_INPUT');
    expect(await codeOf(() => mod.qrDataUrl('hello', null as never))).toBe('INVALID_INPUT');
    const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
    try {
      expect(await codeOf(() => mod.qrMatrix('x'.repeat(3000)))).toBe('LIMIT_EXCEEDED');
      expect(encodeSpy).not.toHaveBeenCalled();
    } finally {
      encodeSpy.mockRestore();
    }
  });
});
