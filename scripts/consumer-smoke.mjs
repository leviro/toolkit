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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

  // --- 3. esbuild single-file CJS bundle (Node SEA simulation) --------------
  const seaDir = join(work, 'sea');
  mkdirSafe(seaDir);
  writeFileSync(join(seaDir, 'package.json'), JSON.stringify({ name: 'smoke-sea', private: true }));
  writeFileSync(
    join(seaDir, 'entry.mjs'),
    `import { ToolkitError, sniffFormat, sanitizeFilename, createAbortContext } from '@leviro/toolkit-core';
import { markdownToWhatsapp, removeTashkeel, normalizeDigits } from '@leviro/toolkit-text';
const ctx = createAbortContext({ timeoutMs: 5000 });
const bytes = new TextEncoder().encode('%PDF-1.7');
if (sniffFormat(bytes).category !== 'pdf') throw new Error('sniff failed');
if (sanitizeFilename('خ.pdf', { ext: '.pdf' }) !== 'خ.pdf') throw new Error('sanitize failed');
if (!(new ToolkitError('TIMEOUT', 'x') instanceof ToolkitError)) throw new Error('error failed');
if (removeTashkeel('السَّلَامُ') !== 'السلام') throw new Error('tashkeel failed');
if (normalizeDigits('٢٠٢٦') !== '2026') throw new Error('digits failed');
if (!markdownToWhatsapp('| A |\\n|---|\\n| 1 |', { rowLabel: (n) => 'Item ' + n }).includes('Item 1')) throw new Error('whatsapp failed');
ctx.cleanup();
console.log('SEA bundle OK');
`,
  );
  run(
    'npm',
    ['install', '--no-audit', '--no-fund', '--loglevel=error', coreTgz, textTgz, 'esbuild'],
    {
      cwd: seaDir,
    },
  );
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
