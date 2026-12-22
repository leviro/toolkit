/**
 * Minimal ZIP builder for adversarial fixtures — enough of the format to
 * produce bombs, Zip Slip entries, ZIP64 sentinels, and polyglots without
 * pulling a dependency into the test suite.
 */
import { deflateRawSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipSpecEntry {
  name: string;
  data: Uint8Array;
  /** Force method 8 (deflate) even for tiny payloads, or 0 (store). */
  deflate?: boolean;
  /** Override what the central directory claims (for ZIP64 sentinels). */
  claimedCompressed?: number;
  claimedUncompressed?: number;
  /** General-purpose flags (central directory), e.g. 0x08 for data descriptor. */
  flags?: number;
  /** Override the local header offset the central directory records. */
  localOffset?: number;
}

export function buildZip(entries: ZipSpecEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  const encoder = new TextEncoder();
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const useDeflate = entry.deflate ?? true;
    const data = useDeflate ? deflateRawSync(entry.data) : entry.data;
    const sumCrc = crc32(entry.data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, useDeflate ? 8 : 0, true);
    lv.setUint16(10, 0, true); // time
    lv.setUint16(12, 0x21 * 24, true); // date, arbitrary
    lv.setUint32(14, sumCrc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    chunks.push(local, data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, entry.flags ?? 0, true);
    cv.setUint16(10, useDeflate ? 8 : 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x21 * 24, true);
    cv.setUint32(16, sumCrc, true);
    cv.setUint32(20, entry.claimedCompressed ?? data.length, true);
    cv.setUint32(24, entry.claimedUncompressed ?? entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, entry.localOffset ?? offset, true);
    cd.set(nameBytes, 46);
    central.push(cd);

    offset += local.length + data.length;
  }

  const centralSize = central.reduce((a, c) => a + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + 22;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of [...chunks, ...central, eocd]) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

/** ~1 GB of zeroes compressed to a few hundred KB — a textbook deflate bomb. */
export function zipBombBytes(entries = 2): Uint8Array {
  // 150 MB per entry keeps each entry under maxEntryBytes (200 MB) and the
  // total under maxTotalBytes (400 MB), so the RATIO check is what fires.
  const payload = new Uint8Array(150 * 1024 * 1024); // zeroes deflate to ~1000:1
  return buildZip(
    Array.from({ length: entries }, (_, i) => ({
      name: `part${i}.bin`,
      data: payload,
      deflate: true,
    })),
  );
}

/** A minimal byte-accurate one-page PDF for PDF-adjacent tests. */
export function tinyPdf(): Uint8Array {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefPos = body.length;
  body += `xref\n0 4\n0000000000 65535 f \n${offsets
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

/** 30,000 × 30,000 PNG header — declares ~3.6 GB of decoded RGBA. */
export function pixelBombPng(): Uint8Array {
  const head = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(25);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, 13, true); // IHDR length
  ihdr.set([0x49, 0x48, 0x44, 0x52], 4);
  v.setUint32(8, 30000, false); // width, big-endian
  v.setUint32(12, 30000, false); // height
  ihdr[16] = 8; // bit depth
  ihdr[17] = 6; // RGBA
  // CRC omitted; sniffing only reads the magic + dimensions.
  return new Uint8Array([...head, ...ihdr]);
}
