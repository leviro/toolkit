# Provenance Record

File-level record of code extracted from the proprietary Leviro Toolbay
repository (`Abdodiab2005/leviro-toolbay`, `"license": "UNLICENSED"`).

## Ownership & relicensing authorization

- Toolbay git history is single-owner: 110 commits by Abdelrhman Diab /
  Abdodiab2005 (`abdo01diab01@gmail.com`), 17 AI-assisted commits authored
  under the owner's direction (verified 2026-12-21, planning pack
  `QUALITY-SECURITY.md` §1.1).
- **Owner relicensing authorization (Gate G0-1):** granted by the project
  owner on **2026-12-22** via the Leviro Toolkit implementation directive
  ("Public MIT packages, subject to verified source ownership and licensing";
  "Approve the minimal `@leviro/toolkit-core` package"). This authorizes
  relicensing the files below, and only those files, from UNLICENSED to MIT.
- Toolbay itself remains proprietary/UNLICENSED. No Pro feature, no billing
  logic, no AI prompt, no MongoDB/NestJS product code is extracted.

## Extracted files

| Toolkit file                    | Toolbay source (baseline `f92fd93`)            | Transformations                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/core/src/zip.ts`      | `apps/api/src/common/upload/archive-limits.ts` | `@nestjs/common` `BadRequestException` → typed `ToolkitError` codes (`MALFORMED_INPUT` unreadable/too-many-parts/zip-slip, `LIMIT_EXCEEDED` ZIP64/entry-cap, `ARCHIVE_BOMB` ratio/total/entry-count, `UNSUPPORTED_FORMAT` office polyglot); Node `Buffer` LE reads → `DataView`; `toString('utf8')` → `TextDecoder`; parameter `buffer: Uint8Array`. Logic, defaults (`OFFICE_ARCHIVE_LIMITS`), constant values, and entry-name rules unchanged. Rationale comments preserved. |
| `packages/core/src/filename.ts` | `apps/api/src/common/storage/download-name.ts` | `node:path` removed: hand-rolled `basename`/`extname` treating `/` and `\` as separators (matches the original's normalize-then-basename behavior). `displayName` → `sanitizeFilename` (options object instead of positional); `sourceStem`, `tidy`, `clamp`, `normaliseExt`, `RESERVED`, `MAX_STEM` semantics unchanged. Express-specific `downloadUrl`/`sanitizeDisplayName` NOT ported (route-level concerns stay with the server).                                         |

## Not extracted (Phase 0)

- `apps/api/src/common/image/safe-image.ts` — pixel-bomb guard; ports with
  `@leviro/toolkit-image` in Phase 2.
- `packages/shared/src/markdown-whatsapp.ts`, `text-script.ts` — Phase 1
  `@leviro/toolkit-text`.
- Everything Pro (`packages/shared/src/premium.ts`, `pro.ts`,
  `apps/api/src/modules/pro/**`), all NestJS plumbing, MongoDB schemas,
  billing/credits, AI prompts.
