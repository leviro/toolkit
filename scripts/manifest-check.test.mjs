import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkAllPackages,
  extractDescriptors,
  validateDescriptors,
  validatePackageManifestEntry,
} from './manifest-check.mjs';

test('workspace manifests, exports, licenses, and peer isolation pass end-to-end', async () => {
  const { problems, packageCount, descriptorCount } = await checkAllPackages();
  assert.deepEqual(problems, []);
  assert.equal(packageCount, 9);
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
