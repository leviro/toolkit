# Test fixtures — fonts

`Tajawal-Regular.ttf` and `Tajawal-Bold.ttf` are SIL Open Font License 1.1
assets (Copyright 2018 Boutros International, http://www.boutrosfonts.com).
They are TEST FIXTURES ONLY:

- They are NOT part of the published package (`files` in package.json covers
  `dist`, `LICENSE`, `README.md` only).
- The toolkit deliberately ships NO font assets — callers provide their own
  font bytes (see the pdf-text README section and FINAL-STATUS.md).
- The full OFL-1.1 text ships beside the fonts as `OFL.txt`.

Tajawal is used because this family is ink-verified to subset correctly
(some families — Amiri, Noto Naskh — subset to blank pages while producing
valid bytes).
