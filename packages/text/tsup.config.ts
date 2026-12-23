import { defineConfig } from 'tsup';

export default defineConfig({
  // The root entry re-exports everything EXCEPT the two peer-engine modules;
  // those are separate entries so a consumer who never imports them never
  // resolves `marked`/`turndown` (peer deps stay genuinely optional), and the
  // manifest descriptor catalog is independently tree-shakeable.
  entry: ['src/index.ts', 'src/manifest.ts', 'src/markdown.ts', 'src/html-to-markdown.ts'],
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
