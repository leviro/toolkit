# Security Policy

## Reporting a vulnerability

Report security issues privately via GitHub: use the repository's
**Security → Report a vulnerability** (private vulnerability reporting), or
email the maintainer directly (see the npm package maintainer field).

Do **not** open a public issue with a proof of concept for an unpatched
vulnerability.

## Scope & threat model

Leviro Toolkit packages process **untrusted user files** in browsers, bot
servers, and backends. Defenses are part of the public contract:

- ZIP-bomb / Zip Slip / ZIP64 / office-polyglot guards (`@leviro/toolkit-core`).
- Byte, entry, ratio, and page limits are enforced by default; callers may
  raise or lower them explicitly via `options.limits`, never silently unbounded.
- Cooperative `AbortSignal` + `timeoutMs` on async APIs.
- Toolkit never logs user input bytes or text, never makes network calls, and
  never runs postinstall scripts or downloads binaries.

High-value reports:

1. A bypass of any default limit or archive guard that leads to unbounded
   memory/CPU consumption.
2. A sanitizer that leaks control characters, traversal segments, or reserved
   punctuation into output filenames.
3. Supply-chain issues in the release pipeline (provenance, tarball contents).

## Supported versions

| Package                | Version | Supported |
| ---------------------- | ------- | --------- |
| `@leviro/toolkit-core` | 0.1.x   | Yes       |

Pre-1.0 releases may change APIs across minors; security fixes are
backported to the latest 0.x minor only.
