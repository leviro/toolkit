# Leviro Toolkit

Zero-dependency-first TypeScript toolkit extracted from [Leviro Toolbay](https://github.com/Abdodiab2005/leviro-toolbay). Simple functions, web-standards binary contracts (`Uint8Array`), dual ESM+CJS builds, browser and Node.js compatibility, defense-by-default input limits.

**Status: Phase 1 (in progress).** Currently ships `@leviro/toolkit-core`, `@leviro/toolkit-text`, and `@leviro/toolkit-data`. `toolkit-pdf` is designed in the planning pack and not yet implemented.

## Packages

| Package                                   | Version | Deps                           | Contents                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------- | ------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`@leviro/toolkit-core`](./packages/core) | 0.1.0   | **none**                       | `ToolkitError` + stable error codes, `toUint8Array` binary contract, `sniffFormat` magic bytes, ZIP-bomb / Zip Slip / ZIP64 / office-polyglot guards (`inspectZip`, `assertSafeArchive`, `assertOfficeArchive`), `sanitizeFilename`, abort/timeout/progress contracts, `ToolDescriptor` types.               |
| [`@leviro/toolkit-text`](./packages/text) | 0.1.0   | core                           | `markdownToWhatsapp` (locale-neutral table blocks), `removeTashkeel`, `normalizeArabic`, `normalizeDigits`, `detectScript`/`arabicLetterRatio`, `countTextStats`.                                                                                                                                            |
| [`@leviro/toolkit-data`](./packages/data) | 0.1.0   | core, js-yaml, fast-xml-parser | `formatJson`/`validateJson`/`jsonToTypeScript`, `parseCsv`/`serializeCsv` (formula-injection guard), `parseYaml`/`dumpYaml` (Toolbay resolution parity, alias-bomb budget), `parseXml`/`serializeXml` (bounded entity expansion), `convertData` (JSON↔YAML↔CSV↔XML). Subpaths `/json` `/csv` `/yaml` `/xml`. |

## Install

```sh
npm install @leviro/toolkit-core
# or pnpm / yarn / bun
```

No peer dependencies are required for any core API. No Leviro account, no API key, no telemetry, no network calls.

```ts
import {
  ToolkitError,
  toUint8Array,
  sniffFormat,
  assertSafeArchive,
  sanitizeFilename,
} from '@leviro/toolkit-core';

const bytes = await toUint8Array(file, { maxBytes: 50 * 1024 * 1024 });
const format = sniffFormat(bytes); // { category: 'pdf', mime: 'application/pdf', ext: '.pdf' }
assertSafeArchive(bytes, 'XLSX'); // throws ToolkitError('ARCHIVE_BOMB' | ...) before any decompression
const name = sanitizeFilename(inputName, { suffix: 'split', ext: '.pdf' });
```

Works in Node.js ≥ 20 (ESM and CJS), all evergreen browsers, and edge runtimes.

## Development

```sh
pnpm install
pnpm verify        # lint + typecheck + build + test + size-limit + consumer & browser smoke + package & compliance gates
```

- `pnpm lint` — Biome
- `pnpm typecheck` — strict TypeScript (`NodeNext`)
- `pnpm build` — tsup dual ESM/CJS + declarations
- `pnpm test` — Vitest unit + adversarial tests
- `pnpm test:consumer` — installs the **packed tarball** into isolated temp projects (ESM, CJS, esbuild CJS bundle) and runs them
- `pnpm test:browser` — runs the same core suite inside headless Chromium
- `pnpm test:compliance` — packs every tarball and asserts `LICENSE`, `README.md`, and (for packages bundling third-party code) `THIRD_PARTY_NOTICES.md` with the exact per-dependency copyright attributions actually ship inside the artifact

## Governance

- [CONTRIBUTING.md](./CONTRIBUTING.md) — no copyleft deps, adversarial fixture requirements, Arabic/Unicode checklist.
- [SECURITY.md](./SECURITY.md) — responsible disclosure.
- [PROVENANCE.md](./PROVENANCE.md) — file-level provenance for extracted code.
- [NOTICE](./NOTICE) — third-party attributions.
- Releases: Changesets + npm OIDC Trusted Publishing with provenance (see `.github/workflows/release.yml`; publishing is owner-gated).

## License

MIT — see [LICENSE](./LICENSE). Code extracted from the proprietary Leviro Toolbay repository under explicit owner relicensing authorization (see PROVENANCE.md).
