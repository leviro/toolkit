/**
 * Static tool descriptors for tool registries and documentation generators.
 * Importing this subpath costs nothing unless the values are used.
 */
import type { ToolDescriptor } from '@leviro/toolkit-core';

const PACKAGE = '@leviro/toolkit-documents';
const VERSION = '0.1.0';
const RUNTIMES: ToolDescriptor['runtimes'] = ['browser', 'node', 'worker'];

const LIMITS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    maxFileBytes: { type: 'integer', minimum: 1 },
    maxRows: { type: 'integer', minimum: 1 },
    maxColumns: { type: 'integer', minimum: 1 },
    maxCells: { type: 'integer', minimum: 1 },
    maxOutputCells: { type: 'integer', minimum: 1 },
    maxOutputBytes: { type: 'integer', minimum: 1 },
    maxCellChars: { type: 'integer', minimum: 1 },
    maxSharedStrings: { type: 'integer', minimum: 1 },
    maxSharedStringChars: { type: 'integer', minimum: 1 },
    maxUncompressedBytes: { type: 'integer', minimum: 1 },
    maxTextChars: { type: 'integer', minimum: 1 },
    maxTextBlocks: { type: 'integer', minimum: 1 },
    maxOutputPages: { type: 'integer', minimum: 1 },
  },
};

export const manifest: ToolDescriptor[] = [
  {
    id: 'documents.xlsx.parse',
    package: PACKAGE,
    version: VERSION,
    runtimes: RUNTIMES,
    pure: true,
    defaultLimits: {
      maxFileBytes: 62_914_560,
      maxRows: 100_000,
      maxColumns: 1_000,
      maxCells: 5_000_000,
      maxCellChars: 100_000,
      maxSharedStrings: 1_000_000,
      maxSharedStringChars: 20_000_000,
      maxUncompressedBytes: 209_715_200,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-documents/xlsx. Positional: (input: BinaryInput, options?).',
      properties: {
        sheet: { oneOf: [{ type: 'integer', minimum: 0 }, { type: 'string' }] },
        limits: LIMITS_SCHEMA,
      },
    },
  },
  {
    id: 'documents.xlsx.build',
    package: PACKAGE,
    version: VERSION,
    runtimes: RUNTIMES,
    pure: true,
    defaultLimits: {
      maxRows: 100_000,
      maxColumns: 1_000,
      maxOutputCells: 500_000,
      maxOutputBytes: 104_857_600,
      maxCellChars: 100_000,
      maxUncompressedBytes: 209_715_200,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Exported from root and @leviro/toolkit-documents/xlsx. Positional: (columns: string[], rows: (string|number)[][], options?).',
      properties: {
        neutralizeFormulas: { type: 'boolean', default: true },
        sheetName: { type: 'string', default: 'Sheet1' },
        limits: LIMITS_SCHEMA,
      },
    },
  },
  {
    id: 'documents.pdf.generate',
    package: PACKAGE,
    version: VERSION,
    runtimes: RUNTIMES,
    // Unicode content additionally requires caller-provided TTF font bytes
    // (options.fonts.regular); WinAnsi-only content is fully self-contained.
    pure: true,
    defaultLimits: {
      maxOutputBytes: 104_857_600,
      maxOutputPages: 10_000,
      maxTextChars: 2_000_000,
      maxTextBlocks: 10_000,
    },
    inputSchema: {
      type: 'object',
      required: ['blocks'],
      $comment:
        'Exported from root and @leviro/toolkit-documents/pdf-text. WinAnsi text uses Helvetica; non-WinAnsi Unicode requires caller TTF bytes in options.fonts.regular (throws ENGINE_MISSING when omitted).',
      properties: {
        blocks: {
          oneOf: [
            { type: 'string' },
            {
              type: 'array',
              items: {
                oneOf: [
                  { type: 'string' },
                  {
                    type: 'object',
                    required: ['text'],
                    properties: {
                      text: { type: 'string' },
                      bold: { type: 'boolean', default: false },
                      size: { type: 'number', exclusiveMinimum: 0, maximum: 72 },
                    },
                  },
                ],
              },
            },
          ],
        },
        title: { type: 'string' },
        fonts: {
          type: 'object',
          properties: {
            regular: {
              type: 'object',
              description: 'TTF font bytes: Uint8Array, ArrayBuffer, ArrayBufferView, or Blob',
            },
            bold: {
              type: 'object',
              description:
                'Optional bold TTF font bytes: Uint8Array, ArrayBuffer, ArrayBufferView, or Blob',
            },
          },
        },
        pageSize: { type: 'string', enum: ['a4', 'letter'], default: 'a4' },
        fontSize: { type: 'number', exclusiveMinimum: 0, maximum: 72, default: 12 },
        margin: { type: 'number', minimum: 0, maximum: 200, default: 48 },
        limits: LIMITS_SCHEMA,
      },
    },
  },
];

export default manifest;
