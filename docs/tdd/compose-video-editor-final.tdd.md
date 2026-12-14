# TDD evidence — Compose video editor (all phases)

Source plan: `docs/plans/video-editor-mvp.md` + user-supplied spec "Build a
Lightweight Video Editor Inside the Compose Workflow", approved 2026-12-13.

Final state: **249 test files, 3134 passed / 2 skipped**, `tsc --noEmit` clean.

## Commits

| Commit | Phase | What landed |
|---|---|---|
| `3a5d9f7` | 1b model | A-roll segment model with split/remove/reorder |
| `964dfd4` | 1b timeline+bake | Segment split/remove/reorder in timeline + bake |
| `4ff0b26` | 1a + integration | Full-screen editor and segment-aware publish |
| `866cd47` | fix | Map overlay timeline drags across segments |
| `36bcf61` | 2 | Overlay depth — PiP, text styling, layer order |
| `4cd7efc` | 3 | Export parity — frame-aware bake output |
| `4a1b5db` | 3 | In-editor export with progress, format label, retry |
| `b3f0d7a` | 4 | Polish — discard guard, frame persistence, E2E |

## Phase 1a — Full-screen editor + aspect presets

Evidence: `docs/tdd/compose-video-editor-phase-1a.tdd.md`

- Full-viewport editor with Back to Compose, four aspect presets (9:16/1:1/16:9/4:5),
  fit/fill, locked controls during render.
- Frame math (`lib/videos/frame.ts`) is pure and tested: preset catalogue,
  ratio math, fit mapping, frame sizing, degenerate inputs.
- 22 new tests covering toolbar state, preview wiring, locked state, and the
  preview-only guarantee.

## Phase 1b — A-roll segments (split/remove/reorder)

RED: 27/29 new tests failed before implementation (`resolveSegments`,
`segmentAtTimelineTime`, `timelineToSource`, `splitSegmentAt`, `removeSegment`,
`moveSegment` undefined); typecheck failed on missing exports.

GREEN: model + editor 145/145; bake+compose 155/155; full suite 246 files /
3085 passed; tsc clean.

Guarantees:
- `resolveSegments` resolves ordered segments from either shape (legacy trim →
  one segment; no edits → full source), clamps into source, drops empty/inverted.
- `timelineToSource` / `segmentAtTimelineTime` drive seeks across boundaries.
- `splitSegmentAt` / `removeSegment` / `moveSegment` cut, delete, reorder.
- `timelineDuration` sums segment lengths; `isTrimOnly` stays true only for a
  single contiguous sub-range so the ffmpeg fast-path is correct.
- One legacy test (zero-length trim) updated to match the unified "degenerate =
  no cut" rule already used by `clampTrim`.

## Phase 2 — Overlay depth (PiP, text styling, layer order)

RED: PiP preview tests, B-roll play/pause test, text-style history test, and
split-segment timeline tests all failed before implementation.

GREEN: full suite 247 files / 3111 passed; tsc clean.

Guarantees:
- Text overlays: font family picker (System/Serif/Mono/Bold), background color,
  alignment (left/center/right), bring-forward/send-backward. Preview and bake
  both honor the new optional `TextOverlay` fields. History equality compares
  `fontFamily`, `backgroundColor`, `align`.
- Video overlays (B-roll): normalized x/y center + width/height PiP placement
  with sliders, full-frame toggle, layer reorder. Preview renders every active
  overlapping clip at its placement rect; bake composites them bottom-to-top
  with per-clip cover-crop. Legacy full-frame clips keep their original behavior.
- B-roll preview elements mirror play/pause with the timeline.
- Timeline: overlay bars and drags map through `sourceToTimeline`/`timelineToSource`
  so split/reordered A-roll keeps correct overlay timing.

## Phase 3 — Export parity + in-editor export

RED: `bakeOutputSize` tests failed (function undefined); frame canvas/fit/fill
and the Compose frame-export integration test added and verified.

GREEN: full suite 248 files / 3125 passed; tsc clean.

Guarantees:
- `bakeOutputSize` resolves canvas dimensions from an explicit frame preset
  (9:16 → 1080x1920, 1:1 → 1080x1080, etc.) regardless of source aspect.
- `drawFootage` honors fit (contain/letterbox) vs fill (cover/crop).
- `bakeAndFinalizeVideo` preserves frame dimensions (lossless MP4 remux, no
  re-crop) when an explicit frame is set.
- `VideoEditor` accepts controlled `frame`/`onFrameChange` props; Compose owns
  the frame state and passes it into every `bakeAndFinalizeVideo` call,
  replacing the hard-coded `aspectRatio:'16:9'`.
- In-editor export: `exportFormatLabel` maps the recorded container
  (MediaRecorder MP4-first with WebM fallback) to a short label; the Export
  button disables + shows live percentage while rendering and surfaces failures
  via `role="alert"` with the same button acting as retry. Compose owns the
  export lifecycle: sequence-scoped progress, concurrent-render guard, and
  `downloadVideoFile` delivery.

## Phase 4 — Polish (discard guard, frame persistence, E2E)

RED: discard-guard tests failed (no confirm); frame-storage tests failed
(module absent).

GREEN: full suite 249 files / 3134 passed; tsc clean.

Guarantees:
- Unsaved-changes confirmation: explicit Remove/Clear video actions confirm
  before discarding edits; the programmatic post-publish reset stays silent.
  Declining keeps the video and edits.
- Frame persistence: the chosen aspect preset + fit is stored in localStorage
  and restored on mount. `loadStoredFrame`/`saveStoredFrame` are pure,
  storage-failure-safe (quota/private-mode no-op), and validate the preset/fit.
- E2E: `compose-video-editor.spec.ts` drives the real browser through attach →
  full-screen editor → aspect/fit switch → tracks → Back to Compose. Parses
  and registers correctly; requires the seeded E2E auth fixture to run.

## Known limitations (deferred)

- **Full project recovery**: the timeline holds `File` objects and blob URLs
  that cannot survive a page reload — only the frame is persisted. True project
  recovery would need IndexedDB + re-staging, beyond MVP scope.
- **E2E run**: the spec cannot execute locally without the seeded auth fixture;
  it will run in CI where the DB is seeded.
- **Export is realtime-capped**: the bake is a MediaRecorder capture, so a 5:56
  clip takes ~6 min. Documented tradeoff for preview/export parity without a
  server renderer.
