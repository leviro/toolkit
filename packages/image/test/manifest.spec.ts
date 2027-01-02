import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IMAGE_TOOL_DESCRIPTORS } from '../src/manifest.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  name: string;
  version: string;
};

describe('IMAGE_TOOL_DESCRIPTORS', () => {
  it('every descriptor belongs to this package at the published version', () => {
    expect(IMAGE_TOOL_DESCRIPTORS.length).toBeGreaterThan(0);
    for (const d of IMAGE_TOOL_DESCRIPTORS) {
      expect(d.package).toBe(pkg.name);
      expect(d.version).toBe(pkg.version);
      expect(d.id.startsWith('image.')).toBe(true);
    }
  });

  it('ids are unique', () => {
    const ids = IMAGE_TOOL_DESCRIPTORS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('pure entries run everywhere; adapter entries name exactly one runtime', () => {
    for (const d of IMAGE_TOOL_DESCRIPTORS) {
      if (d.pure) {
        expect(d.runtimes).toEqual(['browser', 'node', 'worker', 'edge']);
      } else {
        expect(d.runtimes.length).toBe(1);
      }
    }
    const browser = IMAGE_TOOL_DESCRIPTORS.filter((d) => d.id.startsWith('image.browser.'));
    expect(browser.length).toBeGreaterThan(0);
    for (const d of browser) {
      expect(d.runtimes).toEqual(['browser']);
      expect(d.pure).toBe(false);
      expect(d.defaultLimits).toMatchObject({
        maxBytes: 25_000_000,
        maxPixels: 40_000_000,
        maxOutputBytes: 25_000_000,
      });
    }
    const nodeSharp = IMAGE_TOOL_DESCRIPTORS.filter((d) => d.id.startsWith('image.node-sharp.'));
    expect(nodeSharp.length).toBeGreaterThan(0);
    for (const d of nodeSharp) {
      expect(d.runtimes).toEqual(['node']);
      expect(d.pure).toBe(false);
      expect(d.defaultLimits).toMatchObject({
        maxBytes: 25_000_000,
        maxOutputBytes: 25_000_000,
        limitInputPixels: 40_000_000,
        limitOutputPixels: 40_000_000,
      });
    }
  });

  it('declared default limits are positive integers', () => {
    for (const d of IMAGE_TOOL_DESCRIPTORS) {
      for (const value of Object.values(d.defaultLimits ?? {})) {
        expect(Number.isSafeInteger(value)).toBe(true);
        expect(Number(value)).toBeGreaterThan(0);
      }
    }
  });

  it('covers the public surface of the root entry', () => {
    const ids = IMAGE_TOOL_DESCRIPTORS.map((d) => d.id);
    for (const expected of [
      'image.inspect',
      'image.dimensions',
      'image.exif.orientation',
      'image.exif.parse',
      'image.jpeg.strip',
      'image.jpeg.for-pdf',
      'image.presets',
      'image.geometry.resize',
      'image.geometry.crop',
      'image.geometry.transform',
      'image.data-uri.encode',
      'image.data-uri.decode',
    ]) {
      expect(ids).toContain(expected);
    }
    const geomTransform = IMAGE_TOOL_DESCRIPTORS.find((d) => d.id === 'image.geometry.transform');
    expect(geomTransform?.defaultLimits).toEqual({ maxPixels: 40_000_000 });
  });
});
