import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluatePublishGate, hasReleaseIntent, parseDiffStatus } from './publish-gate.mjs';

const releaseEntries = parseDiffStatus(
  ['D\t.changeset/pdf-0.2.md', 'M\tpackages/pdf/package.json', 'M\tpackages/pdf/CHANGELOG.md'].join(
    '\n',
  ),
);

test('parseDiffStatus preserves file status and path including renames', () => {
  const entries = parseDiffStatus('D\t.changeset/a.md\nM\tpackages/pdf/package.json\n');
  assert.deepEqual(entries, [
    { status: 'D', path: '.changeset/a.md' },
    { status: 'M', path: 'packages/pdf/package.json' },
  ]);
});

test('release intent requires no pending changesets and consumed changeset + manifest bump', () => {
  assert.equal(hasReleaseIntent({ changedEntries: releaseEntries, pendingChangesets: [] }), true);
  assert.equal(
    hasReleaseIntent({ changedEntries: releaseEntries, pendingChangesets: ['pending.md'] }),
    false,
  );
  assert.equal(
    hasReleaseIntent({
      changedEntries: parseDiffStatus('D\t.changeset/a.md'),
      pendingChangesets: [],
    }),
    false,
  );
  assert.equal(
    hasReleaseIntent({
      changedEntries: parseDiffStatus('M\tpackages/pdf/package.json'),
      pendingChangesets: [],
    }),
    false,
  );
});

test('gate is disabled by default and refuses unverified or non-release commits', () => {
  assert.equal(
    evaluatePublishGate({}, { changedEntries: [], pendingChangesets: [] }).action,
    'skip-disabled',
  );
  const enabled = { TOOLKIT_PUBLISH_ENABLED: 'true' };
  assert.equal(
    evaluatePublishGate(enabled, { changedEntries: releaseEntries, pendingChangesets: [] }).action,
    'refuse',
  );
  assert.equal(
    evaluatePublishGate(
      { ...enabled, RELEASE_VERIFIED_SHA: 'abc', GITHUB_SHA: 'def' },
      { changedEntries: releaseEntries, pendingChangesets: [] },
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
    { changedEntries: releaseEntries, pendingChangesets: [] },
  );
  assert.equal(decision.action, 'publish');
});
