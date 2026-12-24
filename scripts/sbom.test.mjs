/**
 * Consistency and regression tests for `scripts/sbom.mjs`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildSbom,
  discoverImporterMetadata,
  extractTsupNoExternal,
  parseImporterDeps,
  parseLockfile,
  parsePackageKey,
  sbomsMatch,
} from './sbom.mjs';

test('parsePackageKey strips peer suffixes before splitting package name and version', () => {
  assert.deepEqual(parsePackageKey("'tsup@9.0.0(postcss@8.5.35)(typescript@5.9.3)'"), {
    name: 'tsup',
    version: '9.0.0',
  });
  assert.deepEqual(parsePackageKey("'@pdf-lib/fontkit@1.1.1'"), {
    name: '@pdf-lib/fontkit',
    version: '1.1.1',
  });
  assert.deepEqual(parsePackageKey('js-yaml@5.6.1:'), {
    name: 'js-yaml',
    version: '5.6.1',
  });
});

test('extractTsupNoExternal parses bundled package lists', () => {
  const noExt = extractTsupNoExternal(`
    export default defineConfig({
      external: ['@leviro/toolkit-core'],
      noExternal: ['pdf-lib', "@pdf-lib/standard-fonts", 'pako'],
    });
  `);
  assert.deepEqual([...noExt], ['pdf-lib', '@pdf-lib/standard-fonts', 'pako']);
});

test('buildSbom classifies private root dependencies as development and bundled noExternal codecs as runtime', () => {
  const lockText = `importers:

  .:
    dependencies:
      tsup:
        specifier: ^9.0.0
        version: 9.0.0(typescript@5.9.3)

  packages/data:
    dependencies:
      '@leviro/toolkit-core':
        specifier: workspace:^
        version: link:../core
    devDependencies:
      js-yaml:
        specifier: ^5.6.1
        version: 5.6.1
      vitest:
        specifier: ^4.1.12
        version: 4.1.12

  packages/documents:
    dependencies:
      '@leviro/toolkit-core':
        specifier: workspace:^
        version: link:../core
      fflate:
        specifier: ^0.8.4
        version: 0.8.4

snapshots:

  'argparse@3.0.5': {}

  'esbuild@0.28.2': {}

  'fflate@0.8.4': {}

  'js-yaml@5.6.1':
    dependencies:
      argparse: 3.0.5

  'tsup@9.0.0(typescript@5.9.3)':
    dependencies:
      esbuild: 0.28.2

  'vitest@4.1.12': {}
`;
  const licenses = new Map([
    ['argparse@3.0.5', { name: 'argparse', version: '3.0.5', license: 'PSF-2.0' }],
    ['esbuild@0.28.2', { name: 'esbuild', version: '0.28.2', license: 'MIT' }],
    ['fflate@0.8.4', { name: 'fflate', version: '0.8.4', license: 'MIT' }],
    ['js-yaml@5.6.1', { name: 'js-yaml', version: '5.6.1', license: 'MIT' }],
    ['tsup@9.0.0', { name: 'tsup', version: '9.0.0', license: 'MIT' }],
    ['vitest@4.1.12', { name: 'vitest', version: '4.1.12', license: 'MIT' }],
  ]);
  const sbom = buildSbom({
    lockText,
    licenses,
    publishableImporters: new Set(['packages/data', 'packages/documents']),
    bundledByImporter: new Map([['packages/data', new Set(['js-yaml', 'argparse'])]]),
  });

  const byKey = new Map(sbom.components.map((c) => [`${c.name}@${c.version}`, c]));
  const prop = (key, name) => byKey.get(key).properties.find((p) => p.name === name)?.value;

  // Private root '.' build tool -> development
  assert.equal(prop('tsup@9.0.0', 'leviro:classification'), 'development');
  assert.equal(prop('tsup@9.0.0', 'leviro:direct'), 'true');
  assert.equal(prop('esbuild@0.28.2', 'leviro:classification'), 'development');
  assert.equal(prop('esbuild@0.28.2', 'leviro:direct'), 'false');

  // Bundled devDependency + its transitive dep -> runtime
  assert.equal(prop('js-yaml@5.6.1', 'leviro:classification'), 'runtime');
  assert.equal(prop('js-yaml@5.6.1', 'leviro:direct'), 'true');
  assert.equal(prop('argparse@3.0.5', 'leviro:classification'), 'runtime');
  assert.equal(prop('argparse@3.0.5', 'leviro:direct'), 'false');

  // External runtime dependency -> runtime
  assert.equal(prop('fflate@0.8.4', 'leviro:classification'), 'runtime');
  assert.equal(prop('fflate@0.8.4', 'leviro:direct'), 'true');

  // Test runner devDependency -> development
  assert.equal(prop('vitest@4.1.12', 'leviro:classification'), 'development');
  assert.equal(prop('vitest@4.1.12', 'leviro:direct'), 'true');
});

test('buildSbom preserves distinct licenses across multiple versions of the same package', () => {
  const lockText = `importers:
  .:
    devDependencies:
      foo:
        specifier: ^2.0.0
        version: 2.0.0
snapshots:
  'foo@1.0.0': {}
  'foo@2.0.0': {}
`;
  const licenses = new Map([
    ['foo@1.0.0', { name: 'foo', version: '1.0.0', license: 'MIT' }],
    ['foo@2.0.0', { name: 'foo', version: '2.0.0', license: 'Apache-2.0' }],
  ]);
  const sbom = buildSbom({ lockText, licenses });
  assert.equal(sbom.components.length, 2);
  assert.equal(sbom.components[0].licenses[0].license.id, 'MIT');
  assert.equal(sbom.components[1].licenses[0].license.id, 'Apache-2.0');
});

test('committed sbom/toolkit.cdx.json matches lockfile, package metadata, and runtime classification', () => {
  const root = new URL('..', import.meta.url).pathname;
  const lockText = readFileSync(new URL('../pnpm-lock.yaml', import.meta.url), 'utf8');
  const committed = JSON.parse(
    readFileSync(new URL('../sbom/toolkit.cdx.json', import.meta.url), 'utf8'),
  );

  const importerNames = [...parseImporterDeps(lockText).keys()];
  const { publishableImporters, bundledByImporter } = discoverImporterMetadata(root, importerNames);
  assert.equal(publishableImporters.has('.'), false);
  assert.ok(bundledByImporter.get('packages/pdf')?.has('pdf-lib'));
  assert.ok(bundledByImporter.get('packages/data')?.has('js-yaml'));
  assert.ok(bundledByImporter.get('packages/data')?.has('fast-xml-parser'));

  // Reconstruct license map from committed SBOM and assert buildSbom produces identical components.
  const licenses = new Map(
    committed.components.map((c) => [
      `${c.name}@${c.version}`,
      { name: c.name, version: c.version, license: c.licenses[0]?.license?.id ?? '' },
    ]),
  );
  const regenerated = buildSbom({ lockText, licenses, publishableImporters, bundledByImporter });
  assert.deepEqual(regenerated.components, committed.components);

  // Metadata properties (including the lockfile SHA) must be current; only timestamp is ignored.
  assert.equal(sbomsMatch(committed, regenerated), true);
  const staleHash = structuredClone(committed);
  const hashProp = staleHash.metadata.properties.find((p) => p.name === 'leviro:lockfile-sha256');
  hashProp.value = '0'.repeat(64);
  assert.equal(sbomsMatch(staleHash, regenerated), false);

  // Also ensure parseLockfile resolved snapshot dependencies for peer-suffixed packages like tsup.
  const graph = parseLockfile(lockText);
  assert.ok((graph.get('tsup@9.0.0')?.deps.length ?? 0) > 0);

  // Non-distributed build tool tsup must be development; runtime library deps must be runtime.
  const byKey = new Map(committed.components.map((c) => [`${c.name}@${c.version}`, c]));
  const getClass = (k) =>
    byKey.get(k)?.properties.find((p) => p.name === 'leviro:classification')?.value;
  assert.equal(getClass('tsup@9.0.0'), 'development');
  for (const runtimePkg of [
    'pdf-lib@1.17.1',
    '@pdf-lib/fontkit@1.1.1',
    'fflate@0.8.4',
    'js-yaml@5.6.1',
    'argparse@3.0.5',
    'fast-xml-parser@5.12.1',
    '@nodable/entities@3.1.0',
    'pako@1.0.11',
    'tslib@1.14.1',
  ]) {
    assert.equal(getClass(runtimePkg), 'runtime', `${runtimePkg} should be runtime`);
  }
});
