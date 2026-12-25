#!/usr/bin/env node
/**
 * Creates the GitHub release, and its tag, for every package version that has
 * none. Runs after npm accepted the packages. Safe to run again.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

function gh(args, input) {
  return spawnSync('gh', args, { cwd: ROOT, encoding: 'utf8', input });
}

function main() {
  for (const dir of readdirSync(join(ROOT, 'packages')).sort()) {
    const base = join(ROOT, 'packages', dir);
    const { name, version } = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8'));
    const tag = `${name}@${version}`;
    if (gh(['release', 'view', tag]).status === 0) continue;
    const notes = changelogSection(readFileSync(join(base, 'CHANGELOG.md'), 'utf8'), version);
    const created = gh(
      ['release', 'create', tag, '--title', tag, '--target', process.env.GITHUB_SHA, '-F', '-'],
      notes || `Release ${tag}`,
    );
    if (created.status !== 0) {
      console.error(`release: ${tag} failed\n${created.stderr}`);
      process.exitCode = 1;
    } else console.log(`release: ${created.stdout.trim()}`);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
