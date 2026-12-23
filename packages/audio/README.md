# @leviro/toolkit-audio

Zero-UI audio toolkit for Browser + Node: **pure FFmpeg argument builders**
for trim, extract, convert, and a voice-note preset. **No engine is bundled
and none is installed with this package** — every builder returns a validated
`FfmpegPlan`; execution belongs to a caller-injected `FfmpegRunner` (see
`@leviro/toolkit-video/node-ffmpeg` and `/browser-ffmpeg`, or your own — the
interface is structural).

Extracted from Leviro Toolbay under the owner relicensing authorization
recorded in [PROVENANCE.md](../../PROVENANCE.md). Part of the
[Leviro Toolkit](../../README.md).

## Install

```sh
npm install @leviro/toolkit-audio
```

## Subpaths

```ts
// Everything (pure builders + types):
import { trimAudio, extractAudio, convertAudio, toVoiceNote } from '@leviro/toolkit-audio';

// Static catalog metadata (zero runtime cost):
import { manifest } from '@leviro/toolkit-audio/manifest';
```

## Builders

```ts
import { trimAudio } from '@leviro/toolkit-audio';
import { createNodeFfmpegRunner } from '@leviro/toolkit-video/node-ffmpeg';

// Default: stream copy — fast, no re-encode, frame-boundary exact.
const plan = trimAudio({ startSec: 5, endSec: 20 });

// Re-encode:
const mp3 = trimAudio({ startSec: 5, durationSec: 15, format: 'mp3', bitrateKbps: 128 });

const runner = createNodeFfmpegRunner({ ffmpegPath: process.env.FFMPEG_PATH ?? 'ffmpeg' });
const bytes = await runner.run({ plan: mp3, input: fileBytes, inputExt: 'mp4' });
```

| Builder        | What it does                                                                                                      | Toolbay parity                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `trimAudio`    | Cut a span (input seek, `-to`/`-t`). Default stream copy; `format` re-encodes.                                    | `AudioTrimmer.tsx` argument order         |
| `extractAudio` | Drop the video track (`-vn`), default target mp3.                                                                 | `ExtractAudio.tsx`                        |
| `convertAudio` | Convert between audio formats (`format` required; bitrate on lossless targets is rejected, not silently dropped). | `AudioConverter.tsx`                      |
| `toVoiceNote`  | Mono Opus in Ogg — the messaging-app voice-note preset (32 kbps default).                                         | New (plan requirement; Levix voice notes) |

Formats: `mp3 wav ogg opus flac aac m4a wma amr aiff`. Codecs are an internal
map — a caller can only select a format key, never supply a codec string.

## The injection boundary

Every value that reaches a generated argument is validated first: formats are
whitelist keys, codecs come from an internal map, numbers are re-serialized
from checked `number`s, and file names never enter the plan at all — plans
carry opaque `%input%`/`%output%` tokens that the runner replaces with
paths it generated. A runner executes with `spawn(path, args, { shell: false })`;
there is no shell anywhere.

## Limits

`startSec`/`endSec`/`durationSec`: finite, `[0, 86400]`. `bitrateKbps`:
`[8, 1536]`. `sampleRateHz`: integer `[4000, 384000]`. `channels`: integer
`[1, 16]`. Junk → typed `INVALID_INPUT` before anything else runs.

## Errors

All failures are `ToolkitError`: `INVALID_INPUT`, `LIMIT_EXCEEDED`,
`ENGINE_MISSING` (runner-side: no binary / no peer), `ABORTED`, `TIMEOUT`,
`PROCESSING_FAILED`.

## Limitations (stated, not hidden)

- This package contains **no engine**. Browser execution needs a
  caller-supplied `@ffmpeg/ffmpeg` with self-hosted core URLs (the core is
  GPL-2.0 — the caller's obligation); Node execution needs an FFmpeg binary
  on the machine or at `FFMPEG_PATH`.
- `amr`/`wma` encoding depends on the engine build shipping those encoders;
  a missing encoder surfaces as `PROCESSING_FAILED` from the engine, not a
  toolkit error.
- Android: unverified until real-device evidence exists.
