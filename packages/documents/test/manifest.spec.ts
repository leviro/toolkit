import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DOCUMENT_LIMITS } from '../src/limits.js';
import defaultManifest, { manifest } from '../src/manifest.js';

const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as {
  name: string;
  version: string;
};

describe('documents manifest', () => {
  it('exports the same array as named manifest and default', () => {
    expect(defaultManifest).toBe(manifest);
    expect(manifest.map((d) => d.id)).toEqual([
      'documents.xlsx.parse',
      'documents.xlsx.build',
      'documents.pdf.generate',
    ]);
  });

  it('carries matching package, version, runtimes, schemas, and defaultLimits', () => {
    for (const d of manifest) {
      expect(d.package).toBe(pkg.name);
      expect(d.version).toBe(pkg.version);
      expect(d.runtimes).toEqual(['browser', 'node', 'worker']);
      expect(d.pure).toBe(true);
      expect(d.inputSchema?.type).toBe('object');
      for (const [key, value] of Object.entries(d.defaultLimits ?? {})) {
        expect(DEFAULT_DOCUMENT_LIMITS).toHaveProperty(key);
        expect(value).toBe(DEFAULT_DOCUMENT_LIMITS[key as keyof typeof DEFAULT_DOCUMENT_LIMITS]);
      }
    }
  });
});
