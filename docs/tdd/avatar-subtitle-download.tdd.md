# TDD Evidence — Captioned transparent avatar download

Feature: **Download avatar with subtitles (.webm)** — burns the animated
subtitle cues into a copy of a transparent (VP9-alpha) avatar source while
preserving its alpha channel. Chosen as "option 3" after investigating why
the raw preview-avatar download was neither transparent in MP4 nor
captioned (see investigation in the session: source download is a
byte-for-byte passthrough by design; Azure `subtitleType: "none"`; Dragon
HD voices provide no word boundaries, so no cues exist for them).

## User journeys

1. As a user with a transparent avatar and animated subtitles on (supported
   voice), I want a download that contains both the burned-in animated
   subtitles and the transparent background, so I can drop it into a video
   editor as an overlay.
2. As a user whose browser cannot record VP9 WebM (e.g. Safari, headless
   Firefox), I should not be offered a button that would silently lose
   alpha — the raw source download remains available.
3. As a user with a voice that has no word timing (Azure Dragon HD), no
   captioned button should appear pretending captions will be burned in.

## Feasibility probe (before implementation)

Headless Chromium (Playwright): drew a known VP9-alpha WebM fixture to a
transparent canvas (`clearRect` + `drawImage`), recorded via
`canvas.captureStream` + `MediaRecorder('video/webm;codecs=vp9')`, then
verified the output file directly:

- `ffprobe`: `alpha_mode=1`, VP9 video stream.
- libvpx decode: corner pixel RGBA `(0,0,0,0)`, opaque box `(255,255,255,255)`.

**Result: alpha survives canvas + MediaRecorder VP9 in Chromium**, so a
realtime canvas bake (the codebase's existing bake pattern) is viable.
Firefox 144 headless reports no VP9 `MediaRecorder` support (VP8 only), so
the picker returns `undefined` there and the button stays hidden.

Code review then flagged that codec support alone does not prove
alpha-preserving recording (WebKit can report VP9 yet flatten canvas
alpha — the same pitfall `supportsTransparentAvatarPreview` documents).
The gate was hardened accordingly: `supportsTransparentCaptionedRecording`
requires a Chromium-family user agent (excluding iOS WebKit tokens
CriOS/FxiOS/EdgiOS), `captureStream`, and `AudioContext` on top of the VP9
picker, and the panel additionally requires the existing
`transparencySupported` prop.

### Revision after first local test: deliver MOV, not WebM

Testing the WebM deliverable in DaVinci Resolve rendered it black despite
verified alpha (`alpha_mode=1`; libvpx decode corner RGBA `(0,0,0,0)`) —
Resolve's decoder ignores VP9's alpha sidecar (as does the native ffmpeg
VP9 decoder; only libvpx surfaces it). The deliverable was therefore
changed to **MOV/ProRes 4444**: the bake still records the intermediate
VP9 WebM, then `convertWebmToProResMov` (ffmpeg.wasm, forced libvpx-vp9
decode → `prores_ks` profile 4 → `yuva444p10le` + PCM audio; Opus cannot
be muxed into MOV) converts it. Verified in Chromium against the pinned
0.12.10 core at 640×360 (corner alpha 0, captions pixel-identical) and
against a real 1920×1080 15 s avatar (152 MB MOV in ~65 s, corner alpha
0). ProRes is large and the conversion is slower than realtime at 1080p
(~0.23×); progress and cancellation cover both phases.

### Fringe fix (found by in-app test drive)

The first app-produced MOV showed rainbow speckle at silhouette edges:
edge saturation 15.3 (source WebM: 5.3) with garbage RGB at alpha≈0
(e.g. `(123,124,43)`). Cause: canvas pixels are premultiplied, but the
VP9 encoder unpremultiplies, amplifying 8-bit quantization at
semi-transparent edges into saturated noise that then survives scaling.
Fix: in `drawCaptionedAvatarFrame`, draw a `blur(4px)` copy behind the
sharp frame (`destination-over`) so premultiplied color just outside the
edge is nearby subject color; interiors stay sharp, cost is a ~4 px
alpha feather. Re-measured on the real avatar via the app: saturation
15.3 → 5.9 (source level), speckle gone in extracted frames. Bonus:
clean transparent areas compress far better in ProRes (169 MB → 4.2 MB
for the same 7 s 1080p clip) and conversion is accordingly faster.

Two further in-app findings fixed at the same time: ffmpeg.wasm progress
reports `progress = -time` (µs) for duration-less MediaRecorder WebM,
which froze the UI at 50% — `conversionProgressRatio` now derives the
ratio from event time + job duration; and `downloadVideoFile` revoked
the blob URL after a fixed 1 s, cancelling large MOV downloads in the
embedded Chromium (0 bytes) — the delay now scales with file size
(small files unchanged at 1 s).

## Task → test mapping

| # | Guarantee | Test | Type | Result | Evidence |
|---|-----------|------|------|--------|----------|
| 1 | VP9-only mime picker; never MP4/VP8; tolerant of missing/partial `MediaRecorder` | `lib/videos/avatar-subtitle-download.test.ts: pickTransparentWebmMimeType` (5 tests) | unit | PASS | `npx vitest run lib/videos/avatar-subtitle-download.test.ts` |
| 1b | Alpha-recording gate: Chromium UA only (no Safari/iOS WebKit/Firefox), requires `captureStream` + `AudioContext` + VP9 | `supportsTransparentCaptionedRecording` (6 tests) | unit | PASS | same run |
| 2 | Frame draws clear→avatar→captions, never paints an opaque background; font size matches other bakes (`width * 0.035`) | `drawCaptionedAvatarFrame` (2 tests) | unit | PASS | same run |
| 3 | Bake records VP9 WebM with audio-mix from the avatar, captions timed by the avatar playhead, progress reported, full cleanup (release, mix stop, context close) | `bakeCaptionedTransparentAvatar records…` | unit | PASS | same run |
| 4 | Bake refuses (without fetching the avatar) when VP9 recording is unavailable or cues are empty; constructor failures map to the friendly capability error | 3 tests | unit | PASS | same run |
| 5 | Hidden tab aborts with a keep-tab-open error; caller withdrawal (`isCurrent` false) aborts before recording starts and mid-loop | 2 tests | unit | PASS | same run |
| 5b | Playback-blocked, stalled playhead, >600 s source, and throwing frame draws all reject (never hang) with cleanup | 4 tests | unit | PASS | same run |
| 5c | WebM→ProRes MOV args force libvpx decode (alpha) + `prores_ks` profile 4 + PCM; converter happy path, non-zero exit, mid-encode cancellation, pre-cancelled refusal | `buildProResMovArgs` + `convertWebmToProResMov` (5 tests) | unit | PASS | same run |
| 6 | Panel offers the captioned download only for transparent jobs with cues + alpha-recording support + `transparencySupported`; bake → ProRes conversion → saves `avatar-<id>-subtitles.mov`; raw download retained | `talking-avatar-panel.test.tsx` (14 new tests) | component | PASS | `npx vitest run components/compose/talking-avatar-panel.test.tsx` |
| 7 | Panel shows render progress % (throttled to integer changes), Cancel render aborts via the sequence guard, failures surface as alerts and re-enable, button stays mounted if cues vanish mid-bake, stale/unmounted/double-click renders never save | included in #6 | component | PASS | same run |
| 8 | Compose passes `previewSubtitles ? captionCues : []` + style into the panel | wiring in `app/compose/page.tsx` (TalkingAvatarPanel is mocked in compose tests; contract covered by #6 + `tsc`) | typecheck | PASS | `npx tsc --noEmit` |

## RED → GREEN

- RED: new tests written first failed for the intended reason (module
  missing; button absent — 3 panel tests failed, existing 19 passed).
- GREEN: `lib/videos/avatar-subtitle-download.test.ts` +
  `components/compose/talking-avatar-panel.test.tsx` — 59 passed.
- Regression: full suite `npx vitest run` — **3261 passed, 2 skipped**
  (256 files; one unrelated flake on an earlier pass, green on re-runs).
  `npx tsc --noEmit` clean. ESLint on changed files: 0 errors
  (6 pre-existing warnings in `app/compose/page.tsx`).
- An independent code review (BLOCK: alpha gate proved codec support, not
  alpha preservation) led to the Chromium-only gate in 1b plus the
  stale-abort, hang-proofing, mid-bake button persistence, progress
  throttling, Cancel affordance, and error-path tests above. The Chromium
  probe below was re-run against the updated module with identical
  results (3,562 caption pixels at the active cue, 0 after cue end,
  corner alpha 0).

## Real-browser verification (actual module, bundled with esbuild)

Headless Chromium ran the real `bakeCaptionedTransparentAvatar` over a
640×360 transparent VP9 fixture with an opus tone and bounce-style cues:

- Output: VP9, `alpha_mode=1`, opus audio present.
- Frame at 1.2 s (cue active): corner RGBA `(0,0,0,0)` (still transparent),
  3,562 opaque caption pixels in the caption band, 906 yellow
  active-word pixels. Frame at 2.9 s (cue ended): 0 caption pixels,
  corner still transparent, opaque subject intact.

### HD-voice timing: Azure subtitle file probed, SDK boundaries found instead

The avatar batch API was probed live (HD voice, `subtitleType:
"wordLevel"`, and separately `wordBoundaryEnabled: true` properties):
outputs are always `[result, summary]` — a plain MP4/WebM plus a
summary.json with **no timings**, no subtitle file, no subtitle stream,
and no burned captions. Azure avatar batch simply does not expose timing.

The real-time Speech SDK path does: Dragon HD voices emit exact
`wordBoundary` events when `SpeechServiceResponse_RequestWordBoundary`
is set (verified live: 8/8 words with offsets for Adam HD via the same
`synthesizeWithBoundaries` code `/api/tts` uses). The catalog's
`supportsWordBoundaries: false` on both Dragon HD voices was therefore
wrong and has been removed (`lib/tts/voices.ts`, `lib/tts/providers.ts`
honors an absent flag as supported). `/api/tts` now accepts boundary
requests for HD voices (route test updated), so the existing avatar
captions flow — fetch boundaries with the job's own voice — works for HD
jobs in both publish bakes and the captioned download, with timing from
the same voice model as the avatar audio (the same approximation the
flow already used for neural voices).

Also fixed en passant: the boundaries effect never cleared stale timings
on fetch failure, so a previous job's boundaries could pass the
`previewSubtitles` gate for a later HD job in the same session (the
likely explanation for an earlier Facebook post showing subtitles on an
HD avatar). Failure now clears to `null` for that job. The panel's
no-timing hint remains as a guard for any future unsupported voice.

Verified live in the in-app browser: switched the test job's voice to
Adam Dragon HD, regenerated, `POST /api/tts 200`, captioned button
appeared with no hint, and a cancelled mid-conversion render reset
cleanly (its conversion was contended by a second simultaneous render
in Chrome, so it was cancelled rather than awaited to completion;
conversion itself was verified repeatedly before).

### Superseded by server-side rendering

The in-browser bake above was replaced by a server worker after it
proved too slow under real use (realtime bake + single-threaded wasm
conversion; a 71 s clip contended for ~15 min and died with a laptop
shutdown). Current architecture:

- `avatar_caption_jobs` table (migrate-avatar-captions.mjs) + queue
  (lib/avatar/caption-queue.ts) mirroring the avatar queue's
  fencing/heartbeat/recovery; executed by the existing avatar worker
  loop (`avatar-worker.ts`, max 1 concurrent caption render).
- Worker (lib/avatar/caption-worker.ts): fetches word boundaries with
  the job's own voice via the Speech SDK (Dragon HD included — verified
  live; the avatar batch API exposes no timing data in any variant
  probed: `subtitleType: "wordLevel"` and `wordBoundaryEnabled` both
  return only `result` + `summary`, no subtitle file/stream/burn),
  downloads the source via `stagedFileToTempFile`, renders frames in
  headless Chromium using the bundled `drawCaptionedAvatarFrame` (exact
  preview parity, edge bleed included), and pipes PNGs into native
  ffmpeg (`prores_ks` profile 4 + PCM) before staging the MOV.
- API: POST/GET `/api/avatar/syntheses/[id]/captions`,
  GET/DELETE `/api/avatar/captions/[jobId]`,
  GET `/api/avatar/captions/[jobId]/video` (attachment download).
- UI polls the job and triggers the download on completion; works in
  every browser (no Chromium/UA gate), survives tab close/reload, and a
  completed render is reused idempotently per avatar+style.

Two worker-only bugs were found and fixed during live verification:
tsx-wrapped `page.evaluate` callbacks serialize with a `__name` helper
that does not exist in the page (frame loop moved into the esbuild
bundle entry instead), and file:// pages taint canvas exports (fixed
with `--allow-file-access-from-files`).

Verified end-to-end in the in-app browser against an HD-voice job:
enqueue → server render → completed MOV (ProRes `yuva444p12le` + PCM,
corner alpha 0, captions burned with active-word highlight, smooth
subject-toned edges). The 3100 dev server's embedded Chromium still
fails to *save* large downloads (0 bytes) — a browser-environment
limit; real Chrome downloads fine, and the completed render persists
server-side for re-download.

## Known gaps / limitations

- **Chromium-only by gate:** the button appears only on Chromium-family
  browsers reporting VP9 WebM recording (verified: Chromium; see 1b).
  Firefox's VP9 alpha recording is unverified (headless Firefox reports
  VP8-only), so Firefox users keep the raw transparent download without
  burned captions. Safari/WebKit is excluded by both gates.
- **Compose-only:** `/videos` renders the panel without caption props
  (its avatar mode has no subtitle feature at all), so no captioned
  button there. Published/scheduled avatar jobs also lose the button
  because it requires `avatarReady` (the same state that gates subtitle
  preview); the raw source download remains available for them.
- **HD voices:** Dragon HD voices have no word boundaries, so no cues are
  ever produced and the button stays hidden for them (by design — timing
  cannot be invented). The pre-existing dead subtitle toggle for such
  voices in avatar mode is unchanged (was "option 1" in the investigation,
  not selected).
- **Realtime render + conversion:** the bake plays the avatar once in the
  tab (same as the existing overlay bakes), then ffmpeg.wasm converts to
  ProRes (~0.23× realtime at 1080p measured; 15 s → 152 MB MOV). The tab
  must stay visible; progress % and Cancel cover both phases. Very long
  avatars (up to the 10-minute job cap) will take a long time and produce
  very large MOVs.
- **Raw WebM in DaVinci:** the raw source download remains VP9 WebM,
  which DaVinci renders black (alpha sidecar ignored) — the panel text
  now says so explicitly and points editors to the ProRes download.

## Revision 2026-12-20: ProRes MOV → VP9 WebM (size failure)

Production logs showed every captioned render failing at staging with
"The staged upload has an invalid file size": `prores_ks` profile 4 has
no effective bitrate control (measured locally: `-b:v 12M` produced a
byte-identical file), so 1080p30 runs ~150 Mbps — a ~1-minute avatar
exceeds the 2 GB staging cap (~1.1 GB/min) and the job dies after
rendering. The deliverable is now VP9 WebM with alpha (`libvpx-vp9`,
CRF 30, Opus audio; verified `alpha_mode=1` and ~1.4 MB for a 3 s 720p
synthetic clip vs 52 MB for the same clip in ProRes). Tradeoff: older
DaVinci Resolve ignores VP9 alpha (the original reason for choosing
ProRes) — the panel copy now says so. Legacy completed MOV jobs remain
downloadable: the video route derives content type/extension from the
stored blob URL.
