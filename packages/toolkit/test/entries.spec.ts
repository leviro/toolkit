import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const packagesDir = join(import.meta.dirname, '..', '..');
const siblings = readdirSync(packagesDir).filter((dir) => dir !== 'toolkit');
const paths = siblings.flatMap((dir) => {
  const pkg = JSON.parse(readFileSync(join(packagesDir, dir, 'package.json'), 'utf8'));
  return Object.keys(pkg.exports)
    .filter((key) => key !== './package.json')
    .map((key) => [`@leviro/toolkit/${dir}${key.slice(1)}`, pkg.name + key.slice(1)] as const);
});

describe('@leviro/toolkit', () => {
  it.each(paths)('%s is the same module as %s', async (path, source) => {
    // One after the other: Vitest can load a shared module twice when two imports race.
    const expected = await import(source);
    const actual = await import(path);
    expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
    expect(Object.keys(actual).length).toBeGreaterThan(0);
    for (const key of Object.keys(expected)) expect(actual[key]).toBe(expected[key]);
    expect({ ...require(path) }).toEqual({ ...require(source) });
  });

  it('groups every package by name at the root', async () => {
    const root = await import('@leviro/toolkit');
    expect(Object.keys(root).sort()).toEqual([...siblings].sort());
    expect(Object.keys(require('@leviro/toolkit')).sort()).toEqual([...siblings].sort());
  });
});
