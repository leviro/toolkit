import { describe, expect, it } from 'vitest';
import { toUint8Array } from '../src/binary.js';
import { ToolkitError } from '../src/errors.js';

describe('toUint8Array', () => {
  it('passes Uint8Array through without copying', async () => {
    const input = new Uint8Array([1, 2, 3]);
    const out = await toUint8Array(input);
    expect(out).toBe(input);
  });

  it('accepts Node Buffer (Uint8Array subclass)', async () => {
    const buf = Buffer.from('hello');
    const out = await toUint8Array(buf);
    expect(out).toBe(buf);
    expect(new TextDecoder().decode(out)).toBe('hello');
  });

  it('views ArrayBuffer without copying', async () => {
    const ab = new TextEncoder().encode('abc').buffer;
    const out = await toUint8Array(ab);
    expect(out.byteLength).toBe(3);
    expect(new TextDecoder().decode(out)).toBe('abc');
  });

  it('handles non-Uint8 typed arrays and DataView with offsets', async () => {
    const ab = new ArrayBuffer(8);
    const view = new Uint16Array(ab, 2, 2); // bytes 2..5
    view[0] = 0x6162;
    const out = await toUint8Array(view);
    expect(out.byteLength).toBe(4);
    expect(out[0]).toBe(0x62); // little-endian storage
    expect(out[1]).toBe(0x61);

    const dv = new DataView(ab, 0, 2);
    const out2 = await toUint8Array(dv);
    expect(out2.byteLength).toBe(2);
  });

  it('normalizes Blob', async () => {
    const blob = new Blob(['مرحبا']);
    const out = await toUint8Array(blob);
    expect(out.byteLength).toBe(new TextEncoder().encode('مرحبا').length);
    expect(new TextDecoder().decode(out)).toBe('مرحبا');
  });

  it('rejects oversized input before reading it (LIMIT_EXCEEDED)', async () => {
    const blob = new Blob([new Uint8Array(1024)]);
    await expect(toUint8Array(blob, { maxBytes: 512 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      details: { size: 1024, maxBytes: 512 },
    });
    await expect(toUint8Array(new Uint8Array(600), { maxBytes: 512 })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
    });
  });

  it('rejects pre-aborted signals with ABORTED', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      toUint8Array(new Uint8Array([1]), { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('rejects unsupported input with INVALID_INPUT', async () => {
    await expect(toUint8Array('not binary' as unknown as Uint8Array)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(toUint8Array(42 as unknown as Uint8Array)).rejects.toBeInstanceOf(ToolkitError);
  });

  it('handles empty input', async () => {
    const out = await toUint8Array(new Uint8Array(0));
    expect(out.byteLength).toBe(0);
  });
});
