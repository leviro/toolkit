---
'@leviro/toolkit-audio': minor
'@leviro/toolkit-video': minor
---

New packages `@leviro/toolkit-audio` and `@leviro/toolkit-video` 0.1.0:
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