# Android runtime smoke harness (opt-in)

Android ARM64/ARMv7 compatibility is **UNVERIFIED** in the standard test
suite: CI runs on Linux x64 and no Android runtime is bundled or downloaded.
This document describes a reproducible opt-in harness for collecting real
device/emulator evidence.

## What the harness exercises

`node scripts/android-smoke.mjs` (root script `pnpm test:android`) packs the
nine workspace tarballs, installs them into a temporary project, builds one
self-contained CommonJS bundle with esbuild, and runs it on a supplied
Android Node runtime. The bundle checks:

- `@leviro/toolkit-core`: binary sniffing/contracts
- `@leviro/toolkit-text`: Arabic normalization
- `@leviro/toolkit-data`: JSON formatting
- `@leviro/toolkit-documents/xlsx`: XLSX build + parse
- `@leviro/toolkit-image` root: pure geometry
- `@leviro/toolkit-pdf` root: merge + inspect on a real PDF fixture
- `@leviro/toolkit-audio` / `@leviro/toolkit-video`: argument builders
- `@leviro/toolkit-utils`: date/calculator helpers

No optional peer engines (`sharp`, `pdfjs-dist`, `marked`, `turndown`,
`qrcode`, `adhan`, `@ffmpeg/ffmpeg`) are installed or required.

## Running on a device or emulator

Prerequisites: an Android device/emulator with `adb` access (or an emulator
wrapper) and a Node.js runtime available on the device (for example a
Termux-provided `node` or an embedded Node mobile runtime). The target
architecture must be ARM64 or ARMv7; x64 emulators are not ARM evidence.

Option A — adb device:

```sh
pnpm build
ANDROID_ADB_SERIAL=<serial> ANDROID_NODE_BIN=node pnpm test:android
```

Option B — custom runner wrapper (receives the bundle path as `$1`):

```sh
ANDROID_RUNNER=/path/to/run-on-android.sh pnpm test:android
```

Exit codes: `0` pass, `1` failure, `2` skipped/unverified (no device or no
`adb`/runner). Record the device model, Android version, ABI (`arm64-v8a` or
`armeabi-v7a`), Node version, and exact command output with any compatibility
claim. Until such evidence exists, treat Android support as unverified.
