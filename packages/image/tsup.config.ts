import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/browser.ts', 'src/node-sharp.ts', 'src/manifest.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // Only the workspace contract and the OPTIONAL native engine stay external.
  // sharp must never be bundled: the whole point of the /node-sharp subpath
  // is that installing this package does not drag libvips into a browser,
  // SEA, or Android build (DEPENDENCY-POLICY: platform bridges are
  // subpath-only, optional peers).
  external: ['@leviro/toolkit-core', 'sharp'],
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.mjs' };
  },
});
