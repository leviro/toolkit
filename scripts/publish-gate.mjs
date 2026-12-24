#!/usr/bin/env node
/**
 * Publishing is owner-gated and DISABLED until explicitly approved.
 *
 * Before anything can reach npm, all of the following must hold:
 * 1. `TOOLKIT_PUBLISH_ENABLED` is exactly `true` (repository owner gate;
 *    default unset/false means versioning succeeds with no registry publish).
 * 2. `RELEASE_VERIFIED_SHA` equals `GITHUB_SHA` — the release workflow's
 *    mandatory verification job passed for this exact commit.
 * 3. The checked-out commit is a demonstrable release/version-packages commit
 *    (no pending changesets; removed consumed changeset files and bumped
 *    package manifests in the current commit).
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');

export function parseDiffStatus(output) {
  const changed = [];
  for (const line of String(output ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [status, ...rest] = line.split('\t');
    const path = rest.join('\t');
    if (!status || !path) continue;
    changed.push({ status, path });
  }
  return changed;
}

export function parseChangesetPackages(text) {
  const lines = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  if (lines[0]?.trim() !== '---') return [];
  const packages = [];
  let sawClosing = false;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      sawClosing = true;
      break;
    }
    const match = /^\s*(?:'([^']+)'|"([^"]+)"|([^:\s]+))\s*:\s*(?:patch|minor|major)\s*$/.exec(
      lines[i],
    );
    if (match) packages.push(match[1] ?? match[2] ?? match[3]);
  }
  return sawClosing ? [...new Set(packages)] : [];
}

function parseSemver(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(value ?? '').trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function isVersionBump(previous, current) {
  const a = parseSemver(previous);
  const b = parseSemver(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (b[i] > a[i]) return true;
    if (b[i] < a[i]) return false;
  }
  return false;
}

export function hasReleaseIntent({
  changedEntries,
  pendingChangesets,
  deletedChangesets = [],
  packageBumps = [],
  diffOk,
}) {
  if (diffOk === false) return false;
  if (!Array.isArray(pendingChangesets) || pendingChangesets.length > 0) return false;
  if (!Array.isArray(changedEntries)) return false;

  const deletedChangesetPaths = new Set(
    changedEntries
      .filter(
        (entry) =>
          entry.status.startsWith('D') &&
          entry.path.startsWith('.changeset/') &&
          entry.path.endsWith('.md') &&
          basename(entry.path) !== 'README.md',
      )
      .map((entry) => entry.path),
  );
  if (deletedChangesetPaths.size === 0) return false;

  if (
    !Array.isArray(deletedChangesets) ||
    deletedChangesets.length !== deletedChangesetPaths.size
  ) {
    return false;
  }
  const declaredPackages = new Set();
  const seenChangesetPaths = new Set();
  for (const changeset of deletedChangesets) {
    if (!changeset || !deletedChangesetPaths.has(changeset.path)) return false;
    if (seenChangesetPaths.has(changeset.path)) return false;
    seenChangesetPaths.add(changeset.path);
    if (!Array.isArray(changeset.packages) || changeset.packages.length === 0) return false;
    for (const name of changeset.packages) {
      if (typeof name !== 'string' || name.length === 0) return false;
      declaredPackages.add(name);
    }
  }

  const manifestEntries = changedEntries.filter((entry) =>
    /^packages\/[^/]+\/package\.json$/.test(entry.path),
  );
  if (manifestEntries.length === 0) return false;

  const bumpsByPath = new Map();
  const bumpedPackages = new Set();
  for (const bump of packageBumps) {
    if (!bump || typeof bump.path !== 'string' || typeof bump.name !== 'string') continue;
    if (!isVersionBump(bump.previousVersion, bump.currentVersion)) continue;
    bumpsByPath.set(bump.path, bump);
    bumpedPackages.add(bump.name);
  }
  if (bumpedPackages.size === 0) return false;

  // Every package manifest touched by the commit must be a genuine semver
  // bump for a package declared by a consumed changeset. This rejects both
  // version-less manifest edits and unrelated package edits.
  for (const entry of manifestEntries) {
    const bump = bumpsByPath.get(entry.path);
    if (!bump) return false;
    if (!declaredPackages.has(bump.name)) return false;
  }
  for (const name of declaredPackages) {
    if (!bumpedPackages.has(name)) return false;
  }
  return true;
}

export function evaluatePublishGate(env, evidence) {
  if (env.TOOLKIT_PUBLISH_ENABLED !== 'true') {
    return { action: 'skip-disabled', reason: 'TOOLKIT_PUBLISH_ENABLED is not true' };
  }
  const verified = env.RELEASE_VERIFIED_SHA?.trim() ?? '';
  const current = env.GITHUB_SHA?.trim() ?? '';
  if (!verified || !current || verified !== current) {
    return {
      action: 'refuse',
      reason:
        'release verification did not pass for this exact commit (RELEASE_VERIFIED_SHA must equal GITHUB_SHA)',
    };
  }
  if (!hasReleaseIntent(evidence)) {
    return {
      action: 'refuse',
      reason:
        'commit is not a demonstrated release/version-packages commit (requires no pending changesets plus consumed changeset + package manifest changes)',
    };
  }
  return { action: 'publish', reason: 'owner-enabled and verified release commit' };
}

function gatherEvidence() {
  const pendingChangesets = readdirSync(join(ROOT, '.changeset')).filter(
    (file) => file.endsWith('.md') && file !== 'README.md',
  );
  const diff = spawnSync('git', ['diff', '--name-status', 'HEAD^', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const changedEntries = diff.status === 0 ? parseDiffStatus(diff.stdout) : [];
  const commitMessage = spawnSync('git', ['log', '-1', '--pretty=%s'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const showOld = (path) =>
    spawnSync('git', ['show', `HEAD^:${path}`], { cwd: ROOT, encoding: 'utf8' });
  let diffOk = diff.status === 0;
  const deletedChangesets = [];
  const packageBumps = [];

  for (const entry of changedEntries) {
    if (
      entry.status.startsWith('D') &&
      entry.path.startsWith('.changeset/') &&
      entry.path.endsWith('.md') &&
      basename(entry.path) !== 'README.md'
    ) {
      const old = showOld(entry.path);
      if (old.status !== 0) {
        diffOk = false;
        continue;
      }
      deletedChangesets.push({
        path: entry.path,
        packages: parseChangesetPackages(old.stdout),
      });
    }
    if (/^packages\/[^/]+\/package\.json$/.test(entry.path)) {
      const old = showOld(entry.path);
      let previous = null;
      let current = null;
      try {
        previous = old.status === 0 ? JSON.parse(old.stdout) : null;
        current = JSON.parse(readFileSync(join(ROOT, entry.path), 'utf8'));
      } catch {
        diffOk = false;
      }
      packageBumps.push({
        path: entry.path,
        name: current?.name ?? previous?.name ?? '',
        previousVersion: previous?.version ?? null,
        currentVersion: current?.version ?? null,
      });
    }
  }
  return {
    pendingChangesets,
    changedEntries,
    deletedChangesets,
    packageBumps,
    commitMessage: commitMessage.status === 0 ? commitMessage.stdout.trim() : '',
    diffOk,
  };
}

function main() {
  const evidence = gatherEvidence();
  const decision = evaluatePublishGate(process.env, evidence);
  if (decision.action === 'skip-disabled') {
    console.log(
      'publish: DISABLED — set the repository variable TOOLKIT_PUBLISH_ENABLED=true ' +
        '(owner-gated) to publish. Versions and changelogs were still processed.',
    );
    process.exit(0);
  }
  if (decision.action === 'refuse') {
    console.error(`publish: REFUSED — ${decision.reason}`);
    process.exit(1);
  }
  if (!evidence.diffOk) {
    console.error('publish: REFUSED — could not inspect HEAD release changes');
    process.exit(1);
  }
  const result = spawnSync('pnpm', ['exec', 'changeset', 'publish'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  process.exit(result.status ?? 1);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
