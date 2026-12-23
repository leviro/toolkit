import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // Only the workspace contract stays external. pdf-lib (and its closure) is
  // INLINED so the size-limit budget measures what a consumer actually
  // bundles, the tarball is self-contained (no install-time resolution), and
  // the SEA/esbuild-CJS simulation exercises the real bundle path.
  external: ['@leviro/toolkit-core'],
  noExternal: ['pdf-lib', '@pdf-lib/standard-fonts', '@pdf-lib/upng', 'pako', 'tslib'],
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.mjs' };
  },
});
