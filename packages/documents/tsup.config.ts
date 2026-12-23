import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/xlsx.ts', 'src/pdf-text.ts', 'src/manifest.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  external: ['@leviro/toolkit-core'],
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.mjs' };
  },
});
