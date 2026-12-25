import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { manifest } from '../src/manifest.js';

const PACKAGE_JSON = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'),
) as { version: string };

describe('manifest', () => {
  it('describes the builders and the runners', () => {
    expect(manifest.map((d) => d.id)).toEqual([
      'video.mute',
      'video.trim',
      'video.convert',
      'video.runner.node',
      'video.runner.browser',
    ]);
  });

  it('builders are pure; runners name their runtime and are not pure', () => {
    for (const d of manifest) {
      expect(d.package).toBe('@leviro/toolkit-video');
      expect(d.version).toBe(PACKAGE_JSON.version);
    }
    const builders = manifest.filter((d) => d.pure);
    expect(builders.map((d) => d.id)).toEqual(['video.mute', 'video.trim', 'video.convert']);
    const nodeRunner = manifest.find((d) => d.id === 'video.runner.node');
    const browserRunner = manifest.find((d) => d.id === 'video.runner.browser');
    expect(nodeRunner?.pure).toBe(false);
    expect(nodeRunner?.runtimes).toEqual(['node']);
    expect(browserRunner?.pure).toBe(false);
    expect(browserRunner?.runtimes).toContain('browser');
  });
});
