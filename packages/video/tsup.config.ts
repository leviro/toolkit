import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/node-ffmpeg.ts', 'src/browser-ffmpeg.ts', 'src/manifest.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // @ffmpeg/ffmpeg is an optional peer: the browser-ffmpeg wrapper is
  // structural (it never imports it), so nothing is inlined and the peer is
  // never loaded unless the caller constructs one.
  external: ['@leviro/toolkit-core', '@ffmpeg/ffmpeg'],
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.mjs' };
  },
});
