import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtFrom, waitForPublicVersions } from './github-releases.mjs';
import {
  evaluatePublishGate,
  isVerified,
  lookUp,
  orderRelease,
  planRelease,
  publishAll,
  publishPackage,
  readPackages,
  readPublishResult,
} from './publish-gate.mjs';

const pdf = { name: '@leviro/toolkit-pdf', version: '0.3.2' };
const npm = (versions) => new Map([[pdf.name, { versions, latest: versions.at(-1) }]]);
const gate = (plan, pendingChangesets = []) => evaluatePublishGate({ ...plan, pendingChangesets });

test('a version that npm does not have is a release', () => {
  const plan = planRelease([pdf], npm(['0.3.1']));
  assert.deepEqual(plan, { release: [pdf], problems: [] });
  assert.equal(gate(plan).action, 'publish');
});

test('a package that is new on npm is a release', () => {
  assert.deepEqual(planRelease([pdf], new Map([[pdf.name, null]])).release, [pdf]);
});

test('nothing new means nothing to publish, without a failure', () => {
  const plan = planRelease([pdf], npm(['0.3.1', '0.3.2']));
  assert.deepEqual(plan.release, []);
  assert.equal(gate(plan).action, 'skip');
  assert.equal(gate(plan, ['later.md']).action, 'skip');
});

test('waiting changesets, lower versions and odd versions are refused', () => {
  assert.equal(gate(planRelease([pdf], npm(['0.3.1'])), ['a.md']).action, 'refuse');
  assert.equal(gate(planRelease([pdf], npm(['0.10.0']))).action, 'refuse');
  assert.equal(
    gate(planRelease([{ ...pdf, version: '0.4.0-beta.1' }], npm(['0.3.1']))).action,
    'refuse',
  );
  assert.equal(gate(planRelease([pdf], new Map())).action, 'refuse');
});

test('only the exact verified commit may publish', () => {
  assert.equal(isVerified({}), false);
  assert.equal(isVerified({ RELEASE_VERIFIED_SHA: '', GITHUB_SHA: '' }), false);
  assert.equal(isVerified({ RELEASE_VERIFIED_SHA: 'abc', GITHUB_SHA: 'def' }), false);
  assert.equal(isVerified({ RELEASE_VERIFIED_SHA: 'abc', GITHUB_SHA: 'abc' }), true);
});

test('only a 404 means "new package"; other registry errors stop the run', async () => {
  const answer =
    (status, body = {}) =>
    async () => ({
      status,
      ok: status === 200,
      json: async () => body,
    });
  assert.equal((await lookUp([pdf], answer(404))).get(pdf.name), null);
  await assert.rejects(lookUp([pdf], answer(503)), /503/);
  const found = await lookUp(
    [pdf],
    answer(200, { versions: { '0.3.1': {} }, 'dist-tags': { latest: '0.3.1' } }),
  );
  assert.deepEqual(found.get(pdf.name), { versions: ['0.3.1'], latest: '0.3.1' });
});

test('publish is successful only on exit zero; even a staging conflict fails', () => {
  const failed = (code, summary) =>
    readPublishResult({
      status: 1,
      stdout: JSON.stringify({ error: { code, summary } }),
      stderr: '',
    });
  assert.equal(readPublishResult({ status: 0, stdout: '', stderr: '' }).state, 'published');
  assert.equal(failed('E409', 'Cannot stage previously published version').state, 'failed');
  assert.equal(failed('ENEEDAUTH', 'log in').message, 'ENEEDAUTH log in');
  assert.equal(readPublishResult({ status: 1, stdout: '', stderr: 'boom' }).message, 'boom');
});

test('packs via pnpm and publishes only the resulting tarball directly', () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, args]);
    return cmd === 'pnpm'
      ? { status: 0, stdout: JSON.stringify({ filename: 'pdf.tgz' }) }
      : { status: 0, stdout: '', stderr: '' };
  };
  assert.equal(publishPackage(pdf, '/tmp/toolkit-test', run).state, 'published');
  assert.deepEqual(calls, [
    ['pnpm', ['pack', '--json', '--pack-destination', '/tmp/toolkit-test']],
    [
      'npm',
      ['publish', '/tmp/toolkit-test/pdf.tgz', '--json', '--access', 'public', '--tag', 'latest'],
    ],
  ]);
});

test('pack failure never calls npm publish', () => {
  const calls = [];
  const run = (cmd) => {
    calls.push(cmd);
    return { status: 1, stderr: 'pack failed' };
  };
  assert.equal(publishPackage(pdf, '/tmp/toolkit-test', run).state, 'failed');
  assert.deepEqual(calls, ['pnpm']);
});

test('direct releases publish internal dependencies before their dependents', () => {
  const core = { name: 'core', version: '1.0.0' };
  const data = { name: 'data', version: '1.0.0', dependencies: ['core'] };
  const toolkit = { name: 'toolkit', version: '1.0.0', dependencies: ['data', 'core'] };
  assert.deepEqual(orderRelease([toolkit, data, core]), [core, data, toolkit]);
  assert.deepEqual(orderRelease([toolkit]), [toolkit]); // dependencies already public
  assert.throws(
    () => orderRelease([{ ...core, dependencies: ['data'] }, data]),
    /dependency cycle/,
  );
});

test('a failed package prevents publishing later packages', () => {
  const core = { name: 'core', version: '1.0.0' };
  const data = { name: 'data', version: '1.0.0', dependencies: ['core'] };
  const calls = [];
  const result = publishAll([data, core], (pkg) => {
    calls.push(pkg.name);
    return { state: 'failed', message: 'mock failure' };
  });
  assert.equal(result, 1);
  assert.deepEqual(calls, ['core']);
});

test('tagging waits for npm visibility and fails if a version never appears', async () => {
  let calls = 0;
  const eventuallyPublished = async () => npm(++calls < 3 ? ['0.3.1'] : ['0.3.2']);
  await waitForPublicVersions([pdf], eventuallyPublished, async () => {});
  assert.equal(calls, 3);
  await assert.rejects(
    waitForPublicVersions(
      [pdf],
      async () => npm(['0.3.1']),
      async () => {},
    ),
    /npm versions not public/,
  );
});

test('the tag commit comes from the npm provenance', async () => {
  const answer = (gitCommit) => async () => {
    const predicate = {
      buildDefinition: { resolvedDependencies: [{ digest: { gitCommit } }] },
    };
    const payload = Buffer.from(JSON.stringify({ predicate })).toString('base64');
    const slsa = {
      predicateType: 'https://slsa.dev/provenance/v1',
      bundle: { dsseEnvelope: { payload } },
    };
    return { ok: true, json: async () => ({ attestations: [slsa] }) };
  };
  const commit = 'a'.repeat(40);
  assert.equal(await builtFrom(pdf.name, pdf.version, answer(commit)), commit);
  await assert.rejects(builtFrom(pdf.name, pdf.version, answer('main')), /no commit/);
});

test('all ten packages are read from the workspace', () => {
  assert.equal(readPackages().length, 10);
});
