/**
 * Residual-finding regressions (second hardening pass):
 * 3. ZIP bounds/consistency + raw DataView RangeError leakage.
 * 4. Unified timeout mapping across every core API.
 */
import { describe, expect, it } from 'vitest';
import { throwIfAborted, toUint8Array } from '../src/binary.js';
import { createAbortContext, throwIfAbortedWithContext } from '../src/execution.js';
import { assertSafeArchive, inspectZip, OFFICE_ARCHIVE_LIMITS } from '../src/zip.js';
import { buildZip } from './helpers/zip-builder.js';

const enc = new TextEncoder();

describe('inspectZip — RangeError leakage and EOCD consistency', () => {
  it('an empty-CD offset near EOF returns null, not a raw RangeError', () => {
    // 64-byte buffer, EOCD at 42, directory offset pointing 2 bytes before
    // EOF. The old code read getUint32(62) on the empty-CD path and threw
    // RangeError: Offset is outside the bounds of the DataView.
    const buf = new Uint8Array(64);
    const view = new DataView(buf.buffer);
    const eocd = 64 - 22;
    view.setUint32(eocd, 0x06054b50, true);
    view.setUint16(eocd + 8, 0, true);
    view.setUint16(eocd + 10, 0, true);
    view.setUint32(eocd + 12, 0, true);
    view.setUint32(eocd + 16, 62, true); // len - 2
    expect(inspectZip(buf)).toBeNull();
  });

  it('a central directory overlapping the EOCD is rejected', () => {
    // Directory claims 60 bytes starting at 30; the EOCD sits at 78. 30+60
    // = 90 fits in the 100-byte file but overlaps the EOCD record — the
    // directory cannot extend past the record that describes it.
    const buf = new Uint8Array(100);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 0x04034b50, true); // local sig at 0
    const eocd = 100 - 22;
    view.setUint32(eocd, 0x06054b50, true);
    view.setUint16(eocd + 8, 1, true);
    view.setUint16(eocd + 10, 1, true);
    view.setUint32(eocd + 12, 60, true); // directory size — overlaps EOCD
    view.setUint32(eocd + 16, 30, true); // CD at 30
    const cv = new DataView(buf.buffer, 30);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(28, 1, true); // name len 1
    cv.setUint32(42, 0, true); // local offset 0
    buf[76] = 0x61; // 'a' at CD+46
    expect(inspectZip(buf)).toBeNull();
  });

  it('a well-formed archive still inspects (directory ends exactly at the EOCD)', () => {
    const zip = buildZip([
      { name: 'a.txt', data: enc.encode('hi') },
      { name: 'b.txt', data: enc.encode('yo') },
    ]);
    const inspected = inspectZip(zip);
    expect(inspected).not.toBeNull();
    expect(inspected!.entries.length).toBe(2);
  });

  it('assertSafeArchive maps the malformed cases to MALFORMED_INPUT, never RangeError', () => {
    const buf = new Uint8Array(64);
    const view = new DataView(buf.buffer);
    const eocd = 64 - 22;
    view.setUint32(eocd, 0x06054b50, true);
    view.setUint32(eocd + 16, 62, true);
    expect(() => assertSafeArchive(buf, 'docx')).toThrowError(
      expect.objectContaining({ code: 'MALFORMED_INPUT' }),
    );
  });

  it('fuzz: random EOCD-field mutations never throw, always return null or an inspection', () => {
    // Deterministic PRNG. Every mutation keeps the EOCD signature so the
    // parser gets past findEocd and into the field reads that used to throw.
    let seed = 0xc0ffee;
    const rand = (): number => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let iter = 0; iter < 3000; iter++) {
      const len = 22 + Math.floor(rand() * 200);
      const buf = new Uint8Array(len);
      const view = new DataView(buf.buffer);
      const eocd = len - 22 - Math.floor(rand() * 40);
      if (eocd < 0) continue;
      for (let i = 0; i < len; i++) buf[i] = Math.floor(rand() * 256);
      view.setUint32(eocd, 0x06054b50, true);
      view.setUint16(eocd + 8, Math.floor(rand() * 0x10000), true);
      view.setUint16(eocd + 10, Math.floor(rand() * 0x10000), true);
      view.setUint32(eocd + 12, Math.floor(rand() * 0x100000000), true);
      view.setUint32(eocd + 16, Math.floor(rand() * 0x100000000), true);
      let result: unknown;
      expect(() => {
        result = inspectZip(buf);
      }, `iter ${iter}`).not.toThrow();
      expect(result === null || Array.isArray((result as { entries: unknown }).entries)).toBe(true);
    }
  });
});

describe('inspectZip — consumed central-directory bytes vs declared size', () => {
  const twoEntryZip = (): Uint8Array =>
    buildZip([
      { name: 'a.txt', data: enc.encode('hi') },
      { name: 'b.txt', data: enc.encode('yo') },
    ]);

  it('a non-empty directory declaring zero size is rejected', () => {
    // entryCount stays 2 while the directory size field says zero: two
    // records that claim room for none of their own bytes. The old check
    // only bounded the directory by the EOCD position (offset + 0 ≤ eocd
    // always passes) and inspected the archive as if nothing were wrong.
    const zip = twoEntryZip();
    const view = new DataView(zip.buffer);
    const eocd = zip.length - 22;
    view.setUint32(eocd + 12, 0, true); // directory size — zero
    expect(inspectZip(zip)).toBeNull();
    expect(() => assertSafeArchive(zip, 'docx')).toThrowError(
      expect.objectContaining({ code: 'MALFORMED_INPUT' }),
    );
  });

  it('entries that overflow the declared directory size are rejected', () => {
    // The walk reads both central records (46 + name bytes each); the EOCD
    // declares 10 bytes fewer than they consume, so the last bytes read
    // belong to a directory that does not own them.
    const zip = twoEntryZip();
    const view = new DataView(zip.buffer);
    const eocd = zip.length - 22;
    const declared = view.getUint32(eocd + 12, true);
    view.setUint32(eocd + 12, declared - 10, true);
    expect(inspectZip(zip)).toBeNull();
  });

  it('a directory declaring more bytes than its entries consume is rejected', () => {
    // Raw fixture: one central record of exactly 50 bytes (46 + 4-byte
    // name) at offset 30; the EOCD declares 60. The walk ends at
    // directoryOffset + 50 — the 10 declared-but-unconsumed bytes belong to
    // no entry. directoryOffset + 60 = 90 still fits before the EOCD at
    // 178, so the old EOCD-position check accepted it.
    const buf = new Uint8Array(200);
    const view = new DataView(buf.buffer);
    view.setUint32(0, 0x04034b50, true); // local sig at 0
    const eocd = 200 - 22;
    view.setUint32(eocd, 0x06054b50, true);
    view.setUint16(eocd + 8, 1, true); // entries on this disk
    view.setUint16(eocd + 10, 1, true); // total entries
    view.setUint32(eocd + 12, 60, true); // directory size — 10 bytes of padding
    view.setUint32(eocd + 16, 30, true); // CD at 30
    const cv = new DataView(buf.buffer, 30);
    cv.setUint32(0, 0x02014b50, true); // central sig
    cv.setUint16(28, 4, true); // name len 4
    cv.setUint32(42, 0, true); // local offset 0
    buf.set(enc.encode('test'), 76); // name at CD + 46
    expect(inspectZip(buf)).toBeNull();
  });

  it('an exact-size directory — consumed bytes equal to the declared size — still inspects', () => {
    // The negative checks above must not reject the conforming shape: a
    // walk that ends exactly at directoryOffset + directorySize.
    const zip = twoEntryZip();
    const inspected = inspectZip(zip);
    expect(inspected).not.toBeNull();
    expect(inspected!.entries.length).toBe(2);
  });
});

describe('timeout mapping — unified across every core API', () => {
  const timeoutSignal = (): AbortSignal => {
    const controller = new AbortController();
    controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    return controller.signal;
  };

  it('toUint8Array maps a TimeoutError signal to TIMEOUT, not ABORTED', async () => {
    await expect(toUint8Array(new Uint8Array(4), { signal: timeoutSignal() })).rejects.toThrowError(
      expect.objectContaining({ code: 'TIMEOUT' }),
    );
    // The Blob path checks the signal again after the await; same mapping.
    if (typeof Blob !== 'undefined') {
      const blob = new Blob([new Uint8Array(4)]);
      await expect(toUint8Array(blob, { signal: timeoutSignal() })).rejects.toThrowError(
        expect.objectContaining({ code: 'TIMEOUT' }),
      );
    }
  });

  it('a real createAbortContext timeout surfaces as TIMEOUT through toUint8Array', async () => {
    const ctx = createAbortContext({ timeoutMs: 20 });
    await new Promise((r) => setTimeout(r, 60));
    await expect(toUint8Array(new Uint8Array(4), { signal: ctx.signal })).rejects.toThrowError(
      expect.objectContaining({ code: 'TIMEOUT' }),
    );
    ctx.cleanup();
  });

  it('a plain caller abort still maps to ABORTED everywhere', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      toUint8Array(new Uint8Array(4), { signal: controller.signal }),
    ).rejects.toThrowError(expect.objectContaining({ code: 'ABORTED' }));
    expect(() => throwIfAborted(controller.signal)).toThrowError(
      expect.objectContaining({ code: 'ABORTED' }),
    );
    expect(() => throwIfAbortedWithContext(controller.signal)).toThrowError(
      expect.objectContaining({ code: 'ABORTED' }),
    );
  });

  it('throwIfAborted and throwIfAbortedWithContext agree on a timeout reason', () => {
    const signal = timeoutSignal();
    expect(() => throwIfAborted(signal)).toThrowError(expect.objectContaining({ code: 'TIMEOUT' }));
    expect(() => throwIfAbortedWithContext(signal)).toThrowError(
      expect.objectContaining({ code: 'TIMEOUT' }),
    );
  });

  it('archive limits validation is untouched by the mapping change', () => {
    const zip = buildZip([{ name: 'a.txt', data: enc.encode('hi') }]);
    expect(() =>
      assertSafeArchive(zip, 'docx', { ...OFFICE_ARCHIVE_LIMITS, maxRatio: 0 }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});
