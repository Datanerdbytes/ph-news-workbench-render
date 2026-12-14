# TDD evidence — compose video editor: Phase 1a (full-screen workspace + aspect presets)

Source plan: `docs/plans/video-editor-mvp.md` → Phase 1a, approved 2026-12-13.

## Scope

Phase 1a was deliberately narrow: visible shell change and preview-only framing.
No change to `lib/videos/edits.ts` (LOCKED SHARED CONTRACT), `lib/videos/bake.ts`,
or the draft shape. Persisting the frame and making the bake honour it is Phase 3.

## User journeys

1. As an editor, I want the editor to occupy the whole workspace so the preview
   and timeline are not cramped inside a small card.
2. As an editor, I want to pick the social format I am publishing to and see the
   framing change immediately, so I know what will be cropped before publishing.
3. As an editor, I want Fit vs Fill so I can choose between letterboxing and
   cropping the source footage.

## Task report

| Step | Command | Result |
|---|---|---|
| RED — frame model | `npx vitest run lib/videos/frame.test.ts` | FAIL: module `./frame` does not resolve |
| RED — editor shell/frame | `npx vitest run components/compose/video-editor/video-editor.test.tsx` | FAIL 8/8 new tests (no aspect buttons, panel still `max-w-6xl`) |
| GREEN — targeted | `npx vitest run lib/videos/frame.test.ts components/compose/video-editor/` | PASS 65/65 |
| Regression | `npx vitest run` | PASS 245 files, 3055 passed / 2 skipped |
| Types | `npx tsc --noEmit` | PASS (exit 0) |
| Lint | `npx eslint <changed files>` | PASS (no output) |

## Test specification

| # | What is guaranteed | Test file: name | Type | Result |
|---|---|---|---|---|
| 1 | The four MVP presets ship with their export dimensions | `lib/videos/frame.test.ts:exposes the four MVP presets…` | unit | PASS |
| 2 | Each preset has a UI label | `…:labels each preset for the UI` | unit | PASS |
| 3 | An unknown/stale preset id falls back to the default | `…:falls back to the default preset for an unknown id` | unit | PASS |
| 4 | Preset ratio equals width / height | `…:derives the width over height ratio` | unit | PASS |
| 5 | Every preset's ratio matches its pixel dimensions | `…:keeps every preset ratio consistent…` | unit | PASS |
| 6 | Default frame is landscape + fit | `…:starts at landscape 16:9 using fit` | unit | PASS |
| 7 | Fit maps to contain, fill maps to cover | `…:maps fit to contain and fill to cover` | unit | PASS |
| 8 | A wide area is height-constrained | `…:fills the height when the area is wider…` | unit | PASS |
| 9 | A tall area is width-constrained | `…:fills the width when the area is taller…` | unit | PASS |
| 10 | An exactly-matching area is unchanged | `…:keeps the exact size when the area already matches` | unit | PASS |
| 11 | The box never exceeds the area and keeps its ratio, for all presets × 3 areas | `…:never exceeds either available dimension` | unit | PASS |
| 12 | Zero-sized or unmeasured areas collapse to 0×0 | `…:collapses to zero for a zero-sized…` | unit | PASS |
| 13 | Zero, negative, and NaN ratios collapse to 0×0 | `…:collapses to zero for an invalid ratio` | unit | PASS |
| 14 | Non-finite area dimensions are rejected | `…:ignores non-finite available dimensions` | unit | PASS |
| 15 | The editor is a full-viewport panel, not a capped modal | `video-editor.test.tsx:opens as a full-screen workspace…` | component | PASS |
| 16 | "Back to Compose" closes the editor | `…:offers a Back to Compose action…` | component | PASS |
| 17 | All four presets render, landscape selected by default | `…:renders the four social aspect presets…` | component | PASS |
| 18 | Choosing a preset updates the preview frame ratio | `…:switches the preview frame to the chosen aspect ratio` | component | PASS |
| 19 | Choosing a preset does **not** touch the timeline or undo stack | `…:does not write the aspect ratio into the timeline` | component | PASS |
| 20 | Default Fit letterboxes (`object-contain`) | `…:defaults to fit, which letterboxes…` | component | PASS |
| 21 | Fill crops (`object-cover`) | `…:crops the footage when fill is selected` | component | PASS |
| 22 | Aspect, fit, and Back are all locked while baking | `…:keeps aspect and fit controls locked while baking` | component | PASS |

## Coverage and known gaps

- Covered: preset catalogue, ratio math, fit mapping, frame sizing math, toolbar
  state, preview wiring, locked state, and the preview-only guarantee (#19).
- **Not covered / deferred to Phase 3:** the frame is not persisted; the bake still
  emits `source` or `16:9`, so a 9:16 preview does not yet produce a 9:16 MP4.
  This is intentional and is the head of the Phase 3 backlog.
- **Not changed:** `edits.ts`, `bake.ts`, `app/compose/page.tsx`, draft shape.

## Known limitations

- The frame is session-local: it survives closing and reopening the editor while
  the compose page stays mounted, but not a page reload.
- On a very narrow window the wide presets are height-limited first, which is
  correct; the desktop layout is the primary target per the spec.
- Cmd/Ctrl+Z is unchanged from the undo/redo work: text drags coalesce, typing
  still commits one entry per keystroke.
