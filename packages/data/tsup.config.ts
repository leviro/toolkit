import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/json.ts',
    'src/csv.ts',
    'src/yaml.ts',
    'src/xml.ts',
    'src/manifest.ts',
  ],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // Only the workspace contract stays external. js-yaml and fast-xml-parser
  // are INLINED so the size-limit budget on dist/index.mjs measures what a
  // consumer actually bundles (the budget includes them), and so the
  // single-file CJS bundle simulation exercises the real bundle path.
  external: ['@leviro/toolkit-core'],
  noExternal: [
    'js-yaml',
    'fast-xml-parser',
    'argparse',
    'strnum',
    'anynum',
    'is-unsafe',
    'xml-naming',
    'fast-xml-builder',
    '@nodable/entities',
    'path-expression-matcher',
  ],
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.mjs' };
  },
});
