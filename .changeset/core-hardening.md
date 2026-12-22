---
'@leviro/toolkit-core': patch
---

Hardening: createAbortContext cleanup now actually cancels the timeout timer (a cleaned context never aborts) and rejects invalid timeoutMs/maxBytes/archive limits with INVALID_INPUT instead of silently disabling them; throwIfAbortedWithContext maps the timeout's TimeoutError reason to TIMEOUT; inspectZip validates local file headers, central-directory bounds, EOCD directory size, and empty-directory placement, and exposes per-entry hasDataDescriptor; the metadata-vs-decompression trust model is documented.