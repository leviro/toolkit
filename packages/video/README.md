# @leviro/toolkit-video

Zero-UI video toolkit for Browser + Node: **pure FFmpeg argument builders**
(mute, trim, convert) with whitelist validation, **browser media-tier limits**
ported from Toolbay, and two engine-injected runners — `/node-ffmpeg`
(external FFmpeg binary, `spawn` with `shell: false`, never a shell) and
`/browser-ffmpeg` (wrapper around a caller-supplied `@ffmpeg/ffmpeg` instance
with self-hosted core URLs). **No FFmpeg binary and no GPL WASM core ship
with or install alongside this package.**

Extracted from Leviro Toolbay under the owner relicensing authorization
recorded in [PROVENANCE.md](../../PROVENANCE.md). Part of the
[Leviro Toolkit](../../README.md).

## Install

```sh
npm install @leviro/toolkit-video
# browser runner only:
npm install @ffmpeg/ffmpeg   # optional peer, >=0.12 <0.13
```

## Subpaths

```ts
import {
  muteVideo,
  trimVideo,
  convertVideo,
  mediaTier,
  maxInputBytes,
} from '@leviro/toolkit-video';
import { createNodeFfmpegRunner } from '@leviro/toolkit-video/node-ffmpeg';
import { createBrowserFfmpegRunner, readDeviceHints } from '@leviro/toolkit-video/browser-ffmpeg';
import { manifest } from '@leviro/toolkit-video/manifest';
```

## Builders (pure — no I/O, spawns nothing)

```ts
// Toolbay MuteVideo parity: ['-i', in, '-an', '-c:v', 'copy', out].
muteVideo();

// Re-encode by default (frame-accurate). copy:true accepts keyframe-snapped
// cuts — video stream-copy snaps to keyframes, which can be a second away.
trimVideo({ startSec: 2, endSec: 10 });

// Toolbay VideoConverter parity: mp4 → libx264 veryfast + CRF table + aac +
// +faststart; webm → libvpx-vp9 CRF mode (-b:v 0 -crf N -cpu-used 5
// -row-mt 1) + libopus. Quality tiers: high/medium/low → CRF 20/26/32 (mp4),
// 28/34/40 (webm).
convertVideo({ format: 'webm', quality: 'high', maxHeightPx: 720 });
```

`convertVideo` options: `format` (`mp4`|`webm`, required), `quality`,
`maxHeightPx` (integer 144..4320, builds the `scale` filter from a validated
integer), `videoBitrateKbps` (switches to ABR mode, replaces the CRF tier),
`audioBitrateKbps` (defaults 128k mp4 / 96k webm).

The builders interoperate with `@leviro/toolkit-audio` plans and runners —
the `FfmpegPlan`/`FfmpegRunner` contracts are structural, so no dependency
between the two packages is needed.

## Runners

### Node — `/node-ffmpeg`

```ts
import { createNodeFfmpegRunner } from '@leviro/toolkit-video/node-ffmpeg';

// Levix passes its checksum-pinned FFMPEG_PATH; the binary is the CALLER's
// responsibility (its GPL/LGPL obligations travel with it, not with this MIT
// package).
const runner = createNodeFfmpegRunner({ ffmpegPath: process.env.FFMPEG_PATH ?? 'ffmpeg' });
const bytes = await runner.run({
  plan: convertVideo({ format: 'webm' }),
  input: fileBytes,
  inputExt: 'mp4',
  signal: controller.signal,
  onProgress: (e) => render(e.completed),
});
```

Security model: `spawn(path, args, { shell: false })` — no shell anywhere;
temp directories and file names are runner-generated (`randomBytes`), never
caller strings; `inputExt`/`outputExt` validated to `/^[A-Za-z0-9]{1,5}$/`;
input size checked before the temp write, output size before the read; stderr
capped at 64 KB with a control-character-stripped tail in errors.

Cancellation honesty (the Toolbay `useFfmpeg.ts` finding): a timeout never
interrupts the engine by itself. Abort (and timeout — it composes into the
same signal) sends SIGTERM, then SIGKILL after `killGraceMs` (default 2 s).
The kill is asynchronous; the promise settles when the process has exited.

### Browser — `/browser-ffmpeg`

```ts
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { createBrowserFfmpegRunner, readDeviceHints } from '@leviro/toolkit-video/browser-ffmpeg';
import { maxInputBytes } from '@leviro/toolkit-video';

const ffmpeg = new FFmpeg();
// SELF-HOSTED core URLs — no CDN (the core is GPL-2.0; caller's obligation).
await ffmpeg.load({ coreURL: '/ffmpeg/ffmpeg-core.js', wasmURL: '/ffmpeg/ffmpeg-core.wasm' });

const runner = createBrowserFfmpegRunner({
  ffmpeg,
  defaults: { maxInputBytes: maxInputBytes(readDeviceHints()) },
});
```

The wrapper adds what Toolbay's `useFfmpeg` learned the hard way: token/
extension validation, runner-generated virtual-FS names, input/output caps
checked before the work / before the read (exceeding a WASM heap does not
fail gracefully — it kills the tab), and cancellation by `terminate()` — the
only reliable interrupt for an in-flight WASM transcode. **A terminated
instance is not reusable**; the next run pays the load cost again.

### Media tiers

`mediaTier(hints)` / `maxInputBytes(hints)` — Toolbay's numbers, verbatim:
250 MB desktop (`full`), 75 MB phones/low-memory (`reduced`), 0 without
WebAssembly (`unsupported`). `deviceMemoryGb` absence means "unknown", never
"plenty" — it only ever lowers the limit.

## Limits & errors

Same discipline as the rest of the toolkit: validated ranges → typed
`ToolkitError` (`INVALID_INPUT`, `LIMIT_EXCEEDED`, `ENGINE_MISSING`,
`ABORTED`, `TIMEOUT`, `PROCESSING_FAILED`). Runner defaults: 250 MB input /
512 MB output (node), 75 MB input / 250 MB output (browser) — override per
runner or per call.

## Limitations (stated, not hidden)

- The `/browser-ffmpeg` wrapper is contract-verified against a structural
  fake in the test suite; the real WASM engine runs only in a real browser
  and is verified by the consumer. The `/node-ffmpeg` runner IS verified
  against a real FFmpeg binary in the test suite (skipped when none exists).
- Single-threaded WASM core: no SharedArrayBuffer, no COOP/COEP needed —
  but also no multi-core speed.
- `avi`/`mkv`/`mov` containers are not in the convert whitelist (Toolbay
  shipped mp4/webm only); stream-copy operations preserve any input
  container the engine can read.
- Android: unverified until real-device evidence exists.
