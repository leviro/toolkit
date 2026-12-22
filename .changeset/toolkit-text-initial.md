---
'@leviro/toolkit-text': minor
---

Initial release: pure text toolkit — markdownToWhatsapp (ported from Toolbay with a fixed checked-task regex; linear scanners replace the four quadratic regexes; locale-neutral optional rowLabel; input and output budgets; sentinel sanitisation), removeTashkeel, normalizeArabic, normalizeDigits (Arabic-Indic + Extended), detectScript/arabicLetterRatio, countTextStats with reading-time estimate, and decodeUnicodeEscapes/countUnicodeEscapes/hasUnicodeEscapes for \uXXXX payloads. Locale-neutral, 5 MB default input budget, dual ESM+CJS, ~2 kB gzip. Inherited quirks documented in packages/text/QUIRKS.md.