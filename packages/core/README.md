# @leviro/toolkit-core

Zero-dependency shared contracts for [Leviro Toolkit](https://github.com/leviro/toolkit) packages: typed errors, the `Uint8Array` binary contract, magic-byte format sniffing, ZIP-bomb guards, and filename sanitization.

```sh
npm install @leviro/toolkit-core
```

- **Runtimes:** Node.js ≥ 20 (ESM + CJS), evergreen browsers, edge workers. No peer dependencies required.
- **Size:** ≤ 5 KB minified+gzipped (CI-enforced).
- **License:** MIT.

## API

### Errors

```ts
import { ToolkitError, isToolkitError } from '@leviro/toolkit-core';

try {
  await mergePdf(files);
} catch (e) {
  if (isToolkitError(e)) {
    // e.code: 'INVALID_INPUT' | 'UNSUPPORTED_FORMAT' | 'ENCRYPTED_INPUT' |
    //         'MALFORMED_INPUT' | 'LIMIT_EXCEEDED' | 'ARCHIVE_BOMB' |
    //         'PIXEL_LIMIT_EXCEEDED' | 'TIMEOUT' | 'ABORTED' |
    //         'RUNTIME_UNSUPPORTED' | 'ENGINE_MISSING' | 'PROCESSING_FAILED'
    // e.details: structured context (sizes, limits, entry names)
  }
}
```

### Binary contract

```ts
import { toUint8Array } from '@leviro/toolkit-core';

// Accepts Uint8Array (incl. Node Buffer), ArrayBuffer, ArrayBufferView, Blob.
// Returns Uint8Array. Byte limits are checked BEFORE any copy/allocation.
const bytes = await toUint8Array(input, { maxBytes: 50 * 1024 * 1024, signal });
```

### Format sniffing

```ts
import { sniffFormat } from '@leviro/toolkit-core';

sniffFormat(bytes); // { category: 'pdf', mime: 'application/pdf', ext: '.pdf' } | null
// Categories: pdf, png, jpeg, gif, zip, gzip, webp
```

### Archive guards & store-only ZIP writer

```ts
import {
  inspectZip, // read central directory; null if not a ZIP
  assertSafeArchive, // bomb/ratio/entry/zip-slip/ZIP64 rejection
  assertOfficeArchive, // + required DOCX/XLSX parts (rejects polyglots)
  createStoreZip, // store-only (method 0) ZIP writer, UTF-8 names, pure TS CRC-32
  OFFICE_ARCHIVE_LIMITS, // { maxEntries: 2000, maxTotalBytes: 400MB, maxEntryBytes: 200MB, maxRatio: 200 }
  DOCX_REQUIRED_ENTRIES,
  XLSX_REQUIRED_ENTRIES,
} from '@leviro/toolkit-core';

// Inspects the central directory BEFORE decompression — a bomb is rejected
// without costing anything. Throws ToolkitError('ARCHIVE_BOMB' | ...).
assertSafeArchive(xlsxBytes, 'XLSX');
assertOfficeArchive(docxBytes, 'DOCX', DOCX_REQUIRED_ENTRIES);

// Bundle already-compressed payloads (WebP, PNG, JPEG) without deflate overhead.
// Strips paths/control chars/leading dots and deduplicates collisions (`cat-2.webp`).
const archive = createStoreZip(
  [
    { name: 'cat.webp', data: webpBytes },
    { name: '../ملصق.webp', data: arabicBytes },
  ],
  { now: new Date(), fallbackName: 'file' },
);
```

### Cancellation, timeouts, progress

```ts
import {
  createAbortContext,
  throwIfAbortedWithContext,
  reportProgress,
} from '@leviro/toolkit-core';

const ctx = createAbortContext({ signal: userSignal, timeoutMs: 30_000 });
// Pass ctx.signal down through your work; check with throwIfAbortedWithContext(ctx.signal).
// TIMEOUT vs ABORTED is distinguished by the abort reason.
```

### Filenames

```ts
import { sanitizeFilename, sourceStem } from '@leviro/toolkit-core';

sanitizeFilename('../../عقد الإيجار 2026.pdf', { suffix: 'split', ext: '.pdf' });
// → 'عقد الإيجار 2026-split.pdf'
// Strips directories, control characters, Windows-reserved punctuation;
// collapses whitespace; clamps to 100 chars; the extension always comes
// from you, never from the user's string.
```

### Tool descriptors (types)

```ts
import type { ToolDescriptor } from '@leviro/toolkit-core';
// Static JSON-Schema metadata so catalogs can be generated from source of truth.
```

## Error semantics

| Code                  | Thrown when                                                             |
| --------------------- | ----------------------------------------------------------------------- |
| `INVALID_INPUT`       | Input is not a supported binary type                                    |
| `MALFORMED_INPUT`     | Bytes are not a readable ZIP / unsafe entry path                        |
| `LIMIT_EXCEEDED`      | Byte caps, entry caps, ZIP64 sentinel sizes                             |
| `ARCHIVE_BOMB`        | Expansion ratio, total uncompressed size, or entry count over the limit |
| `UNSUPPORTED_FORMAT`  | ZIP lacks the office parts it claims to have                            |
| `ABORTED` / `TIMEOUT` | Caller signal fired / `timeoutMs` elapsed                               |

## Development

See the repository README. Package scripts: `build` (tsup dual ESM/CJS), `test` (Vitest), `size` (size-limit), `lint:pack` (publint + attw).
