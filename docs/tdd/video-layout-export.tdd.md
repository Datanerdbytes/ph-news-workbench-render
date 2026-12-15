# TDD evidence: Video layout and export

**Source plan:** Approved inline `/ecc:plan` conversation (no PRD artifact).
**Date:** 2026-12-15
**Related document:** [Compose video editor implementation and prior TDD](compose-video-editor-final.tdd.md)

## User journeys

- As an editor, I want to move and resize A-roll, avatar, and B-roll so I can compose custom layouts.
- As a vertical-video creator, I want a one-click avatar-over-B-roll layout without distorted media.
- As an editor, I want undo, reload recovery, and MP4 export to preserve the preview.

## RED evidence

Baseline: `npm test -- --run lib/videos/composition.test.ts lib/videos/edits.test.ts lib/videos/edit-history.test.ts lib/videos/project-storage.test.ts lib/videos/bake.test.ts components/compose/video-editor/video-editor.test.tsx app/compose/page.test.tsx` → **7 files, 231 tests passed**.

New regression run (same target, minus unchanged `edits.test.ts`) → **14 failed**:
- 5 missing shared geometry helpers
- 2 missing video-geometry history comparisons/coalescing
- 1 missing A-roll snapshot placement
- 3 missing editor interactions
- 1 plain-frame export rejection and 1 missing placed-A-roll rendering
- 1 missing avatar export input (after correcting fixture to include draft text)

Compose-specific proof: `npm test -- --run app/compose/page.test.tsx -t "includes the avatar"` → **1 failed**, assertion showed `avatarUrl` missing from bake options.

Pre-commit typecheck independently produced compile-time RED: missing exports from `composition.ts` and A-roll placement fields on `ARollClip`.

## GREEN evidence

- `npm test -- --run lib/videos/composition.test.ts lib/videos/edit-history.test.ts lib/videos/project-storage.test.ts lib/videos/use-video-project-draft.test.tsx lib/videos/bake.test.ts components/compose/video-editor/video-editor.test.tsx app/compose/page.test.tsx` → **7 files, 214 tests passed**.
- `npm test` → **255 files, 3,213 passed, 2 skipped** after the independent review and browser-discovered fixes. The earlier implementation checkpoint also passed its full-suite pre-commit run.
- `npm run typecheck` → **passed**.
- `npm run lint` → **0 errors, 69 warnings** (existing warnings across the repository).
- `BETTER_AUTH_URL=http://localhost:3100 PLAYWRIGHT_BASE_URL=http://localhost:3100 npm run test:e2e:local -- --project=authenticated e2e/compose-video-editor.spec.ts` → **3 passed** (auth setup plus two browser journeys on the isolated worktree server).
- Implementation checkpoint: `535eb8c feat: add freeform video layouts and fix editor export`, verified on `Datanerdbytes/main`.
- The RED-only checkpoint could not be committed: the pre-commit typecheck expected the missing production APIs, and bypassing hooks was not permitted. RED output is preserved here instead; GREEN was committed normally.

### Test specification

| # | What is guaranteed | Test file or command | Test type | Result |
|---|---|---|---|---|
| 1 | Normalized video placement supports movement, aspect-preserving resizing, fitting, and portrait avatar conversion | `lib/videos/composition.test.ts` | unit | PASS |
| 2 | Avatar-over-B-roll fits both sources within separate vertical halves, including square sources | `lib/videos/composition.test.ts:keeps square and tall sources inside their vertical stack halves` | unit | PASS |
| 3 | A-roll and B-roll placement participates in undo/redo and gesture coalescing | `lib/videos/edit-history.test.ts` | unit | PASS |
| 4 | A-roll and avatar placements round-trip through draft persistence | `lib/videos/project-storage.test.ts`, `lib/videos/use-video-project-draft.test.tsx` | integration | PASS |
| 5 | A-roll placement and plain-frame export bake without distortion or an animation-preset error | `lib/videos/bake.test.ts` | unit/integration | PASS |
| 6 | Editor supports direct A-roll dragging, avatar resizing, portrait geometry, and stack preset | `components/compose/video-editor/video-editor.test.tsx` | component | PASS |
| 7 | Compose export passes avatar URL/placement and current audio settings | `app/compose/page.test.tsx:includes the avatar, placement, captions, and audio settings in editor export` | integration | PASS |
| 8 | Real Chromium moves/undoes A-roll, resizes B-roll, and downloads a plain portrait export | `e2e/compose-video-editor.spec.ts` | E2E | PASS |
| 9 | Real Chromium preserves native avatar proportions, resizes, stacks without overlap, and exports the composite | `e2e/compose-video-editor.spec.ts:avatar keeps its proportions, moves, resizes, stacks, and exports` | E2E | PASS |
| 10 | Avatar placement participates in the same undo/redo snapshot as B-roll | `lib/videos/edit-history.test.ts:tracks avatar placement in the timeline document`, browser avatar journey | unit + E2E | PASS |
| 11 | Distinct pointer and keyboard gestures remain separate undo steps | `lib/videos/edit-history.test.ts:does not merge separate pointer gestures into one undo step`, browser B-roll journey | unit + E2E | PASS |
| 12 | Resize handles stay inside the preview clip and resizing does not snap off-frame layers to full-frame | `lib/videos/composition.test.ts:resizes unbounded footage without snapping it to full-frame`, browser B-roll journey | unit + E2E | PASS |
| 13 | Selected layers do not change preview/export stacking and editing locks during export | `components/compose/video-editor/video-editor.test.tsx` | component | PASS |
| 14 | Restored B-roll URLs, legacy trims, oversized crop rectangles, and avatar placements survive recovery | `app/compose/page.test.tsx:restores a saved video project`, `lib/videos/project-storage.test.ts` | integration | PASS |
| 15 | Trimmed and repositioned A-roll uses the compositor rather than the trim-only stream-copy path | `lib/videos/edits.test.ts:requires a real bake when a trimmed clip has custom A-roll geometry` | unit | PASS |

## Review fixes

The independent geometry/export and interaction/persistence reviews found concrete edge cases beyond the initial green tests. Fixes now cover trim-only export classification, raw-snapshot B-roll recovery, legacy trim/oversized placement recovery, selected-layer z-order, avatar history, pointer/keyboard gesture boundaries, export locking, off-frame resizing, oversized bounded movement, and the browser-discovered clipped resize-handle target.

## Coverage and known gaps

The repository has no configured coverage provider or coverage script. The attempted command failed because `@vitest/coverage-v8` is not installed; no dependency was added. Therefore a numeric 80% coverage claim is not made. The focused behavior tests and real browser journeys above pass.

Avatar E2E uses a completed-job fixture and the local 64×64 MP4, not a billable avatar-generation provider. Export is verified through a browser download and bake-input assertions; it is not a pixel-by-pixel decoder comparison of the final MP4. The screenshot `test-results/avatar-vertical-stack.png` was visually checked: black regions are expected letterboxing around the square fixture, not stretched content or layer overlap.
