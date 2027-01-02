import { crc32 as zlibCrc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  assertOfficeArchive,
  assertSafeArchive,
  createStoreZip,
  DOCX_REQUIRED_ENTRIES,
  inspectZip,
  OFFICE_ARCHIVE_LIMITS,
  XLSX_REQUIRED_ENTRIES,
} from '../src/zip.js';
import { buildZip, zipBombBytes } from './helpers/zip-builder.js';

function docxLike(): Uint8Array {
  return buildZip([
    { name: '[Content_Types].xml', data: new TextEncoder().encode('<Types/>') },
    { name: 'word/document.xml', data: new TextEncoder().encode('<w:document/>') },
  ]);
}

describe('inspectZip', () => {
  it('reads the central directory', () => {
    const zip = inspectZip(docxLike());
    expect(zip).not.toBeNull();
    expect(zip!.entries.map((e) => e.name)).toEqual(['[Content_Types].xml', 'word/document.xml']);
    expect(zip!.totalUncompressed).toBe('<Types/>'.length + '<w:document/>'.length);
  });

  it('returns null for non-ZIP', () => {
    expect(inspectZip(new TextEncoder().encode('not a zip at all'))).toBeNull();
    expect(inspectZip(new Uint8Array(0))).toBeNull();
  });

  it('handles UTF-8 entry names', () => {
    const zip = inspectZip(buildZip([{ name: 'عقد/ملف.docx', data: new Uint8Array([1]) }]));
    expect(zip!.entries[0]!.name).toBe('عقد/ملف.docx');
  });
});

describe('assertSafeArchive', () => {
  it('passes a normal archive', () => {
    const result = assertSafeArchive(docxLike(), 'DOCX');
    expect(result.entries).toHaveLength(2);
  });

  it('rejects a deflate bomb by ratio (40 KB in, hundreds of MB out)', () => {
    // 256 MB of zeroes deflates to a few hundred KB: ratio far above 200.
    const bomb = zipBombBytes();
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024);
    expect(() => assertSafeArchive(bomb, 'XLSX')).toThrowError(
      expect.objectContaining({ code: 'ARCHIVE_BOMB' }),
    );
  });

  it('rejects entry-count bombs', () => {
    const many = buildZip(
      Array.from({ length: 2001 }, (_, i) => ({
        name: `f${i}.txt`,
        data: new Uint8Array([i & 0xff]),
      })),
    );
    expect(() => assertSafeArchive(many, 'ZIP')).toThrowError(
      expect.objectContaining({ code: 'ARCHIVE_BOMB' }),
    );
  });

  it('rejects a single entry over maxEntryBytes', () => {
    // 300 MB fixture: deflateRawSync + crc32 over the whole buffer. The
    // default 5s vitest timeout is tight on slower runners (measured 6.2s on
    // a loaded laptop), so this one test gets headroom.
    const zip = buildZip([{ name: 'big.bin', data: new Uint8Array(300 * 1024 * 1024) }]);
    expect(() => assertSafeArchive(zip, 'ZIP')).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  }, 30_000);

  it('rejects ZIP64 sentinel sizes', () => {
    const zip = buildZip([
      { name: 'huge.bin', data: new Uint8Array([1, 2, 3]), claimedUncompressed: 0xffffffff },
    ]);
    expect(() => assertSafeArchive(zip, 'ZIP')).toThrowError(
      expect.objectContaining({ code: 'LIMIT_EXCEEDED' }),
    );
  });

  it('rejects Zip Slip traversal paths', () => {
    for (const name of ['../escape.txt', 'a/../../escape.txt', 'dir/..\\win.txt']) {
      const zip = buildZip([{ name, data: new Uint8Array([1]) }]);
      expect(() => assertSafeArchive(zip, 'ZIP')).toThrowError(
        expect.objectContaining({ code: 'MALFORMED_INPUT' }),
      );
    }
  });

  it('rejects absolute and drive-letter paths', () => {
    for (const name of ['/etc/passwd', 'C:\\Windows\\system32\\x.dll']) {
      const zip = buildZip([{ name, data: new Uint8Array([1]) }]);
      expect(() => assertSafeArchive(zip, 'ZIP')).toThrowError(
        expect.objectContaining({ code: 'MALFORMED_INPUT' }),
      );
    }
  });

  it('rejects unreadable ZIP with MALFORMED_INPUT', () => {
    expect(() =>
      assertSafeArchive(new TextEncoder().encode('PK\x03\x04garbage'), 'DOCX'),
    ).toThrowError(expect.objectContaining({ code: 'MALFORMED_INPUT' }));
  });

  it('honors custom limits', () => {
    const zip = buildZip([{ name: 'a.txt', data: new Uint8Array(100) }]);
    expect(() =>
      assertSafeArchive(zip, 'ZIP', { ...OFFICE_ARCHIVE_LIMITS, maxRatio: 0.5 }),
    ).toThrowError(expect.objectContaining({ code: 'ARCHIVE_BOMB' }));
  });
});

describe('assertOfficeArchive', () => {
  it('accepts a well-formed DOCX', () => {
    const zip = assertOfficeArchive(docxLike(), 'DOCX', DOCX_REQUIRED_ENTRIES);
    expect(zip.entries).toHaveLength(2);
  });

  it('accepts a well-formed XLSX', () => {
    const xlsx = buildZip([
      { name: '[Content_Types].xml', data: new Uint8Array([1]) },
      { name: 'xl/workbook.xml', data: new Uint8Array([2]) },
    ]);
    expect(assertOfficeArchive(xlsx, 'XLSX', XLSX_REQUIRED_ENTRIES).entries).toHaveLength(2);
  });

  it('rejects a polyglot ZIP disguised as DOCX (missing parts)', () => {
    const jar = buildZip([
      { name: '[Content_Types].xml', data: new Uint8Array([1]) },
      { name: 'META-INF/MANIFEST.MF', data: new Uint8Array([2]) },
      { name: 'evil.class', data: new Uint8Array([3]) },
    ]);
    expect(() => assertOfficeArchive(jar, 'DOCX', DOCX_REQUIRED_ENTRIES)).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_FORMAT' }),
    );
  });

  it('runs the bomb checks before the part checks', () => {
    // A bomb that ALSO lacks the required DOCX parts: the bomb verdict must
    // win, proving part validation does not run first on an unbounded archive.
    const bomb = buildZip([
      { name: '[Content_Types].xml', data: new Uint8Array(150 * 1024 * 1024) },
      { name: 'payload.bin', data: new Uint8Array(150 * 1024 * 1024) },
    ]);
    expect(() => assertOfficeArchive(bomb, 'DOCX', DOCX_REQUIRED_ENTRIES)).toThrowError(
      expect.objectContaining({ code: 'ARCHIVE_BOMB' }),
    );
  });
});

interface ParsedStoreEntry {
  name: string;
  flags: number;
  method: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  data: Uint8Array;
}

function readZip(bytes: Uint8Array): ParsedStoreEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const eocd = bytes.byteLength - 22;
  if (view.getUint32(eocd, true) !== 0x06054b50)
    throw new Error('missing end of central directory');
  const count = view.getUint16(eocd + 8, true);
  let cursor = view.getUint32(eocd + 16, true);
  const entries: ParsedStoreEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('bad central header');
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const dosTime = view.getUint16(cursor + 12, true);
    const dosDate = view.getUint16(cursor + 14, true);
    const crc = view.getUint32(cursor + 16, true);
    const size = view.getUint32(cursor + 20, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extra = view.getUint16(cursor + 30, true);
    const comment = view.getUint16(cursor + 32, true);
    const localOff = view.getUint32(cursor + 42, true);
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    const name2 = view.getUint16(localOff + 26, true);
    const extra2 = view.getUint16(localOff + 28, true);
    const start = localOff + 30 + name2 + extra2;
    entries.push({
      name,
      flags,
      method,
      dosTime,
      dosDate,
      crc,
      data: bytes.subarray(start, start + size),
    });
    cursor += 46 + nameLen + extra + comment;
  }
  return entries;
}

describe('createStoreZip', () => {
  const enc = new TextEncoder();

  it('matches Levix store-only zip test cases (dedup, path stripping, Arabic UTF-8, CRC, store method)', () => {
    const archive = createStoreZip(
      [
        { name: 'cat.webp', data: enc.encode('cat') },
        { name: 'cat.webp', data: enc.encode('cat-2') },
        { name: '../ملصق.webp', data: enc.encode('arabic') },
      ],
      { now: new Date(2026, 0, 2, 3, 4, 5) },
    );
    const entries = readZip(archive);
    expect(entries).toHaveLength(3);
    expect(entries[0]!.name).toBe('cat.webp');
    expect(entries[1]!.name).toBe('cat-2.webp');
    expect(entries[2]!.name).toBe('ملصق.webp');
    expect(entries[0]!.method).toBe(0);
    expect((entries[2]!.flags & 0x0800) !== 0).toBe(true);
    expect(entries[2]!.data).toEqual(enc.encode('arabic'));
    expect(entries[0]!.crc).toBe(zlibCrc32(Buffer.from('cat')) >>> 0);
    expect(entries[1]!.crc).toBe(zlibCrc32(Buffer.from('cat-2')) >>> 0);
    expect(entries[2]!.crc).toBe(zlibCrc32(Buffer.from('arabic')) >>> 0);

    // DOS date/time for 2026-01-02 03:04:05 -> seconds/2 = 2
    expect(entries[0]!.dosTime).toBe((3 << 11) | (4 << 5) | 2);
    expect(entries[0]!.dosDate).toBe(((2026 - 1980) << 9) | (1 << 5) | 2);

    // Produced archive passes inspectZip and assertSafeArchive.
    const inspected = assertSafeArchive(archive, 'ZIP');
    expect(inspected.entries.map((e) => e.name)).toEqual(['cat.webp', 'cat-2.webp', 'ملصق.webp']);
  });

  it('creates a valid empty ZIP archive', () => {
    const archive = createStoreZip([]);
    expect(archive.byteLength).toBe(22);
    const inspected = inspectZip(archive);
    expect(inspected).toEqual({
      entries: [],
      totalCompressed: 0,
      totalUncompressed: 0,
      ratio: 0,
    });
  });

  it('sanitizes paths, control characters, leading dots, and long names, and honors fallbackName', () => {
    const longName = `${'أ'.repeat(200)}.webp`;
    const archive = createStoreZip(
      [
        { name: 'C:\\dir\\sub\\name\u0000\u001f.txt', data: 'ok' },
        { name: '...hidden', data: new Uint8Array([1, 2]).buffer },
        { name: '...', data: new DataView(new Uint8Array([3, 4]).buffer) },
        { name: '', data: '' },
        { name: longName, data: 'long' },
      ],
      { fallbackName: 'sticker' },
    );
    const entries = readZip(archive);
    expect(entries.map((e) => e.name)).toEqual([
      'name.txt',
      'hidden',
      'sticker',
      'sticker-2',
      'أ'.repeat(180),
    ]);
    expect(entries[0]!.data).toEqual(enc.encode('ok'));
    expect(entries[1]!.data).toEqual(new Uint8Array([1, 2]));
    expect(entries[2]!.data).toEqual(new Uint8Array([3, 4]));
  });

  it('defaults empty name fallback to "file" and deduplicates repeated collisions', () => {
    const archive = createStoreZip([
      { name: '', data: 'a' },
      { name: '...', data: 'b' },
      { name: 'file', data: 'c' },
    ]);
    expect(readZip(archive).map((e) => e.name)).toEqual(['file', 'file-2', 'file-3']);
  });

  it('rejects invalid inputs with ToolkitError(INVALID_INPUT)', () => {
    expect(() => createStoreZip('not-array' as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => createStoreZip([], null as never)).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => createStoreZip([], { now: new Date(Number.NaN) })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => createStoreZip([{ name: 'a', data: 123 as never }])).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => createStoreZip([{ name: 123 as never, data: 'x' }])).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => createStoreZip([], { fallbackName: 123 as never })).toThrowError(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});
