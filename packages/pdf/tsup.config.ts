import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/browser-render.ts',
    'src/text-extract.ts',
    'src/manifest.ts',
    'src/sharp-engine.ts',
    'src/sharp-engine.browser.ts',
  ],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // Workspace contracts and the OPTIONAL pdfjs-dist peer stay external.
  // pdf-lib (and its closure) remains INLINED into the root entry so the
  // size-limit budget measures what a consumer actually bundles and the root
  // tarball entry stays self-contained; /browser-render, /text-extract, and
  // /manifest do not import pdf-lib so they pay zero bytes for it.
  external: [
    '#sharp-engine',
    '@leviro/toolkit-core',
    '@leviro/toolkit-image',
    '@leviro/toolkit-image/node-sharp',
    '@leviro/toolkit-image/browser',
    'pdfjs-dist',
    /^pdfjs-dist\//,
  ],
  noExternal: ['pdf-lib', '@pdf-lib/standard-fonts', '@pdf-lib/upng', 'pako', 'tslib'],
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.mjs' };
  },
});
