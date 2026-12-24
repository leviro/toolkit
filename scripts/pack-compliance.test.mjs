import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { findInternalArtifactLeaks } from './pack-compliance.mjs';

test('packed-artifact confidentiality scan catches internal markers and allows technical plan wording', () => {
  const dir = mkdtempSync(join(tmpdir(), 'toolkit-confidentiality-test-'));
  try {
    mkdirSync(join(dir, 'dist', 'nested'), { recursive: true });
    writeFileSync(
      join(dir, 'dist', 'nested', 'leak.js'),
      '// internal product: Levix; see AGENTS.md and PD-01; plan approved\n',
    );
    writeFileSync(
      join(dir, 'dist', 'clean.js'),
      '// validated FFmpeg argument plan and generic browser/node consumers\n',
    );
    const leaks = findInternalArtifactLeaks(dir);
    assert.ok(leaks.some((entry) => entry.startsWith('dist/nested/leak.js:')));
    assert.equal(
      leaks.some((entry) => entry.startsWith('dist/clean.js:')),
      false,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
