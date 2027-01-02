#!/usr/bin/env node
/**
 * Workspace packaging & manifest consistency gate.
 *
 * Reads every publishable package under `packages/*`, its `package.json`,
 * physical `LICENSE`/`README.md`/shim files, and built `dist/` entries
 * (including `./manifest`), and verifies:
 *
 *   1. All 9 packages have accurate `package.json` metadata (`license`,
 *      `sideEffects`, `main`/`module`/`types`, `exports`, `files`), physical
 *      `LICENSE` matching root `LICENSE`, `README.md`, and `THIRD_PARTY_NOTICES.md`
 *      when carrying non-workspace runtime dependencies.
 *   2. Every `exports` entry resolves to existing built files, and every
 *      non-root subpath export has a physical `<subpath>/package.json` shim
 *      pointing to existing `.cjs` and `.d.ts` files and included in `files`.
 *   3. All 8 tool packages (everything except `@leviro/toolkit-core`, which
 *      owns the `ToolDescriptor` type contract) export `./manifest` with
 *      globally unique IDs, matching `package` + `version` (no version drift),
 *      valid runtimes, JSON-serializable `inputSchema` objects, positive
 *      `defaultLimits`, and accurate `pure` / optional-peer metadata.
 *   4. Every descriptor ID maps to real exported symbols in the built package
 *      entries, and optional peer engines (`sharp`, `pdfjs-dist`, `marked`,
 *      `turndown`, `qrcode`, `adhan`, `@ffmpeg/ffmpeg`) stay external and
 *      unloaded on default/manifest imports.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');

const VALID_RUNTIMES = new Set(['browser', 'node', 'worker', 'edge']);
const EXPECTED_PACKAGES = [
  'audio',
  'core',
  'data',
  'documents',
  'image',
  'pdf',
  'text',
  'toolkit',
  'utils',
  'video',
];
// Re-exports the other packages. It has no descriptors, and `typesVersions`
// stands in for the per-path package.json files.
const AGGREGATE = 'toolkit';
const OPTIONAL_PEERS = [
  'sharp',
  'pdfjs-dist',
  'marked',
  'turndown',
  'qrcode',
  'adhan',
  '@ffmpeg/ffmpeg',
];

/**
 * Canonical mapping from descriptor IDs to the built subpath and exported
 * symbol names that implement them.
 */
export const OPERATION_EXPORTS = {
  // @leviro/toolkit-audio
  'audio.trim': { entry: '.', symbols: ['trimAudio'] },
  'audio.extract': { entry: '.', symbols: ['extractAudio'] },
  'audio.convert': { entry: '.', symbols: ['convertAudio'] },
  'audio.voiceNote': { entry: '.', symbols: ['toVoiceNote'] },

  // @leviro/toolkit-data
  'data.convert': { entry: '.', symbols: ['convertData'] },
  'data.json.format': { entry: './json', symbols: ['formatJson'] },
  'data.json.validate': { entry: './json', symbols: ['validateJson'] },
  'data.json.toTypeScript': { entry: './json', symbols: ['jsonToTypeScript'] },
  'data.csv.parse': { entry: './csv', symbols: ['parseCsv'] },
  'data.csv.serialize': { entry: './csv', symbols: ['serializeCsv'] },
  'data.yaml.parse': { entry: './yaml', symbols: ['parseYaml'] },
  'data.yaml.dump': { entry: './yaml', symbols: ['dumpYaml'] },
  'data.xml.parse': { entry: './xml', symbols: ['parseXml'] },
  'data.xml.serialize': { entry: './xml', symbols: ['serializeXml'] },

  // @leviro/toolkit-documents
  'documents.xlsx.parse': { entry: './xlsx', symbols: ['parseXlsx'] },
  'documents.xlsx.build': { entry: './xlsx', symbols: ['buildXlsx'] },
  'documents.pdf.generate': { entry: './pdf-text', symbols: ['generatePdfText'] },

  // @leviro/toolkit-image
  'image.inspect': { entry: '.', symbols: ['inspectImage'] },
  'image.dimensions': { entry: '.', symbols: ['inspectImageDimensions'] },
  'image.exif.orientation': {
    entry: '.',
    symbols: ['readExifOrientation', 'allowsSwappedDimensions'],
  },
  'image.exif.parse': { entry: '.', symbols: ['parseExif'] },
  'image.jpeg.strip': { entry: '.', symbols: ['stripJpegMetadata'] },
  'image.jpeg.for-pdf': { entry: '.', symbols: ['jpegForPdf'] },
  'image.presets': { entry: '.', symbols: ['SOCIAL_PRESETS', 'findSocialPreset', 'presetRatio'] },
  'image.geometry.resize': { entry: '.', symbols: ['computeResize'] },
  'image.geometry.crop': { entry: '.', symbols: ['computeCrop', 'fitCropToRatio'] },
  'image.geometry.transform': { entry: '.', symbols: ['planTransform'] },
  'image.data-uri.encode': { entry: '.', symbols: ['imageToDataUri'] },
  'image.data-uri.decode': { entry: '.', symbols: ['dataUriToBytes'] },
  'image.browser.resize': { entry: './browser', symbols: ['resizeImage'] },
  'image.browser.compress': { entry: './browser', symbols: ['compressImage'] },
  'image.browser.convert': { entry: './browser', symbols: ['convertImage'] },
  'image.browser.strip-metadata': { entry: './browser', symbols: ['stripImageMetadata'] },
  'image.node-sharp.open': {
    entry: './node-sharp',
    symbols: ['openImage', 'readImageMetadata', 'hasTransparency'],
    peer: 'sharp',
  },
  'image.node-sharp.transform': {
    entry: './node-sharp',
    symbols: ['transformImage'],
    peer: 'sharp',
  },

  // @leviro/toolkit-pdf
  'pdf.merge': { entry: '.', symbols: ['mergePdf'] },
  'pdf.split': { entry: '.', symbols: ['splitPdf'] },
  'pdf.splitMany': { entry: '.', symbols: ['splitPdfMany'] },
  'pdf.organize': { entry: '.', symbols: ['organizePdf'] },
  'pdf.inspect': { entry: '.', symbols: ['inspectPdf'] },
  'pdf.parsePageRanges': { entry: '.', symbols: ['parsePageRanges'] },
  'pdf.imagesToPdf': { entry: '.', symbols: ['imagesToPdf'] },
  'pdf.jpegForPdf': { entry: '.', symbols: ['jpegForPdf'] },
  'pdf.rasterWithinBudget': { entry: '.', symbols: ['rasterWithinBudget'] },
  'pdf.inspectImageHeader': { entry: '.', symbols: ['inspectImageHeader'] },
  'pdf.planRasterWithinBudget': { entry: '.', symbols: ['planRasterWithinBudget'] },
  'pdf.browserRender': {
    entry: './browser-render',
    symbols: ['renderPdfPages'],
    peer: 'pdfjs-dist',
  },
  'pdf.textExtract': {
    entry: './text-extract',
    symbols: ['extractPdfText'],
    peer: 'pdfjs-dist',
  },

  // @leviro/toolkit-text (subpaths listed explicitly; root text.<fn> resolved dynamically)
  'text.escapeHtml': { entry: './markdown', symbols: ['escapeHtml'] },
  'text.markdownToHtml': { entry: './markdown', symbols: ['markdownToHtml'], peer: 'marked' },
  'text.htmlToMarkdown': {
    entry: './html-to-markdown',
    symbols: ['htmlToMarkdown'],
    peer: 'turndown',
  },

  // @leviro/toolkit-utils
  'utils.crypto.generatePassword': { entry: './crypto', symbols: ['generatePassword'] },
  'utils.crypto.generateSecret': { entry: './crypto', symbols: ['generateSecret'] },
  'utils.crypto.generateUuid': { entry: './crypto', symbols: ['generateUuid', 'generateUuids'] },
  'utils.crypto.randomInt': { entry: './crypto', symbols: ['randomInt'] },
  'utils.crypto.hash': { entry: './crypto', symbols: ['hashText', 'hashAll', 'md5Hex', 'shaHex'] },
  'utils.encoding.base64': {
    entry: './encoding',
    symbols: ['base64Encode', 'base64Decode', 'base64DecodeBytes'],
  },
  'utils.encoding.binaryText': {
    entry: './encoding',
    symbols: ['textToBytesFormat', 'bytesFormatToText'],
  },
  'utils.encoding.numberBase': { entry: './encoding', symbols: ['convertNumberBase'] },
  'utils.encoding.jwtDecode': { entry: './encoding', symbols: ['decodeJwt'] },
  'utils.encoding.url': {
    entry: './encoding',
    symbols: ['urlEncode', 'urlDecode', 'encodeQueryParams', 'decodeQueryParams'],
  },
  'utils.codes.code128': { entry: './codes', symbols: ['encodeCode128B', 'code128ToSvg'] },
  'utils.codes.vcard': { entry: './codes', symbols: ['buildVCard'] },
  'utils.codes.wifiQr': { entry: './codes', symbols: ['wifiQrPayload'] },
  'utils.qr.generate': {
    entry: './qr',
    symbols: ['qrMatrix', 'qrSvg', 'qrDataUrl'],
    peer: 'qrcode',
  },
  'utils.dates.age': { entry: './dates', symbols: ['calculateAge'] },
  'utils.dates.duration': { entry: './dates', symbols: ['durationBetween'] },
  'utils.dates.timestamp': { entry: './dates', symbols: ['fromDate', 'fromTimestamp'] },
  'utils.dates.timezone': {
    entry: './dates',
    symbols: ['zoneOffsetMs', 'wallToInstant', 'findMeetingSlots', 'getZoneInfo'],
  },
  'utils.dates.hijri': { entry: './dates', symbols: ['gregorianToHijri', 'hijriToGregorian'] },
  'utils.dates.cronNextRun': { entry: './dates', symbols: ['cronNextRun', 'parseCron'] },
  'utils.calculators.unit': {
    entry: './calculators',
    symbols: [
      'convertLength',
      'convertMass',
      'convertVolume',
      'convertData',
      'convertTime',
      'convertTemperature',
    ],
  },
  'utils.calculators.bmi': { entry: './calculators', symbols: ['calculateBmi'] },
  'utils.calculators.tdee': { entry: './calculators', symbols: ['calculateTdee'] },
  'utils.calculators.vat': { entry: './calculators', symbols: ['calculateVat'] },
  'utils.calculators.tip': { entry: './calculators', symbols: ['calculateTip'] },
  'utils.calculators.discount': { entry: './calculators', symbols: ['calculateDiscount'] },
  'utils.calculators.percentage': {
    entry: './calculators',
    symbols: ['percentageOf', 'percentChange'],
  },
  'utils.calculators.savings': { entry: './calculators', symbols: ['calculateSavings'] },
  'utils.calculators.gpa': { entry: './calculators', symbols: ['calculateGpa'] },
  'utils.calculators.zakat': { entry: './calculators', symbols: ['calculateZakat'] },
  'utils.calculators.expression': { entry: './calculators', symbols: ['evaluateExpression'] },
  'utils.color.convert': {
    entry: './color',
    symbols: ['hexToRgb', 'rgbToHex', 'rgbToHsl', 'hslToRgb', 'hexToRgbString', 'rgbStringToHex'],
  },
  'utils.color.contrast': { entry: './color', symbols: ['relativeLuminance', 'contrastRatio'] },
  'utils.color.palette': { entry: './color', symbols: ['generatePalette'] },
  'utils.prayerTimes.calculate': {
    entry: './prayer-times',
    symbols: ['calculatePrayerTimes'],
    peer: 'adhan',
  },

  // @leviro/toolkit-video
  'video.mute': { entry: '.', symbols: ['muteVideo'] },
  'video.trim': { entry: '.', symbols: ['trimVideo'] },
  'video.convert': { entry: '.', symbols: ['convertVideo'] },
  'video.runner.node': { entry: './node-ffmpeg', symbols: ['createNodeFfmpegRunner'] },
  'video.runner.browser': {
    entry: './browser-ffmpeg',
    symbols: ['createBrowserFfmpegRunner', 'readDeviceHints'],
    peer: '@ffmpeg/ffmpeg',
  },
};

export function extractDescriptors(mod) {
  if (Array.isArray(mod.manifest)) return mod.manifest;
  if (Array.isArray(mod.default)) return mod.default;
  for (const [key, value] of Object.entries(mod)) {
    if ((key.endsWith('TOOL_DESCRIPTORS') || key.endsWith('Descriptors')) && Array.isArray(value)) {
      return value;
    }
  }
  return null;
}

function collectExportTargets(target) {
  if (typeof target === 'string') return [target];
  if (target && typeof target === 'object') {
    const out = [];
    for (const v of Object.values(target)) out.push(...collectExportTargets(v));
    return out;
  }
  return [];
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validatePackageManifestEntry({
  dirName,
  pkg,
  pkgDir,
  rootLicense,
  fileExists = existsSync,
  readText = (p) => readFileSync(p, 'utf8'),
}) {
  const problems = [];
  const label = pkg?.name ?? dirName;
  const files = new Set(pkg.files ?? []);

  if (pkg.license !== 'MIT') {
    problems.push(
      `${label}: package.json license must be "MIT", got ${JSON.stringify(pkg.license)}`,
    );
  }
  if (pkg.sideEffects !== false) {
    problems.push(`${label}: package.json sideEffects must be false`);
  }
  if (dirName === 'core') {
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      if (Object.keys(pkg[field] ?? {}).length > 0) {
        problems.push(`${label}: zero-dependency core must not declare ${field}`);
      }
    }
  }

  const licensePath = join(pkgDir, 'LICENSE');
  if (!fileExists(licensePath)) {
    problems.push(`${label}: missing physical LICENSE file`);
  } else if (rootLicense !== undefined && readText(licensePath) !== rootLicense) {
    problems.push(`${label}: physical LICENSE differs from root LICENSE`);
  }
  if (!fileExists(join(pkgDir, 'README.md'))) {
    problems.push(`${label}: missing README.md`);
  }
  for (const requiredFile of ['dist', 'LICENSE', 'README.md']) {
    if (!files.has(requiredFile)) {
      problems.push(`${label}: files array is missing "${requiredFile}"`);
    }
  }

  const thirdPartyDeps = Object.keys(pkg.dependencies ?? {}).filter(
    (name) => !name.startsWith('@leviro/'),
  );
  if (thirdPartyDeps.length > 0 && !files.has('THIRD_PARTY_NOTICES.md')) {
    problems.push(`${label}: has third-party dependencies but files omits THIRD_PARTY_NOTICES.md`);
  }

  for (const [peer, meta] of Object.entries(pkg.peerDependenciesMeta ?? {})) {
    if (!pkg.peerDependencies?.[peer]) {
      problems.push(`${label}: peerDependenciesMeta lists "${peer}" missing from peerDependencies`);
    }
    if (meta?.optional !== true) {
      problems.push(`${label}: peer "${peer}" must be marked optional: true`);
    }
  }
  for (const peer of Object.keys(pkg.peerDependencies ?? {})) {
    if (pkg.peerDependenciesMeta?.[peer]?.optional !== true) {
      problems.push(
        `${label}: peer "${peer}" is missing peerDependenciesMeta.${peer}.optional = true`,
      );
    }
  }

  for (const field of ['main', 'module', 'types']) {
    const target = pkg[field];
    if (typeof target !== 'string' || !fileExists(join(pkgDir, target))) {
      problems.push(`${label}: ${field} target "${String(target)}" does not exist`);
    }
  }

  const exportsMap = pkg.exports ?? {};
  if (!exportsMap['.']) {
    problems.push(`${label}: exports is missing "."`);
  }
  if (exportsMap['./package.json'] !== './package.json') {
    problems.push(`${label}: exports is missing "./package.json": "./package.json"`);
  }

  for (const [subpath, target] of Object.entries(exportsMap)) {
    for (const rel of collectExportTargets(target)) {
      if (!fileExists(join(pkgDir, rel))) {
        problems.push(`${label}: exports["${subpath}"] target "${rel}" does not exist`);
      }
    }
    if (subpath === '.' || subpath === './package.json' || dirName === AGGREGATE) continue;
    const subDirName = subpath.replace(/^\.\//, '');
    const shimPath = join(pkgDir, subDirName, 'package.json');
    if (!fileExists(shimPath)) {
      problems.push(`${label}: missing node10 shim ${subDirName}/package.json`);
    } else {
      try {
        const shim = JSON.parse(readText(shimPath));
        for (const key of ['main', 'types']) {
          if (typeof shim[key] !== 'string' || !fileExists(join(pkgDir, subDirName, shim[key]))) {
            problems.push(
              `${label}: shim ${subDirName}/package.json ${key} target "${String(shim[key])}" missing`,
            );
          }
        }
      } catch (err) {
        problems.push(`${label}: invalid JSON in ${subDirName}/package.json (${err.message})`);
      }
    }
    if (!files.has(subDirName) && !files.has(`${subDirName}/package.json`)) {
      problems.push(`${label}: files array omits shim "${subDirName}"`);
    }
  }

  if (dirName !== 'core' && dirName !== AGGREGATE && !exportsMap['./manifest']) {
    problems.push(`${label}: missing "./manifest" export`);
  }

  return problems;
}

export function validateDescriptors({
  dirName,
  pkg,
  descriptors,
  seenIds,
  loadedEntries,
  resolveOperation = defaultOperationResolver,
}) {
  const problems = [];
  const label = pkg.name;

  if (!Array.isArray(descriptors) || descriptors.length === 0) {
    problems.push(`${label}: manifest must export a non-empty ToolDescriptor[] array`);
    return problems;
  }

  const expectedPrefix = `${dirName}.`;
  for (const d of descriptors) {
    if (!isPlainObject(d) || typeof d.id !== 'string' || d.id.length === 0) {
      problems.push(`${label}: descriptor missing string id`);
      continue;
    }
    if (seenIds.has(d.id)) {
      problems.push(
        `${label}: duplicate descriptor id "${d.id}" (already in ${seenIds.get(d.id)})`,
      );
    } else {
      seenIds.set(d.id, label);
    }
    if (!d.id.startsWith(expectedPrefix)) {
      problems.push(`${label}: descriptor id "${d.id}" must start with "${expectedPrefix}"`);
    }
    if (d.package !== pkg.name) {
      problems.push(`${label}: ${d.id} has package "${String(d.package)}", expected "${pkg.name}"`);
    }
    if (d.version !== pkg.version) {
      problems.push(
        `${label}: ${d.id} has version "${String(d.version)}", expected "${pkg.version}"`,
      );
    }
    if (
      !Array.isArray(d.runtimes) ||
      d.runtimes.length === 0 ||
      d.runtimes.some((r) => !VALID_RUNTIMES.has(r))
    ) {
      problems.push(`${label}: ${d.id} has invalid runtimes ${JSON.stringify(d.runtimes)}`);
    }
    if (typeof d.pure !== 'boolean') {
      problems.push(`${label}: ${d.id} pure must be a boolean`);
    }
    if (!isPlainObject(d.inputSchema)) {
      problems.push(`${label}: ${d.id} is missing an object inputSchema`);
    } else {
      if (d.inputSchema.type !== 'object') {
        problems.push(`${label}: ${d.id} inputSchema.type must be "object"`);
      }
      try {
        JSON.stringify(d.inputSchema);
      } catch (err) {
        problems.push(`${label}: ${d.id} inputSchema is not JSON-serializable (${err.message})`);
      }
    }
    if (d.defaultLimits !== undefined) {
      if (!isPlainObject(d.defaultLimits)) {
        problems.push(`${label}: ${d.id} defaultLimits must be a plain object`);
      } else {
        for (const [k, v] of Object.entries(d.defaultLimits)) {
          if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
            problems.push(`${label}: ${d.id} defaultLimits.${k} must be a positive number`);
          }
        }
        const limitProperties = d.inputSchema?.properties?.limits?.properties;
        if (isPlainObject(limitProperties)) {
          for (const key of Object.keys(d.defaultLimits)) {
            if (!Object.hasOwn(limitProperties, key)) {
              problems.push(
                `${label}: ${d.id} defaultLimits.${key} is missing from inputSchema.properties.limits`,
              );
            }
          }
        }
      }
    }

    const op = resolveOperation(dirName, d.id);
    if (!op) {
      problems.push(`${label}: no export mapping defined for descriptor "${d.id}"`);
      continue;
    }
    const mod = loadedEntries.get(op.entry);
    if (!mod) {
      problems.push(`${label}: ${d.id} maps to missing built entry "${op.entry}"`);
      continue;
    }
    for (const sym of op.symbols) {
      if (!(sym in mod) || mod[sym] === undefined) {
        problems.push(`${label}: ${d.id} maps to missing export "${sym}" on "${op.entry}"`);
      }
    }
    if (op.peer) {
      if (d.pure !== false) {
        problems.push(`${label}: ${d.id} uses optional peer "${op.peer}" so pure must be false`);
      }
      const comment = String(d.inputSchema?.$comment ?? '');
      if (!comment.includes(op.peer)) {
        problems.push(
          `${label}: ${d.id} inputSchema.$comment must mention optional peer "${op.peer}"`,
        );
      }
    }
  }

  return problems;
}

export function defaultOperationResolver(dirName, id) {
  if (Object.hasOwn(OPERATION_EXPORTS, id)) {
    return OPERATION_EXPORTS[id];
  }
  if (dirName === 'text' && id.startsWith('text.')) {
    return { entry: '.', symbols: [id.slice('text.'.length)] };
  }
  return null;
}

export function discoverPackages(rootDir = ROOT) {
  const packagesDir = join(rootDir, 'packages');
  const out = [];
  for (const entry of readdirSync(packagesDir).sort()) {
    const pkgDir = join(packagesDir, entry);
    if (!statSync(pkgDir).isDirectory()) continue;
    const pkgPath = join(pkgDir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (pkg.private === true) continue;
    out.push({ dirName: entry, pkgDir, pkg });
  }
  return out;
}

function resolveImportPath(pkgDir, exportsMap, entry) {
  const target = exportsMap[entry];
  if (!target) return null;
  if (typeof target === 'string') return join(pkgDir, target);
  if (target.import?.default) return join(pkgDir, target.import.default);
  if (target.default) return join(pkgDir, target.default);
  return null;
}

/**
 * Verify in an isolated Node ESM process that importing every exported entry
 * does not load any optional peer engine. An ESM resolve hook catches ESM
 * imports (including ESM-only peers) while a `Module._load` guard catches CJS
 * requires; the probe also inspects the require cache as a final backstop.
 */
export function checkPeerImportIsolation(entryFiles, peers = OPTIONAL_PEERS) {
  const temp = mkdtempSync(join(tmpdir(), 'toolkit-peer-isolation-'));
  const loaderPath = join(temp, 'peer-loader.mjs');
  const loader = `
const peers = ${JSON.stringify(peers)};
function isPeerSpecifier(specifier) {
  return peers.some((peer) => specifier === peer || specifier.startsWith(peer + '/'));
}
function isPeerUrl(url) {
  return peers.some(
    (peer) =>
      url.includes('/node_modules/' + peer + '/') || url.endsWith('/node_modules/' + peer),
  );
}
export async function resolve(specifier, context, nextResolve) {
  if (isPeerSpecifier(specifier)) {
    throw new Error('Unexpected peer load at import time: ' + specifier);
  }
  const result = await nextResolve(specifier, context);
  if (result?.url && isPeerUrl(result.url)) {
    throw new Error('Unexpected peer load at import time: ' + specifier);
  }
  return result;
}
`;
  writeFileSync(loaderPath, loader);
  const probe = `
import Module, { createRequire, register } from 'node:module';
const require = createRequire(import.meta.url);
const files = JSON.parse(process.argv[1]);
const peers = JSON.parse(process.argv[2]);
const loaderUrl = process.argv[3];
register(loaderUrl, import.meta.url);
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  for (const peer of peers) {
    if (request === peer || request.startsWith(peer + '/')) {
      throw new Error('Unexpected peer load at import time: ' + request);
    }
  }
  return originalLoad.call(this, request, parent, isMain);
};
for (const f of files) {
  await import(f);
}
const loaded = Object.keys(require.cache).concat(process.moduleLoadList ?? []);
const hits = [];
for (const peer of peers) {
  if (loaded.some((item) => item.includes('/' + peer + '/') || item.endsWith('/' + peer))) {
    hits.push(peer);
  }
}
if (hits.length > 0) {
  console.error('Unexpected peer load at import time:', hits.join(', '));
  process.exit(1);
}
`;
  try {
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        probe,
        JSON.stringify(entryFiles),
        JSON.stringify(peers),
        pathToFileURL(loaderPath).href,
      ],
      { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' },
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function checkAllPackages(rootDir = ROOT) {
  const packages = discoverPackages(rootDir);
  const rootLicense = readFileSync(join(rootDir, 'LICENSE'), 'utf8');
  const problems = [];

  const discoveredNames = packages.map((p) => p.dirName);
  for (const expected of EXPECTED_PACKAGES) {
    if (!discoveredNames.includes(expected)) {
      problems.push(`missing expected workspace package: packages/${expected}`);
    }
  }

  const seenIds = new Map();
  const isolationTargets = new Set();
  let descriptorCount = 0;

  for (const { dirName, pkgDir, pkg } of packages) {
    problems.push(...validatePackageManifestEntry({ dirName, pkg, pkgDir, rootLicense }));

    for (const subpath of Object.keys(pkg.exports ?? {})) {
      if (subpath === './package.json') continue;
      const resolved = resolveImportPath(pkgDir, pkg.exports ?? {}, subpath);
      if (resolved && existsSync(resolved)) {
        isolationTargets.add(pathToFileURL(resolved).href);
      }
    }

    if (dirName === 'core') {
      const dtsPath = join(pkgDir, 'dist', 'index.d.ts');
      if (!existsSync(dtsPath) || !readFileSync(dtsPath, 'utf8').includes('ToolDescriptor')) {
        problems.push(`${pkg.name}: dist/index.d.ts must export ToolDescriptor type`);
      }
      continue;
    }

    if (dirName === AGGREGATE) continue;

    const manifestPath = resolveImportPath(pkgDir, pkg.exports ?? {}, './manifest');
    if (!manifestPath || !existsSync(manifestPath)) {
      problems.push(`${pkg.name}: built manifest entry not found (${String(manifestPath)})`);
      continue;
    }
    const manifestUrl = pathToFileURL(manifestPath).href;

    const manifestMod = await import(manifestUrl);
    const descriptors = extractDescriptors(manifestMod);

    const loadedEntries = new Map();
    for (const subpath of Object.keys(pkg.exports ?? {})) {
      if (subpath === './package.json' || subpath === './manifest') continue;
      const resolved = resolveImportPath(pkgDir, pkg.exports, subpath);
      if (resolved && existsSync(resolved)) {
        loadedEntries.set(subpath, await import(pathToFileURL(resolved).href));
      }
    }

    if (descriptors) {
      descriptorCount += descriptors.length;
    }
    problems.push(
      ...validateDescriptors({
        dirName,
        pkg,
        descriptors,
        seenIds,
        loadedEntries,
      }),
    );

    // Check every declared optional peer is backed by at least one impure descriptor.
    for (const peer of Object.keys(pkg.peerDependencies ?? {})) {
      const hasImpurePeerDescriptor = (descriptors ?? []).some(
        (d) =>
          d.pure === false &&
          (String(d.inputSchema?.$comment ?? '').includes(peer) ||
            defaultOperationResolver(dirName, d.id)?.peer === peer),
      );
      if (!hasImpurePeerDescriptor) {
        problems.push(
          `${pkg.name}: optional peer "${peer}" is not reflected by a pure:false descriptor`,
        );
      }
    }
  }

  if (isolationTargets.size > 0) {
    try {
      checkPeerImportIsolation([...isolationTargets]);
    } catch (err) {
      problems.push(`peer import isolation failed: ${err.stderr || err.message}`);
    }
  }

  return { problems, packageCount: packages.length, descriptorCount };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename);
if (isMain) {
  const { problems, packageCount, descriptorCount } = await checkAllPackages(ROOT);
  if (problems.length > 0) {
    console.error(`manifest check: FAIL (${problems.length} problem(s))`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(
    `manifest check: PASS (${packageCount} packages verified, ${descriptorCount} descriptors matched to built exports)`,
  );
}
