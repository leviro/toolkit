import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluateSkipPolicy,
  formatReport,
  isFfmpegEngineTest,
  isSharpEngineTest,
  parseVitestJson,
} from './test-report.mjs';

const sampleJson = {
  testResults: [
    {
      name: '/repo/packages/video/test/node-ffmpeg.spec.ts',
      assertionResults: [
        { title: 'runs real transcode', status: 'passed' },
        { title: 'skips without binary', status: 'skipped' },
      ],
    },
    {
      name: '/repo/packages/image/test/node-sharp.spec.ts',
      assertionResults: [
        { title: 'fake engine unit', status: 'passed' },
        { title: 'node-sharp — real engine decodes', status: 'pending' },
      ],
    },
  ],
};

test('parseVitestJson summarizes passed, failed and skipped assertions', () => {
  const summary = parseVitestJson(sampleJson, '@leviro/toolkit-test');
  assert.equal(summary.total, 4);
  assert.equal(summary.passed, 2);
  assert.equal(summary.skipped, 2);
  assert.equal(summary.failed, 0);
  assert.equal(summary.tests[1].status, 'skipped');
});

test('engine file classifiers match the real-engine specs', () => {
  assert.equal(isFfmpegEngineTest('/x/packages/audio/test/real-ffmpeg.spec.ts'), true);
  assert.equal(isFfmpegEngineTest('/x/packages/video/test/node-ffmpeg.spec.ts'), true);
  assert.equal(isFfmpegEngineTest('/x/packages/video/test/node-ffmpeg-unit.spec.ts'), false);
  assert.equal(isSharpEngineTest('/x/packages/image/test/node-sharp.spec.ts'), true);
});

test('skip policy fails closed on skipped real-engine tests when required', () => {
  const summary = parseVitestJson(sampleJson, '@leviro/toolkit-test');
  const normal = evaluateSkipPolicy([summary], {});
  assert.deepEqual(normal, []);
  const requireFfmpeg = evaluateSkipPolicy([summary], { REQUIRE_REAL_FFMPEG: '1' });
  assert.equal(requireFfmpeg.length, 1);
  assert.match(requireFfmpeg[0], /real-FFmpeg/);
  const requireSharp = evaluateSkipPolicy([summary], { REQUIRE_REAL_SHARP: '1' });
  assert.equal(requireSharp.length, 1);
  assert.match(requireSharp[0], /real-Sharp/);
});

test('formatReport includes totals, skips, and coverage labels', () => {
  const summary = parseVitestJson(sampleJson, '@leviro/toolkit-test');
  const text = formatReport([summary], { REQUIRE_REAL_FFMPEG: '1' });
  assert.match(text, /passed=2 failed=0 skipped=2 total=4/);
  assert.match(text, /Optional-engine skips:/);
  assert.match(text, /REQUIRE_REAL_FFMPEG=1/);
  assert.match(text, /Android: UNVERIFIED/);
});
