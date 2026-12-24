#!/usr/bin/env node
/**
 * Docker verification for the packed artifacts.
 *
 * Installs all nine packed toolkit tarballs into a clean
 * `node:<version>-slim` container and runs representative functionality
 * across core, text, data, documents/xlsx, image, pdf, audio, video, and
 * utils — proving the published shape works in a pristine Linux runtime with
 * nothing from the workspace present.
 *
 * Requires a working Docker daemon. Exit codes: 0 = pass, 1 = failure
 * (including missing Docker when REQUIRE_DOCKER=1), 2 = skipped (local
 * environment lacks a daemon).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const NODE_IMAGE = process.env.TOOLKIT_DOCKER_NODE ?? 'node:24-slim';
const requireDocker = process.env.REQUIRE_DOCKER === '1';
const sh = (cmd, args, opts) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', ...opts });

function dockerUnavailable(message) {
  if (requireDocker) {
    console.error(`docker-verify: FAIL (REQUIRE_DOCKER=1): ${message}`);
    process.exit(1);
  }
  console.log(`docker-verify: SKIPPED (${message})`);
  process.exit(2);
}

try {
  sh('docker', ['info'], { stdio: 'pipe' });
} catch {
  dockerUnavailable('no Docker daemon reachable');
}

const packDir = mkdtempSync(join(tmpdir(), 'toolkit-docker-pack-'));
const work = mkdtempSync(join(tmpdir(), 'toolkit-docker-'));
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
  const tgzArgs = [];
  for (const name of packageNames) {
    const match = tarballs.find((f) => f.startsWith(`leviro-toolkit-${name}-`));
    if (!match) {
      console.error(`docker-verify: FAIL (tarball for ${name} not found — run pnpm build first)`);
      process.exitCode = 1;
      throw new Error(`missing ${name} tarball`);
    }
    copyFileSync(join(packDir, match), join(work, `${name}.tgz`));
    tgzArgs.push(`./${name}.tgz`);
  }
  copyFileSync(
    join(ROOT, 'packages', 'pdf', 'test', 'fixtures', 'native.pdf'),
    join(work, 'native.pdf'),
  );
  copyFileSync(
    join(ROOT, 'packages', 'documents', 'test', 'fixtures', 'Tajawal-Regular.ttf'),
    join(work, 'Tajawal-Regular.ttf'),
  );
  writeFileSync(
    join(work, 'check.mjs'),
    `import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as core from '@leviro/toolkit-core';
import * as text from '@leviro/toolkit-text';
import * as data from '@leviro/toolkit-data';
import * as csvSub from '@leviro/toolkit-data/csv';
import * as dataManifest from '@leviro/toolkit-data/manifest';
import * as docs from '@leviro/toolkit-documents';
import * as xlsx from '@leviro/toolkit-documents/xlsx';
import * as docsManifest from '@leviro/toolkit-documents/manifest';
import * as image from '@leviro/toolkit-image';
import * as imageManifest from '@leviro/toolkit-image/manifest';
import { mergePdf, splitPdf, organizePdf, inspectPdf, parsePageRanges } from '@leviro/toolkit-pdf';
import * as pdfManifest from '@leviro/toolkit-pdf/manifest';
import * as audio from '@leviro/toolkit-audio';
import * as audioManifest from '@leviro/toolkit-audio/manifest';
import * as video from '@leviro/toolkit-video';
import * as videoNode from '@leviro/toolkit-video/node-ffmpeg';
import * as videoManifest from '@leviro/toolkit-video/manifest';
import * as utils from '@leviro/toolkit-utils';
import * as utilsCrypto from '@leviro/toolkit-utils/crypto';
import * as utilsQr from '@leviro/toolkit-utils/qr';
import * as utilsManifest from '@leviro/toolkit-utils/manifest';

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
const info = await inspectPdf(bytes);
assert.ok(info.pageCount >= 1, 'inspect');
const merged = await mergePdf([bytes, bytes]);
const mInfo = await inspectPdf(merged);
assert.equal(mInfo.pageCount, info.pageCount * 2, 'merge');
const parts = await splitPdf(merged, { chunkPages: 1 });
assert.equal(parts.length, mInfo.pageCount, 'split chunks');
const organized = await organizePdf(merged, { order: [1, 0] });
assert.equal((await inspectPdf(organized)).pageCount, 2, 'organize');
assert.deepEqual(parsePageRanges('1-3', { pageCount: 5 }), [0, 1, 2]);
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
console.log('docker check OK');
`,
  );
  writeFileSync(
    join(work, 'package.json'),
    JSON.stringify({ name: 'docker-check', private: true, type: 'module' }),
  );

  const copyFiles = [
    'native.pdf',
    'Tajawal-Regular.ttf',
    'package.json',
    'check.mjs',
    ...packageNames.map((name) => `${name}.tgz`),
  ];
  sh(
    'docker',
    [
      'run',
      '--rm',
      '-v',
      `${work}:/work:ro`,
      '-w',
      '/tmp/app',
      NODE_IMAGE,
      'sh',
      '-c',
      `mkdir -p /tmp/app && cp ${copyFiles.map((f) => `/work/${f}`).join(' ')} /tmp/app/ && cd /tmp/app && npm install --prefer-offline --no-audit --no-fund --loglevel=error ${tgzArgs.join(' ')} && node check.mjs`,
    ],
    { stdio: 'pipe' },
  );
  console.log(`docker-verify: PASS (all nine packed tarballs verified in ${NODE_IMAGE})`);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (!process.exitCode) {
    console.error(`docker-verify: FAIL\n${message.slice(0, 2000)}`);
  }
  process.exitCode = 1;
} finally {
  rmSync(packDir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}
