#!/usr/bin/env node
/**
 * Publishing is owner-gated and DISABLED until explicitly approved.
 *
 * The Release workflow runs `pnpm release` when a maintainer merges the
 * Changesets version PR. Without this gate that merge would publish to npm
 * immediately. With it, nothing reaches the registry until the repository
 * variable `TOOLKIT_PUBLISH_ENABLED` is set to `true` by the owner — the
 * same switch that must also be backed by npm Trusted Publishing configuration
 * for the `@leviro` scope before the first real publish.
 *
 * Exiting 0 without publishing is deliberate: the version PR merge is still
 * a successful operation (versions bumped, changelogs written, tags pushed);
 * only the registry step is withheld.
 */
import { spawnSync } from 'node:child_process';

const enabled = process.env.TOOLKIT_PUBLISH_ENABLED === 'true';

if (!enabled) {
  console.log(
    'publish: DISABLED — set the repository variable TOOLKIT_PUBLISH_ENABLED=true ' +
      '(owner-gated) to publish. Versions and changelogs were still processed.',
  );
  process.exit(0);
}

const result = spawnSync('pnpm', ['exec', 'changeset', 'publish'], { stdio: 'inherit' });
process.exit(result.status ?? 1);
