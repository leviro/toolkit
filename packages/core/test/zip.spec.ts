import { describe, expect, it } from 'vitest';
import {
  assertOfficeArchive,
  assertSafeArchive,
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
