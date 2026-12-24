#!/usr/bin/env node
/**
 * Node SEA (single-executable application) feasibility harness.
 *
 * Verifies the PACKED toolkit tarballs work inside a real Node
 * single-executable: a clean consumer installs the packed tarballs, is
 * esbuild-bundled to one CJS file, then injected into a copy of the local
 * `node` binary with postject, exactly per Node's SEA docs.
 *
 * Scope and honesty:
 * - This is a FEASIBILITY harness, not a support promise. Node's SEA is
 *   experimental and its entry point must be CommonJS; the ESM build is not
 *   injectable. SEA consumers use `require('@leviro/toolkit-*')` inside their
 *   bundle — the path this harness proves.
 * - The produced executable embeds the Node runtime (tens of MB) and is a
 *   local artifact only; nothing here is published.
 * - postject is a dev-only injection tool (MIT); it is not a dependency of
 *   any published package.
 *
 * Exit codes: 0 = feasible and verified, 1 = failure (including missing
 * required tooling when REQUIRE_SEA=1), 2 = skipped (local environment lacks
 * node/postject or the sandbox denies injection).
 */
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const requireSea = process.env.REQUIRE_SEA === '1';
const sh = (cmd, args, opts) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', ...opts });

const postjectBin = join(ROOT, 'node_modules', '.bin', 'postject');
if (!existsSync(postjectBin)) {
  if (requireSea) {
    console.error('sea-verify: FAIL (REQUIRE_SEA=1): postject not installed — run pnpm install');
    process.exit(1);
  }
  console.log('sea-verify: SKIPPED (postject not installed — run pnpm install)');
  process.exit(2);
}

const packDir = mkdtempSync(join(tmpdir(), 'toolkit-sea-pack-'));
let work = null;
let stage = 'setup';
try {
  sh('pnpm', ['-r', 'pack', '--pack-destination', packDir], { cwd: ROOT, stdio: 'pipe' });
  const tarballs = readdirSync(packDir).filter((f) => f.endsWith('.tgz'));
  const packageNames = [
    'core',
    'text',
    'data',
    'documents',
    'image',
    'pdf',
    'audio',
    'video',
    'utils',
  ];
  const tgz = {};
  for (const name of packageNames) {
    const match = tarballs.find((f) => f.startsWith(`leviro-toolkit-${name}-`));
    if (!match) {
      throw new Error(`tarball for ${name} not found — run pnpm build first`);
    }
    tgz[name] = join(packDir, match);
  }

  work = mkdtempSync(join(tmpdir(), 'toolkit-sea-'));
  const app = join(work, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'sea-app', private: true }));
  copyFileSync(
    join(ROOT, 'packages', 'pdf', 'test', 'fixtures', 'native.pdf'),
    join(app, 'native.pdf'),
  );
  copyFileSync(
    join(ROOT, 'packages', 'documents', 'test', 'fixtures', 'Tajawal-Regular.ttf'),
    join(app, 'Tajawal-Regular.ttf'),
  );
  writeFileSync(
    join(app, 'entry.cjs'),
    `const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const core = require('@leviro/toolkit-core');
const text = require('@leviro/toolkit-text');
const data = require('@leviro/toolkit-data');
const csvSub = require('@leviro/toolkit-data/csv');
const dataManifest = require('@leviro/toolkit-data/manifest');
const docs = require('@leviro/toolkit-documents');
const xlsx = require('@leviro/toolkit-documents/xlsx');
const docsManifest = require('@leviro/toolkit-documents/manifest');
const image = require('@leviro/toolkit-image');
const imageManifest = require('@leviro/toolkit-image/manifest');
const pdf = require('@leviro/toolkit-pdf');
const pdfManifest = require('@leviro/toolkit-pdf/manifest');
const audio = require('@leviro/toolkit-audio');
const audioManifest = require('@leviro/toolkit-audio/manifest');
const video = require('@leviro/toolkit-video');
const videoNode = require('@leviro/toolkit-video/node-ffmpeg');
const videoManifest = require('@leviro/toolkit-video/manifest');
const utils = require('@leviro/toolkit-utils');
const utilsCrypto = require('@leviro/toolkit-utils/crypto');
const utilsQr = require('@leviro/toolkit-utils/qr');
const utilsManifest = require('@leviro/toolkit-utils/manifest');

(async () => {
  assert.equal(core.sniffFormat(new TextEncoder().encode('%PDF-1.7')).category, 'pdf');
  assert.equal(core.sanitizeFilename('a/b.pdf', { ext: '.pdf' }), 'b.pdf');
  assert.equal(text.removeTashkeel('السَّلَامُ'), 'السلام');
  assert.equal(data.formatJson('{"a":1}', { minify: true }), '{"a":1}');
  assert.deepEqual(csvSub.parseCsv('a\\n1')[0], { a: '1' });
  assert.equal(data.convertData('{"a":1}', 'json', 'yaml'), 'a: 1\\n');
  assert.ok(Array.isArray(dataManifest.manifest) && dataManifest.manifest.length > 0);

  const xlsxBytes = docs.buildXlsx(['k'], [['v']]);
  assert.equal((await docs.parseXlsx(xlsxBytes)).rows[0].k, 'v');
  assert.equal((await xlsx.parseXlsx(xlsxBytes)).rows[0].k, 'v');
  const font = new Uint8Array(readFileSync('Tajawal-Regular.ttf'));
  const pdfText = await docs.generatePdfText({ blocks: 'مرحبا', fonts: { regular: font } });
  assert.equal(new TextDecoder().decode(pdfText.subarray(0, 5)), '%PDF-');
  assert.ok(Array.isArray(docsManifest.manifest) && docsManifest.manifest.length > 0);

  assert.equal(image.computeResize({ width: 100, height: 50 }, { width: 50, mode: 'fit' }).width, 50);
  assert.ok(Array.isArray(imageManifest.manifest) && imageManifest.manifest.length > 0);

  const bytes = new Uint8Array(readFileSync('native.pdf'));
  const merged = await pdf.mergePdf([bytes, bytes]);
  const info = await pdf.inspectPdf(merged);
  assert.ok(info.pageCount >= 2);
  assert.deepEqual(pdf.parsePageRanges('1-2', { pageCount: 3 }), [0, 1]);
  assert.ok(Array.isArray(pdfManifest.manifest) && pdfManifest.manifest.length > 0);

  assert.ok(audio.trimAudio({ startSec: 0, durationSec: 2 }).args.length >= 3);
  assert.ok(Array.isArray(audioManifest.manifest) && audioManifest.manifest.length > 0);
  assert.ok(video.muteVideo().args.includes('-an'));
  assert.equal(video.mediaTier({ deviceMemoryGb: 2, hasWasm: true }), 'reduced');
  assert.equal(typeof videoNode.createNodeFfmpegRunner, 'function');
  assert.ok(Array.isArray(videoManifest.manifest) && videoManifest.manifest.length > 0);

  assert.equal(utils.calculateAge('2000-01-01', '2026-01-01').years, 26);
  assert.equal(utils.calculateVat(100, { ratePercent: 15 }).output, 115);
  assert.equal(utilsCrypto.generateUuid().length, 36);
  assert.ok(Array.isArray(utilsManifest.manifest) && utilsManifest.manifest.length > 0);
  let missingCode = null;
  try { await utilsQr.qrSvg('x'); } catch (e) { missingCode = e && e.code; }
  assert.equal(missingCode, 'ENGINE_MISSING');

  console.log('SEA OK pages=' + info.pageCount);
})().catch((e) => { console.error(e); process.exit(1); });
`,
  );
  sh(
    'npm',
    [
      'install',
      '--prefer-offline',
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
      ...packageNames.map((name) => tgz[name]),
    ],
    { cwd: app },
  );

  sh(
    join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild'),
    [
      'entry.cjs',
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--target=node24',
      '--outfile=bundle.cjs',
    ],
    { cwd: app, stdio: 'pipe' },
  );

  writeFileSync(
    join(app, 'sea-config.json'),
    JSON.stringify({
      main: 'bundle.cjs',
      output: 'sea-prep.bin',
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
    }),
  );
  sh(process.execPath, ['--experimental-sea-config', 'sea-config.json'], {
    cwd: app,
    stdio: 'pipe',
  });

  const nodeBin = join(work, 'toolkit-sea');
  copyFileSync(process.execPath, nodeBin);
  sh('chmod', ['+w', nodeBin]);

  // The sentinel fuse is a version-specific hash baked into the node binary.
  let fuse = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
  try {
    const strings = sh('strings', [process.execPath]);
    const m = /NODE_SEA_FUSE_[a-f0-9]+/.exec(strings);
    if (m) fuse = m[0];
  } catch {
    // No `strings` on this box — the documented constant stands.
  }
  stage = 'postject';
  sh(postjectBin, [nodeBin, 'NODE_SEA_BLOB', join(app, 'sea-prep.bin'), '--sentinel-fuse', fuse], {
    stdio: 'pipe',
  });

  stage = 'run';
  const out = sh(nodeBin, [], { cwd: app });
  console.log(`sea-verify: ${out.trim()}`);
  console.log(
    'sea-verify: PASS (all nine packed tarballs → esbuild CJS bundle → Node SEA executable; ESM SEA remains unsupported upstream)',
  );
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (stage === 'postject' && /permission denied|operation not permitted/i.test(message)) {
    if (requireSea) {
      console.error(`sea-verify: FAIL (REQUIRE_SEA=1): ${message.split('\n')[0]}`);
      process.exitCode = 1;
    } else {
      console.log(`sea-verify: SKIPPED (${message.split('\n')[0]})`);
      process.exitCode = 2;
    }
  } else {
    console.error(`sea-verify: FAIL\n${message}`);
    process.exitCode = 1;
  }
} finally {
  rmSync(packDir, { recursive: true, force: true });
  if (work) rmSync(work, { recursive: true, force: true });
}
