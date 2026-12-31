---
'@leviro/toolkit-pdf': patch
---

Isolate optional `sharp` from browser bundles:

- `@leviro/toolkit-pdf`: route the default lazy sharp loader in `rasterWithinBudget`/`jpegForPdf` through a package-private `#sharp-engine` subpath import whose `browser` condition resolves to a stub throwing `ENGINE_MISSING`, so browser bundlers never pull `@leviro/toolkit-image/node-sharp` or `sharp` into `@leviro/toolkit-pdf` bundles while Node keeps automatic `sharp` resolution.
