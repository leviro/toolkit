# @leviro/toolkit-text

Pure text toolkit: Markdown→WhatsApp conversion, Arabic normalization, tashkeel removal, Arabic-Indic digit normalization, script detection, and text statistics. Zero UI, zero framework, zero external dependencies beyond [`@leviro/toolkit-core`](../core).

```sh
npm install @leviro/toolkit-text
```

- **Runtimes:** Node.js ≥ 20 (ESM + CJS), evergreen browsers, edge workers.
- **Size:** ≤ 15 kB minified+gzipped (CI-enforced; currently ~2 kB).
- **License:** MIT. Extracted from Leviro Toolbay under owner relicensing authorization — see the repo's PROVENANCE.md.

## API

### `markdownToWhatsapp(md, options)`

Convert a Markdown document to WhatsApp-flavoured text. Tables become one labelled block per row; headings become WhatsApp bold; images and HTML are stripped; links collapse to bare URLs; task lists become ☐/☑.

`options.rowLabel` is **required** — the table row heading is rendered into the user's output, and a pure package has no locale:

```ts
import { markdownToWhatsapp } from '@leviro/toolkit-text';

markdownToWhatsapp('| المنتج | السعر |\n|---|---|\n| قمح | ١٠٠ |', {
  rowLabel: (n) => `البند ${n}`,
});
// *البند 1*
// - المنتج: قمح
// - السعر: ١٠٠
```

`options.maxChars` (default 5,000,000) rejects oversized input with `ToolkitError('LIMIT_EXCEEDED')`.

### Arabic helpers

```ts
import {
  removeTashkeel,
  normalizeArabic,
  normalizeDigits,
  detectScript,
  arabicLetterRatio,
} from '@leviro/toolkit-text';

removeTashkeel('السَّلَامُ عَلَيْكُمْ'); // 'السلام عليكم' (visual strip only)
removeTashkeel('عــربـي', { tatweel: true }); // 'عربي'

normalizeArabic('الإدارة'); // 'الاداره' — folds أإآٱ→ا, ى→ي, ة→ه, strips tashkeel+tatweel (for matching)

normalizeDigits('السنة ٢٠٢١'); // 'السنة 2021' — Arabic-Indic ٠-٩ and Extended ۰-۹

detectScript('مرحبا React 2026'); // 'ar' | 'en' | 'mixed' | 'unknown'
arabicLetterRatio('نص عربي'); // 1 (or null when no letters)
```

`detectScript` counts **letters only** — digits and punctuation are script-neutral, so a table of numbers is not a language. Thresholds: ≥ 0.7 Arabic → `ar`, ≤ 0.15 → `en`, otherwise `mixed` (a real answer for Gulf-market text mixing Arabic prose with Latin tech names).

### `countTextStats(text, options?)`

```ts
import { countTextStats } from '@leviro/toolkit-text';

countTextStats('مرحبا بالعالم\n\nكيف حالك؟');
// { words: 5, characters: 21, sentences: 1, paragraphs: 2, readingTimeSec: 2 }
```

Words are whitespace-separated (works identically in any script); sentences split on `.!?` runs; paragraphs on blank lines. `readingTimeSec` is an estimate at `options.readingWpm` (default 200). All functions accept `maxChars` (default 5 MB) and throw `ToolkitError('LIMIT_EXCEEDED')`.

## Errors

All functions throw `ToolkitError` from `@leviro/toolkit-core` — currently only `LIMIT_EXCEEDED` (input budget). The functions are pure and total over all string inputs: no other failure mode exists.

## Development

See the repository README. Package scripts: `build` (tsup dual ESM/CJS), `test` (Vitest, incl. the regression suite ported from Toolbay's `markdown-whatsapp.test.mjs`), `size`, `lint:pack`.
