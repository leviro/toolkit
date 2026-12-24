import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/xlsx.ts', 'src/pdf-text.ts', 'src/manifest.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // Keep runtime dependencies external in dist so consumers share installed
  // pdf-lib/fontkit/fflate instances instead of duplicating multi-MB bundles.
  external: ['@leviro/toolkit-core', 'pdf-lib', '@pdf-lib/fontkit', 'fflate'],
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.mjs' };
  },
});
