# Contributing

## Ground rules

1. **Small, reviewable changes.** One behavior per PR.
2. **Tests before extraction.** When porting code from Leviro Toolbay, write
   behavioral tests against the _existing_ behavior first, then port. Never
   weaken a test to make CI pass.
3. **Provenance is mandatory.** Every extracted file gets an entry in
   `PROVENANCE.md` (source path, commit, transformations).
4. **No copyleft.** No GPL/AGPL/LGPL/SSPL dependencies, direct or bundled.
   The CI license gate fails the build. Heavy engines (FFmpeg, pdf.js, sharp)
   go behind injected runners or optional peer subpaths, never default deps.
5. **No framework coupling.** Pure logic never imports React, Next, NestJS,
   `window`, `document`, `node:fs`, or `process.env` from default entry
   points. Runtime-specific work lives in opt-in subpaths.
6. **Web standards only in signatures.** `Uint8Array` in, `Uint8Array` out.
   Node `Buffer` flows through as a subclass; browser `Blob` is normalized.
7. **Never fabricate results.** Benchmarks and platform claims are measured,
   recorded, and dated — or not made.

## Dependency rules

- Default entry points must work with **zero** peer dependencies installed.
- Optional peers get `peerDependenciesMeta.<dep>.optional = true` and live on
  dedicated subpaths so bundlers never pull them into unrelated builds.
- Every PR runs `pnpm audit --audit-level=high` and the license allowlist
  (MIT, ISC, BSD-2/3-Clause, Apache-2.0, 0BSD, Unlicense, CC0-1.0; audited
  dual licenses electing MIT/Apache-2.0; OFL-1.1 for font assets only).

## Testing checklist

- [ ] Unit tests cover every exported function: edge cases, empty/boundary
      inputs, error codes, pre-aborted and mid-flight cancellation.
- [ ] Adversarial fixtures for anything that parses untrusted bytes
      (bombs, traversal, ZIP64, polyglots, malformed offsets). Fixtures are
      generated deterministically by `fixtures/adversarial/generate.mjs` —
      no opaque blobs.
- [ ] Arabic/Unicode: RTL text, Arabic-Indic digits (٠-٩), tashkeel, mixed
      Arabic+Latin runs, UTF-8 filenames with control characters.
- [ ] Node **and** browser: pure packages run the same suite in both.
- [ ] `publint`, `attw`, and `size-limit` pass on the packed tarball.

## Workflow

```sh
pnpm install
pnpm verify          # full local gate
pnpm changeset       # describe your change for release notes
```

Releases are cut by the maintainer via Changesets + npm OIDC Trusted
Publishing. You do not need npm publish rights to contribute.
