#!/usr/bin/env node
/**
 * Creates the GitHub release, and its tag, for every package version that is
 * public on npm and has none. A staged version is not public, so it is skipped
 * until a maintainer approves it. Safe to run again.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookUp, readPackages } from './publish-gate.mjs';

const ROOT = resolve(import.meta.dirname, '..');

/** The changelog text under `## <version>`, up to the next version. */
export function changelogSection(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.indexOf(`## ${version}`);
  if (start < 0) return '';
  const end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join('\n')
    .trim();
}

/**
 * The commit that npm's provenance names for this version. The approval can come
 * after newer merges, so the commit of the current run can be the wrong one.
 */
export async function builtFrom(name, version, fetchImpl = fetch) {
  const url = `https://registry.npmjs.org/-/npm/v1/attestations/${encodeURIComponent(name)}@${version}`;
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`npm answered ${response.status} for the provenance`);
  const { attestations } = await response.json();
  const slsa = attestations.find((a) => a.predicateType === 'https://slsa.dev/provenance/v1');
  const payload = slsa?.bundle.dsseEnvelope.payload;
  const statement = payload && JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
  const commit = statement?.predicate.buildDefinition.resolvedDependencies?.[0]?.digest?.gitCommit;
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit ?? ''))
    throw new Error('the provenance names no commit');
  return commit;
}

function gh(args, input) {
  return spawnSync('gh', args, { cwd: ROOT, encoding: 'utf8', input });
}

async function main() {
  const packages = readPackages();
  const published = await lookUp(packages);
  for (const { name, version, dir } of packages) {
    const tag = `${name}@${version}`;
    if (!published.get(name)?.versions.includes(version)) {
      console.log(`release: ${tag} is not public on npm yet`);
      continue;
    }
    if (gh(['release', 'view', tag]).status === 0) continue;
    let commit;
    try {
      commit = await builtFrom(name, version);
    } catch (error) {
      console.error(`release: ${tag} failed\n${error.message}`);
      process.exitCode = 1;
      continue;
    }
    const notes = changelogSection(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), version);
    const created = gh(
      ['release', 'create', tag, '--title', tag, '--target', commit, '-F', '-'],
      notes || `Release ${tag}`,
    );
    if (created.status !== 0) {
      console.error(`release: ${tag} failed\n${created.stderr}`);
      process.exitCode = 1;
    } else console.log(`release: ${created.stdout.trim()}`);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
