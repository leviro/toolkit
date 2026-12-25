#!/usr/bin/env node
/**
 * Disposable release rehearsal (never publishes, never edits the working tree).
 *
 * Copies the workspace (without node_modules/.git/scratch artifacts) to a
 * temporary directory, initializes a throwaway git repo, runs Changesets
 * status/version there, syncs manifest descriptor versions, then verifies:
 * consumed changesets, planned versions/changelogs, internal dependency
 * rewriting, manifest version consistency, topological publication order, and
 * packed file contents via `npm pack --dry-run`.
 *
 * Set KEEP_REHEARSAL=1 to retain the temp copy for inspection.
 */
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { syncManifestVersions } from './sync-manifest-versions.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const CHANGESET_BIN = join(ROOT, 'node_modules', '@changesets', 'cli', 'bin.js');
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

if (!existsSync(CHANGESET_BIN)) {
  console.error('release-rehearsal: FAIL (local changeset CLI not installed)');
  process.exit(1);
}

function shouldCopy(src) {
  const rel = relative(ROOT, src);
  if (!rel) return true;
  const parts = rel.split(/[\\/]/);
  if (parts.includes('node_modules') || parts.includes('.git')) return false;
  if (rel.startsWith('scripts/.tmp')) return false;
  return true;
}

const copy = mkdtempSync(join(tmpdir(), 'toolkit-release-rehearsal-'));
let failed = false;
try {
  cpSync(ROOT, copy, { recursive: true, filter: shouldCopy });
  const git = (args) =>
    execFileSync('git', args, { cwd: copy, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(['init', '-q']);
  git(['config', 'user.email', 'rehearsal@example.invalid']);
  git(['config', 'user.name', 'Release Rehearsal']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'rehearsal baseline']);
  git(['branch', '-M', 'main']);

  execFileSync(process.execPath, [CHANGESET_BIN, 'status', '--output=rehearsal-status.json'], {
    cwd: copy,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const status = JSON.parse(readFileSync(join(copy, 'rehearsal-status.json'), 'utf8'));
  const planned = (status.releases ?? []).map((release) => ({
    name: release.name,
    type: release.type,
    oldVersion: release.oldVersion,
    newVersion: release.newVersion,
  }));
  console.log('release-rehearsal: planned versions from changeset status');
  if (planned.length === 0) console.log('  (none)');
  for (const release of planned) {
    console.log(
      `  ${release.name}: ${release.oldVersion} -> ${release.newVersion} (${release.type})`,
    );
  }
  const major = planned.filter((release) => release.type === 'major');
  if (major.length > 0) {
    console.error(
      `release-rehearsal: unexpected major bumps: ${major.map((m) => m.name).join(', ')}`,
    );
    failed = true;
  }

  const beforePackageJson = new Map();
  const packagesDir = join(copy, 'packages');
  for (const dir of readdirSync(packagesDir)) {
    const p = join(packagesDir, dir, 'package.json');
    if (existsSync(p)) beforePackageJson.set(dir, JSON.parse(readFileSync(p, 'utf8')));
  }

  // A version commit has no changesets left, and `changeset version` exits 1
  // then. That commit is the one that publishes, so every other check still runs.
  const pendingChangesets = () =>
    readdirSync(join(copy, '.changeset')).filter((f) => f.endsWith('.md') && f !== 'README.md');
  if (pendingChangesets().length > 0) {
    execFileSync(process.execPath, [CHANGESET_BIN, 'version'], {
      cwd: copy,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } else {
    console.log('release-rehearsal: no pending changesets, versions are already set');
  }
  const synced = syncManifestVersions(copy);
  console.log(
    `release-rehearsal: synced ${synced.length} manifest VERSION constant(s)` +
      (synced.length ? `: ${synced.map((s) => s.package).join(', ')}` : ''),
  );

  const remainingChangesets = pendingChangesets();
  if (remainingChangesets.length > 0) {
    console.error(
      `release-rehearsal: unconsumed changeset files remain: ${remainingChangesets.join(', ')}`,
    );
    failed = true;
  }

  const packageInfo = [];
  for (const dir of readdirSync(packagesDir).sort()) {
    const pkgPath = join(packagesDir, dir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const before = beforePackageJson.get(dir);
    packageInfo.push({ dir, pkg, before });
    if (pkg.version !== before.version) {
      console.log(`release-rehearsal: bumped ${pkg.name} ${before.version} -> ${pkg.version}`);
      const changelog = join(packagesDir, dir, 'CHANGELOG.md');
      if (!existsSync(changelog) || statSync(changelog).size === 0) {
        console.error(`release-rehearsal: missing changelog for bumped ${pkg.name}`);
        failed = true;
      }
      const manifestSource = join(packagesDir, dir, 'src', 'manifest.ts');
      if (existsSync(manifestSource)) {
        const source = readFileSync(manifestSource, 'utf8');
        if (!source.includes(`const VERSION = '${pkg.version}';`)) {
          console.error(`release-rehearsal: manifest VERSION drift for ${pkg.name}`);
          failed = true;
        }
      }
    }
  }

  // Verify workspace internal dependency references resolve to bumped versions
  // (workspace protocol specs are preserved where used, and any pinned internal
  // version range is rewritten by Changesets to a compatible range).
  const byName = new Map(packageInfo.map((p) => [p.pkg.name, p.pkg]));
  for (const { pkg } of packageInfo) {
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const [depName, spec] of Object.entries(pkg[field] ?? {})) {
        const target = byName.get(depName);
        if (!target) continue;
        const s = String(spec);
        if (s.startsWith('workspace:')) continue;
        if (!s.includes(target.version)) {
          console.error(
            `release-rehearsal: ${pkg.name} ${field}.${depName}=${s} does not reference ${target.version}`,
          );
          failed = true;
        }
      }
    }
  }

  // Topological publication order from workspace dependencies.
  const names = packageInfo.map((p) => p.pkg.name);
  const depsOf = new Map();
  for (const { pkg } of packageInfo) {
    const deps = new Set();
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const depName of Object.keys(pkg[field] ?? {})) {
        if (names.includes(depName) && depName !== pkg.name) deps.add(depName);
      }
    }
    depsOf.set(pkg.name, deps);
  }
  const order = [];
  const placed = new Set();
  while (order.length < names.length) {
    const ready = names
      .filter((n) => !placed.has(n) && [...depsOf.get(n)].every((d) => placed.has(d)))
      .sort();
    if (ready.length === 0) {
      console.error('release-rehearsal: workspace dependency cycle detected');
      failed = true;
      break;
    }
    for (const name of ready) {
      order.push(name);
      placed.add(name);
    }
  }
  console.log(`release-rehearsal: publication order: ${order.join(' -> ')}`);

  // Packed file list per package (dry-run, no network).
  for (const { dir, pkg } of packageInfo) {
    const packDir = join(packagesDir, dir);
    const packOut = execFileSync(NPM, ['pack', '--dry-run', '--json'], {
      cwd: packDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const manifest = JSON.parse(packOut)[0];
    const files = new Set((manifest.files ?? []).map((f) => f.path));
    for (const required of ['package.json', 'README.md', 'LICENSE']) {
      if (!files.has(required)) {
        console.error(`release-rehearsal: ${pkg.name} tarball is missing ${required}`);
        failed = true;
      }
    }
    if (pkg.files?.includes('THIRD_PARTY_NOTICES.md') && !files.has('THIRD_PARTY_NOTICES.md')) {
      console.error(`release-rehearsal: ${pkg.name} tarball is missing THIRD_PARTY_NOTICES.md`);
      failed = true;
    }
    if (files.has('manifest/package.json')) {
      console.log(`release-rehearsal: ${pkg.name} packs manifest shim + ${files.size} files`);
    }
  }

  // Record the rehearsal diff summary (without modifying the working tree).
  git(['add', '-A']);
  const diffSummary = git(['diff', '--cached', '--stat']);
  console.log('release-rehearsal: version diff summary');
  console.log(
    diffSummary
      .trim()
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n'),
  );

  // Note the known pdf-0.2 metadata concern: report the actual planned bump
  // from a pre-bumped package rather than rewriting it here.
  const pdf = packageInfo.find((p) => p.pkg.name === '@leviro/toolkit-pdf');
  if (pdf && pdf.before.version !== pdf.pkg.version) {
    console.log(
      `release-rehearsal: note @leviro/toolkit-pdf was already ${pdf.before.version} and the pending changeset plans ${pdf.pkg.version}; review note/version alignment before release.`,
    );
  }
  if (failed) {
    console.error('release-rehearsal: FAIL');
    process.exitCode = 1;
  } else {
    console.log('release-rehearsal: PASS (disposable copy; nothing published)');
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(
    `release-rehearsal: FAIL\n${message}\n${error.stderr ? String(error.stderr).slice(0, 2000) : ''}`,
  );
  process.exitCode = 1;
} finally {
  if (process.env.KEEP_REHEARSAL === '1') {
    console.log(`release-rehearsal: kept temp copy at ${copy}`);
  } else {
    rmSync(copy, { recursive: true, force: true });
  }
}
