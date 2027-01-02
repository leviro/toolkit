/**
 * Static tool descriptors for `@leviro/toolkit-pdf` 0.2.0.
 *
 * Optional, static metadata: importing `@leviro/toolkit-pdf/manifest` pulls no
 * engine (neither pdf-lib nor pdfjs-dist) and costs nothing unless consumed.
 * `pure: true` = runs identically everywhere with no adapters. The image
 * normalization helpers are `pure: false` because some inputs need an image
 * engine (injected or optional `sharp`), and the two pdfjs-dist subpaths are
 * `pure: false` because they require the optional `pdfjs-dist` peer.
 */
import type { ToolDescriptor } from '@leviro/toolkit-core';

const PACKAGE = '@leviro/toolkit-pdf';
const VERSION = '0.3.3';
const ALL_RUNTIMES: ToolDescriptor['runtimes'] = ['browser', 'node', 'worker'];

const LIMITS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    maxFileBytes: { type: 'integer', minimum: 1 },
    maxTotalBytes: { type: 'integer', minimum: 1 },
    maxFiles: { type: 'integer', minimum: 1 },
    maxPages: { type: 'integer', minimum: 1 },
    maxPixels: { type: 'integer', minimum: 1 },
    maxOutputBytes: { type: 'integer', minimum: 1 },
    maxTotalOutputBytes: { type: 'integer', minimum: 1 },
    maxTextChars: { type: 'integer', minimum: 1 },
  },
};

const PEER_NOTE = (): Record<string, unknown> => ({
  $comment:
    'Optional peer dependency "pdfjs-dist" (Apache-2.0, >=6.2.108 <7) must be installed by the consumer and is loaded lazily by this subpath; absent peer throws typed ENGINE_MISSING.',
});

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

export const PDF_TOOL_DESCRIPTORS: ToolDescriptor[] = [
  descriptor('pdf.merge', {
    defaultLimits: {
      maxFileBytes: 62_914_560,
      maxTotalBytes: 104_857_600,
      maxFiles: 300,
      maxPages: 10_000,
      maxOutputBytes: 209_715_200,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Positional argument: PDF BinaryInput[] (>= 1). Options: limits, signal, timeoutMs, onProgress.',
      properties: { limits: LIMITS_SCHEMA },
    },
  }),
  descriptor('pdf.split', {
    defaultLimits: {
      maxFileBytes: 62_914_560,
      maxPages: 10_000,
      maxOutputBytes: 209_715_200,
      maxTotalOutputBytes: 419_430_400,
    },
    inputSchema: {
      type: 'object',
      properties: {
        ranges: { type: 'string', minLength: 1 },
        chunkPages: { type: 'integer', minimum: 1 },
        tolerant: { type: 'boolean', default: false },
        limits: LIMITS_SCHEMA,
      },
      oneOf: [{ required: ['ranges'] }, { required: ['chunkPages'] }],
    },
  }),
  descriptor('pdf.splitMany', {
    defaultLimits: {
      maxFileBytes: 62_914_560,
      maxPages: 10_000,
      maxOutputBytes: 209_715_200,
      maxTotalOutputBytes: 419_430_400,
    },
    inputSchema: {
      type: 'object',
      required: ['ranges'],
      properties: {
        ranges: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          minItems: 1,
        },
        tolerant: { type: 'boolean', default: false },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('pdf.organize', {
    defaultLimits: {
      maxFileBytes: 62_914_560,
      maxPages: 10_000,
      maxOutputBytes: 209_715_200,
    },
    inputSchema: {
      type: 'object',
      required: ['order'],
      properties: {
        order: { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 1 },
        rotations: {
          type: 'object',
          additionalProperties: { type: 'integer' },
          description: 'Extra degrees keyed by 0-based source page index.',
        },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('pdf.inspect', {
    defaultLimits: { maxFileBytes: 62_914_560, maxPages: 10_000 },
    inputSchema: {
      type: 'object',
      properties: { limits: LIMITS_SCHEMA },
    },
  }),
  descriptor('pdf.parsePageRanges', {
    inputSchema: {
      type: 'object',
      required: ['spec', 'pageCount'],
      properties: {
        spec: { type: 'string' },
        pageCount: { type: 'integer', minimum: 0 },
        strict: { type: 'boolean', default: true },
        maxIndices: { type: 'integer', minimum: 0 },
      },
    },
  }),
  descriptor('pdf.imagesToPdf', {
    pure: false,
    defaultLimits: {
      maxFileBytes: 62_914_560,
      maxTotalBytes: 104_857_600,
      maxFiles: 300,
      maxPages: 10_000,
      maxPixels: 40_000_000,
      maxOutputBytes: 209_715_200,
    },
    inputSchema: {
      type: 'object',
      $comment:
        'Positional argument: image BinaryInput[] (>= 1). Pure JS handles compliant JPEG/PNG within budget; resizing/conversion uses injected decodeImage/engine, or optional peer "sharp" via @leviro/toolkit-image/node-sharp (ENGINE_MISSING when absent).',
      properties: {
        pageSize: { type: 'string', enum: ['fit', 'a4', 'a4-landscape'], default: 'fit' },
        imageFit: { type: 'string', enum: ['contain', 'scale-down'], default: 'contain' },
        margin: { type: 'number', minimum: 0, maximum: 200, default: 0 },
        autoOrient: { type: 'boolean', default: false },
        rotate: { type: 'integer', default: 0 },
        budget: {
          type: 'object',
          properties: {
            width: { type: 'integer', minimum: 1 },
            height: { type: 'integer', minimum: 1 },
            maxPixels: { type: 'integer', minimum: 1 },
          },
        },
        quality: { type: 'integer', minimum: 1, maximum: 100, default: 85 },
        decodeImage: { type: 'function' },
        engine: { type: 'function' },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('pdf.jpegForPdf', {
    pure: false,
    defaultLimits: {
      maxFileBytes: 62_914_560,
      maxPixels: 40_000_000,
      maxOutputBytes: 209_715_200,
    },
    inputSchema: {
      type: 'object',
      properties: {
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 },
        maxPixels: { type: 'integer', minimum: 1, default: 40_000_000 },
        quality: { type: 'integer', minimum: 1, maximum: 100, default: 85 },
        engine: { type: 'function' },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('pdf.rasterWithinBudget', {
    pure: false,
    defaultLimits: {
      maxFileBytes: 62_914_560,
      maxPixels: 40_000_000,
      maxOutputBytes: 209_715_200,
    },
    inputSchema: {
      type: 'object',
      properties: {
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 },
        maxPixels: { type: 'integer', minimum: 1, default: 40_000_000 },
        format: { type: 'string', enum: ['jpeg', 'png'] },
        quality: { type: 'integer', minimum: 1, maximum: 100, default: 85 },
        engine: { type: 'function' },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('pdf.inspectImageHeader', {
    defaultLimits: { maxFileBytes: 62_914_560 },
    inputSchema: {
      type: 'object',
      $comment:
        'Positional argument: image BinaryInput. Container header walk only; never decodes pixels.',
    },
  }),
  descriptor('pdf.planRasterWithinBudget', {
    defaultLimits: { maxPixels: 40_000_000 },
    inputSchema: {
      type: 'object',
      required: ['source'],
      properties: {
        source: {
          type: 'object',
          required: ['width', 'height'],
          properties: {
            width: { type: 'integer', minimum: 1 },
            height: { type: 'integer', minimum: 1 },
          },
        },
        budget: {
          type: 'object',
          properties: {
            width: { type: 'integer', minimum: 1 },
            height: { type: 'integer', minimum: 1 },
            maxPixels: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
  }),
  descriptor('pdf.browserRender', {
    pure: false,
    defaultLimits: {
      maxFileBytes: 62_914_560,
      maxPages: 10_000,
      maxPixels: 40_000_000,
      maxOutputBytes: 209_715_200,
      maxTotalOutputBytes: 419_430_400,
    },
    inputSchema: {
      type: 'object',
      required: ['createCanvas'],
      ...PEER_NOTE(),
      properties: {
        ranges: { type: 'string', minLength: 1 },
        tolerant: { type: 'boolean', default: false },
        scale: { type: 'number', exclusiveMinimum: 0, default: 1 },
        createCanvas: { type: 'function' },
        encodePng: { type: 'function' },
        workerSrc: { type: 'string' },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
  descriptor('pdf.textExtract', {
    pure: false,
    defaultLimits: {
      maxFileBytes: 62_914_560,
      maxPages: 10_000,
      maxOutputBytes: 209_715_200,
      maxTextChars: 2_000_000,
    },
    inputSchema: {
      type: 'object',
      ...PEER_NOTE(),
      properties: {
        ranges: { type: 'string', minLength: 1 },
        tolerant: { type: 'boolean', default: false },
        workerSrc: { type: 'string' },
        limits: LIMITS_SCHEMA,
      },
    },
  }),
];

export const manifest: ToolDescriptor[] = PDF_TOOL_DESCRIPTORS;

export default manifest;
