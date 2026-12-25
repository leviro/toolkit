#!/usr/bin/env node
/**
 * Builds `@leviro/toolkit`. It has no code of its own: each path re-exports one
 * path of a `@leviro/toolkit-*` package, so `@leviro/toolkit/utils/crypto` is
 * `@leviro/toolkit-utils/crypto`.
 *
 * The sibling packages decide the paths, dependencies and optional peers in
 * package.json. When they differ, the build fails until
 * `pnpm --filter @leviro/toolkit sync` updates it.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const PKG_DIR = resolve(import.meta.dirname, '..');
const PKG_PATH = join(PKG_DIR, 'package.json');
const PREFIX = '@leviro/toolkit-';

const siblings = readdirSync(resolve(PKG_DIR, '..'))
  .filter((dir) => dir !== 'toolkit')
  .sort()
  .map((dir) => JSON.parse(readFileSync(join(PKG_DIR, '..', dir, 'package.json'), 'utf8')))
  .filter((pkg) => pkg.private !== true && pkg.name.startsWith(PREFIX));

/** `path` is the path here (`utils/crypto`), `source` the module behind it. */
const entries = siblings.flatMap((pkg) =>
  Object.keys(pkg.exports)
    .filter((key) => key !== './package.json')
    .map((key) => ({
      path: pkg.name.slice(PREFIX.length) + key.slice(1),
      source: pkg.name + key.slice(1),
    })),
);

function exportTarget(path) {
  return {
    import: { types: `./dist/${path}.d.ts`, default: `./dist/${path}.mjs` },
    require: { types: `./dist/${path}.d.cts`, default: `./dist/${path}.cjs` },
    default: `./dist/${path}.mjs`,
  };
}

const sorted = (object) =>
  Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : 1)));

const expected = {
  // Finds the types of a path for `moduleResolution: node`, which ignores `exports`.
  typesVersions: {
    '*': Object.fromEntries(entries.map(({ path }) => [path, [`./dist/${path}.d.ts`]])),
  },
  exports: {
    '.': exportTarget('index'),
    ...Object.fromEntries(entries.map(({ path }) => [`./${path}`, exportTarget(path)])),
    './package.json': './package.json',
  },
  dependencies: Object.fromEntries(siblings.map(({ name }) => [name, 'workspace:^'])),
  peerDependencies: sorted(Object.assign({}, ...siblings.map((pkg) => pkg.peerDependencies))),
  peerDependenciesMeta: sorted(
    Object.assign({}, ...siblings.map((pkg) => pkg.peerDependenciesMeta)),
  ),
};

const pkg = JSON.parse(readFileSync(PKG_PATH, 'utf8'));
const stale = Object.keys(expected).filter(
  (field) => JSON.stringify(pkg[field]) !== JSON.stringify(expected[field]),
);
if (stale.length > 0) {
  if (!process.argv.includes('--write')) {
    console.error(
      `toolkit: package.json is out of date (${stale.join(', ')}). Run: pnpm --filter @leviro/toolkit sync`,
    );
    process.exit(1);
  }
  writeFileSync(PKG_PATH, `${JSON.stringify({ ...pkg, ...expected }, null, 2)}\n`);
}

function write(file, text) {
  const target = join(PKG_DIR, 'dist', file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

rmSync(join(PKG_DIR, 'dist'), { recursive: true, force: true });
const require = createRequire(import.meta.url);
for (const { path, source } of entries) {
  // `export *` leaves out the default export. Only the manifests have one, and
  // type checkers want to see it assigned in CommonJS too.
  const isManifest = path.endsWith('/manifest');
  const esm = isManifest
    ? `export * from '${source}';\nexport { default } from '${source}';\n`
    : `export * from '${source}';\n`;
  const cjs = isManifest
    ? `Object.defineProperty(exports, '__esModule', { value: true });\nconst source = require('${source}');\n${Object.keys(
        require(source),
      )
        .map((key) => `exports.${key} = source.${key};\n`)
        .join('')}`
    : `module.exports = require('${source}');\n`;
  write(`${path}.mjs`, esm);
  write(`${path}.d.ts`, esm);
  write(`${path}.d.cts`, esm);
  write(`${path}.cjs`, `'use strict';\n${cjs}`);
}

// The root groups the packages by name, because some names exist in two of them.
const names = siblings.map(({ name }) => name.slice(PREFIX.length));
const root = names.map((name) => `export * as ${name} from '${PREFIX}${name}';\n`).join('');
write('index.mjs', root);
write('index.d.ts', root);
write('index.d.cts', root);
write(
  'index.cjs',
  `'use strict';\n${names.map((name) => `exports.${name} = require('${PREFIX}${name}');\n`).join('')}`,
);
console.log(`toolkit: ${entries.length} paths from ${siblings.length} packages`);
