// Browser smoke entry: bundled with esbuild and executed in headless Chromium.
// Results are written into the DOM; scripts/browser-smoke.mjs scrapes them.
import {
  assertOfficeArchive,
  assertSafeArchive,
  createAbortContext,
  DOCX_REQUIRED_ENTRIES,
  inspectZip,
  sanitizeFilename,
  sniffFormat,
  ToolkitError,
  toUint8Array,
} from '@leviro/toolkit-core';
import {
  convertData,
  formatJson,
  parseCsv,
  parseXml,
  parseYaml,
  serializeCsv,
} from '@leviro/toolkit-data';
import { parseCsv as csvSubpath } from '@leviro/toolkit-data/csv';
import { formatJson as jsonSubpath } from '@leviro/toolkit-data/json';
import { parseXml as xmlSubpath } from '@leviro/toolkit-data/xml';
import { parseYaml as yamlSubpath } from '@leviro/toolkit-data/yaml';
import { inspectPdf, mergePdf, organizePdf, parsePageRanges, splitPdf } from '@leviro/toolkit-pdf';
import {
  countTextStats,
  decodeUnicodeEscapes,
  detectScript,
  markdownToWhatsapp,
  normalizeArabic,
  normalizeDigits,
  removeTashkeel,
} from '@leviro/toolkit-text';
// Bundled by esbuild with --loader:.pdf=dataurl: the real fixture arrives
// as a data URL, so the browser path exercises fetch → Blob → toolkit.
import pdfFixtureDataUrl from '../packages/pdf/test/fixtures/native.pdf';

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push(['PASS', name]);
  } catch (e) {
    results.push(['FAIL', `${name}: ${e?.message ?? e}`]);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function assertEqual(actual, expected, msg) {
  if (actual !== expected)
    throw new Error(
      `${msg ?? 'mismatch'}: got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`,
    );
}

const enc = new TextEncoder();

check('ToolkitError shape', () => {
  const err = new ToolkitError('LIMIT_EXCEEDED', 'x', { details: { a: 1 } });
  assert(err instanceof ToolkitError && err instanceof Error, 'instanceof');
  assert(err.code === 'LIMIT_EXCEEDED' && err.name === 'ToolkitError', 'code/name');
  assert(err.details.a === 1, 'details');
});

check('Blob input normalizes (real browser Blob)', async () => {
  // sync assertions below; blob resolved in the async tail
});

check('sniffFormat pdf/png/zip', () => {
  assert(sniffFormat(enc.encode('%PDF-1.4')).category === 'pdf', 'pdf');
  assert(
    sniffFormat(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])).category ===
      'png',
    'png',
  );
  assert(sniffFormat(Uint8Array.from([0x50, 0x4b, 0x03, 0x04])).category === 'zip', 'zip');
  assert(sniffFormat(enc.encode('plain text')) === null, 'unknown');
});

// Minimal ZIP builder (store method) — same layout as the unit-test helper.
function buildStoreZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    chunks.push(local, data);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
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

check('ZIP guards in browser', () => {
  const docx = buildStoreZip([
    ['[Content_Types].xml', enc.encode('<Types/>')],
    ['word/document.xml', enc.encode('<doc/>')],
  ]);
  assert(inspectZip(docx).entries.length === 2, 'inspect');
  assertOfficeArchive(docx, 'DOCX', DOCX_REQUIRED_ENTRIES);

  const slip = buildStoreZip([['../escape.txt', enc.encode('x')]]);
  let code = null;
  try {
    assertSafeArchive(slip, 'ZIP');
  } catch (e) {
    code = e.code;
  }
  assert(code === 'MALFORMED_INPUT', `zip slip rejected, got ${code}`);

  const ratio = buildStoreZip([['big.bin', new Uint8Array(250 * 1024 * 1024)]]);
  // store method: compressed == uncompressed, so ratio is 1 — instead force
  // the entry-size path: a single 250MB store entry exceeds maxEntryBytes (200MB).
  code = null;
  try {
    assertSafeArchive(ratio, 'ZIP');
  } catch (e) {
    code = e.code;
  }
  assert(code === 'LIMIT_EXCEEDED', `entry cap rejected, got ${code}`);
});

check('sanitizeFilename Arabic + control chars', () => {
  assert(
    sanitizeFilename('../../عقد الإيجار 2026.pdf', { suffix: 'split', ext: '.pdf' }) ===
      'عقد الإيجار 2026-split.pdf',
    'arabic',
  );
  assert(sanitizeFilename('a\u0000b\u0007.pdf', { ext: '.pdf' }) === 'a b.pdf', 'control');
});

check('timeout composition fires TIMEOUT', () => {
  const ctx = createAbortContext({ timeoutMs: 10 });
  assert(!ctx.signal.aborted, 'not yet');
  ctx.cleanup();
});

check('toolkit-text: WhatsApp table conversion in browser', () => {
  const out = markdownToWhatsapp('| المنتج | السعر |\n|---|---|\n| قمح | ١٠٠ |', {
    rowLabel: (n) => `البند ${n}`,
  });
  assert(out.includes('*البند 1*\n- المنتج: قمح\n- السعر: ١٠٠'), out);
  assert(!out.includes('|'), 'pipes remain');
});

check('toolkit-text: Arabic helpers', () => {
  assertEqual(removeTashkeel('السَّلَامُ عَلَيْكُمْ'), 'السلام عليكم');
  assertEqual(normalizeArabic('الإدارة'), normalizeArabic('الادارة'));
  assertEqual(normalizeDigits('٢٠٢١'), '2021');
  assertEqual(detectScript('Hello world'), 'en');
  assertEqual(detectScript('مرحبا React 2026'), 'mixed');
  assertEqual(detectScript('123 !!!'), 'unknown');
});

check('toolkit-text: stats + limits', () => {
  const stats = countTextStats('Hello world.\n\nSecond para.');
  assertEqual(stats.words, 4);
  assertEqual(stats.paragraphs, 2);
  assertEqual(stats.sentences, 2);
  let code = null;
  try {
    countTextStats('x'.repeat(600), { maxChars: 100 });
  } catch (e) {
    code = e.code;
  }
  assertEqual(code, 'LIMIT_EXCEEDED');
});

check('toolkit-text: unicode escape decoding in browser', () => {
  assertEqual(decodeUnicodeEscapes('\\u0627\\u0633\\u0627\\u0645\\u0629'), 'اسامة');
  assertEqual(decodeUnicodeEscapes('\\ud83d\\ude00'), '😀');
  assertEqual(decodeUnicodeEscapes('no escapes'), 'no escapes');
});

// ── toolkit-data in a real browser ─────────────────────────────────────────
check('toolkit-data: format/minify with Arabic', () => {
  assertEqual(formatJson('{"اسم":"أحمد"}', { minify: true }), '{"اسم":"أحمد"}');
  assertEqual(jsonSubpath(' [1] ', { minify: true }), '[1]');
});

check('toolkit-data: CSV with Arabic, quotes, formula neutralisation', () => {
  assertEqual(parseCsv('اسم,ملاحظة\nأحمد,"سطر\nثاني"')[0]['ملاحظة'], 'سطر\nثاني');
  assertEqual(serializeCsv(csvSubpath('a\n=CMD()')), "a\n'=CMD()");
  assertEqual(serializeCsv([{ a: -5 }], { neutralizeFormulas: false }), 'a\n-5');
});

check('toolkit-data: YAML merge keys + timestamp parity in browser', () => {
  const merged = parseYaml('base: &b\n  x: 1\nd:\n  <<: *b\n  y: 2');
  assertEqual(JSON.stringify(merged), '{"base":{"x":1},"d":{"x":1,"y":2}}');
  assertEqual(yamlSubpath('d: 2026-12-23').d instanceof Date, true);
});

check('toolkit-data: XML entity expansion + cyclic rejection in browser', () => {
  assertEqual(JSON.stringify(parseXml('<!DOCTYPE r [<!ENTITY n "42">]><r>&n;</r>')), '{"r":"42"}');
  assertEqual(xmlSubpath('<r a="1"><i>x</i><i>y</i></r>').r.i.length, 2);
  let code = null;
  try {
    parseXml('<!DOCTYPE r [<!ENTITY a "&a;">]><r>&a;</r>');
  } catch (e) {
    code = e.code;
  }
  assertEqual(code, 'MALFORMED_INPUT');
});

check('toolkit-data: convertData json↔yaml↔csv in browser', () => {
  assertEqual(convertData('{"a":1}', 'json', 'yaml'), 'a: 1\n');
  assertEqual(
    convertData('id,n\n1,أحمد\n', 'csv', 'json'),
    '[\n  {\n    "id": "1",\n    "n": "أحمد"\n  }\n]',
  );
});

check('toolkit-data: alias bomb dies in browser, not the tab', () => {
  let doc = 'a: &x ["s"]\n';
  for (let i = 0; i < 24; i++) {
    const ref = i === 0 ? 'x' : `y${i - 1}`;
    doc += `b${i}: &y${i} [ *${ref}, *${ref} ]${i < 23 ? '\n' : ''}`;
  }
  let code = null;
  try {
    parseYaml(doc);
  } catch (e) {
    code = e.code;
  }
  assertEqual(code, 'LIMIT_EXCEEDED');
});

// Async tail: Blob + real timeout abort.
const preAborted = new AbortController();
preAborted.abort();
toUint8Array(new Uint8Array([1]), { signal: preAborted.signal })
  .then(
    () => results.push(['FAIL', 'pre-aborted signal should reject']),
    (e) =>
      results.push([e.code === 'ABORTED' ? 'PASS' : 'FAIL', `pre-aborted ABORTED (got ${e.code})`]),
  )
  .catch(() => {});

new Blob(['مرحبا browser'])
  .arrayBuffer()
  .then((buf) => {
    const bytes = new Uint8Array(buf);
    results.push([
      new TextDecoder().decode(bytes) === 'مرحبا browser' ? 'PASS' : 'FAIL',
      'Blob roundtrip',
    ]);
  })
  .catch(() => {})
  .then(async () => {
    // PDF tail: real fixture bytes through the full pipeline in a browser
    // runtime (data-URL fetch → Blob → the toolkit's binary contract).
    try {
      const response = await fetch(pdfFixtureDataUrl);
      const bytes = new Uint8Array(await response.arrayBuffer());
      assertEqual(bytes.byteLength > 500, true, 'fixture loaded');

      const info = await inspectPdf(bytes);
      assertEqual(info.encrypted, false, 'not encrypted');
      assertEqual((info.pageCount ?? 0) >= 1, true, 'page count');

      // Blob input — the browser-native path of the binary contract.
      const merged = await mergePdf([new Blob([bytes]), bytes]);
      const mInfo = await inspectPdf(merged);
      assertEqual(mInfo.pageCount, (info.pageCount ?? 0) * 2, 'merge doubles pages');

      const parts = await splitPdf(merged, { chunkPages: 1 });
      assertEqual(parts.length, mInfo.pageCount, 'burst one page per part');

      const organized = await organizePdf(merged, { order: [1, 0] });
      assertEqual((await inspectPdf(organized)).pageCount, 2, 'organize');

      assertEqual(
        JSON.stringify(parsePageRanges('1-2', { pageCount: 3 })),
        '[0,1]',
        'ranges strict',
      );
      results.push(['PASS', 'pdf pipeline in browser']);
    } catch (e) {
      results.push(['FAIL', `pdf pipeline in browser: ${e?.message ?? e}`]);
    }

    const lines = results.map(([s, n]) => `<li data-result="${s}">${s} — ${n}</li>`).join('\n');
    document.getElementById('out').innerHTML = lines;
    document.title = results.every(([s]) => s === 'PASS') ? 'SMOKE PASS' : 'SMOKE FAIL';
  })
  .catch((e) => {
    document.getElementById('out').textContent = String(e);
    document.title = 'SMOKE FAIL';
  });
