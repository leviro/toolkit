# @leviro/toolkit-video

Zero-UI video toolkit for Browser + Node: **pure FFmpeg argument builders**
(mute, trim, convert) with whitelist validation, **browser media-tier
limits**, and two engine-injected runners — `/node-ffmpeg`
(external FFmpeg binary, `spawn` with `shell: false`, never a shell) and
`/browser-ffmpeg` (wrapper around a caller-supplied `@ffmpeg/ffmpeg` instance
with self-hosted core URLs). **No FFmpeg binary and no GPL WASM core ship
with or install alongside this package.**

Part of the [Leviro Toolkit](../../README.md).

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
// Stream-copy mute: ['-i', in, '-an', '-c:v', 'copy', out].
muteVideo();

// Input seek (`-ss`/`-to` before `-i`), re-encoded by default (frame-accurate).
// `copy: true` accepts keyframe-snapped cuts (cannot combine with format/quality/maxHeightPx).
trimVideo({ startSec: 2, endSec: 10 });

// Convert: mp4 → libx264 veryfast + CRF table + aac +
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

// Pass the caller's FFMPEG_PATH; the external binary is the caller's
// responsibility (any GPL/LGPL obligations travel with it, not this MIT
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
caller strings; `inputExt`/`outputExt` validated to `/^[A-Za-z0-9]{1,5}$/`
(and conflicting `outputExt` vs `plan.outputExt` is rejected); input size is
checked before the temp write; output size injects `-fs <maxOutputBytes + 1>`
before the output path (omitted at `Number.MAX_SAFE_INTEGER`) so any `-fs`-triggered
stop exceeds the cap, then opens the output once with `O_RDONLY | O_NOFOLLOW`,
verifies a regular non-empty file via `fh.stat()`, and reads bounded chunks up
to `maxOutputBytes` into a single `Uint8Array` (note: FFmpeg muxer
buffering/trailers can still exceed `-fs` on disk before the handle check
rejects it); stderr keeps a rolling 64 KB tail with control characters stripped
in errors.

Cancellation honesty: a timeout never
interrupts the engine by itself. Abort (and timeout — it composes into the
same signal) sends SIGTERM, then SIGKILL after `killGraceMs` (default 2 s).
The kill is asynchronous; the promise settles once the process exits and
temp directory cleanup is awaited.

### Browser — `/browser-ffmpeg`

```ts
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { createBrowserFfmpegRunner, readDeviceHints } from '@leviro/toolkit-video/browser-ffmpeg';
import { maxInputBytes } from '@leviro/toolkit-video';

const ffmpeg = new FFmpeg();
const runner = createBrowserFfmpegRunner({
  ffmpeg,
  // SELF-HOSTED core URLs — no CDN (caller satisfies core obligations).
  loadConfig: { coreURL: '/ffmpeg/ffmpeg-core.js', wasmURL: '/ffmpeg/ffmpeg-core.wasm' },
  defaults: { maxInputBytes: maxInputBytes(readDeviceHints()) },
});
```

Lifecycle & concurrency model:

- **Serialized per runner:** operations on one `createBrowserFfmpegRunner`
  instance run one at a time in FIFO order so concurrent calls cannot
  overwrite, delete, or terminate each other's virtual files or worker.
  Queued runs honor their own `AbortSignal`/`timeoutMs` without disturbing
  the active run. Distinct runner instances remain independent.
- **Recovery & reload:** failed `load()` is not cached (the next run retries
  initialization). Pre-loaded instances (`ffmpeg.loaded === true`) skip
  redundant `load()`, and externally or internally terminated instances
  (`ffmpeg.loaded === false` or after `terminate()`) reload on the next run;
  stale load generations are invalidated so late-resolving old loads cannot
  skip reload.
- **Output & progress:** injects `-fs <maxOutputBytes + 1>` before the output
  path (omitted at `Number.MAX_SAFE_INTEGER`), rejects non-zero/non-numeric
  exit codes without reading output, deletes stale output names before `exec`,
  and verifies non-empty output and `bytes.byteLength <= maxOutputBytes` before
  returning. Note that `ffmpeg.readFile()` may still allocate output bytes in
  browser memory before the post-read check runs. If the peer exposes
  `on('progress', ...)` / `off(...)`, progress events are forwarded and the
  listener is always removed in `finally`.

### Media tiers

`mediaTier(hints)` / `maxInputBytes(hints)`:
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
  and requires manual consumer verification with a self-hosted `@ffmpeg/ffmpeg`
  core. The `/node-ffmpeg` runner is verified against a real FFmpeg binary in
  the test suite (set `REQUIRE_REAL_FFMPEG=1` to fail instead of skipping when
  `ffmpeg` is absent).
- Single-threaded WASM core: no SharedArrayBuffer, no COOP/COEP needed —
  but also no multi-core speed.
- `avi`/`mkv`/`mov` containers are not in the convert whitelist; stream-copy operations preserve any input
  container the engine can read.
- Android: unverified until real-device evidence exists.
