#!/usr/bin/env node
/**
 * CycloneDX 1.6 SBOM generator for the whole resolved workspace.
 *
 * Sources of truth:
 *   - `pnpm-lock.yaml`   — what is actually installed, direct vs transitive,
 *                          runtime (prod closure) vs development.
 *   - `pnpm licenses list --json` — the audited package set and SPDX licenses
 *                          (same payload the license gate consumes).
 *
 * Output: `sbom/toolkit.cdx.json`, deterministic except for the timestamp.
 * `--check` regenerates into memory and compares components, so CI fails on
 * lockfile/license drift without committing a timestamp churn every run.
 *
 * Zero new dependencies: the lockfile is parsed line-wise (the same approach
 * as license-check.mjs's importer parser), because a YAML parser for a file
 * we already parse line-wise would be the "library for one function" antipattern.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'sbom', 'toolkit.cdx.json');

/** Strip pnpm peer suffixes: `1.0.0(foo@2.0.0)` → `1.0.0`. */
function baseVersion(v) {
  const i = v.indexOf('(');
  return (i === -1 ? v : v.slice(0, i)).trim();
}

/** Parse a lockfile package key (`js-yaml@5.6.1:` / `'@scope/x@1.2.3':`) → {name, version}. */
function parsePackageKey(key) {
  let k = key.trim().replace(/:$/, '');
  if (k.startsWith("'") && k.endsWith("'")) k = k.slice(1, -1);
  if (k.startsWith('"') && k.endsWith('"')) k = k.slice(1, -1);
  const at = k.lastIndexOf('@');
  if (at <= 0) return null;
  return { name: k.slice(0, at), version: baseVersion(k.slice(at + 1)) };
}

/**
 * Walk the lockfile's `snapshots:` section (lockfileVersion 9 keeps the dep
 * graph there; `packages:` only carries resolution metadata) into a graph.
 * Returns Map<`name@version`, { name, version, deps: Array<{name, version}> }>.
 * Importer dep lists come from parseImporterDeps (the importers section has
 * its own shape: name → {specifier, version}).
 */
function parseLockfile(text) {
  const graph = new Map();
  let section = null; // null | 'snapshots'
  let currentPkg = null;
  let depKind = null; // 'dependencies' | 'optionalDependencies'

  for (const line of text.split('\n')) {
    if (/^snapshots:/.test(line)) {
      section = 'snapshots';
      continue;
    }
    if (/^\S/.test(line) && !/^snapshots:/.test(line)) {
      section = null; // end of the graph section
      continue;
    }
    if (section === 'snapshots') {
      const pkgKey = /^ {2}(\S.*):$/.exec(line);
      if (pkgKey && !/^ {4}/.test(line)) {
        const parsed = parsePackageKey(pkgKey[1]);
        if (parsed) {
          currentPkg = { name: parsed.name, version: parsed.version, deps: [] };
          graph.set(`${parsed.name}@${parsed.version}`, currentPkg);
        } else currentPkg = null;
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
          const name = dep[1].replace(/^['"]|['"]$/g, '');
          currentPkg.deps.push({ name, version: baseVersion(dep[2].trim()) });
        }
      }
    }
  }
  return graph;
}

/** Collect importer dep versions properly (two-pass: name then version line). */
function parseImporterDeps(text) {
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
      current = imp[1].replace(/^['"]|['"]$/g, '');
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
      pending = entry[1].replace(/^['"]|['"]$/g, '');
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

function licensesPayload() {
  const out = execFileSync('pnpm', ['licenses', 'list', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const data = JSON.parse(out);
  /** @type {Map<string, {name: string, versions: string[], license: string}>} */
  const byName = new Map();
  for (const [license, entries] of Object.entries(data)) {
    for (const e of entries) {
      const prev = byName.get(e.name);
      if (prev) prev.versions.push(...(e.versions ?? []));
      else byName.set(e.name, { name: e.name, versions: e.versions ?? [], license });
    }
  }
  return byName;
}

export function buildSbom({ lockText, licenses }) {
  const importers = parseImporterDeps(lockText);
  const graph = parseLockfile(lockText);

  // Prod closure: BFS from every importer's runtime deps through the lock graph.
  const runtime = new Set(); // `name@version`
  const directRuntime = new Set(); // `name@version`
  const directDev = new Set();
  const queue = [];
  for (const [, imp] of importers) {
    for (const [name, version] of imp.deps) {
      if (version.startsWith('link:') || version === '') continue; // workspace-internal
      const key = `${name}@${version}`;
      directRuntime.add(key);
      if (!runtime.has(key)) {
        runtime.add(key);
        queue.push(key);
      }
    }
    for (const [name, version] of imp.devDeps) {
      if (!version.startsWith('link:')) directDev.add(`${name}@${version}`);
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
  for (const { name, versions, license } of [...licenses.values()].sort((a, b) =>
    a.name < b.name ? -1 : 1,
  )) {
    for (const version of [...new Set(versions)].sort()) {
      const key = `${name}@${version}`;
      const isRuntime = runtime.has(key);
      const isDirect = directRuntime.has(key) || directDev.has(key);
      const entry = {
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
      };
      components.push(entry);
    }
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

function main() {
  const lockPath = join(ROOT, 'pnpm-lock.yaml');
  const lockText = readFileSync(lockPath, 'utf8');
  const sbom = buildSbom({ lockText, licenses: licensesPayload() });

  if (process.argv.includes('--check')) {
    const fresh = JSON.parse(readFileSync(OUT, 'utf8'));
    const strip = (s) => JSON.stringify({ ...s, metadata: undefined });
    if (strip(fresh) === strip(sbom)) {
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
