# TDD evidence: Video layout and export

**Source plan:** Approved inline `/ecc:plan` conversation (no PRD artifact).
**Date:** 2026-12-15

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

Pending implementation.

## Coverage and known gaps

Coverage provider/script is not currently configured. Browser E2E will be reported separately from unit/integration results.
