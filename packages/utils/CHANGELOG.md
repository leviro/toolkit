# @leviro/toolkit-utils

## 0.3.0

### Minor Changes

- ad9144b: Add `evaluateExpression` safe recursive-descent math evaluator (no `eval()`) supporting Arabic/Persian digits, percentage rules, implicit multiplication, factorial, constants, whitelisted math functions, and structured `ToolkitError` diagnostics.

### Patch Changes

- Updated dependencies [ad9144b]
  - @leviro/toolkit-core@0.3.0

## 0.2.2

### Patch Changes

- 80b77ed: First release on npm. No code changes.

## 0.2.1

### Patch Changes

- 9c5340d: Add the repository link and public access settings that npm needs to publish with provenance.
- Updated dependencies [9c5340d]
  - @leviro/toolkit-core@0.2.1

## 0.2.0

### Minor Changes

- 2612895: First release (0.1.0) of `@leviro/toolkit-utils`: the zero-UI utilities
  toolkit. CSPRNG password/secret/UUID/random-int generators with honest entropy
  math, pure-TS MD5 + WebCrypto SHA hashes, strict capped base64/binary/number-
  base/JWT-decode/URL encoders, Code-128/vCard/WiFi-QR payload builders, age/
  duration/timestamp/timezone/Hijri/Umm-al-Qura/cron date helpers, ten
  calculators (unit, BMI, TDEE, VAT, tip, discount, percentage, savings, GPA,
  zakat with caller-provided metal prices), WCAG contrast + palettes, and
  engine-backed `/qr` (optional `qrcode` peer) and `/prayer-times` (optional
  `adhan` peer) with typed `ENGINE_MISSING` and lazy loads. Subpaths: root,
  `/crypto`, `/encoding`, `/codes`, `/dates`, `/calculators`, `/color`, `/qr`,
  `/prayer-times`, `/manifest`. Dual ESM+CJS, zero hard deps beyond
  `@leviro/toolkit-core`.

### Patch Changes

- Updated dependencies [42b1901]
- Updated dependencies [d7be141]
- Updated dependencies [76d985d]
- Updated dependencies [2e91cfb]
  - @leviro/toolkit-core@0.2.0
