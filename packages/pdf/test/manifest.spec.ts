import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PDF_LIMITS } from '../src/limits.js';
import defaultManifest, { manifest, PDF_TOOL_DESCRIPTORS } from '../src/manifest.js';

const PACKAGE_JSON = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'),
) as { name: string; version: string };

const EXPECTED_IDS = [
  'pdf.merge',
  'pdf.split',
  'pdf.splitMany',
  'pdf.organize',
  'pdf.inspect',
  'pdf.parsePageRanges',
  'pdf.imagesToPdf',
  'pdf.jpegForPdf',
  'pdf.rasterWithinBudget',
  'pdf.inspectImageHeader',
  'pdf.planRasterWithinBudget',
  'pdf.browserRender',
  'pdf.textExtract',
];

describe('pdf manifest', () => {
  it('exports the same descriptor array as default and named manifest', () => {
    expect(manifest).toBe(PDF_TOOL_DESCRIPTORS);
    expect(defaultManifest).toBe(PDF_TOOL_DESCRIPTORS);
    expect(Array.isArray(PDF_TOOL_DESCRIPTORS)).toBe(true);
  });

  it('lists every tool id exactly once with package/version metadata', () => {
    expect(PDF_TOOL_DESCRIPTORS.map((d) => d.id)).toEqual(EXPECTED_IDS);
    expect(new Set(PDF_TOOL_DESCRIPTORS.map((d) => d.id)).size).toBe(EXPECTED_IDS.length);
    for (const descriptor of PDF_TOOL_DESCRIPTORS) {
      expect(descriptor.package).toBe(PACKAGE_JSON.name);
      expect(descriptor.version).toBe(PACKAGE_JSON.version);
      expect(descriptor.runtimes.length).toBeGreaterThan(0);
      for (const runtime of descriptor.runtimes) {
        expect(['browser', 'node', 'worker', 'edge']).toContain(runtime);
      }
      expect(typeof descriptor.pure).toBe('boolean');
      expect(descriptor.inputSchema).toBeTypeOf('object');
      expect(descriptor.inputSchema).not.toBeNull();
    }
  });

  it('marks pure helpers vs adapter/engine-backed operations honestly', () => {
    const byId = Object.fromEntries(PDF_TOOL_DESCRIPTORS.map((d) => [d.id, d]));
    for (const id of [
      'pdf.merge',
      'pdf.split',
      'pdf.splitMany',
      'pdf.organize',
      'pdf.inspect',
      'pdf.parsePageRanges',
      'pdf.inspectImageHeader',
      'pdf.planRasterWithinBudget',
    ]) {
      expect(byId[id]?.pure, `${id} should be pure`).toBe(true);
    }
    for (const id of [
      'pdf.imagesToPdf',
      'pdf.jpegForPdf',
      'pdf.rasterWithinBudget',
      'pdf.browserRender',
      'pdf.textExtract',
    ]) {
      expect(byId[id]?.pure, `${id} should not be pure`).toBe(false);
    }
    for (const id of ['pdf.browserRender', 'pdf.textExtract']) {
      expect(byId[id]?.runtimes).toEqual(['browser', 'node', 'worker']);
      expect(String(byId[id]?.inputSchema?.$comment)).toContain('pdfjs-dist');
    }
  });

  it('defaultLimits are subsets of DEFAULT_PDF_LIMITS with identical values', () => {
    for (const descriptor of PDF_TOOL_DESCRIPTORS) {
      if (descriptor.defaultLimits === undefined) continue;
      for (const [key, value] of Object.entries(descriptor.defaultLimits)) {
        expect(
          DEFAULT_PDF_LIMITS,
          `${descriptor.id} defaultLimits.${key} is not a real PdfLimits key`,
        ).toHaveProperty(key);
        expect(value, `${descriptor.id} defaultLimits.${key}`).toBe(
          DEFAULT_PDF_LIMITS[key as keyof typeof DEFAULT_PDF_LIMITS],
        );
      }
    }
    const textExtract = PDF_TOOL_DESCRIPTORS.find((d) => d.id === 'pdf.textExtract');
    expect(textExtract?.defaultLimits).toMatchObject({
      maxTextChars: DEFAULT_PDF_LIMITS.maxTextChars,
      maxPages: DEFAULT_PDF_LIMITS.maxPages,
      maxFileBytes: DEFAULT_PDF_LIMITS.maxFileBytes,
      maxOutputBytes: DEFAULT_PDF_LIMITS.maxOutputBytes,
    });
  });

  it('input schemas are JSON-serializable and declare key options/requirements', () => {
    expect(() => JSON.stringify(PDF_TOOL_DESCRIPTORS)).not.toThrow();
    // Function-shaped options are described as JSON Schema types, not real functions in the manifest data.
    const browserRender = PDF_TOOL_DESCRIPTORS.find((d) => d.id === 'pdf.browserRender');
    expect(browserRender?.inputSchema).toMatchObject({
      type: 'object',
      required: ['createCanvas'],
      properties: {
        createCanvas: { type: 'function' },
        encodePng: { type: 'function' },
        workerSrc: { type: 'string' },
        scale: { type: 'number', exclusiveMinimum: 0, default: 1 },
      },
    });
    const imagesToPdf = PDF_TOOL_DESCRIPTORS.find((d) => d.id === 'pdf.imagesToPdf');
    expect(imagesToPdf?.inputSchema).toMatchObject({
      properties: {
        pageSize: { enum: ['fit', 'a4', 'a4-landscape'] },
        imageFit: { enum: ['contain', 'scale-down'] },
        decodeImage: { type: 'function' },
        engine: { type: 'function' },
      },
    });
    const parseRanges = PDF_TOOL_DESCRIPTORS.find((d) => d.id === 'pdf.parsePageRanges');
    expect(parseRanges?.inputSchema).toMatchObject({
      required: ['spec', 'pageCount'],
    });
    const splitMany = PDF_TOOL_DESCRIPTORS.find((d) => d.id === 'pdf.splitMany');
    expect(splitMany?.inputSchema).toMatchObject({
      required: ['ranges'],
      properties: {
        ranges: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
        tolerant: { type: 'boolean', default: false },
      },
    });
  });

  it('source has no runtime engine imports (manifest stays engine-free)', () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'src', 'manifest.ts'), 'utf8');
    const imports = source
      .split('\n')
      .filter((line) => line.startsWith('import '))
      .join('\n');
    expect(imports).toMatch(/^import type \{ ToolDescriptor \} from '@leviro\/toolkit-core';$/m);
    expect(imports).not.toMatch(/pdf-lib|pdfjs-dist|toolkit-image/);
  });
});
