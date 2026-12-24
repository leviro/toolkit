#!/usr/bin/env node
/**
 * Sync manifest descriptor VERSION constants with bumped package versions
 * after `changeset version`. Optional first arg overrides the workspace root
 * (used by the disposable release rehearsal).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function syncManifestVersions(root) {
  const packagesDir = join(root, 'packages');
  const changed = [];
  for (const dir of readdirSync(packagesDir).sort()) {
    const pkgPath = join(packagesDir, dir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const manifestPath = join(packagesDir, dir, 'src', 'manifest.ts');
    if (!existsSync(manifestPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+].+)?$/.test(pkg.version)) {
      throw new Error(`invalid package version for ${pkg.name}: ${JSON.stringify(pkg.version)}`);
    }
    const source = readFileSync(manifestPath, 'utf8');
    if (!/const VERSION = ['"][^'"]+['"];/.test(source)) {
      throw new Error(`no VERSION constant found in ${manifestPath}`);
    }
    const updated = source.replace(
      /const VERSION = ['"][^'"]+['"];/,
      `const VERSION = '${pkg.version}';`,
    );
    if (updated !== source) {
      writeFileSync(manifestPath, updated);
      changed.push({ package: pkg.name, version: pkg.version, manifestPath });
    }
  }
  return changed;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = process.argv[2] ? resolve(process.argv[2]) : resolve(import.meta.dirname, '..');
  try {
    const changed = syncManifestVersions(root);
    console.log(
      `sync-manifest-versions: ${changed.length} manifest(s) updated` +
        (changed.length ? ` (${changed.map((c) => `${c.package}@${c.version}`).join(', ')})` : ''),
    );
  } catch (error) {
    console.error(
      `sync-manifest-versions: FAIL — ${error instanceof Error ? error.message : error}`,
    );
    process.exit(1);
  }
}
