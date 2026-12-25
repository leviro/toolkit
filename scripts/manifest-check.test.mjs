import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  checkAllPackages,
  checkPeerImportIsolation,
  extractDescriptors,
  validateDescriptors,
  validatePackageManifestEntry,
} from './manifest-check.mjs';

test('workspace manifests, exports, licenses, and peer isolation pass end-to-end', async () => {
  const { problems, packageCount, descriptorCount } = await checkAllPackages();
  assert.deepEqual(problems, []);
  assert.equal(packageCount, 10);
  assert.ok(descriptorCount >= 100, `expected >=100 descriptors, got ${descriptorCount}`);
});

test('validateDescriptors catches version drift against package.json', () => {
  const loadedEntries = new Map([['.', { convertData: () => '' }]]);
  const problems = validateDescriptors({
    dirName: 'data',
    pkg: { name: '@leviro/toolkit-data', version: '0.2.0' },
    descriptors: [
      {
        id: 'data.convert',
        package: '@leviro/toolkit-data',
        version: '0.1.0',
        runtimes: ['node'],
        pure: true,
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    seenIds: new Map(),
    loadedEntries,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /version "0\.1\.0", expected "0\.2\.0"/);
});

test('validateDescriptors catches duplicate descriptor IDs', () => {
  const loadedEntries = new Map([['.', { convertData: () => '' }]]);
  const seenIds = new Map([['data.convert', '@leviro/toolkit-data']]);
  const problems = validateDescriptors({
    dirName: 'data',
    pkg: { name: '@leviro/toolkit-data', version: '0.1.0' },
    descriptors: [
      {
        id: 'data.convert',
        package: '@leviro/toolkit-data',
        version: '0.1.0',
        runtimes: ['node'],
        pure: true,
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    seenIds,
    loadedEntries,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /duplicate descriptor id "data\.convert"/);
});

test('validateDescriptors catches missing export symbols and unmapped IDs', () => {
  const loadedEntries = new Map([['.', {}]]);
  const problems = validateDescriptors({
    dirName: 'data',
    pkg: { name: '@leviro/toolkit-data', version: '0.1.0' },
    descriptors: [
      {
        id: 'data.convert',
        package: '@leviro/toolkit-data',
        version: '0.1.0',
        runtimes: ['node'],
        pure: true,
        inputSchema: { type: 'object', properties: {} },
      },
      {
        id: 'data.nonexistent',
        package: '@leviro/toolkit-data',
        version: '0.1.0',
        runtimes: ['node'],
        pure: true,
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    seenIds: new Map(),
    loadedEntries,
  });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /missing export "convertData"/);
  assert.match(problems[1], /no export mapping defined/);
});

test('validateDescriptors rejects peer-backed operations marked pure: true', () => {
  const loadedEntries = new Map([['./markdown', { markdownToHtml: async () => '' }]]);
  const problems = validateDescriptors({
    dirName: 'text',
    pkg: { name: '@leviro/toolkit-text', version: '0.2.0' },
    descriptors: [
      {
        id: 'text.markdownToHtml',
        package: '@leviro/toolkit-text',
        version: '0.2.0',
        runtimes: ['node'],
        pure: true,
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    seenIds: new Map(),
    loadedEntries,
  });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /pure must be false/);
  assert.match(problems[1], /must mention optional peer "marked"/);
});

test('validatePackageManifestEntry catches missing LICENSE, missing ./manifest, and missing shim in files', () => {
  const existing = new Set([
    '/pkg/README.md',
    '/pkg/dist/index.cjs',
    '/pkg/dist/index.mjs',
    '/pkg/dist/index.d.ts',
    '/pkg/dist/index.d.cts',
    '/pkg/dist/sub.cjs',
    '/pkg/dist/sub.mjs',
    '/pkg/dist/sub.d.ts',
    '/pkg/dist/sub.d.cts',
    '/pkg/sub/package.json',
  ]);
  const problems = validatePackageManifestEntry({
    dirName: 'data',
    pkgDir: '/pkg',
    pkg: {
      name: '@leviro/toolkit-data',
      license: 'MIT',
      sideEffects: false,
      main: './dist/index.cjs',
      module: './dist/index.mjs',
      types: './dist/index.d.ts',
      exports: {
        '.': {
          import: { types: './dist/index.d.ts', default: './dist/index.mjs' },
          require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
        },
        './sub': {
          import: { types: './dist/sub.d.ts', default: './dist/sub.mjs' },
          require: { types: './dist/sub.d.cts', default: './dist/sub.cjs' },
        },
        './package.json': './package.json',
      },
      files: ['dist', 'LICENSE', 'README.md'],
    },
    fileExists: (p) => existing.has(p),
    readText: () => JSON.stringify({ main: '../dist/sub.cjs', types: '../dist/sub.d.ts' }),
  });
  assert.ok(problems.some((p) => p.includes('missing physical LICENSE')));
  assert.ok(problems.some((p) => p.includes('files array omits shim "sub"')));
  assert.ok(problems.some((p) => p.includes('missing "./manifest" export')));
});

test('extractDescriptors supports manifest, default, and named descriptor arrays', () => {
  const arr = [{ id: 'a.b' }];
  assert.equal(extractDescriptors({ manifest: arr }), arr);
  assert.equal(extractDescriptors({ default: arr }), arr);
  assert.equal(extractDescriptors({ DATA_TOOL_DESCRIPTORS: arr }), arr);
  assert.equal(extractDescriptors({ textDescriptors: arr }), arr);
  assert.equal(extractDescriptors({}), null);
});

test('validateDescriptors rejects default limits missing from the advertised limits schema', () => {
  const loadedEntries = new Map([['.', { convertData: () => '' }]]);
  const problems = validateDescriptors({
    dirName: 'data',
    pkg: { name: '@leviro/toolkit-data', version: '0.1.0' },
    descriptors: [
      {
        id: 'data.convert',
        package: '@leviro/toolkit-data',
        version: '0.1.0',
        runtimes: ['node'],
        pure: true,
        defaultLimits: { maxInputChars: 100 },
        inputSchema: {
          type: 'object',
          properties: {
            limits: {
              type: 'object',
              properties: { maxOutputChars: { type: 'integer' } },
            },
          },
        },
      },
    ],
    seenIds: new Map(),
    loadedEntries,
  });
  assert.ok(
    problems.some((p) => p.includes('defaultLimits.maxInputChars is missing from inputSchema')),
  );
});

test('built text and documents manifest schemas match their runtime option names', async () => {
  const textManifest = await import(
    pathToFileURL(join(import.meta.dirname, '..', 'packages', 'text', 'dist', 'manifest.mjs')).href
  );
  const docsManifest = await import(
    pathToFileURL(join(import.meta.dirname, '..', 'packages', 'documents', 'dist', 'manifest.mjs'))
      .href
  );
  const text = extractDescriptors(textManifest);
  const docs = extractDescriptors(docsManifest);
  const diffLines = text.find((d) => d.id === 'text.diffLines');
  assert.equal('ignoreWhitespace' in diffLines.inputSchema.properties, false);
  assert.equal('ignoreCase' in diffLines.inputSchema.properties, false);
  const removeTashkeel = text.find((d) => d.id === 'text.removeTashkeel');
  assert.equal(removeTashkeel.inputSchema.properties.tatweel.type, 'boolean');
  const pdfText = docs.find((d) => d.id === 'documents.pdf.generate');
  assert.equal(pdfText.inputSchema.properties.fonts.properties.regular.type, 'object');
  assert.equal(pdfText.inputSchema.properties.fonts.properties.bold.type, 'object');
  const limitProps = pdfText.inputSchema.properties.limits.properties;
  for (const key of Object.keys(pdfText.defaultLimits)) {
    assert.equal(key in limitProps, true, `missing limits schema key ${key}`);
  }
});

test('peer import isolation detects ESM-only peers loaded statically at import time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'toolkit-peer-isolation-test-'));
  try {
    const peerDir = join(dir, 'node_modules', 'fake-esm-peer');
    mkdirSync(peerDir, { recursive: true });
    writeFileSync(
      join(peerDir, 'package.json'),
      JSON.stringify({
        name: 'fake-esm-peer',
        version: '1.0.0',
        type: 'module',
        exports: './index.mjs',
      }),
    );
    writeFileSync(join(peerDir, 'index.mjs'), 'export const value = 1;\n');
    const badEntry = join(dir, 'bad.mjs');
    writeFileSync(badEntry, "import { value } from 'fake-esm-peer'; export const x = value;\n");
    assert.throws(
      () => checkPeerImportIsolation([pathToFileURL(badEntry).href], ['fake-esm-peer']),
      (error) =>
        /Unexpected peer load at import time/.test(`${error.message}\n${error.stderr ?? ''}`),
    );
    const cleanEntry = join(dir, 'clean.mjs');
    writeFileSync(cleanEntry, 'export const y = 2;\n');
    assert.doesNotThrow(() =>
      checkPeerImportIsolation([pathToFileURL(cleanEntry).href], ['fake-esm-peer']),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validatePackageManifestEntry rejects runtime dependencies on zero-dependency core', () => {
  const existing = new Set([
    '/pkg/README.md',
    '/pkg/LICENSE',
    '/pkg/dist/index.cjs',
    '/pkg/dist/index.mjs',
    '/pkg/dist/index.d.ts',
    '/pkg/dist/index.d.cts',
  ]);
  const problems = validatePackageManifestEntry({
    dirName: 'core',
    pkgDir: '/pkg',
    pkg: {
      name: '@leviro/toolkit-core',
      license: 'MIT',
      sideEffects: false,
      main: './dist/index.cjs',
      module: './dist/index.mjs',
      types: './dist/index.d.ts',
      exports: {
        '.': {
          import: { types: './dist/index.d.ts', default: './dist/index.mjs' },
          require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
        },
        './package.json': './package.json',
      },
      files: ['dist', 'LICENSE', 'README.md'],
      dependencies: { 'left-pad': '^1.0.0' },
    },
    rootLicense: 'MIT',
    fileExists: (path) => existing.has(path),
    readText: () => 'MIT',
  });
  assert.ok(problems.some((p) => p.includes('zero-dependency core must not declare dependencies')));
});
