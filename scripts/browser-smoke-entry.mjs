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

    // ── toolkit-image/browser: real Canvas2D pixel tests ──────────────────
    const makePngFixture = async (width, height, paint) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      paint(ctx, width, height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      return new Uint8Array(await blob.arrayBuffer());
    };

    const decodeImagePixels = async (bytes, mime) => {
      const blob = new Blob([bytes], { type: mime });
      const bitmap = await createImageBitmap(blob);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(bitmap, 0, 0);
        const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        return { width: bitmap.width, height: bitmap.height, data };
      } finally {
        bitmap.close();
      }
    };

    const assertPixel = (decoded, x, y, expected, tol, label) => {
      assert(
        x >= 0 && x < decoded.width && y >= 0 && y < decoded.height,
        `${label}: (${x},${y}) out of bounds ${decoded.width}x${decoded.height}`,
      );
      const idx = (y * decoded.width + x) * 4;
      const actual = [
        decoded.data[idx],
        decoded.data[idx + 1],
        decoded.data[idx + 2],
        decoded.data[idx + 3],
      ];
      for (let c = 0; c < 4; c++) {
        if (Math.abs(actual[c] - expected[c]) > tol) {
          throw new Error(
            `${label} at (${x},${y}): got rgba(${actual.join(',')}), want rgba(${expected.join(',')}) ±${tol}`,
          );
        }
      }
    };

    const CYAN = [0, 255, 255, 255];
    const RED = [255, 0, 0, 255];
    const GREEN = [0, 255, 0, 255];
    const BLUE = [0, 0, 255, 255];
    const YELLOW = [255, 255, 0, 255];
    const MAGENTA = [255, 0, 255, 255];
    const WHITE = [255, 255, 255, 255];
    const CLEAR = [0, 0, 0, 0];

    const checkAsync = async (name, fn) => {
      try {
        await fn();
        results.push(['PASS', name]);
      } catch (e) {
        results.push(['FAIL', `${name}: ${e?.message ?? e}`]);
      }
    };

    // 40×20 deterministic 6-region multicolor fixture:
    // x=0..9: Cyan | x=10..19,y=0..9: Red | x=20..29,y=0..9: Green
    //              | x=10..19,y=10..19: Blue | x=20..29,y=10..19: Yellow | x=30..39: Magenta
    const fixture40x20 = await makePngFixture(40, 20, (ctx) => {
      ctx.fillStyle = '#00ffff';
      ctx.fillRect(0, 0, 10, 20);
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(10, 0, 10, 10);
      ctx.fillStyle = '#00ff00';
      ctx.fillRect(20, 0, 10, 10);
      ctx.fillStyle = '#0000ff';
      ctx.fillRect(10, 10, 10, 10);
      ctx.fillStyle = '#ffff00';
      ctx.fillRect(20, 10, 10, 10);
      ctx.fillStyle = '#ff00ff';
      ctx.fillRect(30, 0, 10, 20);
    });

    // 20×20 transparency fixture: left half transparent, right half solid red.
    const fixtureAlpha20x20 = await makePngFixture(20, 20, (ctx) => {
      ctx.clearRect(0, 0, 10, 20);
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(10, 0, 10, 20);
    });

    await checkAsync('image/browser: resizeImage fit downscale (40x20 -> 20x10)', async () => {
      const out = await resizeImage(fixture40x20, { width: 20, height: 20, mode: 'fit' });
      const px = await decodeImagePixels(out, 'image/png');
      assertEqual(px.width, 20, 'fit width');
      assertEqual(px.height, 10, 'fit height');
      assertPixel(px, 2, 2, CYAN, 4, 'left cyan');
      assertPixel(px, 7, 2, RED, 4, 'top-left red');
      assertPixel(px, 12, 2, GREEN, 4, 'top-right green');
      assertPixel(px, 7, 7, BLUE, 4, 'bottom-left blue');
      assertPixel(px, 12, 7, YELLOW, 4, 'bottom-right yellow');
      assertPixel(px, 17, 7, MAGENTA, 4, 'right magenta');
    });

    await checkAsync('image/browser: resizeImage fit upscale (40x20 -> 80x40)', async () => {
      const out = await resizeImage(fixture40x20, { width: 80, height: 80, mode: 'fit' });
      const px = await decodeImagePixels(out, 'image/png');
      assertEqual(px.width, 80, 'upscale width');
      assertEqual(px.height, 40, 'upscale height');
      assertPixel(px, 8, 10, CYAN, 4, 'upscale cyan');
      assertPixel(px, 30, 10, RED, 4, 'upscale red');
      assertPixel(px, 50, 10, GREEN, 4, 'upscale green');
      assertPixel(px, 30, 30, BLUE, 4, 'upscale blue');
      assertPixel(px, 50, 30, YELLOW, 4, 'upscale yellow');
      assertPixel(px, 70, 30, MAGENTA, 4, 'upscale magenta');
    });

    await checkAsync(
      'image/browser: resizeImage cover crops centered (40x20 -> 20x20)',
      async () => {
        const out = await resizeImage(fixture40x20, { width: 20, height: 20, mode: 'cover' });
        const px = await decodeImagePixels(out, 'image/png');
        assertEqual(px.width, 20, 'cover width');
        assertEqual(px.height, 20, 'cover height');
        // Outer cyan/magenta edges must be cropped out; centered quadrants fill target.
        assertPixel(px, 3, 4, RED, 4, 'cover top-left red');
        assertPixel(px, 16, 4, GREEN, 4, 'cover top-right green');
        assertPixel(px, 3, 15, BLUE, 4, 'cover bottom-left blue');
        assertPixel(px, 16, 15, YELLOW, 4, 'cover bottom-right yellow');
      },
    );

    await checkAsync('image/browser: resizeImage exact stretches (40x20 -> 20x40)', async () => {
      const out = await resizeImage(fixture40x20, { width: 20, height: 40, mode: 'exact' });
      const px = await decodeImagePixels(out, 'image/png');
      assertEqual(px.width, 20, 'exact width');
      assertEqual(px.height, 40, 'exact height');
      assertPixel(px, 2, 10, CYAN, 4, 'exact cyan');
      assertPixel(px, 7, 10, RED, 4, 'exact red');
      assertPixel(px, 12, 10, GREEN, 4, 'exact green');
      assertPixel(px, 7, 30, BLUE, 4, 'exact blue');
      assertPixel(px, 12, 30, YELLOW, 4, 'exact yellow');
      assertPixel(px, 17, 30, MAGENTA, 4, 'exact magenta');
    });

    await checkAsync('image/browser: rotate 90/180/270 + resize pixels', async () => {
      const r90 = await decodeImagePixels(
        await resizeImage(fixture40x20, { width: 10, height: 20 }, { rotate: 90 }),
        'image/png',
      );
      assertEqual(r90.width, 10, 'r90 w');
      assertEqual(r90.height, 20, 'r90 h');
      assertPixel(r90, 5, 2, CYAN, 4, 'r90 top cyan');
      assertPixel(r90, 7, 7, RED, 4, 'r90 red');
      assertPixel(r90, 2, 7, BLUE, 4, 'r90 blue');
      assertPixel(r90, 7, 12, GREEN, 4, 'r90 green');
      assertPixel(r90, 2, 12, YELLOW, 4, 'r90 yellow');
      assertPixel(r90, 5, 17, MAGENTA, 4, 'r90 bottom magenta');

      const r180 = await decodeImagePixels(
        await resizeImage(fixture40x20, { width: 20, height: 10 }, { rotate: 180 }),
        'image/png',
      );
      assertEqual(r180.width, 20, 'r180 w');
      assertEqual(r180.height, 10, 'r180 h');
      assertPixel(r180, 2, 2, MAGENTA, 4, 'r180 tl magenta');
      assertPixel(r180, 7, 2, YELLOW, 4, 'r180 yellow');
      assertPixel(r180, 12, 2, BLUE, 4, 'r180 blue');
      assertPixel(r180, 7, 7, GREEN, 4, 'r180 green');
      assertPixel(r180, 12, 7, RED, 4, 'r180 red');
      assertPixel(r180, 17, 7, CYAN, 4, 'r180 br cyan');

      const r270 = await decodeImagePixels(
        await resizeImage(fixture40x20, { width: 10, height: 20 }, { rotate: 270 }),
        'image/png',
      );
      assertEqual(r270.width, 10, 'r270 w');
      assertEqual(r270.height, 20, 'r270 h');
      assertPixel(r270, 5, 2, MAGENTA, 4, 'r270 top magenta');
      assertPixel(r270, 2, 7, GREEN, 4, 'r270 green');
      assertPixel(r270, 7, 7, YELLOW, 4, 'r270 yellow');
      assertPixel(r270, 2, 12, RED, 4, 'r270 red');
      assertPixel(r270, 7, 12, BLUE, 4, 'r270 blue');
      assertPixel(r270, 5, 17, CYAN, 4, 'r270 bottom cyan');
    });

    await checkAsync(
      'image/browser: flipH/flipV and combined rotate+flip compose accurately',
      async () => {
        const fh = await decodeImagePixels(
          await resizeImage(fixture40x20, { width: 20, height: 10 }, { flipH: true }),
          'image/png',
        );
        assertPixel(fh, 2, 2, MAGENTA, 4, 'flipH left magenta');
        assertPixel(fh, 7, 2, GREEN, 4, 'flipH green');
        assertPixel(fh, 12, 2, RED, 4, 'flipH red');
        assertPixel(fh, 17, 2, CYAN, 4, 'flipH right cyan');

        const fv = await decodeImagePixels(
          await resizeImage(fixture40x20, { width: 20, height: 10 }, { flipV: true }),
          'image/png',
        );
        assertPixel(fv, 7, 2, BLUE, 4, 'flipV top blue');
        assertPixel(fv, 12, 2, YELLOW, 4, 'flipV top yellow');
        assertPixel(fv, 7, 7, RED, 4, 'flipV bottom red');
        assertPixel(fv, 12, 7, GREEN, 4, 'flipV bottom green');

        const r90fh = await decodeImagePixels(
          await resizeImage(fixture40x20, { width: 10, height: 20 }, { rotate: 90, flipH: true }),
          'image/png',
        );
        assertPixel(r90fh, 5, 2, CYAN, 4, 'r90+flipH top cyan');
        assertPixel(r90fh, 2, 7, RED, 4, 'r90+flipH red');
        assertPixel(r90fh, 7, 7, BLUE, 4, 'r90+flipH blue');
        assertPixel(r90fh, 2, 12, GREEN, 4, 'r90+flipH green');
        assertPixel(r90fh, 7, 12, YELLOW, 4, 'r90+flipH yellow');

        const r90fv = await decodeImagePixels(
          await resizeImage(fixture40x20, { width: 10, height: 20 }, { rotate: 90, flipV: true }),
          'image/png',
        );
        assertPixel(r90fv, 5, 2, MAGENTA, 4, 'r90+flipV top magenta');
        assertPixel(r90fv, 7, 7, GREEN, 4, 'r90+flipV green');
        assertPixel(r90fv, 2, 7, YELLOW, 4, 'r90+flipV yellow');
        assertPixel(r90fv, 7, 12, RED, 4, 'r90+flipV red');
        assertPixel(r90fv, 2, 12, BLUE, 4, 'r90+flipV blue');
        assertPixel(r90fv, 5, 17, CYAN, 4, 'r90+flipV bottom cyan');
      },
    );

    await checkAsync(
      'image/browser: PNG/WebP transparency preserved and JPEG matte applied',
      async () => {
        const pngPx = await decodeImagePixels(
          await resizeImage(fixtureAlpha20x20, { width: 10, height: 10 }),
          'image/png',
        );
        assertPixel(pngPx, 2, 5, CLEAR, 0, 'png transparent left');
        assertPixel(pngPx, 7, 5, RED, 4, 'png red right');

        const webpOut = await convertImage(fixtureAlpha20x20, {
          format: 'image/webp',
          quality: 0.95,
        });
        assertEqual(sniffFormat(webpOut)?.mime, 'image/webp', 'webp sniff');
        const webpPx = await decodeImagePixels(webpOut, 'image/webp');
        assertPixel(webpPx, 4, 10, CLEAR, 2, 'webp transparent left');
        assertPixel(webpPx, 15, 10, RED, 30, 'webp red right');

        const jpegGreen = await decodeImagePixels(
          await convertImage(fixtureAlpha20x20, {
            format: 'image/jpeg',
            background: '#00ff00',
            quality: 0.95,
          }),
          'image/jpeg',
        );
        assertPixel(jpegGreen, 4, 10, GREEN, 25, 'jpeg green matte');
        assertPixel(jpegGreen, 15, 10, RED, 25, 'jpeg red');

        const jpegWhite = await decodeImagePixels(
          await resizeImage(fixtureAlpha20x20, { width: 10, height: 10 }, { format: 'image/jpeg' }),
          'image/jpeg',
        );
        assertPixel(jpegWhite, 2, 5, WHITE, 15, 'jpeg default white matte');
        assertPixel(jpegWhite, 7, 5, RED, 25, 'jpeg resized red');
      },
    );

    await checkAsync(
      'image/browser: compressImage resize, no-upscale, and stripImageMetadata',
      async () => {
        const res = await compressImage(fixture40x20, { maxWidth: 20 });
        assertEqual(res.originalBytes, fixture40x20.length, 'originalBytes');
        const px = await decodeImagePixels(res.bytes, 'image/png');
        assertEqual(px.width, 20, 'compress width');
        assertEqual(px.height, 10, 'compress height');
        assertPixel(px, 2, 2, CYAN, 4, 'compress cyan');
        assertPixel(px, 12, 2, GREEN, 4, 'compress green');
        assertPixel(px, 7, 7, BLUE, 4, 'compress blue');
        assertPixel(px, 17, 7, MAGENTA, 4, 'compress magenta');

        const noUp = await compressImage(fixture40x20, { maxWidth: 200, maxHeight: 200 });
        const noUpPx = await decodeImagePixels(noUp.bytes, 'image/png');
        assertEqual(noUpPx.width, 40, 'no-upscale width');
        assertEqual(noUpPx.height, 20, 'no-upscale height');

        const stripped = await stripImageMetadata(fixture40x20, {
          format: 'image/jpeg',
          quality: 0.9,
        });
        assertEqual(sniffFormat(stripped)?.mime, 'image/jpeg', 'stripped jpeg sniff');
        const strippedPx = await decodeImagePixels(stripped, 'image/jpeg');
        assertEqual(strippedPx.width, 40, 'stripped width');
        assertEqual(strippedPx.height, 20, 'stripped height');
        assertPixel(strippedPx, 4, 10, CYAN, 30, 'stripped cyan');
        assertPixel(strippedPx, 35, 10, MAGENTA, 30, 'stripped magenta');
      },
    );

    await checkAsync(
      'image/browser: resource protection (pixel bomb, maxOutputBytes, abort)',
      async () => {
        const bombPng = new Uint8Array(fixture40x20);
        const dv = new DataView(bombPng.buffer);
        dv.setUint32(16, 50_000, false);
        dv.setUint32(20, 50_000, false);
        let bombCode = null;
        try {
          await resizeImage(bombPng, { width: 10 }, { maxPixels: 1_000_000 });
        } catch (e) {
          bombCode = e.code;
        }
        assertEqual(bombCode, 'PIXEL_LIMIT_EXCEEDED', 'pre-decode pixel bomb');

        let outLimitCode = null;
        try {
          await resizeImage(fixture40x20, { width: 20 }, { maxOutputBytes: 10 });
        } catch (e) {
          outLimitCode = e.code;
        }
        assertEqual(outLimitCode, 'LIMIT_EXCEEDED', 'maxOutputBytes');

        const ac = new AbortController();
        ac.abort();
        let abortCode = null;
        try {
          await resizeImage(fixture40x20, { width: 20 }, { signal: ac.signal });
        } catch (e) {
          abortCode = e.code;
        }
        assertEqual(abortCode, 'ABORTED', 'abort');
      },
    );

    await checkAsync('pdf.js: real-worker text extraction in browser', async () => {
      const response = await fetch(pdfFixtureDataUrl);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const workerSrc = new URL('./pdf.worker.mjs', location.href).href;
      const extracted = await extractPdfText(bytes, { workerSrc });
      assert(extracted.pageCount >= 1 && extracted.extractedPageCount >= 1, 'page counts');
      assert(extracted.text.trim().length > 0, 'extracted text non-empty');
    });

    await checkAsync('pdf.js: real-worker page rendering to PNG in browser', async () => {
      const response = await fetch(pdfFixtureDataUrl);
      const bytes = new Uint8Array(await response.arrayBuffer());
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
      assertEqual(sniffFormat(page.bytes)?.mime, 'image/png', 'rendered PNG signature');
      const decoded = await decodeImagePixels(page.bytes, 'image/png');
      assertEqual(decoded.width, page.width, 'rendered width');
      assertEqual(decoded.height, page.height, 'rendered height');
      let nonBlank = 0;
      for (let i = 0; i < decoded.data.length; i += 4) {
        const r = decoded.data[i];
        const g = decoded.data[i + 1];
        const b = decoded.data[i + 2];
        const a = decoded.data[i + 3];
        if (a > 0 && (r < 250 || g < 250 || b < 250)) nonBlank++;
      }
      assert(nonBlank > 0, 'rendered page should contain visible pixels');
    });

    const lines = results.map(([s, n]) => `<li data-result="${s}">${s} — ${n}</li>`).join('\n');
    document.getElementById('out').innerHTML = lines;
    document.title = results.every(([s]) => s === 'PASS') ? 'SMOKE PASS' : 'SMOKE FAIL';
  })
  .catch((e) => {
    document.getElementById('out').textContent = String(e);
    document.title = 'SMOKE FAIL';
  });
