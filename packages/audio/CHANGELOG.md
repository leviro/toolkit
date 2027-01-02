# @leviro/toolkit-audio

## 0.2.2

### Patch Changes

- Updated dependencies [ad9144b]
  - @leviro/toolkit-core@0.3.0

## 0.2.1

### Patch Changes

- 9c5340d: Add the repository link and public access settings that npm needs to publish with provenance.
- Updated dependencies [9c5340d]
  - @leviro/toolkit-core@0.2.1

## 0.2.0

### Minor Changes

- 3eab07b: New packages `@leviro/toolkit-audio` and `@leviro/toolkit-video` 0.1.0:
  pure FFmpeg argument builders (audio: trim/extract/convert/voice-note;
  video: mute/trim/convert with quality-tier CRF tables), browser
  media-tier limits, and
  engine-injected runners — `/node-ffmpeg` (external binary, `spawn` with
  `shell: false`, runner-generated temp names, SIGTERM→SIGKILL cancellation,
  stderr caps, byte budgets) and `/browser-ffmpeg` (structural wrapper around a
  caller-supplied `@ffmpeg/ffmpeg` instance with self-hosted core URLs, tier
  caps, terminate-on-cancel). No FFmpeg binary or GPL WASM core is bundled or
  installed by either package; plans carry opaque `%input%`/`%output%` tokens
  and every argument value passes a whitelist/number validation first, so no
  caller string can reach an argv or a filter expression.

### Patch Changes

- Updated dependencies [42b1901]
- Updated dependencies [d7be141]
- Updated dependencies [76d985d]
- Updated dependencies [2e91cfb]
  - @leviro/toolkit-core@0.2.0
