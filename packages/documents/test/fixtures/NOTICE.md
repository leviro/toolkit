# Test fixtures — fonts

`Tajawal-Regular.ttf` and `Tajawal-Bold.ttf` are SIL Open Font License 1.1
assets (Copyright 2018 Boutros International, http://www.boutrosfonts.com),
copied verbatim from Toolbay's `apps/api/assets/fonts/` (where their OFL.txt
already ships). They are TEST FIXTURES ONLY:

- They are NOT part of the published package (`files` in package.json covers
  `dist`, `LICENSE`, `README.md` only).
- The toolkit deliberately ships NO font assets — callers provide their own
  font bytes (see the pdf-text README section and FINAL-STATUS.md).
- The full OFL-1.1 text ships beside the fonts as `OFL.txt`.

Tajawal is used because Toolbay ink-verified that this family subsets
correctly (some families — Amiri, Noto Naskh — subset to blank pages while
producing valid bytes; see `apps/api/src/common/pdf/pdf-fonts.ts`).
