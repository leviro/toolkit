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
import { readdirSync } from 'node:fs';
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

export function hasReleaseIntent({ changedEntries, pendingChangesets }) {
  if (!Array.isArray(pendingChangesets) || pendingChangesets.length > 0) return false;
  const deletedChangesets = changedEntries.filter(
    (entry) =>
      entry.status.startsWith('D') &&
      entry.path.startsWith('.changeset/') &&
      entry.path.endsWith('.md') &&
      basename(entry.path) !== 'README.md',
  );
  const bumpedManifests = changedEntries.filter((entry) =>
    /^packages\/[^/]+\/package\.json$/.test(entry.path),
  );
  return deletedChangesets.length > 0 && bumpedManifests.length > 0;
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
  return {
    pendingChangesets,
    changedEntries,
    commitMessage: commitMessage.status === 0 ? commitMessage.stdout.trim() : '',
    diffOk: diff.status === 0,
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
