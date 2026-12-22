#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
/**
 * Deterministic adversarial fixture generator.
 *
 * Writes the fixture corpus to fixtures/adversarial/out/. Tests generate
 * their own fixtures in-process (see packages/core/test/helpers); this
 * script exists so CI, benchmarks, and manual probes use byte-identical
 * files, and so no opaque binary blobs are ever committed.
 *
 * Run: node fixtures/adversarial/generate.mjs
 */
import { deflateRawSync } from 'node:zlib';

const OUT = join(import.meta.dirname, 'out');
mkdirSync(OUT, { recursive: true });

const enc = new TextEncoder();

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = entry.deflate === false ? entry.data : deflateRawSync(entry.data);
    const sum = crc32(entry.data);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, entry.deflate === false ? 0 : 8, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    chunks.push(local, data);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, entry.deflate === false ? 0 : 8, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, entry.claimedCompressed ?? data.length, true);
    cv.setUint32(24, entry.claimedUncompressed ?? entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    central.push(cd);
    offset += local.length + data.length;
  }
  const centralSize = central.reduce((a, c) => a + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let cur = 0;
  for (const c of [...chunks, ...central, eocd]) {
    out.set(c, cur);
    cur += c.length;
  }
  return out;
}

const files = {};

// 1. Deflate bomb: 256 MB of zeroes, one entry. ~1000:1.
files['bomb-256mb.bin'] = buildZip([
  { name: 'payload.bin', data: new Uint8Array(256 * 1024 * 1024) },
]);

// 2. Zip Slip.
files['zipslip.bin'] = buildZip([
  { name: '../../etc/passwd', data: enc.encode('root:x:0:0') },
  { name: 'ok.txt', data: enc.encode('fine') },
]);

// 3. ZIP64 sentinel sizes in the 32-bit fields.
files['zip64.bin'] = buildZip([
  { name: 'huge.bin', data: new Uint8Array([1, 2, 3, 4]), claimedUncompressed: 0xffffffff },
]);

// 4. Polyglot: ZIP carrying JAR parts, extension lies as .docx.
files['polyglot-docx.bin'] = buildZip([
  { name: '[Content_Types].xml', data: enc.encode('<Types/>') },
  { name: 'META-INF/MANIFEST.MF', data: enc.encode('Manifest-Version: 1.0') },
  { name: 'evil.class', data: new Uint8Array([0xca, 0xfe, 0xba, 0xbe]) },
]);

// 5. Entry-count bomb: 2,001 tiny entries.
files['many-entries.bin'] = buildZip(
  Array.from({ length: 2001 }, (_, i) => ({
    name: `f${String(i).padStart(5, '0')}.txt`,
    data: enc.encode(`n${i}`),
  })),
);

// 6. Arabic filename with control characters (sanitizer fodder).
files['arabic-control.bin'] = buildZip([
  { name: 'عقد\u0000 الإيجار\u0007 2026.pdf', data: enc.encode('%PDF-1.4 fake') },
]);

// 7. Truncated PDF (valid header, no xref).
files['truncated.pdf'] = enc.encode('%PDF-1.4\n1 0 obj\n<< /Type /Catalog\n');

// 8. 30,000 × 30,000 PNG pixel bomb header.
{
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const ihdr = new Uint8Array(25);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, 13);
  ihdr.set([0x49, 0x48, 0x44, 0x52], 4);
  v.setUint32(8, 30000);
  v.setUint32(12, 30000);
  ihdr[16] = 8;
  ihdr[17] = 6;
  files['pixel-bomb.png'] = new Uint8Array([...head, ...ihdr]);
}

for (const [name, bytes] of Object.entries(files)) {
  writeFileSync(join(OUT, name), bytes);
  console.log(`${name}: ${bytes.length} bytes`);
}
console.log(`\n${Object.keys(files).length} fixtures written to ${OUT}`);
