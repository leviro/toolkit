#!/usr/bin/env node
/**
 * CycloneDX 1.6 SBOM generator for the resolved workspace.
 *
 * Sources of truth:
 *   - `pnpm-lock.yaml`          — resolved packages, direct vs transitive,
 *                                 runtime vs development closure.
 *   - `packages/<pkg>/package.json` + `tsup.config.ts`
 *                               — private vs publishable importers and bundled
 *                                 (`noExternal`) codecs shipped in `dist`.
 *   - `pnpm licenses list --json` — audited package set and SPDX licenses
 *                                 (same payload the license gate consumes).
 *
 * Output: `sbom/toolkit.cdx.json`, deterministic except for the timestamp.
 * `--check` regenerates into memory and compares components, so CI fails on
 * lockfile/license/classification drift without timestamp churn.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'sbom', 'toolkit.cdx.json');

/** Strip pnpm peer suffixes: `1.0.0(foo@2.0.0)` -> `1.0.0`. */
export function baseVersion(v) {
  const i = v.indexOf('(');
  return (i === -1 ? v : v.slice(0, i)).trim();
}

function unquote(value) {
  return value.trim().replace(/^['"]|['"]$/g, '');
}

/**
 * Parse a lockfile package/snapshot key (`js-yaml@5.6.1:`,
 * `'tsup@9.0.0(postcss@8.5.35)'`) -> `{ name, version }`.
 * Strips peer suffixes BEFORE locating `@` so scoped/peer suffixes do not
 * corrupt the package name/version split.
 */
export function parsePackageKey(key) {
  const k = baseVersion(unquote(key.trim().replace(/:(?:\s*\{\})?$/, '')));
  const at = k.lastIndexOf('@');
  if (at <= 0) return null;
  return { name: k.slice(0, at), version: k.slice(at + 1) };
}

/**
 * Walk the lockfile's `snapshots:` section (lockfileVersion 9 keeps the dep
 * graph there) into a map keyed by `name@version`, merging dependency edges
 * across peer-context variants of the same `name@version`.
 */
export function parseLockfile(text) {
  const graph = new Map();
  let section = null;
  let currentPkg = null;
  let depKind = null;

  for (const line of text.split('\n')) {
    if (/^snapshots:/.test(line)) {
      section = 'snapshots';
      continue;
    }
    if (/^\S/.test(line) && !/^snapshots:/.test(line)) {
      section = null;
      currentPkg = null;
      depKind = null;
      continue;
    }
    if (section === 'snapshots') {
      const pkgKey = /^ {2}(\S.*):(?:\s*\{\})?$/.exec(line);
      if (pkgKey && !/^ {4}/.test(line)) {
        const parsed = parsePackageKey(pkgKey[1]);
        if (parsed) {
          const mapKey = `${parsed.name}@${parsed.version}`;
          if (!graph.has(mapKey)) {
            graph.set(mapKey, {
              name: parsed.name,
              version: parsed.version,
              deps: [],
              seenDeps: new Set(),
            });
          }
          currentPkg = graph.get(mapKey);
        } else {
          currentPkg = null;
        }
        depKind = null;
        continue;
      }
      if (!currentPkg) continue;
      const kind = /^ {4}(dependencies|optionalDependencies):$/.exec(line);
      if (kind) {
        depKind = kind[1];
        continue;
      }
      if (/^ {4}\S/.test(line)) {
        depKind = null;
        continue;
      }
      if (depKind) {
        const dep = /^ {6}(\S.*?): (.+)$/.exec(line);
        if (dep) {
          const name = unquote(dep[1]);
          const version = baseVersion(unquote(dep[2]));
          const edgeKey = `${name}@${version}`;
          if (!currentPkg.seenDeps.has(edgeKey)) {
            currentPkg.seenDeps.add(edgeKey);
            currentPkg.deps.push({ name, version });
          }
        }
      }
    }
  }
  return graph;
}

/** Collect importer dep versions (runtime `dependencies`/`optionalDependencies` and `devDependencies`). */
export function parseImporterDeps(text) {
  const importers = new Map();
  let inImporters = false;
  let current = null;
  let depKind = null;
  let pending = null;

  for (const line of text.split('\n')) {
    if (/^importers:/.test(line)) {
      inImporters = true;
      continue;
    }
    if (inImporters && /^\S/.test(line)) {
      inImporters = false;
      current = null;
      depKind = null;
      continue;
    }
    if (!inImporters) continue;

    const imp = /^ {2}(\S.*):$/.exec(line);
    if (imp) {
      current = unquote(imp[1]);
      if (!importers.has(current)) importers.set(current, { deps: new Map(), devDeps: new Map() });
      depKind = null;
      pending = null;
      continue;
    }
    if (!current) continue;
    const kind = /^ {4}(dependencies|devDependencies|optionalDependencies):$/.exec(line);
    if (kind) {
      depKind = kind[1];
      continue;
    }
    if (/^ {4}\S/.test(line)) {
      depKind = null;
      pending = null;
      continue;
    }
    if (!depKind) continue;

    const entry = /^ {6}(\S.*):$/.exec(line);
    if (entry) {
      pending = unquote(entry[1]);
      const target = depKind === 'devDependencies' ? 'devDeps' : 'deps';
      importers.get(current)[target].set(pending, '');
      continue;
    }
    const ver = /^ {8}version: (.+)$/.exec(line);
    if (ver && pending !== null) {
      importers
        .get(current)
        [depKind === 'devDependencies' ? 'devDeps' : 'deps'].set(
          pending,
          baseVersion(ver[1].trim()),
        );
      pending = null;
    }
  }
  return importers;
}

/** Extract static `noExternal: [...]` package names from a `tsup.config.*` source string. */
export function extractTsupNoExternal(tsupSource) {
  const match = /noExternal\s*:\s*\[([^\]]*)\]/s.exec(tsupSource);
  if (!match) return new Set();
  const names = new Set();
  for (const item of match[1].matchAll(/['"]([^'"]+)['"]/g)) {
    names.add(item[1]);
  }
  return names;
}

/**
 * Inspect workspace importers on disk to determine which are publishable
 * (`private !== true`) and which dev-declared codecs are bundled into `dist`
 * via `tsup.config.ts` `noExternal`.
 */
export function discoverImporterMetadata(rootDir = ROOT, importerNames = []) {
  const publishableImporters = new Set();
  const bundledByImporter = new Map();
  for (const imp of importerNames) {
    const pkgPath = join(rootDir, imp, 'package.json');
    if (!existsSync(pkgPath)) {
      if (imp !== '.') publishableImporters.add(imp);
      continue;
    }
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    if (pkg.private === true) continue;
    publishableImporters.add(imp);

    const tsupPath = join(rootDir, imp, 'tsup.config.ts');
    if (existsSync(tsupPath)) {
      const noExt = extractTsupNoExternal(readFileSync(tsupPath, 'utf8'));
      if (noExt.size > 0) bundledByImporter.set(imp, noExt);
    }
  }
  return { publishableImporters, bundledByImporter };
}

function licensesPayload() {
  const out = execFileSync('pnpm', ['licenses', 'list', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const start = out.indexOf('{');
  if (start === -1) throw new Error('No JSON from pnpm licenses list');
  const data = JSON.parse(out.slice(start));
  /** @type {Map<string, {name: string, version: string, license: string}>} */
  const byKey = new Map();
  for (const [license, entries] of Object.entries(data)) {
    if (!Array.isArray(entries)) continue;
    for (const e of entries) {
      const versions = Array.isArray(e.versions) && e.versions.length > 0 ? e.versions : [];
      for (const version of versions) {
        byKey.set(`${e.name}@${version}`, { name: e.name, version: String(version), license });
      }
    }
  }
  return byKey;
}

function normalizeLicenseEntries(licenses) {
  /** @type {Array<{ name: string, version: string, license: string }>} */
  const entries = [];
  const seen = new Set();
  for (const item of licenses.values()) {
    if (typeof item.version === 'string') {
      const key = `${item.name}@${item.version}`;
      if (!seen.has(key)) {
        seen.add(key);
        entries.push(item);
      }
    } else if (Array.isArray(item.versions)) {
      for (const version of item.versions) {
        const key = `${item.name}@${version}`;
        if (!seen.has(key)) {
          seen.add(key);
          entries.push({ name: item.name, version: String(version), license: item.license });
        }
      }
    }
  }
  return entries.sort((a, b) =>
    a.name === b.name
      ? a.version < b.version
        ? -1
        : a.version > b.version
          ? 1
          : 0
      : a.name < b.name
        ? -1
        : 1,
  );
}

export function buildSbom({ lockText, licenses, publishableImporters, bundledByImporter }) {
  const importers = parseImporterDeps(lockText);
  const graph = parseLockfile(lockText);

  // Default: root '.' is private tooling; `packages/*` are publishable unless metadata says otherwise.
  const publishable =
    publishableImporters ?? new Set([...importers.keys()].filter((imp) => imp !== '.'));
  const bundled = bundledByImporter ?? new Map();

  // Runtime closure: BFS from publishable importers' runtime `dependencies`
  // AND any codecs bundled into their `dist` (`tsup` `noExternal`).
  // Private importers (root `.`, e.g. `tsup`) are non-distributed tooling -> development.
  const runtime = new Set(); // `name@version`
  const directRuntime = new Set(); // `name@version`
  const directDev = new Set();
  const queue = [];

  for (const [impName, imp] of importers) {
    const isPublishable = publishable.has(impName);
    const impBundled = bundled.get(impName) ?? new Set();

    for (const [name, version] of imp.deps) {
      if (version.startsWith('link:') || version.startsWith('workspace:') || version === '')
        continue;
      const key = `${name}@${version}`;
      if (isPublishable) {
        directRuntime.add(key);
        if (!runtime.has(key)) {
          runtime.add(key);
          queue.push(key);
        }
      } else {
        directDev.add(key);
      }
    }
    for (const [name, version] of imp.devDeps) {
      if (version.startsWith('link:') || version.startsWith('workspace:') || version === '')
        continue;
      const key = `${name}@${version}`;
      if (isPublishable && impBundled.has(name)) {
        directRuntime.add(key);
        if (!runtime.has(key)) {
          runtime.add(key);
          queue.push(key);
        }
      } else {
        directDev.add(key);
      }
    }
  }

  while (queue.length) {
    const key = queue.pop();
    const node = graph.get(key);
    if (!node) continue;
    for (const dep of node.deps) {
      const depKey = `${dep.name}@${dep.version}`;
      if (!runtime.has(depKey)) {
        runtime.add(depKey);
        queue.push(depKey);
      }
    }
  }

  const components = [];
  for (const { name, version, license } of normalizeLicenseEntries(licenses)) {
    const key = `${name}@${version}`;
    const isRuntime = runtime.has(key);
    const isDirect = directRuntime.has(key) || directDev.has(key);
    components.push({
      type: 'library',
      'bom-ref': `pkg:npm/${name}@${version}`,
      name,
      version,
      purl: `pkg:npm/${name}@${version}`,
      licenses: license ? [{ license: { id: license } }] : [{ license: { name: 'UNKNOWN' } }],
      properties: [
        { name: 'leviro:classification', value: isRuntime ? 'runtime' : 'development' },
        { name: 'leviro:direct', value: isDirect ? 'true' : 'false' },
      ],
    });
  }

  const lockHash = createHash('sha256').update(lockText).digest('hex');
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: [{ vendor: 'leviro', name: 'toolkit-sbom', version: '1.0.0' }],
      properties: [
        { name: 'leviro:lockfile-sha256', value: lockHash },
        { name: 'leviro:workspace', value: 'leviro/toolkit' },
      ],
    },
    components,
  };
}

export function stripSbomTimestamp(sbom) {
  return {
    ...sbom,
    metadata: sbom?.metadata ? { ...sbom.metadata, timestamp: undefined } : sbom?.metadata,
  };
}

export function sbomsMatch(committed, generated) {
  return (
    JSON.stringify(stripSbomTimestamp(committed)) === JSON.stringify(stripSbomTimestamp(generated))
  );
}

function main() {
  const lockPath = join(ROOT, 'pnpm-lock.yaml');
  const lockText = readFileSync(lockPath, 'utf8');
  const importerNames = [...parseImporterDeps(lockText).keys()];
  const { publishableImporters, bundledByImporter } = discoverImporterMetadata(ROOT, importerNames);
  const sbom = buildSbom({
    lockText,
    licenses: licensesPayload(),
    publishableImporters,
    bundledByImporter,
  });

  if (process.argv.includes('--check')) {
    const fresh = JSON.parse(readFileSync(OUT, 'utf8'));
    if (sbomsMatch(fresh, sbom)) {
      console.log(`sbom: OK (${sbom.components.length} components match the lockfile)`);
      return;
    }
    const freshKeys = new Set(fresh.components.map((c) => c['bom-ref']));
    const newKeys = new Set(sbom.components.map((c) => c['bom-ref']));
    const added = [...newKeys].filter((k) => !freshKeys.has(k));
    const removed = [...freshKeys].filter((k) => !newKeys.has(k));
    console.error(
      `sbom: DRIFT — run \`pnpm sbom\` and commit.\n` +
        (added.length ? `  added: ${added.join(', ')}\n` : '') +
        (removed.length ? `  removed: ${removed.join(', ')}\n` : '') +
        (added.length === 0 && removed.length === 0
          ? '  component properties/licenses changed (see diff)\n'
          : ''),
    );
    process.exit(1);
  }

  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(sbom, null, 2)}\n`);
  const runtime = sbom.components.filter((c) =>
    c.properties.some((p) => p.name === 'leviro:classification' && p.value === 'runtime'),
  ).length;
  console.log(`sbom: wrote ${OUT} (${sbom.components.length} components, ${runtime} runtime)`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
