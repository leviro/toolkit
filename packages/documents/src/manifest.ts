/**
 * Static tool descriptors for tool registries and documentation generators.
 * Importing this subpath costs nothing unless the values are used.
 */
import type { ToolDescriptor } from '@leviro/toolkit-core';

export const manifest: ToolDescriptor[] = [
  {
    id: 'documents.xlsx.parse',
    package: '@leviro/toolkit-documents',
    version: '0.1.0',
    runtimes: ['browser', 'node', 'worker'],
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
  },
  {
    id: 'documents.xlsx.build',
    package: '@leviro/toolkit-documents',
    version: '0.1.0',
    runtimes: ['browser', 'node', 'worker'],
    pure: true,
    defaultLimits: {
      maxRows: 100_000,
      maxColumns: 1_000,
      maxOutputCells: 500_000,
      maxOutputBytes: 104_857_600,
      maxCellChars: 100_000,
      maxUncompressedBytes: 209_715_200,
    },
  },
  {
    id: 'documents.pdf.generate',
    package: '@leviro/toolkit-documents',
    version: '0.1.0',
    runtimes: ['browser', 'node', 'worker'],
    // Unicode content additionally requires caller-provided TTF font bytes
    // (options.fonts.regular); WinAnsi-only content is fully self-contained.
    pure: true,
    defaultLimits: {
      maxOutputBytes: 104_857_600,
      maxOutputPages: 10_000,
      maxTextChars: 2_000_000,
      maxTextBlocks: 10_000,
    },
  },
];

export default manifest;
