import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluatePublishGate,
  hasReleaseIntent,
  parseChangesetPackages,
  parseDiffStatus,
} from './publish-gate.mjs';

const releaseEntries = parseDiffStatus(
  ['D\t.changeset/pdf-0.2.md', 'M\tpackages/pdf/package.json', 'M\tpackages/pdf/CHANGELOG.md'].join(
    '\n',
  ),
);
const releaseEvidence = {
  changedEntries: releaseEntries,
  pendingChangesets: [],
  deletedChangesets: [{ path: '.changeset/pdf-0.2.md', packages: ['@leviro/toolkit-pdf'] }],
  packageBumps: [
    {
      path: 'packages/pdf/package.json',
      name: '@leviro/toolkit-pdf',
      previousVersion: '0.2.0',
      currentVersion: '0.3.0',
    },
  ],
};

test('parseDiffStatus preserves file status and path including renames', () => {
  const entries = parseDiffStatus('D\t.changeset/a.md\nM\tpackages/pdf/package.json\n');
  assert.deepEqual(entries, [
    { status: 'D', path: '.changeset/a.md' },
    { status: 'M', path: 'packages/pdf/package.json' },
  ]);
});

test('parseChangesetPackages reads quoted and unquoted frontmatter package keys', () => {
  assert.deepEqual(
    parseChangesetPackages(
      '---\n\'@leviro/toolkit-pdf\': minor\n"@leviro/toolkit-core": patch\n---\nbody',
    ),
    ['@leviro/toolkit-pdf', '@leviro/toolkit-core'],
  );
  assert.deepEqual(parseChangesetPackages('no frontmatter'), []);
});

test('release intent requires no pending changesets and real consumed changeset + manifest bump', () => {
  assert.equal(hasReleaseIntent(releaseEvidence), true);
  assert.equal(hasReleaseIntent({ ...releaseEvidence, pendingChangesets: ['pending.md'] }), false);
  assert.equal(
    hasReleaseIntent({
      ...releaseEvidence,
      changedEntries: parseDiffStatus('D\t.changeset/a.md'),
    }),
    false,
  );
  assert.equal(
    hasReleaseIntent({
      ...releaseEvidence,
      changedEntries: parseDiffStatus('M\tpackages/pdf/package.json'),
    }),
    false,
  );
  assert.equal(
    hasReleaseIntent({
      ...releaseEvidence,
      packageBumps: [
        {
          path: 'packages/pdf/package.json',
          name: '@leviro/toolkit-pdf',
          previousVersion: '0.2.0',
          currentVersion: '0.2.0',
        },
      ],
    }),
    false,
  );
  assert.equal(
    hasReleaseIntent({
      ...releaseEvidence,
      deletedChangesets: [{ path: '.changeset/pdf-0.2.md', packages: ['@leviro/toolkit-data'] }],
    }),
    false,
  );
  assert.equal(
    hasReleaseIntent({
      ...releaseEvidence,
      changedEntries: parseDiffStatus(
        'D\t.changeset/pdf-0.2.md\nM\tpackages/pdf/package.json\nM\tpackages/data/package.json',
      ),
      packageBumps: [
        ...releaseEvidence.packageBumps,
        {
          path: 'packages/data/package.json',
          name: '@leviro/toolkit-data',
          previousVersion: '0.1.0',
          currentVersion: '0.1.1',
        },
      ],
    }),
    false,
  );
  assert.equal(hasReleaseIntent({ ...releaseEvidence, diffOk: false }), false);
});

test('gate is disabled by default and refuses unverified or non-release commits', () => {
  assert.equal(
    evaluatePublishGate({}, { changedEntries: [], pendingChangesets: [] }).action,
    'skip-disabled',
  );
  const enabled = { TOOLKIT_PUBLISH_ENABLED: 'true' };
  assert.equal(evaluatePublishGate(enabled, releaseEvidence).action, 'refuse');
  assert.equal(
    evaluatePublishGate(
      { ...enabled, RELEASE_VERIFIED_SHA: 'abc', GITHUB_SHA: 'def' },
      releaseEvidence,
    ).action,
    'refuse',
  );
  assert.equal(
    evaluatePublishGate(
      { ...enabled, RELEASE_VERIFIED_SHA: 'abc', GITHUB_SHA: 'abc' },
      { changedEntries: [], pendingChangesets: [] },
    ).action,
    'refuse',
  );
});

test('gate allows publish only with owner flag, verified exact SHA, and release intent', () => {
  const decision = evaluatePublishGate(
    { TOOLKIT_PUBLISH_ENABLED: 'true', RELEASE_VERIFIED_SHA: 'abc', GITHUB_SHA: 'abc' },
    releaseEvidence,
  );
  assert.equal(decision.action, 'publish');
});
