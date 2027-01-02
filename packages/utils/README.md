# @leviro/toolkit-utils

Zero-UI utilities toolkit. Pure functions for Browser, Node, workers and edge
runtimes — no framework, no DOM, no hard runtime dependencies beyond
`@leviro/toolkit-core`. Dual ESM + CJS builds, typed `ToolkitError`s, byte and
count limits enforced **before** allocation.

> **JWT is decode-only.** `decodeJwt` never verifies a signature — anyone can
> mint a token it decodes happily. A decoded token is an _untrusted claim
> list_. Verify with a real JWT library before acting on any claim.

## Subpaths

| Entry                                | What you get                                                                                                                                                                                                                                           | Peers                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ |
| `.` (root)                           | every **pure** capability below, re-exported                                                                                                                                                                                                           | —                        |
| `@leviro/toolkit-utils/crypto`       | `generatePassword`, `generateSecret`, `generateUuid(s)`, `randomInt`, `randomBytes`, `secureInt`, `hashText`/`hashAll`/`shaHex` (MD5 pure-TS + SHA-1/256/384/512 via WebCrypto), entropy math (`entropyBand`, `encodedEntropyBits`, …)                 | —                        |
| `@leviro/toolkit-utils/encoding`     | `base64Encode/Decode/DecodeBytes` (strict, capped), `textToBytesFormat`/`bytesFormatToText` (binary/hex/decimal), `convertNumberBase`, `decodeJwt` (**decode-only**), `urlEncode/Decode`, `encodeQueryParams`/`decodeQueryParams`                      | —                        |
| `@leviro/toolkit-utils/codes`        | `encodeCode128B`/`code128ToSvg` (Code 128-B), `buildVCard` (3.0, injection-safe), `wifiQrPayload`                                                                                                                                                      | —                        |
| `@leviro/toolkit-utils/dates`        | `calculateAge`, `durationBetween`, `fromDate`/`fromTimestamp`, `zoneOffsetMs`/`wallToInstant`/`findMeetingSlots`/`getZoneInfo`, `gregorianToHijri`/`hijriToGregorian` (Umm al-Qura), `parseCron`/`cronNextRun`                                         | —                        |
| `@leviro/toolkit-utils/calculators`  | unit conversion (length/mass/volume/data/time/temperature), `calculateBmi`, `calculateTdee`, `calculateVat`/`calculateTip`/`calculateDiscount`/`percentageOf`/`percentChange`/`calculateSavings`/`calculateGpa`/`calculateZakat`, `evaluateExpression` | —                        |
| `@leviro/toolkit-utils/color`        | `hexToRgb`/`rgbToHex`/`rgbToHsl`/`hslToRgb`, `relativeLuminance`, `contrastRatio` (WCAG 2.x), `generatePalette`                                                                                                                                        | —                        |
| `@leviro/toolkit-utils/qr`           | `qrMatrix`/`qrSvg`/`qrDataUrl` with honest ECC step-down reporting                                                                                                                                                                                     | optional `qrcode@^1.5.4` |
| `@leviro/toolkit-utils/prayer-times` | `calculatePrayerTimes` (method + madhab attributed in the result)                                                                                                                                                                                      | optional `adhan@^4.4.4`  |
| `@leviro/toolkit-utils/manifest`     | `UTILS_TOOL_DESCRIPTORS` — machine-readable `ToolDescriptor[]`                                                                                                                                                                                         | —                        |

Optional peers load lazily: importing the root entry never pulls `qrcode` or
`adhan` in, and calling an engine-backed function without its peer is a typed
`ENGINE_MISSING` — never an import-time crash, never a fallback calculation.

## Honesty notes

- **Expression evaluator (`evaluateExpression`).** Recursive-descent parser —
  never `eval()`. Supports `+ - * / % ^` (`**`), unary `+`/`-`, implicit
  multiplication (`2(3+4)`, `3pi`), postfix factorial (`5!`), postfix `%`,
  `20% of 300` / `20% من 300`, Arabic-Indic (`٠-٩`) and Persian (`۰-۹`) digits,
  Arabic decimal separator (`٫`), calculator symbols (`×`, `÷`, `−`, `3 x 4`),
  thousands separators, scientific notation, constants (`pi`, `π`, `e`, `tau`),
  and whitelisted math functions (`sqrt`, `cbrt`, `abs`, `round`, `floor`,
  `ceil`, `sign`, `ln`, `log`, `log2`, `exp`, `sin`, `cos`, `tan`, `asin`,
  `acos`, `atan`, `sind`, `cosd`, `tand`, `deg`, `rad`, `fact`, `pow`, `root`,
  `hypot`, `min`, `max`, `avg`, `sum`). Returns `{ normalized, value }` and
  throws `ToolkitError` with `details.reason` (and token/name/arity metadata)
  so callers can localize messages. Default caps: `maxLength: 300`,
  `maxDepth: 256`.

- **Entropy.** Reported bits are properties of the _draw_ (alphabet × picks),
  not of a human-chosen string; UUID v4 reports 122 bits, not 128. No
  "time to crack" figures anywhere.
- **MD5** is a pure-TS implementation for _checksums and interop_, never for
  security. `crypto-js` is archived upstream; this
  replaces it.
- **Zakat** uses caller-provided metal prices — the package never invents or
  caches a market price, and refuses to evaluate a niṣāb whose basis price is
  missing. The result states the niṣāb basis and school choices it applied;
  this is arithmetic, not a fatwa.
- **TDEE** uses Mifflin-St Jeor (the current standard; the original
  used Harris-Benedict, which overestimates ~5%). BMI/TDEE are population
  estimates, not medical advice.
- **Hijri** dates come from the runtime's ICU (`islamic-umalqura`). ICU
  versions can disagree by ±1 day near month boundaries; that is inherent to
  `Intl`.
- **Cron** supports `*`, lists, ranges, steps and `?` — not `L`/`W`/`#` or
  named months/days (typed `INVALID_INPUT` rather than a silent misread). An
  expression that can never fire (Feb 30) is `LIMIT_EXCEEDED`, not a wrong
  answer. `cronNextRun` works in UTC.
- **Meeting slots** are searched over a bounded 24-hour window starting at the
  first `stepMinutes` grid boundary `>= from` with classic business-hour rules;
  results name the zones and the windows used (and never return instants before
  `from`).
- **Age & calendar duration** (`calculateAge`, `durationBetween`) use clamped
  end-of-month calendar Y/M/D arithmetic (e.g. Jan 31 → Feb 28 is 1 month 0
  days; Jan 31 → Mar 1 is 1 month 1 day; Feb 29 → Feb 28 in a common year is 1
  year 0 days). Date-only `YYYY-MM-DD` strings are validated as Gregorian
  dates and parsed as pure calendar tuples (and UTC midnight for elapsed
  durations), never through local wall-clock midnight, so host timezone, DST,
  and skipped-calendar-day transitions cannot shift them; `calculateAge` day
  totals (`totalDays`, `daysUntilNextBirthday`) count whole calendar days so
  DST 23h/25h transitions never cause off-by-one shifts.
- **Timezone conversion** (`wallToInstant`, `zoneOffsetMs`, `offsetLabel`,
  `getZoneInfo`) validates Gregorian calendar dates strictly, ignores
  sub-second milliseconds when computing zone offsets, formats `GMT±H[:MM[:SS]]`
  without `-0` or float artifacts, and handles DST transitions
  deterministically: nonexistent spring-forward gap times throw `INVALID_INPUT`,
  and ambiguous fall-back repeated times resolve to the earlier occurrence.

## Errors

Every failure is a `ToolkitError` from `@leviro/toolkit-core` with a stable
`code`: `INVALID_INPUT`, `MALFORMED_INPUT`, `LIMIT_EXCEEDED`, `ENGINE_MISSING`,
`PROCESSING_FAILED`. Import `isToolkitError` to narrow.

## Limits (defaults)

Hash input 10 MiB · base64 input 32 MiB · byte-format input 1 M chars ·
number-base 4096 digits · password ≤ 1024 chars · secret ≤ 1024 bytes ·
UUID batch ≤ 500 · random-int batch ≤ 1000 · QR payload ≤ 2953 bytes ·
cron search cap ~4 years · GPA ≤ 100 courses. Each is overridable per call
where it makes sense, and enforced before any allocation.
