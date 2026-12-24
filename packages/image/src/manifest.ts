/**
 * Machine-readable tool descriptors for `@leviro/toolkit-image`.
 *
 * Optional, static metadata (core's `ToolDescriptor`) so a catalog — Levix
 * v6's capability registry, a docs generator, a CLI index — is produced from
 * source of truth instead of copied lists. Tree-shaken out unless imported:
 * `import { parseExif } from '@leviro/toolkit-image'` pays nothing for this.
 *
 * `pure: true` means the tool runs identically everywhere with no adapters
 * (the root entry). The `/browser` and `/node-sharp` entries are marked with
 * their engine via `runtimes` + `pure: false`.
 */
import type { ToolDescriptor } from '@leviro/toolkit-core';

const PACKAGE = '@leviro/toolkit-image';
const VERSION = '0.1.0';

export const IMAGE_TOOL_DESCRIPTORS: readonly ToolDescriptor[] = [
  {
    id: 'image.exif.parse',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser', 'node', 'worker', 'edge'],
    pure: true,
    defaultLimits: { maxBytes: 25_000_000 },
  },
  {
    id: 'image.jpeg.strip',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser', 'node', 'worker', 'edge'],
    pure: true,
    defaultLimits: { maxBytes: 25_000_000 },
  },
  {
    id: 'image.jpeg.for-pdf',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser', 'node', 'worker', 'edge'],
    pure: true,
    defaultLimits: { maxBytes: 25_000_000 },
  },
  {
    id: 'image.presets',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser', 'node', 'worker', 'edge'],
    pure: true,
  },
  {
    id: 'image.geometry.resize',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser', 'node', 'worker', 'edge'],
    pure: true,
    defaultLimits: { maxPixels: 40_000_000 },
  },
  {
    id: 'image.geometry.crop',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser', 'node', 'worker', 'edge'],
    pure: true,
    defaultLimits: { maxPixels: 40_000_000 },
  },
  {
    id: 'image.geometry.transform',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser', 'node', 'worker', 'edge'],
    pure: true,
    defaultLimits: { maxPixels: 40_000_000 },
  },
  {
    id: 'image.data-uri.encode',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser', 'node', 'worker', 'edge'],
    pure: true,
    defaultLimits: { maxBytes: 25_000_000 },
  },
  {
    id: 'image.data-uri.decode',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser', 'node', 'worker', 'edge'],
    pure: true,
    defaultLimits: { maxBytes: 25_000_000 },
  },
  {
    id: 'image.browser.resize',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser'],
    pure: false,
    defaultLimits: { maxBytes: 25_000_000, maxPixels: 40_000_000, maxOutputBytes: 25_000_000 },
  },
  {
    id: 'image.browser.compress',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser'],
    pure: false,
    defaultLimits: { maxBytes: 25_000_000, maxPixels: 40_000_000, maxOutputBytes: 25_000_000 },
  },
  {
    id: 'image.browser.convert',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser'],
    pure: false,
    defaultLimits: { maxBytes: 25_000_000, maxPixels: 40_000_000, maxOutputBytes: 25_000_000 },
  },
  {
    id: 'image.browser.strip-metadata',
    package: PACKAGE,
    version: VERSION,
    runtimes: ['browser'],
    pure: false,
    defaultLimits: { maxBytes: 25_000_000, maxPixels: 40_000_000, maxOutputBytes: 25_000_000 },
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
  },
] as const;
