# AGENTS.md — Leviro Toolkit

pnpm Workspaces monorepo. Packages under `packages/*`, published independently
as `@leviro/toolkit-*` (MIT). Phase 0: only `packages/core` exists.

## Commands

- `pnpm install` / `pnpm verify` (lint → typecheck → build → test → license tests → SBOM drift → consumer smoke → browser smoke → package gates → packed-artifact compliance)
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
5. **ZIP guards are load-bearing security code.** The ratio check is the one
   a byte cap cannot make. Do not "simplify" it.
6. **Fixtures are generated, never committed as opaque blobs.**
   `fixtures/adversarial/generate.mjs` is the deterministic source.
7. **No network, no fs, no timers-without-signal, no i18n strings** in pure
   logic. Runtime-specific code goes in opt-in subpaths.
8. **No copyleft.** CI license gate: MIT/ISC/BSD/Apache-2.0/0BSD/Unlicense/
   CC0-1.0 only (+ OFL-1.1 for font assets, + audited dual-licence elections).
9. **engines: node >= 20.** `AbortSignal.any`/`AbortSignal.timeout` are
   required and assumed present.

## Dependency & license compliance (binding)

Every package follows `docs/DEPENDENCY-POLICY.md` and
`docs/LICENSE-POLICY.md` — read both before adding any dependency.

- **Native-first, zero-dependency by default.** Never add a dependency to
  shorten code, wrap a trivial function, or save convenience. Native APIs and
  internal utilities (`@leviro/toolkit-core`) first.
- **Libraries only for real weight:** complex codecs/containers, mature
  parsers with real spec surface (YAML, XML), crypto algorithms Web Crypto
  lacks, heavy platform bridges (subpath-only). Do not hand-roll those
  either — that is what the libraries are for.
- **Every candidate is evaluated** (size measured with esbuild, performance,
  security at the exact resolved version, maintenance, portability, full
  transitive closure, license, necessity) and the evaluation is recorded in
  `docs/DEPENDENCY-AUDIT.md` before adoption.
- **Licenses:** MIT / Apache-2.0 / BSD-2/3-Clause / ISC / 0BSD / PSF-2.0
  (compliance obligations per LICENSE-POLICY §3.2) / BlueOak-1.0.0 /
  MPL-2.0 (dev-only today). Duals: explicit recorded elections. GPL/AGPL/
  LGPL/SSPL/BUSL/BSL/CC-BY-NC/UNLICENSED/unknown are rejected by default.
  Verify the actual LICENSE files of the exact installed version, not npm
  metadata.
- **Notices:** third-party code bundled into a published entry is recorded in
  `THIRD_PARTY_NOTICES.md` (ships at repo root; NOTICE points to it), and in
  a self-contained `packages/<pkg>/THIRD_PARTY_NOTICES.md` when the package
  itself bundles third-party code — that file is in the package's `files`
  array and `pnpm pack` must ship it. A dependency with no LICENSE file of
  its own is verified against its exact upstream source at the published tag
  (byte-compare the shipped files) before its package.json declaration is
  carried; unverifiable means rejected, never waved through.
- **SBOM:** `pnpm sbom` regenerates `sbom/toolkit.cdx.json` (CycloneDX 1.6,
  runtime/dev classification + direct/transitive flags derived from the
  lockfile). `pnpm sbom:check` fails on drift — run it after any dependency
  change and commit the regenerated file.
- **Gates:** `pnpm licenses` (allowlist, fail-closed, lockfile coverage),
  `pnpm audit --audit-level=high`, `pnpm sbom:check`, and
  `pnpm test:compliance` (packs every tarball and asserts the notices and
  exact attribution markers actually ship inside it) — all run in CI. Do not
  widen the allowlist without an audited DEPENDENCY-AUDIT.md entry.

## Style

- Biome (`pnpm lint`), single quotes, 2-space indent, 100 col.
- TypeScript strict + `NodeNext`; relative imports in `src` carry `.js`
  extensions (ESM-correct source).
- Comments explain _why_ (threats, traps), not _what_, and keep the
  load-bearing rationale for security-relevant choices.

## The combined package

`packages/toolkit` is `@leviro/toolkit`. It only re-exports the other packages. After a change to
their `exports` or optional peers, run `pnpm --filter @leviro/toolkit sync`. The build fails until
that is done.

## Release

1. In the pull request run `pnpm changeset`, then `pnpm version-packages`, and
   commit the result. That sets the version numbers and changelogs.
2. Merge it. A merge never publishes.
3. With explicit owner approval, start the Release workflow by hand on `main`.
   It directly publishes every missing version via OIDC, dependencies first.
4. After publishing succeeds, the same run creates tags and GitHub releases for
   the public versions, for example `@leviro/toolkit-pdf@0.3.1`. A tag-only rerun
   can recover missing GitHub releases without republishing versions.

Publishing happens only from GitHub Actions with npm OIDC Trusted Publishing +
provenance.
The trusted publisher of each package names `release.yml` and the `npm` environment, and
allows direct `npm publish`. Keep token publishing disabled and the GitHub environment
restricted to main. The workflow has no npm token. A new package needs one manual
bootstrap before a trusted publisher can be configured. Previously staged versions
must be reviewed and approved (or rejected) by a maintainer on npm before switching.
