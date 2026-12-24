/**
 * Static tool descriptors for `@leviro/toolkit-data` 0.1.0.
 *
 * Optional, static metadata: importing `@leviro/toolkit-data/manifest` pulls
 * no parsers (`js-yaml`, `fast-xml-parser`) and costs nothing unless consumed.
 * Every operation in this package is `pure: true` and runs identically in
 * browsers, Node, workers, and edge runtimes.
 */
import type { ToolDescriptor } from '@leviro/toolkit-core';

const PACKAGE = '@leviro/toolkit-data';
const VERSION = '0.1.0';
const ALL_RUNTIMES: ToolDescriptor['runtimes'] = ['browser', 'node', 'worker', 'edge'];

const LIMITS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    maxInputChars: { type: 'integer', minimum: 1 },
    maxOutputChars: { type: 'integer', minimum: 1 },
    maxDepth: { type: 'integer', minimum: 1 },
    maxRecords: { type: 'integer', minimum: 1 },
    maxColumns: { type: 'integer', minimum: 1 },
    maxNodes: { type: 'integer', minimum: 1 },
    maxEntityDefinitions: { type: 'integer', minimum: 1 },
    maxEntityExpansionChars: { type: 'integer', minimum: 1 },
  },
};

function descriptor(id: string, extra: Partial<ToolDescriptor>): ToolDescriptor {
  return {
    id,
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    ...extra,
  };
}

export const DATA_TOOL_DESCRIPTORS: ToolDescriptor[] = [
  descriptor('data.convert', {
    defaultLimits: {
      maxInputChars: 10_000_000,
      maxOutputChars: 50_000_000,
      maxDepth: 256,
      maxRecords: 100_000,
      maxColumns: 10_000,
      maxNodes: 5_000_000,
      maxEntityDefinitions: 1_000,
      maxEntityExpansionChars: 64_000_000,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Positional arguments: (input: string, from: "json"|"yaml"|"csv"|"xml", to: "json"|"yaml"|"csv"|"xml", options?).',
      properties: {
        indent: { type: 'integer', minimum: 0, maximum: 10, default: 2 },
        delimiter: { type: 'string', minLength: 1, maxLength: 1, default: ',' },
        lineEnding: { type: 'string', enum: ['\n', '\r\n'], default: '\n' },
        neutralizeFormulas: { type: 'boolean', default: true },
        xmlFormat: { type: 'boolean', default: true },
        xmlRootName: { type: 'string', minLength: 1 },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('data.json.format', {
    defaultLimits: {
      maxInputChars: 10_000_000,
      maxOutputChars: 50_000_000,
      maxDepth: 256,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-data/json. Positional: (input: string, options?).',
      properties: {
        indent: { type: 'integer', minimum: 0, maximum: 10, default: 2 },
        minify: { type: 'boolean', default: false },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('data.json.validate', {
    defaultLimits: {
      maxInputChars: 10_000_000,
      maxDepth: 256,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-data/json. Positional: (input: string, options?).',
      properties: {
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('data.json.toTypeScript', {
    defaultLimits: {
      maxInputChars: 10_000_000,
      maxOutputChars: 50_000_000,
      maxDepth: 256,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-data/json. Positional: (input: string, options?).',
      properties: {
        rootName: { type: 'string', default: 'Root' },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('data.csv.parse', {
    defaultLimits: {
      maxInputChars: 10_000_000,
      maxRecords: 100_000,
      maxColumns: 10_000,
      maxNodes: 5_000_000,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-data/csv. Positional: (input: string, options?).',
      properties: {
        delimiter: { type: 'string', minLength: 1, maxLength: 1, default: ',' },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('data.csv.serialize', {
    defaultLimits: {
      maxOutputChars: 50_000_000,
      maxRecords: 100_000,
      maxColumns: 10_000,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-data/csv. Positional: (data: unknown, options?).',
      properties: {
        delimiter: { type: 'string', minLength: 1, maxLength: 1, default: ',' },
        lineEnding: { type: 'string', enum: ['\n', '\r\n'], default: '\n' },
        neutralizeFormulas: { type: 'boolean', default: true },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('data.yaml.parse', {
    defaultLimits: {
      maxInputChars: 10_000_000,
      maxDepth: 256,
      maxNodes: 5_000_000,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-data/yaml. Positional: (input: string, options?).',
      properties: {
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('data.yaml.dump', {
    defaultLimits: {
      maxOutputChars: 50_000_000,
      maxDepth: 256,
      maxNodes: 5_000_000,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-data/yaml. Positional: (value: unknown, options?).',
      properties: {
        indent: { type: 'integer', minimum: 1, maximum: 10, default: 2 },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('data.xml.parse', {
    defaultLimits: {
      maxInputChars: 10_000_000,
      maxDepth: 256,
      maxNodes: 5_000_000,
      maxEntityDefinitions: 1_000,
      maxEntityExpansionChars: 64_000_000,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-data/xml. Positional: (input: string, options?).',
      properties: {
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('data.xml.serialize', {
    defaultLimits: {
      maxOutputChars: 50_000_000,
      maxDepth: 256,
      maxNodes: 5_000_000,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-data/xml. Positional: (value: unknown, options?).',
      properties: {
        format: { type: 'boolean', default: true },
        indent: { type: 'string', default: '  ' },
        rootName: { type: 'string', minLength: 1 },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
];

export const manifest: ToolDescriptor[] = DATA_TOOL_DESCRIPTORS;

export default manifest;
