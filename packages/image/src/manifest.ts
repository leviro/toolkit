/**
 * Machine-readable tool descriptors for `@leviro/toolkit-image`.
 *
 * Optional, static metadata (core's `ToolDescriptor`) so catalogs, docs
 * generators, and registries can read from source of truth. Tree-shaken out
 * unless imported: `import { parseExif } from '@leviro/toolkit-image'` pays
 * nothing for this.
 *
 * `pure: true` means the tool runs identically everywhere with no adapters
 * (the root entry). The `/browser` and `/node-sharp` entries are marked with
 * their engine via `runtimes` + `pure: false`.
 */
import type { ToolDescriptor } from '@leviro/toolkit-core';

const PACKAGE = '@leviro/toolkit-image';
const VERSION = '0.2.2';
const ALL_RUNTIMES: ToolDescriptor['runtimes'] = ['browser', 'node', 'worker', 'edge'];

const BROWSER_SCHEMA = (extraProps: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'object',
  $comment:
    'Exported from @leviro/toolkit-image/browser. Uses Canvas2D globals or caller-injected options.dom; missing Canvas throws RUNTIME_UNSUPPORTED.',
  properties: {
    maxPixels: { type: 'integer', minimum: 1, default: 40_000_000 },
    maxBytes: { type: 'integer', minimum: 1, default: 25_000_000 },
    dom: { type: 'object' },
    format: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp'] },
    quality: { type: 'number', minimum: 0, maximum: 1 },
    background: { type: 'string' },
    rotate: { type: 'integer', enum: [0, 90, 180, 270] },
    flipH: { type: 'boolean' },
    flipV: { type: 'boolean' },
    ...extraProps,
  },
});

const SHARP_COMMENT =
  'Optional peer dependency "sharp" (^0.35.6) is loaded lazily via @leviro/toolkit-image/node-sharp (or injected via options.loadEngine); absent peer throws ENGINE_MISSING.';

export const IMAGE_TOOL_DESCRIPTORS: readonly ToolDescriptor[] = [
  {
    id: 'image.inspect',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    defaultLimits: {
      maxBytes: 25_000_000,
      maxPixels: 40_000_000,
      maxFrames: 10_000,
      maxChunks: 10_032,
      maxFrameParts: 8,
    },
    inputSchema: {
      type: 'object',
      properties: {
        maxBytes: { type: 'integer', minimum: 1, default: 25_000_000 },
        maxPixels: { type: 'integer', minimum: 1, default: 40_000_000 },
        maxFrames: { type: 'integer', minimum: 1, default: 10_000 },
        maxChunks: { type: 'integer', minimum: 1, default: 10_032 },
        maxFrameParts: { type: 'integer', minimum: 1, default: 8 },
      },
    },
  },
  {
    id: 'image.dimensions',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    defaultLimits: { maxPixels: 40_000_000 },
    inputSchema: {
      type: 'object',
      properties: {
        mime: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] },
        maxPixels: { type: 'integer', minimum: 1, default: 40_000_000 },
      },
    },
  },
  {
    id: 'image.exif.orientation',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    inputSchema: {
      type: 'object',
      properties: {
        mime: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] },
      },
    },
  },
  {
    id: 'image.exif.parse',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    defaultLimits: { maxBytes: 25_000_000 },
    inputSchema: {
      type: 'object',
      properties: {
        maxBytes: { type: 'integer', minimum: 1, default: 25_000_000 },
      },
    },
  },
  {
    id: 'image.jpeg.strip',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    defaultLimits: { maxBytes: 25_000_000 },
    inputSchema: {
      type: 'object',
      properties: {
        maxBytes: { type: 'integer', minimum: 1, default: 25_000_000 },
      },
    },
  },
  {
    id: 'image.jpeg.for-pdf',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    defaultLimits: { maxBytes: 25_000_000 },
    inputSchema: {
      type: 'object',
      properties: {
        maxBytes: { type: 'integer', minimum: 1, default: 25_000_000 },
      },
    },
  },
  {
    id: 'image.presets',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
      },
    },
  },
  {
    id: 'image.geometry.resize',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    defaultLimits: { maxPixels: 40_000_000 },
    inputSchema: {
      type: 'object',
      properties: {
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 },
        mode: { type: 'string', enum: ['fit', 'cover', 'exact'], default: 'fit' },
        maxPixels: { type: 'integer', minimum: 1, default: 40_000_000 },
      },
    },
  },
  {
    id: 'image.geometry.crop',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    defaultLimits: { maxPixels: 40_000_000 },
    inputSchema: {
      type: 'object',
      properties: {
        maxPixels: { type: 'integer', minimum: 1, default: 40_000_000 },
      },
    },
  },
  {
    id: 'image.geometry.transform',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    defaultLimits: { maxPixels: 40_000_000 },
    inputSchema: {
      type: 'object',
      properties: {
        rotate: { type: 'integer', enum: [0, 90, 180, 270], default: 0 },
        flipH: { type: 'boolean', default: false },
        flipV: { type: 'boolean', default: false },
      },
    },
  },
  {
    id: 'image.data-uri.encode',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    defaultLimits: { maxBytes: 25_000_000 },
    inputSchema: {
      type: 'object',
      properties: {
        mime: { type: 'string' },
        maxBytes: { type: 'integer', minimum: 1, default: 25_000_000 },
      },
    },
  },
  {
    id: 'image.data-uri.decode',
    package: PACKAGE,
    version: VERSION,
    runtimes: ALL_RUNTIMES,
    pure: true,
    defaultLimits: { maxBytes: 25_000_000 },
    inputSchema: {
      type: 'object',
      properties: {
        maxBytes: { type: 'integer', minimum: 1, default: 25_000_000 },
      },
    },
  },
  {
    id: 'image.browser.resize',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser'],
    pure: false,
    defaultLimits: { maxBytes: 25_000_000, maxPixels: 40_000_000, maxOutputBytes: 25_000_000 },
    inputSchema: BROWSER_SCHEMA({
      mode: { type: 'string', enum: ['fit', 'cover', 'exact'], default: 'fit' },
    }),
  },
  {
    id: 'image.browser.compress',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser'],
    pure: false,
    defaultLimits: { maxBytes: 25_000_000, maxPixels: 40_000_000, maxOutputBytes: 25_000_000 },
    inputSchema: BROWSER_SCHEMA({
      maxWidth: { type: 'integer', minimum: 1 },
      maxHeight: { type: 'integer', minimum: 1 },
    }),
  },
  {
    id: 'image.browser.convert',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser'],
    pure: false,
    defaultLimits: { maxBytes: 25_000_000, maxPixels: 40_000_000, maxOutputBytes: 25_000_000 },
    inputSchema: {
      ...BROWSER_SCHEMA(),
      required: ['format'],
    },
  },
  {
    id: 'image.browser.strip-metadata',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser'],
    pure: false,
    defaultLimits: { maxBytes: 25_000_000, maxPixels: 40_000_000, maxOutputBytes: 25_000_000 },
    inputSchema: BROWSER_SCHEMA(),
  },
  {
    id: 'image.node-sharp.open',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['node'],
    pure: false,
    defaultLimits: {
      maxBytes: 25_000_000,
      maxOutputBytes: 25_000_000,
      limitInputPixels: 40_000_000,
      limitOutputPixels: 40_000_000,
    },
    inputSchema: {
      type: 'object',
      $comment: SHARP_COMMENT,
      properties: {
        limitInputPixels: { type: 'integer', minimum: 1, default: 40_000_000 },
        timeoutMs: { type: 'integer', minimum: 1, default: 20_000 },
        maxBytes: { type: 'integer', minimum: 1, default: 25_000_000 },
        loadEngine: { type: 'function' },
      },
    },
  },
  {
    id: 'image.node-sharp.transform',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['node'],
    pure: false,
    defaultLimits: {
      maxBytes: 25_000_000,
      maxOutputBytes: 25_000_000,
      limitInputPixels: 40_000_000,
      limitOutputPixels: 40_000_000,
    },
    inputSchema: {
      type: 'object',
      $comment: SHARP_COMMENT,
      properties: {
        format: { type: 'string', enum: ['jpeg', 'png', 'webp', 'avif', 'tiff', 'gif'] },
        quality: { type: 'integer', minimum: 0, maximum: 100 },
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 },
        rotate: { type: 'number' },
        flipH: { type: 'boolean' },
        flipV: { type: 'boolean' },
        limitInputPixels: { type: 'integer', minimum: 1, default: 40_000_000 },
        timeoutMs: { type: 'integer', minimum: 1, default: 20_000 },
        maxBytes: { type: 'integer', minimum: 1, default: 25_000_000 },
        loadEngine: { type: 'function' },
      },
    },
  },
] as const;

export const manifest = IMAGE_TOOL_DESCRIPTORS;

export default IMAGE_TOOL_DESCRIPTORS;
