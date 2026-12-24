import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DATA_LIMITS } from '../src/limits.js';
import defaultManifest, { DATA_TOOL_DESCRIPTORS, manifest } from '../src/manifest.js';

const PACKAGE_JSON = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'),
) as { name: string; version: string };

const EXPECTED_IDS = [
  'data.convert',
  'data.json.format',
  'data.json.validate',
  'data.json.toTypeScript',
  'data.csv.parse',
  'data.csv.serialize',
  'data.yaml.parse',
  'data.yaml.dump',
  'data.xml.parse',
  'data.xml.serialize',
];

describe('data manifest', () => {
  it('exports the same descriptor array as default, named manifest, and DATA_TOOL_DESCRIPTORS', () => {
    expect(manifest).toBe(DATA_TOOL_DESCRIPTORS);
    expect(defaultManifest).toBe(DATA_TOOL_DESCRIPTORS);
    expect(Array.isArray(DATA_TOOL_DESCRIPTORS)).toBe(true);
  });

  it('lists every public operation exactly once with matching package/version metadata', () => {
    expect(DATA_TOOL_DESCRIPTORS.map((d) => d.id)).toEqual(EXPECTED_IDS);
    expect(new Set(DATA_TOOL_DESCRIPTORS.map((d) => d.id)).size).toBe(EXPECTED_IDS.length);
    for (const descriptor of DATA_TOOL_DESCRIPTORS) {
      expect(descriptor.package).toBe(PACKAGE_JSON.name);
      expect(descriptor.version).toBe(PACKAGE_JSON.version);
      expect(descriptor.runtimes).toEqual(['browser', 'node', 'worker', 'edge']);
      expect(descriptor.pure).toBe(true);
      expect(descriptor.inputSchema).toBeTypeOf('object');
      expect(descriptor.inputSchema).not.toBeNull();
    }
  });

  it('defaultLimits are subsets of DEFAULT_DATA_LIMITS with identical values', () => {
    for (const descriptor of DATA_TOOL_DESCRIPTORS) {
      expect(descriptor.defaultLimits).toBeDefined();
      for (const [key, value] of Object.entries(descriptor.defaultLimits ?? {})) {
        expect(
          DEFAULT_DATA_LIMITS,
          `${descriptor.id} defaultLimits.${key} is not a real DataLimits key`,
        ).toHaveProperty(key);
        expect(value, `${descriptor.id} defaultLimits.${key}`).toBe(
          DEFAULT_DATA_LIMITS[key as keyof typeof DEFAULT_DATA_LIMITS],
        );
      }
    }
  });

  it('input schemas are JSON-serializable and declare key options', () => {
    expect(() => JSON.stringify(DATA_TOOL_DESCRIPTORS)).not.toThrow();
    const byId = Object.fromEntries(DATA_TOOL_DESCRIPTORS.map((d) => [d.id, d]));
    expect(byId['data.convert']?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        indent: { type: 'integer', minimum: 0, maximum: 10, default: 2 },
        delimiter: { type: 'string', default: ',' },
        lineEnding: { enum: ['\n', '\r\n'], default: '\n' },
        neutralizeFormulas: { type: 'boolean', default: true },
        xmlFormat: { type: 'boolean', default: true },
      },
    });
    expect(byId['data.json.format']?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        indent: { type: 'integer', default: 2 },
        minify: { type: 'boolean', default: false },
      },
    });
    expect(byId['data.csv.serialize']?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        neutralizeFormulas: { type: 'boolean', default: true },
      },
    });
  });

  it('source has no runtime parser imports (manifest stays dependency-free)', () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'src', 'manifest.ts'), 'utf8');
    const imports = source
      .split('\n')
      .filter((line) => line.startsWith('import '))
      .join('\n');
    expect(imports).toMatch(/^import type \{ ToolDescriptor \} from '@leviro\/toolkit-core';$/m);
    expect(imports).not.toMatch(/js-yaml|fast-xml-parser|limits/);
  });
});
