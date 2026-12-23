import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/manifest.ts',
    'src/crypto.ts',
    'src/encoding.ts',
    'src/codes.ts',
    'src/qr.ts',
    'src/dates.ts',
    'src/calculators.ts',
    'src/color.ts',
    'src/prayer-times.ts',
  ],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  // qrcode and adhan are OPTIONAL peers: they stay external and are loaded
  // through a guarded dynamic import inside the /qr and /prayer-times
  // modules, so nothing else in the package — including the root entry —
  // pulls them in statically. Inlining them would break the zero-dep
  // promise for every consumer that never touches QR or prayer times.
  external: ['@leviro/toolkit-core', 'qrcode', 'adhan'],
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.mjs' };
  },
});
