import { describe, expect, it } from 'vitest';
import { toUint8Array } from '../src/binary.js';
import { createAbortContext, throwIfAbortedWithContext } from '../src/execution.js';
import { assertSafeArchive, inspectZip, OFFICE_ARCHIVE_LIMITS } from '../src/zip.js';
import { buildZip } from './helpers/zip-builder.js';

const enc = new TextEncoder();

describe('createAbortContext — hardening', () => {
  it('cleanup stops the timeout: a cleaned context never aborts', async () => {
    const ctx = createAbortContext({ timeoutMs: 30 });
    ctx.cleanup();
    await new Promise((r) => setTimeout(r, 80));
    expect(ctx.signal.aborted).toBe(false);
  });

  it('cleanup is idempotent', () => {
    const ctx = createAbortContext({ timeoutMs: 1000 });
    ctx.cleanup();
    ctx.cleanup();
  });

  it('an uncleaned context still times out, mapped to TIMEOUT', async () => {
    const ctx = createAbortContext({ timeoutMs: 20 });
    await new Promise((r) => setTimeout(r, 60));
    expect(ctx.signal.aborted).toBe(true);
    expect(() => throwIfAbortedWithContext(ctx.signal)).toThrowError(
      expect.objectContaining({ code: 'TIMEOUT' }),
    );
    ctx.cleanup();
  });

  it('a caller abort maps to ABORTED, not TIMEOUT', () => {
    const controller = new AbortController();
    const ctx = createAbortContext({ signal: controller.signal, timeoutMs: 5000 });
    controller.abort();
    expect(() => throwIfAbortedWithContext(ctx.signal)).toThrowError(
      expect.objectContaining({ code: 'ABORTED' }),
    );
    ctx.cleanup();
  });

  it('rejects invalid timeoutMs instead of silently disabling the timeout', () => {
    for (const bad of [NaN, Infinity, -1, 0, -0.5]) {
      expect(() => createAbortContext({ timeoutMs: bad }), String(bad)).toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
  });

  it('accepts the no-timeout form', () => {
    const ctx = createAbortContext();
    expect(ctx.signal.aborted).toBe(false);
    ctx.cleanup();
  });
});

describe('toUint8Array — invalid limits', () => {
  it('rejects NaN/negative/zero maxBytes instead of treating them as unlimited', async () => {
    const buf = new Uint8Array(10);
    for (const bad of [NaN, Infinity, -1, 0]) {
      await expect(toUint8Array(buf, { maxBytes: bad }), String(bad)).rejects.toThrowError(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    }
  });

  it('still enforces a valid maxBytes', async () => {
    await expect(toUint8Array(new Uint8Array(100), { maxBytes: 50 })).rejects.toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });
});

describe('assertSafeArchive — invalid limits', () => {
  const zip = buildZip([{ name: 'a.txt', data: enc.encode('hi') }]);

  it('rejects NaN/negative limits instead of silently passing everything', () => {
    const bad = { ...OFFICE_ARCHIVE_LIMITS, maxRatio: NaN };
    expect(() => assertSafeArchive(zip, 'docx', bad)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() =>
      assertSafeArchive(zip, 'docx', { ...OFFICE_ARCHIVE_LIMITS, maxEntries: -1 }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});

describe('inspectZip — structural validation', () => {
  it('rejects a central directory offset past the end of the buffer', () => {
    const zip = buildZip([{ name: 'a.txt', data: enc.encode('hi') }]);
    const view = new DataView(zip.buffer);
    // EOCD lives at the end; overwrite its directory-offset field.
    const eocd = zip.length - 22;
    view.setUint32(eocd + 16, 999_999, true);
    expect(inspectZip(zip)).toBeNull();
  });

  it('rejects an EOCD whose recorded directory size overruns the file', () => {
    const zip = buildZip([{ name: 'a.txt', data: enc.encode('hi') }]);
    const view = new DataView(zip.buffer);
    const eocd = zip.length - 22;
    view.setUint32(eocd + 12, 999_999, true); // directory size field
    expect(inspectZip(zip)).toBeNull();
  });

  it('rejects entries whose local header offset points at garbage', () => {
    const zip = buildZip([
      { name: 'a.txt', data: enc.encode('hi'), localOffset: 0 },
      { name: 'b.txt', data: enc.encode('yo') },
    ]);
    // Entry 0's local offset now points into the first local header only if
    // it is 0 — which it is; point it somewhere structurally wrong instead.
    const view = new DataView(zip.buffer);
    const eocd = zip.length - 22;
    const dirOffset = view.getUint32(eocd + 16, true);
    view.setUint32(dirOffset + 42, dirOffset + 5, true); // mid central-header bytes
    expect(inspectZip(zip)).toBeNull();
  });

  it('rejects a local header offset past the end of the buffer', () => {
    const zip = buildZip([{ name: 'a.txt', data: enc.encode('hi'), localOffset: 0 }]);
    const view = new DataView(zip.buffer);
    const eocd = zip.length - 22;
    const dirOffset = view.getUint32(eocd + 16, true);
    view.setUint32(dirOffset + 42, zip.length + 100, true);
    expect(inspectZip(zip)).toBeNull();
  });

  it('rejects an empty central directory that does not sit at the EOCD', () => {
    const zip = buildZip([]);
    const view = new DataView(zip.buffer);
    // Empty archive: EOCD at 0, directory offset field at byte 16.
    expect(view.getUint32(16, true)).toBe(0);
    view.setUint32(16, 3, true); // junk offset inside the 22-byte EOCD itself
    expect(inspectZip(zip)).toBeNull();
  });

  it('accepts a well-formed archive and exposes the data-descriptor flag', () => {
    const zip = buildZip([
      { name: 'a.txt', data: enc.encode('hi') },
      { name: 'streamed.bin', data: enc.encode('x'.repeat(100)), flags: 0x08 },
    ]);
    const inspected = inspectZip(zip);
    expect(inspected).not.toBeNull();
    expect(inspected!.entries[0]!.hasDataDescriptor).toBe(false);
    expect(inspected!.entries[1]!.hasDataDescriptor).toBe(true);
  });

  it('a lying data-descriptor archive passes inspection — the trust model, pinned', () => {
    // Flag bit 3 with zeroed central-directory sizes: a real inflater would
    // emit hundreds of MB, but inspection only sees the declared zeros. This
    // is the documented metadata-vs-decompression boundary, not a bug.
    const zip = buildZip([
      {
        name: 'word/document.xml',
        data: enc.encode('y'.repeat(50_000_000)),
        flags: 0x08,
        claimedCompressed: 0,
        claimedUncompressed: 0,
      },
    ]);
    const zip2 = buildZip([
      {
        name: 'word/document.xml',
        data: enc.encode('y'.repeat(50_000_000)),
        flags: 0x08,
        claimedCompressed: 0,
        claimedUncompressed: 0,
      },
    ]);
    // The builder deflates 50 MB of 'y' to a few dozen KB; the claim is 0.
    const inspected = inspectZip(zip2)!;
    expect(inspected.totalUncompressed).toBe(0);
    expect(inspected.entries[0]!.hasDataDescriptor).toBe(true);
    expect(zip.length).toBe(zip2.length);
    // And assertSafeArchive accepts it on the declared numbers:
    const result = assertSafeArchive(zip2, 'docx');
    expect(result.totalUncompressed).toBe(0);
  });
});
