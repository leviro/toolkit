# AGENTS.md — Leviro Toolkit

pnpm Workspaces monorepo. Packages under `packages/*`, published independently
as `@leviro/toolkit-*` (MIT). Phase 0: only `packages/core` exists.

## Commands

- `pnpm install` / `pnpm verify` (lint → typecheck → build → test → size → consumer smoke → browser smoke)
- `pnpm --filter @leviro/toolkit-core <script>` for per-package work.
- `pnpm test:consumer` packs the tarball and tests it in isolated temp projects. Run this after ANY change to `exports`, `files`, or build output — workspace tests do not catch packaging regressions.

## Invariants (do not break)

1. **`@leviro/toolkit-core` has ZERO dependencies.** Not dev-leaked into
   runtime, not peers required for the default entry. Verify with
   `pnpm --filter @leviro/toolkit-core list --prod --depth 0`.
2. **Dual ESM+CJS with `.mjs`/`.cjs` extensions** and matching
   `.d.ts`/`.d.cts` (tsup `dts: true`). The `exports` map in
   `packages/core/package.json` is the contract; `publint` + `attw` enforce it.
3. **Errors are `ToolkitError` with stable codes.** Never throw raw
   `RangeError`/`TypeError` from public APIs; wrap with the right code
   (`MALFORMED_INPUT`, `LIMIT_EXCEEDED`, `ARCHIVE_BOMB`, `ABORTED`, ...).
4. **Byte-limit checks happen BEFORE allocation/copy** (`toUint8Array` checks
   declared size first; ZIP inspection reads the central directory, never
   decompresses).
5. **ZIP guards are load-bearing security code** ported from Toolbay's
   `archive-limits.ts`. The ratio check is the one a byte cap cannot make.
   Do not "simplify" it.
6. **Fixtures are generated, never committed as opaque blobs.**
   `fixtures/adversarial/generate.mjs` is the deterministic source.
7. **No network, no fs, no timers-without-signal, no i18n strings** in pure
   logic. Runtime-specific code goes in opt-in subpaths.
8. **No copyleft.** CI license gate: MIT/ISC/BSD/Apache-2.0/0BSD/Unlicense/
   CC0-1.0 only (+ OFL-1.1 for font assets, + audited dual-licence elections).
9. **engines: node >= 20.** `AbortSignal.any`/`AbortSignal.timeout` are
   required and assumed present.

## Style

- Biome (`pnpm lint`), single quotes, 2-space indent, 100 col.
- TypeScript strict + `NodeNext`; relative imports in `src` carry `.js`
  extensions (ESM-correct source).
- Comments explain _why_ (threats, traps), not _what_. Ported files keep the
  original's load-bearing rationale comments.

## Provenance

Extracted-from-Toolbay files are listed in `PROVENANCE.md` with source path,
baseline commit, and every transformation applied. Adding an extracted file
without a provenance entry fails review.

## Release

Changesets. Publishing happens only from GitHub Actions with npm OIDC
Trusted Publishing + provenance, and only with explicit owner approval of the
gate recorded in the planning pack (`docs/toolkit-plan/DECISIONS.md` in the
leviro-toolbay repo).
