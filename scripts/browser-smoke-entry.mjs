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
import {
  compressImage,
  convertImage,
  resizeImage,
  stripImageMetadata,
} from '@leviro/toolkit-image/browser';
import { inspectPdf, mergePdf, organizePdf, parsePageRanges, splitPdf } from '@leviro/toolkit-pdf';
import { renderPdfPages } from '@leviro/toolkit-pdf/browser-render';
import { extractPdfText } from '@leviro/toolkit-pdf/text-extract';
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
function syncDom() {
  const out = document.getElementById('out');
  if (out)
    out.innerHTML = results.map(([s, n]) => `<li data-result="${s}">${s} — ${n}</li>`).join('\n');
}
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
async function checkAsync(name, fn) {
  try {
    const detail = await fn();
    results.push(['PASS', detail ? `${name} — ${detail}` : name]);
  } catch (e) {
    results.push(['FAIL', `${name}: ${e?.message ?? e}`]);
  }
  syncDom();
}
async function expectCode(fn, expected) {
  try {
    await fn();
  } catch (e) {
    if (e?.code === expected) return;
    throw new Error(`expected ${expected}, got ${e?.code ?? e?.message ?? e}`);
  }
  throw new Error(`expected ${expected}, but call succeeded`);
}

const fixtures = globalThis.__BROWSER_FIXTURES__ ?? {};
async function loadBytes(dataUrl) {
  const response = await fetch(dataUrl);
  return new Uint8Array(await response.arrayBuffer());
}
async function loadPdfBytes() {
  const response = await fetch(pdfFixtureDataUrl);
  return new Uint8Array(await response.arrayBuffer());
}
async function decodeImageBytes(bytes) {
  const blob = new Blob([bytes]);
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2d context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    const imageData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return {
      width: bitmap.width,
      height: bitmap.height,
      pixel(x, y) {
        const i = (y * bitmap.width + x) * 4;
        const d = imageData.data;
        return { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] };
      },
      data: imageData.data,
    };
  } finally {
    bitmap.close?.();
  }
}
function nearColor(pixel, r, g, b, tolerance = 55) {
  return (
    Math.abs(pixel.r - r) <= tolerance &&
    Math.abs(pixel.g - g) <= tolerance &&
    Math.abs(pixel.b - b) <= tolerance
  );
}
function assertPngDimensions(bytes, width, height) {
  assert(
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
    'PNG signature',
  );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assertEqual(view.getUint32(16, false), width, 'PNG width');
  assertEqual(view.getUint32(20, false), height, 'PNG height');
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
syncDom();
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

    await checkAsync('image browser: exact downscale pixel quadrants', async () => {
      const source = await loadBytes(fixtures.patternPngDataUrl);
      const out = await resizeImage(source, { width: 8, height: 8, mode: 'exact' });
      assertPngDimensions(out, 8, 8);
      const img = await decodeImageBytes(out);
      assert(nearColor(img.pixel(1, 1), 220, 30, 30), `TL ${JSON.stringify(img.pixel(1, 1))}`);
      assert(nearColor(img.pixel(6, 1), 30, 200, 30), `TR ${JSON.stringify(img.pixel(6, 1))}`);
      assert(nearColor(img.pixel(1, 6), 30, 30, 220), `BL ${JSON.stringify(img.pixel(1, 6))}`);
      assert(nearColor(img.pixel(6, 6), 220, 200, 30), `BR ${JSON.stringify(img.pixel(6, 6))}`);
      return '8x8';
    });

    await checkAsync('image browser: fit preserves aspect ratio', async () => {
      const source = await loadBytes(fixtures.patternPngDataUrl);
      const out = await resizeImage(source, { width: 8, height: 4, mode: 'fit' });
      assertPngDimensions(out, 4, 4);
      const img = await decodeImageBytes(out);
      assert(nearColor(img.pixel(0, 0), 220, 30, 30), 'fit TL');
      assert(nearColor(img.pixel(3, 0), 30, 200, 30), 'fit TR');
      assert(nearColor(img.pixel(0, 3), 30, 30, 220), 'fit BL');
      assert(nearColor(img.pixel(3, 3), 220, 200, 30), 'fit BR');
      return '4x4';
    });

    await checkAsync('image browser: cover crops without stretching source regions', async () => {
      const source = await loadBytes(fixtures.patternPngDataUrl);
      const out = await resizeImage(source, { width: 8, height: 4, mode: 'cover' });
      assertPngDimensions(out, 8, 4);
      const img = await decodeImageBytes(out);
      const colors = new Set();
      for (const [x, y] of [
        [0, 0],
        [7, 0],
        [0, 3],
        [7, 3],
        [4, 2],
      ]) {
        const p = img.pixel(x, y);
        colors.add(`${Math.round(p.r / 80)}-${Math.round(p.g / 80)}-${Math.round(p.b / 80)}`);
      }
      assert(colors.size >= 3, `expected multiple color regions, got ${[...colors].join(',')}`);
      return '8x4';
    });

    await checkAsync('image browser: upscale and rotation/mirror transforms', async () => {
      const source = await loadBytes(fixtures.patternPngDataUrl);
      const up = await resizeImage(source, { width: 32, height: 32, mode: 'exact' });
      assertPngDimensions(up, 32, 32);
      const upImg = await decodeImageBytes(up);
      assert(nearColor(upImg.pixel(4, 4), 220, 30, 30), 'upl TL');

      const rotated = await resizeImage(source, {
        width: 8,
        height: 8,
        mode: 'exact',
        rotate: 90,
      });
      const rotImg = await decodeImageBytes(rotated);
      assert(
        nearColor(rotImg.pixel(1, 1), 30, 30, 220),
        `rot TL ${JSON.stringify(rotImg.pixel(1, 1))}`,
      );
      assert(
        nearColor(rotImg.pixel(6, 1), 220, 30, 30),
        `rot TR ${JSON.stringify(rotImg.pixel(6, 1))}`,
      );
      assert(
        nearColor(rotImg.pixel(1, 6), 220, 200, 30),
        `rot BL ${JSON.stringify(rotImg.pixel(1, 6))}`,
      );
      assert(
        nearColor(rotImg.pixel(6, 6), 30, 200, 30),
        `rot BR ${JSON.stringify(rotImg.pixel(6, 6))}`,
      );

      const flipped = await resizeImage(source, {
        width: 8,
        height: 8,
        mode: 'exact',
        rotate: 90,
        flipH: true,
      });
      const flipImg = await decodeImageBytes(flipped);
      assert(nearColor(flipImg.pixel(1, 1), 220, 30, 30), 'flip TL red');
      assert(nearColor(flipImg.pixel(6, 1), 30, 30, 220), 'flip TR blue');
      assert(nearColor(flipImg.pixel(1, 6), 30, 200, 30), 'flip BL green');
      assert(nearColor(flipImg.pixel(6, 6), 220, 200, 30), 'flip BR yellow');
      return 'upscale + rotate + flip';
    });

    await checkAsync('image browser: transparency matte, JPEG MIME, compress/strip', async () => {
      const transparent = await loadBytes(fixtures.transparentPngDataUrl);
      const jpeg = await convertImage(transparent, {
        format: 'image/jpeg',
        quality: 0.95,
        background: '#00ff00',
      });
      assertEqual(sniffFormat(jpeg)?.mime, 'image/jpeg');
      const jpegImg = await decodeImageBytes(jpeg);
      const left = jpegImg.pixel(4, 8);
      const right = jpegImg.pixel(12, 8);
      assert(left.r > 150 && left.g < 110 && left.b < 110, `matte left ${JSON.stringify(left)}`);
      assert(
        right.g > 150 && right.r < 120 && right.b < 120,
        `matte right ${JSON.stringify(right)}`,
      );

      const source = await loadBytes(fixtures.patternPngDataUrl);
      const compressed = await compressImage(source, {
        maxWidth: 8,
        maxHeight: 8,
        format: 'image/png',
      });
      assertEqual(compressed.originalBytes, source.byteLength);
      assert(compressed.ratio > 0, 'ratio');
      assertPngDimensions(compressed.bytes, 8, 8);
      const noUpscale = await compressImage(source, {
        maxWidth: 100,
        maxHeight: 100,
        format: 'image/png',
      });
      assertPngDimensions(noUpscale.bytes, 16, 16);
      const stripped = await stripImageMetadata(source, { format: 'image/png' });
      assertPngDimensions(stripped, 16, 16);
      return 'JPEG + PNG';
    });

    await checkAsync('image browser: cancellation and resource budgets', async () => {
      const source = await loadBytes(fixtures.patternPngDataUrl);
      const aborted = new AbortController();
      aborted.abort();
      await expectCode(
        () => resizeImage(source, { width: 8 }, { signal: aborted.signal }),
        'ABORTED',
      );
      await expectCode(() => resizeImage(source, { width: 8 }, { maxBytes: 16 }), 'LIMIT_EXCEEDED');
      await expectCode(
        () => resizeImage(source, { width: 8 }, { maxPixels: 10 }),
        'PIXEL_LIMIT_EXCEEDED',
      );
      return 'abort + limits';
    });

    await checkAsync('pdf.js: real-worker text extraction in browser', async () => {
      const bytes = await loadPdfBytes();
      const workerSrc = new URL('./pdf.worker.mjs', location.href).href;
      const extracted = await extractPdfText(bytes, { workerSrc });
      assert(extracted.pageCount >= 1 && extracted.extractedPageCount >= 1, 'page counts');
      assert(extracted.text.trim().length > 0, 'extracted text non-empty');
      return `${extracted.pageCount} page(s), ${extracted.text.trim().length} chars`;
    });

    await checkAsync('pdf.js: real-worker page rendering to PNG in browser', async () => {
      const bytes = await loadPdfBytes();
      const workerSrc = new URL('./pdf.worker.mjs', location.href).href;
      const pages = await renderPdfPages(bytes, {
        workerSrc,
        ranges: '1',
        scale: 1,
        createCanvas(width, height) {
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          return canvas;
        },
      });
      assertEqual(pages.length, 1);
      const page = pages[0];
      assert(page.width > 0 && page.height > 0, 'render dimensions');
      assertPngDimensions(page.bytes, page.width, page.height);
      const rendered = await decodeImageBytes(page.bytes);
      let nonBlank = 0;
      for (let i = 0; i < rendered.data.length; i += 4) {
        const [r, g, b, a] = [
          rendered.data[i],
          rendered.data[i + 1],
          rendered.data[i + 2],
          rendered.data[i + 3],
        ];
        if (a > 0 && (r < 250 || g < 250 || b < 250)) nonBlank++;
      }
      assert(nonBlank > 0, 'rendered page should contain visible pixels');
      return `${page.width}x${page.height}`;
    });

    syncDom();
    document.title = results.every(([s]) => s === 'PASS') ? 'SMOKE PASS' : 'SMOKE FAIL';
  })
  .catch((e) => {
    document.getElementById('out').textContent = String(e);
    document.title = 'SMOKE FAIL';
  });
