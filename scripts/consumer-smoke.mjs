#!/usr/bin/env node
/**
 * Consumer smoke test against ACTUAL PACKED TARBALLS — no workspace links, no dist aliases.
 *
 * Packs all ten publishable workspace packages with `pnpm pack`, installs the
 * tarballs into isolated temporary consumer projects, and verifies:
 *
 *   1. Node ESM ("type": "module", `import`) across all packages & subpaths
 *   2. Node CJS (`require`) across all packages & subpaths
 *   3. TypeScript declarations under `NodeNext` resolution (`tsc --noEmit`)
 *   4. Bundler resolution via esbuild (`--platform=browser` Web Worker check & `--platform=node`)
 *   5. Single-file CJS bundle (Node SEA simulation) executed without node_modules
 *   6. Absent optional peers (`ENGINE_MISSING` at call time, clean import time)
 *   7. Installed optional peers (`marked`, `turndown`, `qrcode`, `adhan`, `pdfjs-dist`, `sharp`, `@ffmpeg/ffmpeg`)
 *
 * Run `pnpm build` first (this script builds automatically if dist is missing).
 */
import { execFileSync } from 'node:child_process';
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildJpeg,
  buildPng,
  CONSUMER_MOCK_HELPERS,
  loadRepoFixtures,
} from './consumer-fixtures.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const PACK_DIR = join(ROOT, 'scripts', '.tmp', 'packs');
const ESBUILD_BIN = join(ROOT, 'node_modules', 'esbuild', 'bin', 'esbuild');
const TSC_BIN = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');

const PACKAGES = ['core', 'text', 'data', 'documents', 'image', 'pdf', 'audio', 'video', 'utils'];

const PEER_EXTERNALS = [
  '--external:marked',
  '--external:turndown',
  '--external:sharp',
  '--external:pdfjs-dist',
  '--external:pdfjs-dist/*',
  '--external:qrcode',
  '--external:adhan',
  '--external:@ffmpeg/ffmpeg',
];

const pnpmEnv = {
  ...process.env,
  npm_config_manage_package_manager_versions:
    process.env.npm_config_manage_package_manager_versions ?? 'false',
};

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: 'pipe', ...opts });
}

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', ...opts });
}

function mkdirSafe(dir) {
  mkdirSync(dir, { recursive: true });
}

function formatExecError(err) {
  if (!err || typeof err !== 'object') return String(err);
  const stderr = 'stderr' in err && err.stderr ? String(err.stderr).trim() : '';
  const stdout = 'stdout' in err && err.stdout ? String(err.stdout).trim() : '';
  const message = 'message' in err ? String(err.message) : String(err);
  const detail = [stderr, stdout].filter(Boolean).join('\n');
  return detail ? `${message}\n${detail}`.slice(0, 1200) : message.slice(0, 1200);
}

function isOfflineNpmError(detail) {
  return /ENOTFOUND|EAI_AGAIN|ENOTCACHED|ETIMEDOUT|ECONNREFUSED|ERR_SOCKET_TIMEOUT|network|only-if-cached/i.test(
    detail,
  );
}

function isCacheWritable(dir) {
  try {
    mkdirSafe(dir);
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// Ensure all packages are built before packing.
const missingDist = PACKAGES.filter(
  (pkg) => !existsSync(join(ROOT, 'packages', pkg, 'dist', 'index.mjs')),
);
if (missingDist.length > 0) {
  console.log(`dist missing for [${missingDist.join(', ')}] — building first`);
  run('pnpm', ['build'], { cwd: ROOT, stdio: 'inherit', env: pnpmEnv });
}

rmSync(PACK_DIR, { recursive: true, force: true });
mkdirSafe(PACK_DIR);

// Pack every workspace package into a temporary scratch dir.
const packOut = sh('pnpm', ['-r', 'pack', '--pack-destination', PACK_DIR], {
  cwd: ROOT,
  env: pnpmEnv,
});
const tarballs = readdirSync(PACK_DIR).filter((f) => f.endsWith('.tgz'));
if (tarballs.length === 0) throw new Error(`pnpm pack produced nothing:\n${packOut}`);

const tgz = {};
for (const pkg of PACKAGES) {
  const prefix = `leviro-toolkit-${pkg}-`;
  const match = tarballs.find((f) => f.startsWith(prefix));
  if (!match) {
    throw new Error(`${pkg} tarball not found among: ${tarballs.join(', ')}`);
  }
  tgz[pkg] = join(PACK_DIR, match);
  console.log(`packed: ${match}`);
}

const ZERO_DEP_TARBALLS = [
  tgz.core,
  tgz.text,
  tgz.data,
  tgz.image,
  tgz.pdf,
  tgz.audio,
  tgz.video,
  tgz.utils,
];

const fixtures = loadRepoFixtures(ROOT);
const pngFixture = buildPng({ width: 8, height: 6 });
const jpegFixture = buildJpeg({ width: 8, height: 6, orientation: 1, com: 'smoke-comment' });

const work = mkdtempSync(join(tmpdir(), 'toolkit-smoke-'));

// Respect caller's npm_config_cache if set; otherwise fall back to a temp cache
// when ~/.npm is read-only (e.g. sandboxed environments).
const defaultNpmCache = join(homedir(), '.npm');
const npmEnv = {
  ...process.env,
  npm_config_cache:
    process.env.npm_config_cache ||
    (isCacheWritable(defaultNpmCache) ? defaultNpmCache : join(work, '.npm-cache')),
};

const results = [];

async function check(label, fn) {
  try {
    const detail = await fn();
    results.push({ label, status: 'PASS', detail: detail ?? '' });
    console.log(`  PASS  ${label}${detail ? ` (${detail})` : ''}`);
  } catch (err) {
    const msg = formatExecError(err);
    const offline = isOfflineNpmError(msg);
    results.push({ label, status: offline ? 'OFFLINE' : 'FAIL', detail: msg });
    console.error(
      `  ${offline ? 'OFFLINE' : 'FAIL'}  ${label}: ${offline ? msg.split('\n')[0] : msg}`,
    );
  }
}

function writeCommonFixtures(dir) {
  writeFileSync(join(dir, 'native.pdf'), fixtures.nativePdf);
  writeFileSync(join(dir, 'sample.png'), pngFixture);
  writeFileSync(join(dir, 'sample.jpg'), jpegFixture);
  writeFileSync(join(dir, 'Tajawal-Regular.ttf'), fixtures.tajawalRegular);
  writeFileSync(join(dir, 'Tajawal-Bold.ttf'), fixtures.tajawalBold);
}

function npmInstallOffline(dir, packages) {
  run(
    'npm',
    [
      'install',
      '--offline',
      '--no-audit',
      '--no-fund',
      '--omit=optional',
      '--loglevel=error',
      ...packages,
    ],
    { cwd: dir, env: npmEnv },
  );
}

function npmInstallOnline(
  dir,
  packages,
  { timeoutMs = 25_000, fetchTimeoutMs = 4000, retries = 0 } = {},
) {
  run(
    'npm',
    [
      'install',
      '--prefer-offline',
      `--fetch-retries=${retries}`,
      `--fetch-timeout=${fetchTimeoutMs}`,
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
      ...packages,
    ],
    { cwd: dir, env: npmEnv, timeout: timeoutMs },
  );
}

function esbuildBundle(cwd, args) {
  run(process.execPath, [ESBUILD_BIN, ...args], { cwd });
}

function tscCheck(cwd) {
  run(process.execPath, [TSC_BIN, '-p', 'tsconfig.json'], { cwd });
}

try {
  // =========================================================================
  // 1. Offline-capable checks for the 8 zero-external-dep workspace tarballs
  // =========================================================================
  const zeroEsmDir = join(work, 'zero-esm');
  mkdirSafe(zeroEsmDir);
  writeFileSync(
    join(zeroEsmDir, 'package.json'),
    JSON.stringify({ name: 'smoke-zero-esm', private: true, type: 'module' }),
  );
  writeCommonFixtures(zeroEsmDir);
  npmInstallOffline(zeroEsmDir, ZERO_DEP_TARBALLS);

  await check('Zero-dep ESM (core, text, data, image, pdf, audio, video, utils)', async () => {
    writeFileSync(
      join(zeroEsmDir, 'run.mjs'),
      `import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  ToolkitError, isToolkitError, toUint8Array, sniffFormat, assertSafeArchive,
  inspectZip, sanitizeFilename, sourceStem, createAbortContext,
} from '@leviro/toolkit-core';
import {
  markdownToWhatsapp, removeTashkeel, normalizeArabic, normalizeDigits,
  detectScript, countTextStats, decodeUnicodeEscapes, slugify, convertCase,
  diffLines, morseEncode, morseDecode, arabicToFranco, francoToArabic,
} from '@leviro/toolkit-text';
import textManifestDefault, { manifest as textManifest } from '@leviro/toolkit-text/manifest';
import { escapeHtml, markdownToHtml } from '@leviro/toolkit-text/markdown';
import { htmlToMarkdown } from '@leviro/toolkit-text/html-to-markdown';
import {
  formatJson, validateJson, jsonToTypeScript, parseCsv, serializeCsv,
  parseYaml, dumpYaml, parseXml, serializeXml, convertData,
} from '@leviro/toolkit-data';
import { formatJson as jsonSub, validateJson as validateJsonSub, jsonToTypeScript as jsonTsSub } from '@leviro/toolkit-data/json';
import { parseCsv as csvSub, serializeCsv as csvSerSub } from '@leviro/toolkit-data/csv';
import { parseYaml as yamlSub, dumpYaml as yamlDumpSub } from '@leviro/toolkit-data/yaml';
import { parseXml as xmlSub, serializeXml as xmlSerSub } from '@leviro/toolkit-data/xml';
import dataManifestDefault, { manifest as dataManifest } from '@leviro/toolkit-data/manifest';
import {
  imageToDataUri, dataUriToBytes, parseExif, stripJpegMetadata, jpegForPdf as imgJpegForPdf,
  findSocialPreset, presetRatio, computeResize, computeCrop, planTransform,
} from '@leviro/toolkit-image';
import { ENCODABLE_FORMATS, resizeImage, compressImage, convertImage, stripImageMetadata } from '@leviro/toolkit-image/browser';
import { openImage, readImageMetadata, hasTransparency, transformImage, withImageTimeout } from '@leviro/toolkit-image/node-sharp';
import imageManifestDefault, { manifest as imageManifest } from '@leviro/toolkit-image/manifest';
import {
  inspectPdf, mergePdf, splitPdf, organizePdf, parsePageRanges,
  imagesToPdf, inspectImageHeader, PDF_PAGE_PRESETS,
} from '@leviro/toolkit-pdf';
import { renderPdfPages } from '@leviro/toolkit-pdf/browser-render';
import { extractPdfText } from '@leviro/toolkit-pdf/text-extract';
import pdfManifestDefault, { manifest as pdfManifest } from '@leviro/toolkit-pdf/manifest';
import {
  trimAudio, extractAudio, convertAudio, toVoiceNote,
  AUDIO_FORMATS, codecFor, isAudioFormat, INPUT_TOKEN as AUDIO_IN, OUTPUT_TOKEN as AUDIO_OUT, MAX_SECONDS as AUDIO_MAX_SEC,
} from '@leviro/toolkit-audio';
import audioManifestDefault, { manifest as audioManifest } from '@leviro/toolkit-audio/manifest';
import {
  muteVideo, trimVideo, convertVideo, VIDEO_FORMATS, VIDEO_QUALITIES,
  INPUT_TOKEN as VIDEO_IN, OUTPUT_TOKEN as VIDEO_OUT, MAX_SECONDS as VIDEO_MAX_SEC,
  mediaTier, maxInputBytes, asMegabytes,
} from '@leviro/toolkit-video';
import { createNodeFfmpegRunner } from '@leviro/toolkit-video/node-ffmpeg';
import { createBrowserFfmpegRunner, readDeviceHints } from '@leviro/toolkit-video/browser-ffmpeg';
import videoManifestDefault, { manifest as videoManifest } from '@leviro/toolkit-video/manifest';
import * as utilsRoot from '@leviro/toolkit-utils';
import { generateUuid, generatePassword, shaHex, md5Hex, randomInt } from '@leviro/toolkit-utils/crypto';
import { base64Encode, base64Decode, urlEncode, urlDecode, convertNumberBase, decodeJwt } from '@leviro/toolkit-utils/encoding';
import { code128ToSvg, encodeCode128B, buildVCard, wifiQrPayload } from '@leviro/toolkit-utils/codes';
import { qrMatrix, qrSvg, qrDataUrl, weakerEcc, MAX_QR_PAYLOAD_BYTES } from '@leviro/toolkit-utils/qr';
import { calculateAge, durationBetween, gregorianToHijri, hijriToGregorian, parseCron, cronNextRun, fromDate, fromTimestamp, getZoneInfo } from '@leviro/toolkit-utils/dates';
import { convertLength, convertMass, calculateBmi, calculateVat, calculateZakat, calculateGpa } from '@leviro/toolkit-utils/calculators';
import { hexToRgb, rgbToHex, rgbToHsl, hslToRgb, contrastRatio, generatePalette } from '@leviro/toolkit-utils/color';
import { PRAYER_METHODS, calculatePrayerTimes } from '@leviro/toolkit-utils/prayer-times';
import utilsManifestDefault, { manifest as utilsManifest } from '@leviro/toolkit-utils/manifest';

${CONSUMER_MOCK_HELPERS}

async function expectCode(fn, code) {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  assert.ok(isToolkitError(err), 'expected ToolkitError, got ' + String(err));
  assert.equal(err.code, code);
}

// --- core ---
const err = new ToolkitError('LIMIT_EXCEEDED', 'x');
assert.ok(err instanceof ToolkitError && isToolkitError(err));
const pdfHead = await toUint8Array(new TextEncoder().encode('%PDF-1.4 test'), { maxBytes: 1024 });
assert.equal(sniffFormat(pdfHead).category, 'pdf');
assert.equal(inspectZip(new Uint8Array(0)), null);
assert.equal(sanitizeFilename('../../عقد الإيجار 2026.pdf', { suffix: 'split', ext: '.pdf' }), 'عقد الإيجار 2026-split.pdf');
assert.equal(sourceStem('report.final.pdf'), 'report.final');
assert.throws(() => assertSafeArchive(new TextEncoder().encode('%PDF-no-zip'), 'XLSX'), (e) => e.code === 'MALFORMED_INPUT');
const abortCtx = createAbortContext({ timeoutMs: 2000 });
abortCtx.cleanup();

// --- text ---
assert.equal(markdownToWhatsapp('| A | B |\\n|---|---|\\n| 1 | 2 |', { rowLabel: (n) => \`Item \${n}\` }), '*Item 1*\\n- A: 1\\n- B: 2');
assert.equal(removeTashkeel('السَّلَامُ عَلَيْكُمْ'), 'السلام عليكم');
assert.equal(normalizeArabic('الإدارة'), normalizeArabic('الادارة'));
assert.equal(normalizeDigits('٢٠٢٦'), '2026');
assert.equal(detectScript('مرحبا React 2026'), 'mixed');
assert.equal(countTextStats('Hello world.\\n\\nSecond para.').words, 4);
assert.equal(decodeUnicodeEscapes('\\\\u0041\\\\u0042'), 'AB');
assert.equal(slugify('Hello World 2026'), 'hello-world-2026');
assert.equal(convertCase('hello world', 'title'), 'Hello World');
assert.ok(diffLines('a\\nb', 'a\\nc').some((r) => r.type === 'add'));
assert.equal(morseDecode(morseEncode('SOS')), 'SOS');
assert.ok(arabicToFranco('سلام').length > 0 && francoToArabic('salam').length > 0);
assert.equal(escapeHtml('<script>'), '&lt;script&gt;');
await expectCode(() => markdownToHtml('# Hi'), 'ENGINE_MISSING');
await expectCode(() => htmlToMarkdown('<h1>Hi</h1>'), 'ENGINE_MISSING');
assert.ok(Array.isArray(textManifest) && textManifest.length > 0 && textManifestDefault === textManifest);

// --- data ---
assert.equal(formatJson('{"a":1}', { minify: true }), '{"a":1}');
assert.equal(jsonSub(' {"b":2} ', { minify: true }), '{"b":2}');
assert.equal(validateJsonSub('{"a":1}').valid, true);
assert.ok(jsonTsSub('{"id":1}').includes('interface'));
assert.deepEqual(csvSub('id,n\\n1,أحمد'), [{ id: '1', n: 'أحمد' }]);
assert.equal(csvSerSub(parseCsv('a\\n=SUM(1)')), "a\\n'=SUM(1)");
assert.equal(serializeCsv([{ a: -5 }], { neutralizeFormulas: false }), 'a\\n-5');
assert.deepEqual(parseYaml('base: &b\\n  x: 1\\nd:\\n  <<: *b\\n  y: 2'), { base: { x: 1 }, d: { x: 1, y: 2 } });
assert.ok(yamlSub('d: 2026-12-23').d instanceof Date);
assert.equal(yamlDumpSub({ a: 1 }), 'a: 1\\n');
assert.deepEqual(parseXml('<!DOCTYPE r [<!ENTITY n "42">]><r>&n;</r>'), { r: '42' });
await expectCode(() => { parseXml('<!DOCTYPE r [<!ENTITY a "&a;">]><r>&a;</r>'); }, 'MALFORMED_INPUT');
assert.ok(xmlSerSub(xmlSub('<r><i>1</i><i>2</i></r>')).includes('<r>'));
assert.equal(convertData('{"a":1}', 'json', 'yaml'), 'a: 1\\n');
assert.equal(dumpYaml({ a: 1 }), 'a: 1\\n');
assert.equal(serializeXml({ r: { a: 1 } }).trim().startsWith('<r>'), true);
assert.ok(Array.isArray(dataManifest) && dataManifest.length > 0 && dataManifestDefault === dataManifest);

// --- image ---
const pngBytes = new Uint8Array(readFileSync('sample.png'));
const jpgBytes = new Uint8Array(readFileSync('sample.jpg'));
const uri = await imageToDataUri(pngBytes);
assert.ok(uri.startsWith('data:image/png;base64,'));
assert.equal(dataUriToBytes(uri).mime, 'image/png');
const exif = await parseExif(jpgBytes);
assert.equal(exif.hasExif, true);
const stripped = await stripJpegMetadata(jpgBytes);
assert.equal(stripped.orientation, 1);
assert.ok(stripped.bytes.length < jpgBytes.length);
assert.ok((await imgJpegForPdf(jpgBytes)) instanceof Uint8Array);
const preset = findSocialPreset('ig-square');
assert.ok(preset && presetRatio(preset) === 1);
assert.deepEqual(computeResize({ width: 100, height: 50 }, { width: 50, mode: 'fit' }), { width: 50, height: 25 });
assert.equal(computeCrop({ width: 100, height: 50 }, { x: 0, y: 0, width: 50, height: 50 }).width, 50);
assert.deepEqual(planTransform({ width: 100, height: 50 }, { rotate: 90 }), { width: 50, height: 100 });
assert.ok(ENCODABLE_FORMATS.includes('image/png'));
await expectCode(() => resizeImage(pngBytes, { width: 4 }), 'RUNTIME_UNSUPPORTED');
const mockDom = makeBrowserImageDom(8, 6);
const resized = await resizeImage(pngBytes, { width: 4 }, { dom: mockDom.dom });
assert.ok(resized instanceof Uint8Array && mockDom.canvases[0].width === 4);
assert.ok((await compressImage(pngBytes, { dom: mockDom.dom })).bytes instanceof Uint8Array);
assert.ok((await convertImage(pngBytes, { format: 'image/jpeg', dom: mockDom.dom })) instanceof Uint8Array);
assert.ok((await stripImageMetadata(pngBytes, { dom: mockDom.dom })) instanceof Uint8Array);
await expectCode(() => openImage(pngBytes), 'ENGINE_MISSING');
await expectCode(() => readImageMetadata(pngBytes), 'ENGINE_MISSING');
await expectCode(() => hasTransparency(pngBytes), 'ENGINE_MISSING');
await expectCode(() => transformImage(pngBytes, { format: 'jpeg' }), 'ENGINE_MISSING');
assert.equal(await withImageTimeout(Promise.resolve(42), 'ok', 1000), 42);
assert.ok(Array.isArray(imageManifest) && imageManifest.length > 0 && imageManifestDefault === imageManifest);

// --- pdf ---
const pdfBytes = new Uint8Array(readFileSync('native.pdf'));
const pdfInfo = await inspectPdf(pdfBytes);
assert.ok(pdfInfo.pageCount >= 1 && pdfInfo.encrypted === false);
const merged = await mergePdf([pdfBytes, pdfBytes]);
const mInfo = await inspectPdf(merged);
assert.equal(mInfo.pageCount, pdfInfo.pageCount * 2);
const splitOne = await splitPdf(merged, { ranges: '1' });
assert.equal((await inspectPdf(splitOne)).pageCount, 1);
assert.equal((await splitPdf(merged, { chunkPages: 1 })).length, mInfo.pageCount);
const organized = await organizePdf(merged, { order: [mInfo.pageCount - 1, 0], rotations: { 0: 90 } });
assert.equal((await inspectPdf(organized)).pages[1].rotation, 90);
assert.deepEqual(parsePageRanges('1-3', { pageCount: 5 }), [0, 1, 2]);
const imgInfo = await inspectImageHeader(pngBytes);
assert.equal(imgInfo.width, 8);
const fromImages = await imagesToPdf([pngBytes], { pageSize: PDF_PAGE_PRESETS.a4 ? 'a4' : 'fit' });
assert.equal((await inspectPdf(fromImages)).pageCount, 1);
await expectCode(() => renderPdfPages(pdfBytes, { createCanvas: () => { throw new Error('unused'); } }), 'ENGINE_MISSING');
await expectCode(() => extractPdfText(pdfBytes), 'ENGINE_MISSING');
assert.ok(Array.isArray(pdfManifest) && pdfManifest.length > 0 && pdfManifestDefault === pdfManifest);

// --- audio ---
assert.ok(AUDIO_FORMATS.includes('mp3') && isAudioFormat('opus') && codecFor('opus') === 'libopus');
assert.ok(AUDIO_MAX_SEC > 0);
const audioTrim = trimAudio({ startSec: 1, durationSec: 5 });
assert.ok(audioTrim.args.includes(AUDIO_IN) && audioTrim.args.includes(AUDIO_OUT));
assert.ok(extractAudio({ format: 'mp3' }).args.includes('-vn'));
assert.ok(convertAudio({ format: 'wav' }).outputExt === 'wav');
assert.ok(toVoiceNote().outputExt === 'ogg');
assert.ok(Array.isArray(audioManifest) && audioManifest.length > 0 && audioManifestDefault === audioManifest);

// --- video ---
assert.ok(VIDEO_FORMATS.includes('mp4') && VIDEO_QUALITIES.includes('medium') && VIDEO_MAX_SEC > 0);
assert.ok(muteVideo().args.includes(VIDEO_IN) && muteVideo().args.includes(VIDEO_OUT));
assert.ok(trimVideo({ startSec: 0, durationSec: 3 }).args.includes('-ss') || trimVideo({ startSec: 1, durationSec: 3 }).args.includes('-ss'));
assert.equal(convertVideo({ format: 'webm' }).outputExt, 'webm');
assert.equal(mediaTier({ deviceMemoryGb: 2, hasWasm: true }), 'reduced');
assert.ok(asMegabytes(maxInputBytes({ hasWasm: true })) > 1);
const nodeRunner = createNodeFfmpegRunner({ ffmpegPath: '/nonexistent/ffmpeg-binary' });
await expectCode(() => nodeRunner.run({ plan: muteVideo(), input: new Uint8Array([1, 2]), inputExt: 'mp4' }), 'ENGINE_MISSING');
const hints = readDeviceHints();
assert.ok(typeof hints === 'object');
const fakeFfmpeg = makeFakeBrowserFfmpeg(new Uint8Array([7, 7, 7]));
const browserRunner = createBrowserFfmpegRunner({ ffmpeg: fakeFfmpeg.ffmpeg });
const runnerOut = await browserRunner.run({ plan: muteVideo(), input: new Uint8Array([1, 2]), inputExt: 'mp4' });
assert.deepEqual(runnerOut, new Uint8Array([7, 7, 7]));
assert.ok(fakeFfmpeg.execCalls.length === 1);
assert.ok(Array.isArray(videoManifest) && videoManifest.length > 0 && videoManifestDefault === videoManifest);

// --- utils ---
assert.equal(utilsRoot.base64Decode(utilsRoot.base64Encode('hello')), 'hello');
assert.equal(generateUuid().length, 36);
assert.equal(generatePassword({ length: 16 }).password.length, 16);
assert.equal(await shaHex('SHA-256', 'abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
assert.equal(md5Hex('abc'), '900150983cd24fb0d6963f7d28e17f72');
assert.ok(randomInt(1, 10) >= 1 && randomInt(1, 10) <= 10);
assert.equal(base64Decode(base64Encode('Lev!')), 'Lev!');
assert.equal(urlDecode(urlEncode('a b')), 'a b');
assert.equal(convertNumberBase('ff', 16, 10), '255');
const jwtPayload = Buffer.from('{"sub":"1"}').toString('base64url');
assert.equal(decodeJwt(\`eyJhbGciOiJIUzI1NiJ9.\${jwtPayload}.sig\`).payload.sub, '1');
assert.ok(encodeCode128B('ABC') && code128ToSvg('ABC').includes('<svg'));
assert.ok(buildVCard({ firstName: 'A', phone: '+100' }).includes('\\r\\n'));
assert.ok(wifiQrPayload({ ssid: 'Net', password: 'pw', encryption: 'WPA' }).startsWith('WIFI:'));
assert.equal(weakerEcc('H'), 'Q');
assert.equal(MAX_QR_PAYLOAD_BYTES, 2953);
await expectCode(() => qrSvg('https://example.com'), 'ENGINE_MISSING');
await expectCode(() => qrMatrix('https://example.com'), 'ENGINE_MISSING');
await expectCode(() => qrDataUrl('https://example.com'), 'ENGINE_MISSING');
assert.equal(calculateAge('2000-01-01', '2026-01-01').years, 26);
assert.equal(durationBetween('2026-01-01T00:00:00Z', '2026-01-01T01:00:00Z').totalHours, 1);
const hDate = gregorianToHijri('2026-01-01');
assert.ok(hijriToGregorian(hDate) instanceof Date);
assert.ok(parseCron('0 12 * * *').hours.has(12));
assert.ok(cronNextRun('0 12 * * *', new Date('2026-01-01T00:00:00Z')) instanceof Date);
assert.equal(fromTimestamp(0, { unit: 's' }).year, 1970);
assert.equal(fromDate('2026-01-01T00:00:00Z').s, 1767225600);
assert.equal(getZoneInfo('2026-01-01T00:00:00Z', 'UTC').offsetMinutes, 0);
assert.equal(convertLength(1, 'km', 'm'), 1000);
assert.equal(convertMass(1, 'kg', 'g'), 1000);
assert.equal(calculateBmi(70, 175).category, 'normal');
assert.equal(calculateVat(100, { ratePercent: 15 }).output, 115);
assert.equal(calculateZakat({ cash: 10000, goldPricePerGram: 100, nisabBasis: 'gold' }).liable, true);
assert.ok(calculateGpa([{ grade: 'A', credits: 3 }]).gpa === 4);
assert.deepEqual(hexToRgb('#ff0000'), { r: 255, g: 0, b: 0 });
assert.equal(rgbToHex({ r: 255, g: 0, b: 0 }), '#ff0000');
assert.equal(hslToRgb(rgbToHsl({ r: 255, g: 0, b: 0 })).r, 255);
assert.equal(contrastRatio('#000000', '#ffffff').ratio, 21);
assert.equal(generatePalette('#336699').shades.length > 0, true);
assert.ok(PRAYER_METHODS.includes('UmmAlQura'));
await expectCode(() => calculatePrayerTimes({ latitude: 21.4225, longitude: 39.8262 }), 'ENGINE_MISSING');
assert.ok(Array.isArray(utilsManifest) && utilsManifest.length > 0 && utilsManifestDefault === utilsManifest);
console.log('zero-dep ESM OK');
`,
    );
    return sh('node', ['run.mjs'], { cwd: zeroEsmDir }).trim();
  });

  // =========================================================================
  // 2. Zero-dep CJS consumer (`require` for every package + subpath)
  // =========================================================================
  const zeroCjsDir = join(work, 'zero-cjs');
  mkdirSafe(zeroCjsDir);
  writeFileSync(
    join(zeroCjsDir, 'package.json'),
    JSON.stringify({ name: 'smoke-zero-cjs', private: true }),
  );
  writeCommonFixtures(zeroCjsDir);
  npmInstallOffline(zeroCjsDir, ZERO_DEP_TARBALLS);

  await check('Zero-dep CJS (core, text, data, image, pdf, audio, video, utils)', async () => {
    writeFileSync(
      join(zeroCjsDir, 'run.cjs'),
      `const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const core = require('@leviro/toolkit-core');
const text = require('@leviro/toolkit-text');
const textManifest = require('@leviro/toolkit-text/manifest');
const textMarkdown = require('@leviro/toolkit-text/markdown');
const textHtmlToMd = require('@leviro/toolkit-text/html-to-markdown');
const data = require('@leviro/toolkit-data');
const dataJson = require('@leviro/toolkit-data/json');
const dataCsv = require('@leviro/toolkit-data/csv');
const dataYaml = require('@leviro/toolkit-data/yaml');
const dataXml = require('@leviro/toolkit-data/xml');
const dataManifest = require('@leviro/toolkit-data/manifest');
const image = require('@leviro/toolkit-image');
const imageBrowser = require('@leviro/toolkit-image/browser');
const imageSharp = require('@leviro/toolkit-image/node-sharp');
const imageManifest = require('@leviro/toolkit-image/manifest');
const pdf = require('@leviro/toolkit-pdf');
const pdfRender = require('@leviro/toolkit-pdf/browser-render');
const pdfExtract = require('@leviro/toolkit-pdf/text-extract');
const pdfManifest = require('@leviro/toolkit-pdf/manifest');
const audio = require('@leviro/toolkit-audio');
const audioManifest = require('@leviro/toolkit-audio/manifest');
const video = require('@leviro/toolkit-video');
const videoNode = require('@leviro/toolkit-video/node-ffmpeg');
const videoBrowser = require('@leviro/toolkit-video/browser-ffmpeg');
const videoManifest = require('@leviro/toolkit-video/manifest');
const utils = require('@leviro/toolkit-utils');
const utilsCrypto = require('@leviro/toolkit-utils/crypto');
const utilsEncoding = require('@leviro/toolkit-utils/encoding');
const utilsCodes = require('@leviro/toolkit-utils/codes');
const utilsQr = require('@leviro/toolkit-utils/qr');
const utilsDates = require('@leviro/toolkit-utils/dates');
const utilsCalc = require('@leviro/toolkit-utils/calculators');
const utilsColor = require('@leviro/toolkit-utils/color');
const utilsPrayer = require('@leviro/toolkit-utils/prayer-times');
const utilsManifest = require('@leviro/toolkit-utils/manifest');

${CONSUMER_MOCK_HELPERS}

async function expectCode(fn, code) {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  assert.ok(core.isToolkitError(err), 'expected ToolkitError');
  assert.equal(err.code, code);
}

(async () => {
  const pngBytes = new Uint8Array(readFileSync('sample.png'));
  const jpgBytes = new Uint8Array(readFileSync('sample.jpg'));
  const pdfBytes = new Uint8Array(readFileSync('native.pdf'));

  assert.equal(core.sniffFormat(pngBytes).category, 'png');
  assert.equal(core.sanitizeFilename('تقرير.docx', { ext: '.docx' }), 'تقرير.docx');

  assert.equal(text.removeTashkeel('مُحَمَّدٌ'), 'محمد');
  assert.equal(textMarkdown.escapeHtml('<b>'), '&lt;b&gt;');
  await expectCode(() => textMarkdown.markdownToHtml('# Hi'), 'ENGINE_MISSING');
  await expectCode(() => textHtmlToMd.htmlToMarkdown('<h1>Hi</h1>'), 'ENGINE_MISSING');
  assert.ok(Array.isArray(textManifest.manifest));

  assert.equal(dataJson.formatJson('{"a":1}', { minify: true }), '{"a":1}');
  assert.deepEqual(dataCsv.parseCsv('a\\n1'), [{ a: '1' }]);
  assert.ok(dataYaml.parseYaml('d: 2026-12-23').d instanceof Date);
  assert.deepEqual(dataXml.parseXml('<r v="42"/>'), { r: { '@_v': '42' } });
  assert.equal(data.convertData('a: 1\\n', 'yaml', 'json'), '{\\n  "a": 1\\n}');
  assert.ok(Array.isArray(dataManifest.manifest));

  assert.ok((await image.imageToDataUri(pngBytes)).startsWith('data:image/png;base64,'));
  assert.equal((await image.stripJpegMetadata(jpgBytes)).orientation, 1);
  const mockDom = makeBrowserImageDom(8, 6);
  assert.ok((await imageBrowser.resizeImage(pngBytes, { width: 4 }, { dom: mockDom.dom })) instanceof Uint8Array);
  await expectCode(() => imageSharp.openImage(pngBytes), 'ENGINE_MISSING');
  assert.ok(Array.isArray(imageManifest.manifest));

  const merged = await pdf.mergePdf([pdfBytes, pdfBytes]);
  assert.equal((await pdf.inspectPdf(merged)).pageCount, (await pdf.inspectPdf(pdfBytes)).pageCount * 2);
  await expectCode(() => pdfRender.renderPdfPages(pdfBytes, { createCanvas: () => { throw new Error('unused'); } }), 'ENGINE_MISSING');
  await expectCode(() => pdfExtract.extractPdfText(pdfBytes), 'ENGINE_MISSING');
  assert.ok(Array.isArray(pdfManifest.manifest));

  assert.ok(audio.trimAudio({ startSec: 0, durationSec: 5 }).args.includes('-c'));
  assert.ok(Array.isArray(audioManifest.manifest));

  assert.ok(video.muteVideo().args.includes('-an'));
  const nodeRunner = videoNode.createNodeFfmpegRunner({ ffmpegPath: '/nonexistent/ffmpeg-bin' });
  await expectCode(() => nodeRunner.run({ plan: video.muteVideo(), input: new Uint8Array([1]), inputExt: 'mp4' }), 'ENGINE_MISSING');
  const fakeFfmpeg = makeFakeBrowserFfmpeg(new Uint8Array([5, 6]));
  const browserRunner = videoBrowser.createBrowserFfmpegRunner({ ffmpeg: fakeFfmpeg.ffmpeg });
  assert.deepEqual(await browserRunner.run({ plan: video.muteVideo(), input: new Uint8Array([1]), inputExt: 'mp4' }), new Uint8Array([5, 6]));
  assert.ok(Array.isArray(videoManifest.manifest));

  assert.equal(utils.base64Decode(utilsEncoding.base64Encode('hi')), 'hi');
  assert.equal(utilsCrypto.md5Hex('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.ok(utilsCodes.code128ToSvg('HI').includes('<svg'));
  assert.equal(utilsQr.weakerEcc('M'), 'L');
  await expectCode(() => utilsQr.qrSvg('x'), 'ENGINE_MISSING');
  assert.equal(utilsDates.fromTimestamp(0, { unit: 's' }).year, 1970);
  assert.equal(utilsCalc.calculateVat(100, { ratePercent: 15 }).output, 115);
  assert.equal(utilsColor.contrastRatio('#000', '#fff').ratio, 21);
  assert.ok(utilsPrayer.PRAYER_METHODS.includes('UmmAlQura'));
  await expectCode(() => utilsPrayer.calculatePrayerTimes({ latitude: 21.42, longitude: 39.82 }), 'ENGINE_MISSING');
  assert.ok(Array.isArray(utilsManifest.manifest));
  console.log('zero-dep CJS OK');
})().catch((e) => { console.error(e); process.exit(1); });
`,
    );
    return sh('node', ['run.cjs'], { cwd: zeroCjsDir }).trim();
  });

  // =========================================================================
  // 3. TypeScript NodeNext declaration resolution (zero-dep 8 packages)
  // =========================================================================
  const tsDir = join(work, 'zero-ts');
  mkdirSafe(tsDir);
  writeFileSync(
    join(tsDir, 'package.json'),
    JSON.stringify({ name: 'smoke-zero-ts', private: true, type: 'module' }),
  );
  npmInstallOffline(tsDir, ZERO_DEP_TARBALLS);

  await check(
    'TypeScript NodeNext (core, text, data, image, pdf, audio, video, utils)',
    async () => {
      writeFileSync(
        join(tsDir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            target: 'ES2022',
            lib: ['ES2022', 'DOM'],
            strict: true,
            skipLibCheck: true,
            noEmit: true,
          },
          include: ['consumer.ts'],
        }),
      );
      writeFileSync(
        join(tsDir, 'consumer.ts'),
        `import { ToolkitError, type ToolDescriptor, sniffFormat } from '@leviro/toolkit-core';
import { markdownToWhatsapp } from '@leviro/toolkit-text';
import { manifest as textManifest } from '@leviro/toolkit-text/manifest';
import { escapeHtml, markdownToHtml } from '@leviro/toolkit-text/markdown';
import { htmlToMarkdown } from '@leviro/toolkit-text/html-to-markdown';
import { convertData, formatJson } from '@leviro/toolkit-data';
import { validateJson } from '@leviro/toolkit-data/json';
import { parseCsv } from '@leviro/toolkit-data/csv';
import { parseYaml } from '@leviro/toolkit-data/yaml';
import { parseXml } from '@leviro/toolkit-data/xml';
import { manifest as dataManifest } from '@leviro/toolkit-data/manifest';
import { computeResize, parseExif } from '@leviro/toolkit-image';
import { resizeImage, type ImageDom } from '@leviro/toolkit-image/browser';
import { openImage, type ImageMetadata } from '@leviro/toolkit-image/node-sharp';
import { manifest as imageManifest } from '@leviro/toolkit-image/manifest';
import { inspectPdf, imagesToPdf, type PdfInspection } from '@leviro/toolkit-pdf';
import { renderPdfPages, type PdfRenderedPage } from '@leviro/toolkit-pdf/browser-render';
import { extractPdfText, type ExtractedPdfText } from '@leviro/toolkit-pdf/text-extract';
import { manifest as pdfManifest } from '@leviro/toolkit-pdf/manifest';
import { trimAudio, type FfmpegPlan } from '@leviro/toolkit-audio';
import { manifest as audioManifest } from '@leviro/toolkit-audio/manifest';
import { muteVideo, mediaTier } from '@leviro/toolkit-video';
import { createNodeFfmpegRunner } from '@leviro/toolkit-video/node-ffmpeg';
import { createBrowserFfmpegRunner, type FfmpegInstanceLike } from '@leviro/toolkit-video/browser-ffmpeg';
import { manifest as videoManifest } from '@leviro/toolkit-video/manifest';
import { generateUuid } from '@leviro/toolkit-utils';
import { shaHex } from '@leviro/toolkit-utils/crypto';
import { base64Encode } from '@leviro/toolkit-utils/encoding';
import { code128ToSvg } from '@leviro/toolkit-utils/codes';
import { qrSvg, type QrOutcome } from '@leviro/toolkit-utils/qr';
import { calculateAge } from '@leviro/toolkit-utils/dates';
import { calculateVat } from '@leviro/toolkit-utils/calculators';
import { contrastRatio } from '@leviro/toolkit-utils/color';
import { calculatePrayerTimes, type PrayerTimesResult } from '@leviro/toolkit-utils/prayer-times';
import { manifest as utilsManifest } from '@leviro/toolkit-utils/manifest';

export async function verifyTypes(
  bytes: Uint8Array,
  dom: ImageDom,
  ffmpeg: FfmpegInstanceLike,
): Promise<{
  err: ToolkitError;
  manifests: ReadonlyArray<ToolDescriptor>[];
  plan: FfmpegPlan;
  meta: Promise<ImageMetadata>;
  pdf: Promise<PdfInspection>;
  rendered: Promise<PdfRenderedPage[]>;
  extracted: Promise<ExtractedPdfText>;
  qr: Promise<QrOutcome<string>>;
  prayer: Promise<PrayerTimesResult>;
}> {
  const err = new ToolkitError('INVALID_INPUT', 'test');
  const sniff = sniffFormat(bytes);
  if (sniff) void sniff.category;
  void markdownToWhatsapp('hi');
  void escapeHtml('<a>');
  void markdownToHtml('# a');
  void htmlToMarkdown('<h1>a</h1>');
  void formatJson('{}');
  void convertData('{}', 'json', 'yaml');
  void validateJson('{}');
  void parseCsv('a\\n1');
  void parseYaml('a: 1');
  void parseXml('<r/>');
  void computeResize({ width: 10, height: 10 }, { width: 5, mode: 'fit' });
  void parseExif(bytes);
  void resizeImage(bytes, { width: 5 }, { dom });
  void imagesToPdf([bytes]);
  const runner = createNodeFfmpegRunner();
  void runner;
  void createBrowserFfmpegRunner({ ffmpeg });
  void mediaTier({ deviceMemoryGb: 4, hasWasm: true });
  void generateUuid();
  void shaHex('SHA-256', 'x');
  void base64Encode('x');
  void code128ToSvg('X');
  void calculateAge('2000-01-01', '2026-01-01');
  void calculateVat(100, { ratePercent: 15 });
  void contrastRatio('#000000', '#ffffff');
  return {
    err,
    manifests: [
      textManifest, dataManifest, imageManifest, pdfManifest, audioManifest, videoManifest, utilsManifest,
    ],
    plan: muteVideo() satisfies FfmpegPlan ? trimAudio({ startSec: 0, durationSec: 1 }) : trimAudio({ startSec: 0, durationSec: 1 }),
    meta: openImage(bytes).then((h) => h.metadata()),
    pdf: inspectPdf(bytes),
    rendered: renderPdfPages(bytes, { createCanvas: () => { throw new Error('x'); } }),
    extracted: extractPdfText(bytes),
    qr: qrSvg('x'),
    prayer: calculatePrayerTimes({ latitude: 21.4, longitude: 39.8 }),
  };
}
`,
      );
      tscCheck(tsDir);
      return 'tsc --noEmit OK';
    },
  );

  // =========================================================================
  // 4. esbuild Browser + Web Worker bundle (`--platform=browser --format=esm`)
  // =========================================================================
  await check('Bundler esbuild browser/worker ESM + Worker execution', async () => {
    const workerEntry = join(zeroEsmDir, 'browser-worker-entry.mjs');
    const workerBundle = join(zeroEsmDir, 'browser-worker.bundle.mjs');
    const workerMeta = join(zeroEsmDir, 'browser-worker.meta.json');
    // Keep the browser/worker bundle itself free of node:* imports; a tiny
    // worker runner wrapper loads the pure browser bundle inside Worker threads.
    writeFileSync(
      workerEntry,
      `import { ToolkitError, sniffFormat, sanitizeFilename } from '@leviro/toolkit-core';
import { removeTashkeel, markdownToWhatsapp } from '@leviro/toolkit-text';
import { manifest as textManifest } from '@leviro/toolkit-text/manifest';
import { escapeHtml, markdownToHtml } from '@leviro/toolkit-text/markdown';
import { htmlToMarkdown } from '@leviro/toolkit-text/html-to-markdown';
import { convertData } from '@leviro/toolkit-data';
import { formatJson } from '@leviro/toolkit-data/json';
import { parseCsv } from '@leviro/toolkit-data/csv';
import { parseYaml } from '@leviro/toolkit-data/yaml';
import { parseXml } from '@leviro/toolkit-data/xml';
import { manifest as dataManifest } from '@leviro/toolkit-data/manifest';
import { imageToDataUri, computeResize } from '@leviro/toolkit-image';
import { resizeImage } from '@leviro/toolkit-image/browser';
import { manifest as imageManifest } from '@leviro/toolkit-image/manifest';
import { parsePageRanges, imagesToPdf, inspectPdf } from '@leviro/toolkit-pdf';
import { renderPdfPages } from '@leviro/toolkit-pdf/browser-render';
import { extractPdfText } from '@leviro/toolkit-pdf/text-extract';
import { manifest as pdfManifest } from '@leviro/toolkit-pdf/manifest';
import { trimAudio } from '@leviro/toolkit-audio';
import { manifest as audioManifest } from '@leviro/toolkit-audio/manifest';
import { muteVideo, mediaTier } from '@leviro/toolkit-video';
import { createBrowserFfmpegRunner, readDeviceHints } from '@leviro/toolkit-video/browser-ffmpeg';
import { manifest as videoManifest } from '@leviro/toolkit-video/manifest';
import { generateUuid } from '@leviro/toolkit-utils';
import { shaHex } from '@leviro/toolkit-utils/crypto';
import { base64Encode, base64Decode } from '@leviro/toolkit-utils/encoding';
import { code128ToSvg } from '@leviro/toolkit-utils/codes';
import { qrSvg, weakerEcc } from '@leviro/toolkit-utils/qr';
import { calculateAge } from '@leviro/toolkit-utils/dates';
import { calculateVat } from '@leviro/toolkit-utils/calculators';
import { contrastRatio } from '@leviro/toolkit-utils/color';
import { calculatePrayerTimes, PRAYER_METHODS } from '@leviro/toolkit-utils/prayer-times';
import { manifest as utilsManifest } from '@leviro/toolkit-utils/manifest';

${CONSUMER_MOCK_HELPERS}

export async function runBrowserChecks(pngBytes) {
  if (sniffFormat(pngBytes).category !== 'png') throw new Error('sniff failed');
  if (sanitizeFilename('a/b.png', { ext: '.png' }) !== 'b.png') throw new Error('sanitize failed');
  if (!(new ToolkitError('INVALID_INPUT', 'x') instanceof ToolkitError)) throw new Error('error failed');
  if (removeTashkeel('مُحَمَّد') !== 'محمد') throw new Error('tashkeel failed');
  if (!markdownToWhatsapp('# Hi').includes('*Hi*')) throw new Error('wa failed');
  if (escapeHtml('<a>') !== '&lt;a&gt;') throw new Error('escapeHtml failed');
  if (convertData(formatJson('{"a":1}'), 'json', 'yaml') !== 'a: 1\\n') throw new Error('data failed');
  if (parseCsv('a\\n1')[0].a !== '1' || parseYaml('a: 1').a !== 1 || parseXml('<r>1</r>').r !== 1) throw new Error('data subpaths failed');
  if (!(await imageToDataUri(pngBytes)).startsWith('data:image/png;base64,')) throw new Error('dataUri failed');
  if (computeResize({ width: 100, height: 50 }, { width: 50, mode: 'fit' }).width !== 50) throw new Error('computeResize failed');
  const mockDom = makeBrowserImageDom(8, 6);
  if (!((await resizeImage(pngBytes, { width: 2 }, { dom: mockDom.dom })) instanceof Uint8Array)) throw new Error('resizeImage failed');
  const outPdf = await imagesToPdf([pngBytes]);
  if ((await inspectPdf(outPdf)).pageCount !== 1) throw new Error('imagesToPdf failed');
  if (parsePageRanges('1-2', { pageCount: 3 }).length !== 2) throw new Error('ranges failed');
  if (trimAudio({ startSec: 0, durationSec: 2 }).args.length < 3) throw new Error('audio failed');
  if (mediaTier({ deviceMemoryGb: 2, hasWasm: true }) !== 'reduced') throw new Error('video tier failed');
  void readDeviceHints();
  const fakeFfmpeg = makeFakeBrowserFfmpeg(new Uint8Array([3, 4]));
  const runner = createBrowserFfmpegRunner({ ffmpeg: fakeFfmpeg.ffmpeg });
  if ((await runner.run({ plan: muteVideo(), input: new Uint8Array([1]), inputExt: 'mp4' })).length !== 2) throw new Error('browser-ffmpeg failed');
  if (generateUuid().length !== 36 || base64Decode(base64Encode('ok')) !== 'ok') throw new Error('utils failed');
  if ((await shaHex('SHA-256', 'abc')).length !== 64 || !code128ToSvg('A').includes('<svg')) throw new Error('crypto/codes failed');
  if (weakerEcc('H') !== 'Q' || !PRAYER_METHODS.includes('UmmAlQura')) throw new Error('qr/prayer pure failed');
  if (calculateAge('2000-01-01', '2026-01-01').years !== 26 || calculateVat(100, { ratePercent: 15 }).output !== 115 || contrastRatio('#000', '#fff').ratio !== 21) throw new Error('dates/calc/color failed');
  for (const m of [textManifest, dataManifest, imageManifest, pdfManifest, audioManifest, videoManifest, utilsManifest]) {
    if (!Array.isArray(m) || m.length === 0) throw new Error('manifest failed');
  }
  // Ensure absent-peer lazy imports keep working in browser bundles without statically pulling optional peers.
  for (const fn of [() => markdownToHtml('# a'), () => htmlToMarkdown('<h1>a</h1>'), () => renderPdfPages(outPdf, { createCanvas: () => { throw new Error('x'); } }), () => extractPdfText(outPdf), () => qrSvg('x'), () => calculatePrayerTimes({ latitude: 21.4, longitude: 39.8 })]) {
    let code = null;
    try { await fn(); } catch (e) { code = e?.code; }
    if (code !== 'ENGINE_MISSING') throw new Error('expected ENGINE_MISSING, got ' + code);
  }
  return 'browser/worker bundle OK';
}
`,
    );
    esbuildBundle(zeroEsmDir, [
      workerEntry,
      '--bundle',
      '--platform=browser',
      '--format=esm',
      '--target=es2022',
      ...PEER_EXTERNALS,
      `--metafile=${workerMeta}`,
      `--outfile=${workerBundle}`,
    ]);
    const meta = JSON.parse(readFileSync(workerMeta, 'utf8'));
    const bundleText = readFileSync(workerBundle, 'utf8');
    const outputMeta = Object.values(meta.outputs).find((o) => o.entryPoint);
    const externalImports = (outputMeta?.imports ?? []).map((i) => i.path);
    const nodeBuiltins = externalImports.filter(
      (p) =>
        p.startsWith('node:') ||
        /^(fs|path|crypto|child_process|os|zlib|stream|buffer|util|events|module)$/.test(p),
    );
    if (nodeBuiltins.length > 0 || /from\s+["']node:/.test(bundleText)) {
      throw new Error(`Browser bundle pulled Node builtins: ${nodeBuiltins.join(', ')}`);
    }

    const workerHarness = join(zeroEsmDir, 'worker-harness.mjs');
    writeFileSync(
      workerHarness,
      `import { parentPort, workerData } from 'node:worker_threads';
import { runBrowserChecks } from './browser-worker.bundle.mjs';
const msg = await runBrowserChecks(workerData.pngBytes);
parentPort.postMessage(msg);
`,
    );
    const workerWrapper = join(zeroEsmDir, 'run-worker.mjs');
    writeFileSync(
      workerWrapper,
      `import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
const pngBytes = new Uint8Array(readFileSync('sample.png'));
const w = new Worker(new URL('./worker-harness.mjs', import.meta.url), { workerData: { pngBytes } });
w.on('message', (m) => console.log(m));
w.on('error', (e) => { console.error(e); process.exit(1); });
w.on('exit', (c) => { if (c !== 0) process.exit(c); });
`,
    );
    return sh('node', ['run-worker.mjs'], { cwd: zeroEsmDir }).trim();
  });

  // =========================================================================
  // 5. esbuild Node ESM bundle + Single-file CJS bundle (Node SEA simulation)
  // =========================================================================
  const seaEntry = join(zeroEsmDir, 'sea-entry.mjs');
  writeFileSync(
    seaEntry,
    `import { readFileSync } from 'node:fs';
import { ToolkitError, sniffFormat, sanitizeFilename, createAbortContext } from '@leviro/toolkit-core';
import { markdownToWhatsapp, removeTashkeel, normalizeDigits } from '@leviro/toolkit-text';
import { manifest as textManifest } from '@leviro/toolkit-text/manifest';
import { convertData, formatJson, parseCsv, parseYaml, parseXml } from '@leviro/toolkit-data';
import { manifest as dataManifest } from '@leviro/toolkit-data/manifest';
import { imageToDataUri, stripJpegMetadata } from '@leviro/toolkit-image';
import { openImage } from '@leviro/toolkit-image/node-sharp';
import { manifest as imageManifest } from '@leviro/toolkit-image/manifest';
import { mergePdf, inspectPdf, parsePageRanges, imagesToPdf } from '@leviro/toolkit-pdf';
import { manifest as pdfManifest } from '@leviro/toolkit-pdf/manifest';
import { trimAudio, toVoiceNote } from '@leviro/toolkit-audio';
import { manifest as audioManifest } from '@leviro/toolkit-audio/manifest';
import { muteVideo, convertVideo } from '@leviro/toolkit-video';
import { createNodeFfmpegRunner } from '@leviro/toolkit-video/node-ffmpeg';
import { manifest as videoManifest } from '@leviro/toolkit-video/manifest';
import { generateUuid } from '@leviro/toolkit-utils';
import { shaHex } from '@leviro/toolkit-utils/crypto';
import { base64Encode, base64Decode } from '@leviro/toolkit-utils/encoding';
import { code128ToSvg } from '@leviro/toolkit-utils/codes';
import { calculateAge } from '@leviro/toolkit-utils/dates';
import { calculateVat } from '@leviro/toolkit-utils/calculators';
import { contrastRatio } from '@leviro/toolkit-utils/color';
import { manifest as utilsManifest } from '@leviro/toolkit-utils/manifest';

const ctx = createAbortContext({ timeoutMs: 5000 });
if (sniffFormat(new TextEncoder().encode('%PDF-1.7')).category !== 'pdf') throw new Error('sniff failed');
if (sanitizeFilename('خ.pdf', { ext: '.pdf' }) !== 'خ.pdf') throw new Error('sanitize failed');
if (!(new ToolkitError('TIMEOUT', 'x') instanceof ToolkitError)) throw new Error('error failed');
if (removeTashkeel('السَّلَامُ') !== 'السلام' || normalizeDigits('٢٠٢٦') !== '2026') throw new Error('text failed');
if (!markdownToWhatsapp('| A |\\n|---|\\n| 1 |', { rowLabel: (n) => 'Item ' + n }).includes('Item 1')) throw new Error('wa failed');
if (formatJson('{"a":1}', { minify: true }) !== '{"a":1}' || parseCsv('a\\n1')[0].a !== '1') throw new Error('data failed');
if (!(parseYaml('d: 2026-12-23').d instanceof Date) || parseXml('<r v="42"/>').r['@_v'] !== '42') throw new Error('yaml/xml failed');
if (convertData('{"a":1}', 'json', 'yaml') !== 'a: 1\\n') throw new Error('convert failed');
if (JSON.stringify(parsePageRanges('1-2', { pageCount: 3 })) !== '[0,1]') throw new Error('ranges failed');
if (trimAudio({ startSec: 0, durationSec: 2 }).args.length < 3 || toVoiceNote().outputExt !== 'ogg') throw new Error('audio failed');
if (muteVideo().args.length < 4 || convertVideo({ format: 'mp4' }).outputExt !== 'mp4') throw new Error('video failed');
if (generateUuid().length !== 36 || base64Decode(base64Encode('z')) !== 'z') throw new Error('utils failed');
if (!code128ToSvg('Z').includes('<svg') || calculateAge('2000-01-01', '2026-01-01').years !== 26) throw new Error('codes/dates failed');
if (calculateVat(100, { ratePercent: 15 }).output !== 115 || contrastRatio('#000', '#fff').ratio !== 21) throw new Error('calc/color failed');
for (const m of [textManifest, dataManifest, imageManifest, pdfManifest, audioManifest, videoManifest, utilsManifest]) {
  if (!Array.isArray(m) || m.length === 0) throw new Error('manifest failed');
}

(async () => {
  const pdf = new Uint8Array(readFileSync('native.pdf'));
  const png = new Uint8Array(readFileSync('sample.png'));
  const jpg = new Uint8Array(readFileSync('sample.jpg'));
  if (!(await imageToDataUri(png)).startsWith('data:image/png;base64,')) throw new Error('imageToDataUri failed');
  if ((await stripJpegMetadata(jpg)).orientation !== 1) throw new Error('stripJpeg failed');
  if ((await shaHex('SHA-256', 'abc')).length !== 64) throw new Error('shaHex failed');
  const merged = await mergePdf([pdf, pdf, await imagesToPdf([png])]);
  const info = await inspectPdf(merged);
  if (!(info.pageCount >= 3)) throw new Error('pdf merge failed');
  let sharpCode = null;
  try { await openImage(png); } catch (e) { sharpCode = e?.code; }
  if (sharpCode !== 'ENGINE_MISSING') throw new Error('expected ENGINE_MISSING from openImage');
  let ffCode = null;
  try { await createNodeFfmpegRunner({ ffmpegPath: '/nonexistent/ffmpeg' }).run({ plan: muteVideo(), input: new Uint8Array([1]), inputExt: 'mp4' }); } catch (e) { ffCode = e?.code; }
  if (ffCode !== 'ENGINE_MISSING') throw new Error('expected ENGINE_MISSING from node-ffmpeg');
  ctx.cleanup();
  console.log('Node/SEA bundle OK');
})().catch((e) => { console.error(e); process.exit(1); });
`,
  );

  await check('Bundler esbuild Node ESM (--platform=node --format=esm)', async () => {
    const nodeBundle = join(zeroEsmDir, 'node.bundle.mjs');
    esbuildBundle(zeroEsmDir, [
      seaEntry,
      '--bundle',
      '--platform=node',
      '--format=esm',
      '--target=node20',
      ...PEER_EXTERNALS,
      `--outfile=${nodeBundle}`,
    ]);
    return sh('node', [nodeBundle], { cwd: zeroEsmDir }).trim();
  });

  await check('Single-file CJS bundle (Node SEA simulation, no node_modules)', async () => {
    const seaRunDir = join(work, 'sea-isolated');
    mkdirSafe(seaRunDir);
    writeCommonFixtures(seaRunDir);
    const seaBundle = join(seaRunDir, 'bundle.cjs');
    esbuildBundle(zeroEsmDir, [
      seaEntry,
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--target=node20',
      ...PEER_EXTERNALS,
      `--outfile=${seaBundle}`,
    ]);
    return sh('node', ['bundle.cjs'], { cwd: seaRunDir }).trim();
  });

  // =========================================================================
  // 6. @leviro/toolkit-documents (external deps: fflate, pdf-lib, @pdf-lib/fontkit)
  // =========================================================================
  await check(
    '@leviro/toolkit-documents (ESM, CJS, TS NodeNext, Browser/SEA bundles)',
    async () => {
      const docsDir = join(work, 'documents');
      mkdirSafe(docsDir);
      writeFileSync(
        join(docsDir, 'package.json'),
        JSON.stringify({ name: 'smoke-documents', private: true, type: 'module' }),
      );
      writeCommonFixtures(docsDir);
      npmInstallOnline(docsDir, [tgz.core, tgz.documents]);

      writeFileSync(
        join(docsDir, 'docs.mjs'),
        `import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { assertOfficeArchive, XLSX_REQUIRED_ENTRIES } from '@leviro/toolkit-core';
import { buildXlsx, parseXlsx, generatePdfText, needsUnicodeFont, documentNeedsUnicodeFont, DEFAULT_DOCUMENT_LIMITS } from '@leviro/toolkit-documents';
import { buildXlsx as buildXlsxSub, parseXlsx as parseXlsxSub } from '@leviro/toolkit-documents/xlsx';
import { generatePdfText as genPdfSub, needsUnicodeFont as needsUniSub } from '@leviro/toolkit-documents/pdf-text';
import docsManifestDefault, { manifest as docsManifest } from '@leviro/toolkit-documents/manifest';

async function main() {
  assert.ok(DEFAULT_DOCUMENT_LIMITS.maxFileBytes > 0);
  assert.equal(needsUnicodeFont('Hello'), false);
  assert.equal(needsUniSub('مرحبا'), true);
  assert.equal(documentNeedsUnicodeFont(['ASCII', 'عربي']), true);

  const xlsx = buildXlsx(['name', 'amount', 'formula'], [['أحمد', 42, '=SUM(A1:A2)'], ['Bob', 3.5, 'ok']]);
  assertOfficeArchive(xlsx, 'spreadsheet', XLSX_REQUIRED_ENTRIES);
  const parsed = await parseXlsx(xlsx);
  assert.deepEqual(parsed.columns, ['name', 'amount', 'formula']);
  assert.equal(parsed.rows[0].name, 'أحمد');
  assert.equal(parsed.rows[0].formula, "'=SUM(A1:A2)");
  assert.equal((await parseXlsxSub(buildXlsxSub(['a'], [['1']]))).rows[0].a, '1');

  const asciiPdf = await generatePdfText({ blocks: ['Hello world from toolkit-documents'] });
  assert.equal(new TextDecoder().decode(asciiPdf.subarray(0, 5)), '%PDF-');

  let missingFontCode = null;
  try { await genPdfSub({ blocks: 'مرحبا بكم' }); } catch (e) { missingFontCode = e?.code; }
  assert.equal(missingFontCode, 'ENGINE_MISSING');

  const regularFont = new Uint8Array(readFileSync('Tajawal-Regular.ttf'));
  const boldFont = new Uint8Array(readFileSync('Tajawal-Bold.ttf'));
  const arabicPdf = await genPdfSub({
    title: 'وثيقة',
    blocks: [{ text: 'مرحبا بكم', bold: true }, 'تفاصيل الفاتورة'],
    fonts: { regular: regularFont, bold: boldFont },
  });
  assert.equal(new TextDecoder().decode(arabicPdf.subarray(0, 5)), '%PDF-');
  assert.ok(arabicPdf.byteLength > asciiPdf.byteLength);
  assert.ok(Array.isArray(docsManifest) && docsManifest.length > 0 && docsManifestDefault === docsManifest);
  console.log('documents ESM OK');
}
main().catch((e) => { console.error(e); process.exit(1); });
`,
      );
      sh('node', ['docs.mjs'], { cwd: docsDir });

      writeFileSync(
        join(docsDir, 'docs.cjs'),
        `const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const docs = require('@leviro/toolkit-documents');
const xlsx = require('@leviro/toolkit-documents/xlsx');
const pdfText = require('@leviro/toolkit-documents/pdf-text');
const docsManifest = require('@leviro/toolkit-documents/manifest');

(async () => {
  const bytes = xlsx.buildXlsx(['k'], [['v']]);
  assert.equal((await docs.parseXlsx(bytes)).rows[0].k, 'v');
  const regular = new Uint8Array(readFileSync('Tajawal-Regular.ttf'));
  const pdfOut = await pdfText.generatePdfText({ blocks: 'اختبار', fonts: { regular } });
  assert.equal(Buffer.from(pdfOut.subarray(0, 5)).toString('ascii'), '%PDF-');
  assert.ok(Array.isArray(docsManifest.manifest));
  console.log('documents CJS OK');
})().catch((e) => { console.error(e); process.exit(1); });
`,
      );
      sh('node', ['docs.cjs'], { cwd: docsDir });

      writeFileSync(
        join(docsDir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            target: 'ES2022',
            lib: ['ES2022', 'DOM'],
            strict: true,
            skipLibCheck: true,
            noEmit: true,
          },
          include: ['consumer.ts'],
        }),
      );
      writeFileSync(
        join(docsDir, 'consumer.ts'),
        `import type { ToolDescriptor } from '@leviro/toolkit-core';
import { buildXlsx, generatePdfText, type ParsedSheet } from '@leviro/toolkit-documents';
import { parseXlsx } from '@leviro/toolkit-documents/xlsx';
import { needsUnicodeFont, documentNeedsUnicodeFont } from '@leviro/toolkit-documents/pdf-text';
import { manifest } from '@leviro/toolkit-documents/manifest';

export function verifyDocsTypes(font: Uint8Array): {
  parsed: Promise<ParsedSheet>;
  pdf: Promise<Uint8Array>;
  unicode: boolean;
  descriptors: ToolDescriptor[];
} {
  const bytes = buildXlsx(['a'], [['1']]);
  return {
    parsed: parseXlsx(bytes),
    pdf: generatePdfText({ blocks: 'مرحبا', fonts: { regular: font } }),
    unicode: needsUnicodeFont('x') && documentNeedsUnicodeFont(['x']),
    descriptors: manifest,
  };
}
`,
      );
      tscCheck(docsDir);

      esbuildBundle(docsDir, [
        'docs.mjs',
        '--bundle',
        '--platform=node',
        '--format=cjs',
        '--target=node20',
        '--outfile=docs-sea.cjs',
      ]);
      const docsSeaRun = join(work, 'docs-sea-isolated');
      mkdirSafe(docsSeaRun);
      copyFileSync(join(docsDir, 'docs-sea.cjs'), join(docsSeaRun, 'docs-sea.cjs'));
      copyFileSync(join(docsDir, 'Tajawal-Regular.ttf'), join(docsSeaRun, 'Tajawal-Regular.ttf'));
      copyFileSync(join(docsDir, 'Tajawal-Bold.ttf'), join(docsSeaRun, 'Tajawal-Bold.ttf'));
      sh('node', ['docs-sea.cjs'], { cwd: docsSeaRun });

      writeFileSync(
        join(docsDir, 'docs-browser.mjs'),
        `import { buildXlsx, parseXlsx } from '@leviro/toolkit-documents/xlsx';
import { generatePdfText } from '@leviro/toolkit-documents/pdf-text';
import { manifest } from '@leviro/toolkit-documents/manifest';
export async function run(fontBytes) {
  const parsed = await parseXlsx(buildXlsx(['a'], [['1']]));
  const pdf = await generatePdfText({ blocks: 'مرحبا', fonts: { regular: fontBytes } });
  return { rows: parsed.rows.length, pdfLen: pdf.byteLength, count: manifest.length };
}
`,
      );
      esbuildBundle(docsDir, [
        'docs-browser.mjs',
        '--bundle',
        '--platform=browser',
        '--format=esm',
        '--target=es2022',
        '--metafile=docs-browser.meta.json',
        '--outfile=docs-browser.bundle.mjs',
      ]);
      return 'ESM + CJS + TS + SEA + browser bundle OK';
    },
  );

  // =========================================================================
  // 6b. @leviro/toolkit: one install, every package behind its own path
  // =========================================================================
  await check('@leviro/toolkit in one install (ESM, CJS, TS NodeNext)', async () => {
    const version = JSON.parse(
      readFileSync(join(ROOT, 'packages', 'toolkit', 'package.json'), 'utf8'),
    ).version;
    const all = join(PACK_DIR, `leviro-toolkit-${version}.tgz`);
    const dir = join(work, 'all');
    mkdirSafe(dir);
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'smoke-all', private: true, type: 'module' }),
    );
    npmInstallOnline(dir, [all, ...Object.values(tgz)]);
    writeFileSync(
      join(dir, 'run.mjs'),
      `import assert from 'node:assert/strict';
import { pdf, text } from '@leviro/toolkit';
import { generatePdfText } from '@leviro/toolkit/documents';
import { inspectPdf, mergePdf } from '@leviro/toolkit/pdf';
import { slugify } from '@leviro/toolkit/text';
import { shaHex } from '@leviro/toolkit/utils/crypto';
import manifest from '@leviro/toolkit/video/manifest';
import * as original from '@leviro/toolkit-pdf';
const page = await generatePdfText({ blocks: ['Hello'] });
assert.equal((await inspectPdf(await mergePdf([page, page]))).pageCount, 2);
assert.equal(pdf.mergePdf, mergePdf);
assert.equal(original.mergePdf, mergePdf);
assert.equal(text.slugify, slugify);
assert.equal(typeof shaHex, 'function');
assert.ok(manifest.length > 0);
`,
    );
    writeFileSync(
      join(dir, 'run.cjs'),
      `const assert = require('node:assert/strict');
const all = require('@leviro/toolkit');
assert.deepEqual(Object.keys(all).sort(), ${JSON.stringify([...PACKAGES].sort())});
assert.equal(require('@leviro/toolkit/pdf').mergePdf, all.pdf.mergePdf);
assert.ok(require('@leviro/toolkit/video/manifest').default.length > 0);
`,
    );
    writeFileSync(
      join(dir, 'types.ts'),
      `import { pdf } from '@leviro/toolkit';
import { mergePdf } from '@leviro/toolkit/pdf';
import { type QrOutcome, qrSvg } from '@leviro/toolkit/utils/qr';
export const same: typeof pdf.mergePdf = mergePdf;
export const qr: typeof qrSvg = qrSvg;
export type Outcome = QrOutcome<string>;
// @ts-expect-error a wrong name must not type-check, which proves the types load
import { notThere } from '@leviro/toolkit/pdf';
`,
    );
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          target: 'ES2022',
          lib: ['ES2022', 'DOM'],
          types: [],
          strict: true,
          noEmit: true,
        },
        files: ['types.ts'],
      }),
    );
    run(process.execPath, ['run.mjs'], { cwd: dir });
    run(process.execPath, ['run.cjs'], { cwd: dir });
    tscCheck(dir);
  });

  // =========================================================================
  // 7. Installed optional peers (each isolated so failures report cleanly)
  // =========================================================================
  await check('Installed peer: @leviro/toolkit-text + marked & turndown', async () => {
    const dir = join(work, 'peer-text');
    mkdirSafe(dir);
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'smoke-peer-text', private: true, type: 'module' }),
    );
    npmInstallOnline(dir, [tgz.core, tgz.text, 'marked@^17.0.0', 'turndown@^7.2.2']);
    writeFileSync(
      join(dir, 'check.mjs'),
      `import assert from 'node:assert';
import { markdownToHtml } from '@leviro/toolkit-text/markdown';
import { htmlToMarkdown } from '@leviro/toolkit-text/html-to-markdown';
const html = await markdownToHtml('# Title\\n\\n<script>alert(1)</script>');
assert.ok(html.includes('<h1>Title</h1>'));
assert.ok(!html.includes('<script>') && html.includes('&lt;script&gt;'));
const md = await htmlToMarkdown('<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>');
assert.ok(md.includes('| A | B |') && md.includes('| 1 | 2 |'));
`,
    );
    writeFileSync(
      join(dir, 'check.cjs'),
      `const assert = require('node:assert');
const { markdownToHtml } = require('@leviro/toolkit-text/markdown');
const { htmlToMarkdown } = require('@leviro/toolkit-text/html-to-markdown');
(async () => {
  assert.ok((await markdownToHtml('**bold**')).includes('<strong>bold</strong>'));
  assert.equal(await htmlToMarkdown('<h1>Hi</h1>'), '# Hi');
})().catch((e) => { console.error(e); process.exit(1); });
`,
    );
    sh('node', ['check.mjs'], { cwd: dir });
    sh('node', ['check.cjs'], { cwd: dir });
    return 'ESM + CJS OK';
  });

  await check('Installed peer: @leviro/toolkit-utils + qrcode & adhan', async () => {
    const dir = join(work, 'peer-utils');
    mkdirSafe(dir);
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'smoke-peer-utils', private: true, type: 'module' }),
    );
    npmInstallOnline(dir, [tgz.core, tgz.utils, 'qrcode@^1.5.4', 'adhan@^4.4.4']);
    writeFileSync(
      join(dir, 'check.mjs'),
      `import assert from 'node:assert';
import { qrMatrix, qrSvg, qrDataUrl } from '@leviro/toolkit-utils/qr';
import { calculatePrayerTimes } from '@leviro/toolkit-utils/prayer-times';

const mat = await qrMatrix('https://example.com');
assert.ok(mat.result.length >= 21 && mat.ecc === 'M');
const svg = await qrSvg('https://example.com');
assert.ok(svg.result.includes('<svg'));
const url = await qrDataUrl('https://example.com');
assert.ok(url.result.startsWith('data:image/svg+xml;base64,'));

const pt = await calculatePrayerTimes({
  latitude: 21.4225,
  longitude: 39.8262,
  date: new Date('2024-06-21T12:00:00Z'),
});
assert.ok(pt.fajr < pt.sunrise && pt.sunrise < pt.dhuhr && pt.dhuhr < pt.asr && pt.asr < pt.maghrib && pt.maghrib < pt.isha);
`,
    );
    writeFileSync(
      join(dir, 'check.cjs'),
      `const assert = require('node:assert');
const { qrSvg } = require('@leviro/toolkit-utils/qr');
const { calculatePrayerTimes } = require('@leviro/toolkit-utils/prayer-times');
(async () => {
  assert.ok((await qrSvg('ok')).result.includes('<svg'));
  const pt = await calculatePrayerTimes({ latitude: 21.4225, longitude: 39.8262, date: new Date('2024-06-21T12:00:00Z') });
  assert.ok(pt.fajr instanceof Date);
})().catch((e) => { console.error(e); process.exit(1); });
`,
    );
    sh('node', ['check.mjs'], { cwd: dir });
    sh('node', ['check.cjs'], { cwd: dir });
    return 'ESM + CJS OK';
  });

  await check('Installed peer: @leviro/toolkit-pdf + pdfjs-dist', async () => {
    const dir = join(work, 'peer-pdf');
    mkdirSafe(dir);
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'smoke-peer-pdf', private: true, type: 'module' }),
    );
    writeCommonFixtures(dir);
    // pdfjs-dist ships a ~38 MB unpacked payload; a fresh CI npm cache needs
    // the registry and a longer install budget than the small peers.
    npmInstallOnline(dir, [tgz.core, tgz.image, tgz.pdf, 'pdfjs-dist@^6.5.438'], {
      timeoutMs: 120_000,
      fetchTimeoutMs: 20_000,
      retries: 1,
    });
    writeFileSync(
      join(dir, 'check.mjs'),
      `import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { extractPdfText } from '@leviro/toolkit-pdf/text-extract';
import { renderPdfPages } from '@leviro/toolkit-pdf/browser-render';
const pdf = new Uint8Array(readFileSync('native.pdf'));
const extracted = await extractPdfText(pdf);
assert.ok(extracted.pageCount >= 1 && extracted.extractedPageCount >= 1);
assert.ok(extracted.text.trim().length > 0);
let malformedCode = null;
try { await renderPdfPages(new Uint8Array([1, 2, 3]), { createCanvas: () => { throw new Error('unused'); } }); } catch (e) { malformedCode = e?.code; }
assert.equal(malformedCode, 'MALFORMED_INPUT');
`,
    );
    writeFileSync(
      join(dir, 'check.cjs'),
      `const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const { extractPdfText } = require('@leviro/toolkit-pdf/text-extract');
(async () => {
  const res = await extractPdfText(new Uint8Array(readFileSync('native.pdf')));
  assert.ok(res.pageCount >= 1 && res.text.trim().length > 0);
})().catch((e) => { console.error(e); process.exit(1); });
`,
    );
    sh('node', ['check.mjs'], { cwd: dir });
    sh('node', ['check.cjs'], { cwd: dir });
    return 'ESM + CJS OK';
  });

  await check('Installed peer: @leviro/toolkit-image + sharp', async () => {
    const dir = join(work, 'peer-image');
    mkdirSafe(dir);
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'smoke-peer-image', private: true, type: 'module' }),
    );
    writeCommonFixtures(dir);
    npmInstallOnline(dir, [tgz.core, tgz.image, 'sharp@^0.35.6']);
    writeFileSync(
      join(dir, 'check.mjs'),
      `import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { readImageMetadata, hasTransparency, transformImage } from '@leviro/toolkit-image/node-sharp';
const png = new Uint8Array(readFileSync('sample.png'));
const meta = await readImageMetadata(png);
assert.equal(meta.format, 'png');
assert.equal(meta.width, 8);
assert.equal(meta.height, 6);
assert.equal(await hasTransparency(png), false);
const jpegOut = await transformImage(png, { format: 'jpeg', width: 4 });
assert.equal(jpegOut[0], 0xff);
assert.equal(jpegOut[1], 0xd8);
`,
    );
    writeFileSync(
      join(dir, 'check.cjs'),
      `const assert = require('node:assert');
const { readFileSync } = require('node:fs');
const { readImageMetadata, transformImage } = require('@leviro/toolkit-image/node-sharp');
(async () => {
  const png = new Uint8Array(readFileSync('sample.png'));
  assert.equal((await readImageMetadata(png)).width, 8);
  const out = await transformImage(png, { format: 'png', width: 4 });
  assert.equal(out[0], 0x89);
})().catch((e) => { console.error(e); process.exit(1); });
`,
    );
    sh('node', ['check.mjs'], { cwd: dir });
    sh('node', ['check.cjs'], { cwd: dir });
    return 'ESM + CJS OK';
  });

  await check('Installed peer: @leviro/toolkit-video + @ffmpeg/ffmpeg (wrapper)', async () => {
    const dir = join(work, 'peer-video');
    mkdirSafe(dir);
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'smoke-peer-video', private: true, type: 'module' }),
    );
    npmInstallOnline(dir, [tgz.core, tgz.video, '@ffmpeg/ffmpeg@^0.12.0']);
    writeFileSync(
      join(dir, 'check.mjs'),
      `import assert from 'node:assert';
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { createBrowserFfmpegRunner, readDeviceHints } from '@leviro/toolkit-video/browser-ffmpeg';
import { muteVideo } from '@leviro/toolkit-video';
// @ffmpeg/ffmpeg's Node entry intentionally cannot construct the browser WASM
// engine; verify the installed peer exports its class and drive the toolkit
// wrapper contract with a structural instance for the Node check.
assert.equal(typeof FFmpeg, 'function');
const files = new Map();
const ffmpeg = {
  loaded: false,
  async load() { this.loaded = true; return true; },
  async writeFile(name, data) { files.set(name, data); return true; },
  async exec(args) { files.set(args[args.length - 1], new Uint8Array([1, 2, 3])); return 0; },
  async readFile(name) { return files.get(name); },
  async deleteFile(name) { files.delete(name); return true; },
};
const runner = createBrowserFfmpegRunner({ ffmpeg });
const out = await runner.run({ plan: muteVideo(), input: new Uint8Array([9, 8, 7]), inputExt: 'mp4' });
assert.ok(out instanceof Uint8Array && out.length === 3);
assert.ok(muteVideo().args.includes('-an'));
assert.ok(typeof readDeviceHints() === 'object');
`,
    );
    writeFileSync(
      join(dir, 'check.cjs'),
      `const assert = require('node:assert');
const { FFmpeg } = require('@ffmpeg/ffmpeg');
const { createBrowserFfmpegRunner } = require('@leviro/toolkit-video/browser-ffmpeg');
const { muteVideo } = require('@leviro/toolkit-video');
assert.equal(typeof FFmpeg, 'function');
const files = new Map();
const ffmpeg = {
  loaded: false,
  async load() { this.loaded = true; return true; },
  async writeFile(name, data) { files.set(name, data); return true; },
  async exec(args) { files.set(args[args.length - 1], new Uint8Array([4, 5])); return 0; },
  async readFile(name) { return files.get(name); },
  async deleteFile(name) { files.delete(name); return true; },
};
const runner = createBrowserFfmpegRunner({ ffmpeg });
runner.run({ plan: muteVideo(), input: new Uint8Array([1]), inputExt: 'mp4' })
  .then((out) => assert.ok(out instanceof Uint8Array && out.length === 2))
  .catch((e) => { console.error(e); process.exit(1); });
`,
    );
    sh('node', ['check.mjs'], { cwd: dir });
    sh('node', ['check.cjs'], { cwd: dir });
    return 'ESM + CJS wrapper OK';
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const offlineCount = results.filter((r) => r.status === 'OFFLINE').length;
  const failedCount = results.filter((r) => r.status === 'FAIL').length;
  console.log(
    `\nconsumer smoke summary: ${passed} passed, ${failedCount} failed, ${offlineCount} offline-blocked (${results.length} total)`,
  );
  if (failedCount > 0 || offlineCount > 0) {
    for (const r of results.filter((x) => x.status !== 'PASS')) {
      console.error(`- [${r.status}] ${r.label}: ${r.detail.split('\n')[0]}`);
    }
    process.exitCode = 1;
  } else {
    console.log('consumer smoke: PASS');
  }
} finally {
  rmSync(work, { recursive: true, force: true });
  rmSync(PACK_DIR, { recursive: true, force: true });
  try {
    const tmpRoot = join(ROOT, 'scripts', '.tmp');
    if (existsSync(tmpRoot) && readdirSync(tmpRoot).length === 0) {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  } catch {
    // Best-effort cleanup of empty scripts/.tmp.
  }
}
