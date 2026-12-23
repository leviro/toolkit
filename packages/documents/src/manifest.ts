/**
 * Static tool descriptors (PD-07): a catalog (Levix v6, a docs generator)
 * can be produced from the package's actual API instead of a copied list.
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
      maxTextChars: 2_000_000,
      maxTextBlocks: 10_000,
    },
  },
];

export default manifest;
