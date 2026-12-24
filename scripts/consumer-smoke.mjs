#!/usr/bin/env node
/**
 * Consumer smoke test against the PACKED TARBALL — no workspace links.
 *
 * Packs every package with `pnpm pack`, then installs the tarballs into
 * isolated temp projects and exercises them the way real consumers do:
 *
 *   1. Node ESM ("type": "module", `import`)
 *   2. Node CJS (`require`)
 *   3. esbuild single-file CJS bundle (Levix Node SEA simulation) run with node
 *
 * Run `pnpm build` first (this script does it if dist is missing).
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const PACK_DIR = join(ROOT, 'scripts', '.tmp', 'packs');

function run(cmd, args, opts) {
  execFileSync(cmd, args, { stdio: 'pipe', ...opts });
}

function sh(cmd, args, opts) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...opts });
}

if (!existsSync(join(ROOT, 'packages/core/dist/index.mjs'))) {
  console.log('dist missing — building first');
  run('pnpm', ['build'], { cwd: ROOT, stdio: 'inherit' });
}

rmSync(PACK_DIR, { recursive: true, force: true });
mkdirSafe(PACK_DIR);

// pnpm pack each workspace package into a scratch dir.
const packOut = sh('pnpm', ['-r', 'pack', '--pack-destination', PACK_DIR], { cwd: ROOT });
const tarballs = readdirSync(PACK_DIR).filter((f) => f.endsWith('.tgz'));
if (tarballs.length === 0) throw new Error(`pnpm pack produced nothing:\n${packOut}`);
const coreTarball = tarballs.find((f) => f.startsWith('leviro-toolkit-core-'));
if (!coreTarball) throw new Error(`core tarball not found among: ${tarballs.join(', ')}`);
const coreTgz = join(PACK_DIR, coreTarball);
console.log(`packed: ${coreTarball}`);

const textTarball = tarballs.find((f) => f.startsWith('leviro-toolkit-text-'));
if (!textTarball) throw new Error(`text tarball not found among: ${tarballs.join(', ')}`);
const textTgz = join(PACK_DIR, textTarball);
console.log(`packed: ${textTarball}`);

const dataTarball = tarballs.find((f) => f.startsWith('leviro-toolkit-data-'));
if (!dataTarball) throw new Error(`data tarball not found among: ${tarballs.join(', ')}`);
const dataTgz = join(PACK_DIR, dataTarball);
console.log(`packed: ${dataTarball}`);

const pdfTarball = tarballs.find((f) => f.startsWith('leviro-toolkit-pdf-'));
if (!pdfTarball) throw new Error(`pdf tarball not found among: ${tarballs.join(', ')}`);
const pdfTgz = join(PACK_DIR, pdfTarball);
console.log(`packed: ${pdfTarball}`);

// toolkit-pdf's root entry depends on the workspace package toolkit-image
// (image normalization / PDF assembly); install its tarball beside pdf.
const imageTarball = tarballs.find((f) => f.startsWith('leviro-toolkit-image-'));
if (!imageTarball) throw new Error(`image tarball not found among: ${tarballs.join(', ')}`);
const imageTgz = join(PACK_DIR, imageTarball);
console.log(`packed: ${imageTarball}`);

// A real fixture PDF the smoke consumers can merge/inspect without a PDF
// library of their own (toolkit-pdf ships the engine inlined).
const pdfFixture = readFileSync(join(ROOT, 'packages', 'pdf', 'test', 'fixtures', 'native.pdf'));

const work = mkdtempSync(join(tmpdir(), 'toolkit-smoke-'));

try {
  // --- 1. Node ESM consumer -------------------------------------------------
  const esmDir = join(work, 'esm');
  mkdirSafe(esmDir);
  writeFileSync(
    join(esmDir, 'package.json'),
    JSON.stringify({ name: 'smoke-esm', private: true, type: 'module' }),
  );
  writeFileSync(
    join(esmDir, 'index.mjs'),
    `import { ToolkitError, toUint8Array, sniffFormat, assertSafeArchive, sanitizeFilename, inspectZip } from '@leviro/toolkit-core';
import assert from 'node:assert';

const err = new ToolkitError('LIMIT_EXCEEDED', 'x');
assert.ok(err instanceof ToolkitError && err instanceof Error && err.code === 'LIMIT_EXCEEDED');

const bytes = await toUint8Array(new TextEncoder().encode('%PDF-1.4 test'), { maxBytes: 1024 });
assert.equal(sniffFormat(bytes).category, 'pdf');

const zip = inspectZip(new Uint8Array(0));
assert.equal(zip, null);

assert.equal(sanitizeFilename('../../عقد الإيجار 2026.pdf', { suffix: 'split', ext: '.pdf' }), 'عقد الإيجار 2026-split.pdf');

let bombCode = null;
try {
  // EOCD-only garbage: unreadable archive path.
  assertSafeArchive(new TextEncoder().encode('%PDF-no-zip-here'), 'XLSX');
} catch (e) {
  bombCode = e.code;
}
assert.equal(bombCode, 'MALFORMED_INPUT');

console.log('ESM consumer OK');
`,
  );
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', coreTgz], { cwd: esmDir });
  const esmOut = sh('node', ['index.mjs'], { cwd: esmDir });
  console.log(`  ${esmOut.trim()}`);

  // text package, ESM: depends on core via the packed tarballs.
  writeFileSync(
    join(esmDir, 'text.mjs'),
    `import { markdownToWhatsapp, removeTashkeel, normalizeArabic, normalizeDigits, detectScript, countTextStats, decodeUnicodeEscapes } from '@leviro/toolkit-text';
import { ToolkitError } from '@leviro/toolkit-core';
import assert from 'node:assert';

assert.equal(
  markdownToWhatsapp('| A | B |\\n|---|---|\\n| 1 | 2 |', { rowLabel: (n) => \`عنصر \${n}\` }),
  '*عنصر 1*\\n- A: 1\\n- B: 2',
);
assert.equal(removeTashkeel('السَّلَامُ عَلَيْكُمْ'), 'السلام عليكم');
assert.equal(normalizeArabic('الإدارة'), normalizeArabic('الادارة'));
assert.equal(normalizeDigits('٢٠٢١'), '2021');
assert.equal(detectScript('مرحبا React 2026'), 'mixed');
const stats = countTextStats('Hello world.\\n\\nSecond para.');
assert.equal(stats.words, 4);
assert.equal(stats.paragraphs, 2);
assert.throws(() => countTextStats('x'.repeat(600), { maxChars: 100 }), (e) => e instanceof ToolkitError && e.code === 'LIMIT_EXCEEDED');
assert.equal(decodeUnicodeEscapes('\\\\u0627\\\\u0633\\\\u0627\\\\u0645\\\\u0629'), 'اسامة');
assert.equal(decodeUnicodeEscapes('plain \\\\u0041\\\\u0042'), 'plain AB');

console.log('text ESM consumer OK');
`,
  );
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', coreTgz, textTgz], {
    cwd: esmDir,
  });
  const textEsmOut = sh('node', ['text.mjs'], { cwd: esmDir });
  console.log(`  ${textEsmOut.trim()}`);

  // data package, ESM: root entry + subpaths, deps resolved from the registry.
  writeFileSync(
    join(esmDir, 'data.mjs'),
    `import { formatJson, parseCsv, serializeCsv, parseYaml, dumpYaml, parseXml, convertData } from '@leviro/toolkit-data';
import { parseCsv as csvSubpath } from '@leviro/toolkit-data/csv';
import { formatJson as jsonSubpath } from '@leviro/toolkit-data/json';
import { parseYaml as yamlSubpath } from '@leviro/toolkit-data/yaml';
import { parseXml as xmlSubpath } from '@leviro/toolkit-data/xml';
import { ToolkitError } from '@leviro/toolkit-core';
import assert from 'node:assert';

assert.equal(formatJson('{"a":1}', { minify: true }), '{"a":1}');
assert.equal(jsonSubpath(' {"b":2} ', { minify: true }), '{"b":2}');
assert.deepEqual(csvSubpath('id,n\\n1,أحمد'), [{ id: '1', n: 'أحمد' }]);
assert.equal(serializeCsv(parseCsv('a\\n=SUM(1)')), "a\\n'=SUM(1)");
assert.equal(serializeCsv([{ a: -5 }], { neutralizeFormulas: false }), 'a\\n-5');
const merged = parseYaml('base: &b\\n  x: 1\\nd:\\n  <<: *b\\n  y: 2');
assert.deepEqual(merged, { base: { x: 1 }, d: { x: 1, y: 2 } });
assert.ok(parseYaml('d: 2026-12-23').d instanceof Date, 'timestamp parity');
assert.equal(yamlSubpath('a: yes').a, 'yes');
assert.deepEqual(parseXml('<!DOCTYPE r [<!ENTITY n "42">]><r>&n;</r>'), { r: '42' });
assert.throws(() => parseXml('<!DOCTYPE r [<!ENTITY a "&a;">]><r>&a;</r>'), (e) => e instanceof ToolkitError && e.code === 'MALFORMED_INPUT');
assert.deepEqual(xmlSubpath('<r><i>1</i><i>2</i></r>'), { r: { i: [1, 2] } });
assert.equal(convertData('{"a":1}', 'json', 'yaml'), 'a: 1\\n');
assert.equal(convertData('id,n\\n1,x\\n', 'csv', 'json'), '[\\n  {\\n    "id": "1",\\n    "n": "x"\\n  }\\n]');
assert.equal(dumpYaml({ a: 1 }), 'a: 1\\n');

console.log('data ESM consumer OK');
`,
  );
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', coreTgz, dataTgz], {
    cwd: esmDir,
  });
  const dataEsmOut = sh('node', ['data.mjs'], { cwd: esmDir });
  console.log(`  ${dataEsmOut.trim()}`);

  // pdf package, ESM: real fixture through the full pipeline.
  writeFileSync(join(esmDir, 'native.pdf'), pdfFixture);
  writeFileSync(
    join(esmDir, 'pdf.mjs'),
    `import { mergePdf, splitPdf, organizePdf, inspectPdf, parsePageRanges } from '@leviro/toolkit-pdf';
import { readFileSync } from 'node:fs';
import assert from 'node:assert';

const bytes = new Uint8Array(readFileSync('native.pdf'));
const info = await inspectPdf(bytes);
assert.ok(info.pageCount >= 1, 'page count');
assert.equal(info.encrypted, false);

const merged = await mergePdf([bytes, bytes]);
const mInfo = await inspectPdf(merged);
assert.equal(mInfo.pageCount, info.pageCount * 2, 'merge doubles pages');

const split = await splitPdf(merged, { ranges: '1' });
assert.equal((await inspectPdf(split)).pageCount, 1, 'extract one page');

const chunks = await splitPdf(merged, { chunkPages: 1 });
assert.equal(chunks.length, mInfo.pageCount, 'burst one page per part');

const organized = await organizePdf(merged, { order: [mInfo.pageCount - 1, 0], rotations: { 0: 90 } });
const oInfo = await inspectPdf(organized);
assert.equal(oInfo.pageCount, 2, 'organize keeps plan length');
// order [1, 0]: output position 1 is source page 0, which carries the +90.
assert.equal(oInfo.pages[1].rotation, 90, 'rotation applied to its source page');

assert.deepEqual(parsePageRanges('1-3', { pageCount: 5 }), [0, 1, 2]);
assert.throws(() => parsePageRanges('0-2', { pageCount: 5 }), (e) => e.code === 'MALFORMED_INPUT');

console.log('pdf ESM consumer OK');
`,
  );
  run(
    'npm',
    ['install', '--no-audit', '--no-fund', '--loglevel=error', coreTgz, imageTgz, pdfTgz],
    {
      cwd: esmDir,
    },
  );
  const pdfEsmOut = sh('node', ['pdf.mjs'], { cwd: esmDir });
  console.log(`  ${pdfEsmOut.trim()}`);

  // --- 2. Node CJS consumer -------------------------------------------------
  const cjsDir = join(work, 'cjs');
  mkdirSafe(cjsDir);
  writeFileSync(join(cjsDir, 'package.json'), JSON.stringify({ name: 'smoke-cjs', private: true }));
  writeFileSync(
    join(cjsDir, 'index.cjs'),
    `const { ToolkitError, toUint8Array, sniffFormat, sanitizeFilename } = require('@leviro/toolkit-core');
const { markdownToWhatsapp, removeTashkeel, detectScript, countTextStats } = require('@leviro/toolkit-text');
const assert = require('node:assert');

(async () => {
  const err = new ToolkitError('ABORTED', 'x');
  assert.ok(err instanceof ToolkitError && err.code === 'ABORTED');

  const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const bytes = await toUint8Array(buf);
  assert.ok(bytes === buf, 'Buffer should pass through untouched');
  assert.equal(sniffFormat(bytes).category, 'png');
  assert.equal(sanitizeFilename('تقرير.docx', { ext: '.docx' }), 'تقرير.docx');

  assert.equal(removeTashkeel('مُحَمَّدٌ'), 'محمد');
  assert.equal(detectScript('Hello world'), 'en');
  assert.equal(countTextStats('one two three').words, 3);
  assert.equal(
    markdownToWhatsapp('# Title', { rowLabel: (n) => 'Item ' + n }),
    '*Title*',
  );

  console.log('CJS consumer OK');
})().catch((e) => { console.error(e); process.exit(1); });
`,
  );
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', coreTgz, textTgz], {
    cwd: cjsDir,
  });
  const cjsOut = sh('node', ['index.cjs'], { cwd: cjsDir });
  console.log(`  ${cjsOut.trim()}`);

  // data package, CJS: root + every subpath through require().
  writeFileSync(
    join(cjsDir, 'data.cjs'),
    `const data = require('@leviro/toolkit-data');
const { parseCsv } = require('@leviro/toolkit-data/csv');
const { formatJson } = require('@leviro/toolkit-data/json');
const { parseYaml } = require('@leviro/toolkit-data/yaml');
const { parseXml } = require('@leviro/toolkit-data/xml');
const { ToolkitError } = require('@leviro/toolkit-core');
const assert = require('node:assert');

assert.equal(data.formatJson('{"a":1}', { minify: true }), '{"a":1}');
assert.equal(formatJson(' [2] ', { minify: true }), '[2]');
assert.deepEqual(parseCsv('a\\n1'), [{ a: '1' }]);
assert.equal(data.convertData('a: 1\\n', 'yaml', 'json'), '{\\n  "a": 1\\n}');
assert.ok(data.parseYaml('d: 2026-12-23').d instanceof Date);
assert.deepEqual(parseXml('<r v="42"/>'), { r: { '@_v': '42' } });
assert.throws(() => data.parseYaml('a: ['), (e) => e instanceof ToolkitError && e.code === 'MALFORMED_INPUT');

console.log('data CJS consumer OK');
`,
  );
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', coreTgz, dataTgz], {
    cwd: cjsDir,
  });
  const dataCjsOut = sh('node', ['data.cjs'], { cwd: cjsDir });
  console.log(`  ${dataCjsOut.trim()}`);

  // pdf package, CJS: require() through the packed tarball.
  writeFileSync(join(cjsDir, 'native.pdf'), pdfFixture);
  writeFileSync(
    join(cjsDir, 'pdf.cjs'),
    `const { mergePdf, splitPdf, organizePdf, inspectPdf, parsePageRanges } = require('@leviro/toolkit-pdf');
const { readFileSync } = require('node:fs');
const assert = require('node:assert');

(async () => {
  const bytes = new Uint8Array(readFileSync('native.pdf'));
  const info = await inspectPdf(bytes);
  assert.ok(info.pageCount >= 1);

  const merged = await mergePdf([bytes, bytes]);
  const mInfo = await inspectPdf(merged);
  assert.equal(mInfo.pageCount, info.pageCount * 2);

  const organized = await organizePdf(merged, { order: [1, 0] });
  assert.equal((await inspectPdf(organized)).pageCount, 2);

  const parts = await splitPdf(merged, { chunkPages: 1 });
  assert.equal(parts.length, mInfo.pageCount);
  assert.ok(parts[0] instanceof Uint8Array);

  assert.deepEqual(parsePageRanges('2,4', { pageCount: 5 }), [1, 3]);
  console.log('pdf CJS consumer OK');
})().catch((e) => { console.error(e); process.exit(1); });
`,
  );
  run(
    'npm',
    ['install', '--no-audit', '--no-fund', '--loglevel=error', coreTgz, imageTgz, pdfTgz],
    {
      cwd: cjsDir,
    },
  );
  const pdfCjsOut = sh('node', ['pdf.cjs'], { cwd: cjsDir });
  console.log(`  ${pdfCjsOut.trim()}`);

  // --- 3. esbuild single-file CJS bundle (Node SEA simulation) --------------
  const seaDir = join(work, 'sea');
  mkdirSafe(seaDir);
  writeFileSync(join(seaDir, 'package.json'), JSON.stringify({ name: 'smoke-sea', private: true }));
  writeFileSync(
    join(seaDir, 'entry.mjs'),
    `import { ToolkitError, sniffFormat, sanitizeFilename, createAbortContext } from '@leviro/toolkit-core';
import { markdownToWhatsapp, removeTashkeel, normalizeDigits } from '@leviro/toolkit-text';
import { convertData, formatJson, parseCsv, parseYaml, parseXml } from '@leviro/toolkit-data';
import { mergePdf, inspectPdf, parsePageRanges } from '@leviro/toolkit-pdf';
import { readFileSync } from 'node:fs';
const ctx = createAbortContext({ timeoutMs: 5000 });
const bytes = new TextEncoder().encode('%PDF-1.7');
if (sniffFormat(bytes).category !== 'pdf') throw new Error('sniff failed');
if (sanitizeFilename('خ.pdf', { ext: '.pdf' }) !== 'خ.pdf') throw new Error('sanitize failed');
if (!(new ToolkitError('TIMEOUT', 'x') instanceof ToolkitError)) throw new Error('error failed');
if (removeTashkeel('السَّلَامُ') !== 'السلام') throw new Error('tashkeel failed');
if (normalizeDigits('٢٠٢٦') !== '2026') throw new Error('digits failed');
if (!markdownToWhatsapp('| A |\\n|---|\\n| 1 |', { rowLabel: (n) => 'Item ' + n }).includes('Item 1')) throw new Error('whatsapp failed');
if (formatJson('{"a":1}', { minify: true }) !== '{"a":1}') throw new Error('formatJson failed');
if (parseCsv('a\\n1')[0].a !== '1') throw new Error('parseCsv failed');
if (!(parseYaml('d: 2026-12-23').d instanceof Date)) throw new Error('yaml timestamp failed');
if (parseXml('<r v="42"/>').r['@_v'] !== '42') throw new Error('xml failed');
if (convertData('{"a":1}', 'json', 'yaml') !== 'a: 1\\n') throw new Error('convert failed');
if (JSON.stringify(parsePageRanges('1-2', { pageCount: 3 })) !== '[0,1]') throw new Error('ranges failed');
(async () => {
  const pdf = new Uint8Array(readFileSync('native.pdf'));
  const merged = await mergePdf([pdf, pdf]);
  const info = await inspectPdf(merged);
  if (!(info.pageCount >= 2)) throw new Error('pdf merge failed');
  ctx.cleanup();
  console.log('SEA bundle OK');
})().catch((e) => { console.error(e); process.exit(1); });
`,
  );
  run(
    'npm',
    [
      'install',
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
      coreTgz,
      textTgz,
      dataTgz,
      imageTgz,
      pdfTgz,
      'esbuild',
    ],
    {
      cwd: seaDir,
    },
  );
  writeFileSync(join(seaDir, 'native.pdf'), pdfFixture);
  // The esbuild bin inside a pnpm-installed project can be the raw native
  // binary, not the JS shim — invoke the workspace root's copy directly.
  execFileSync(
    join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'),
    [
      'entry.mjs',
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--target=node20',
      '--outfile=bundle.cjs',
    ],
    { cwd: seaDir, stdio: 'pipe' },
  );
  const seaOut = sh('node', ['bundle.cjs'], { cwd: seaDir });
  console.log(`  ${seaOut.trim()}`);

  console.log('consumer smoke: PASS');
} finally {
  rmSync(work, { recursive: true, force: true });
}

function mkdirSafe(dir) {
  mkdirSync(dir, { recursive: true });
}
