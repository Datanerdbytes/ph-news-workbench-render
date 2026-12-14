# Compose Video Editor — MVP gap analysis and phased plan

Status: **implemented through Phase 4** (see evidence below). Spec §1 required
assessment and approval before code; each phase then proceeded RED → GREEN.

Evidence: `docs/tdd/compose-video-editor-final.tdd.md` (all phases),
`docs/tdd/compose-video-editor-phase-1a.tdd.md`, `docs/tdd/compose-video-editor-undo-redo.tdd.md`.

Spec source: user-supplied "Build a Lightweight Video Editor Inside the Compose
Workflow" (attached 2026-12-13).

## 1. What already exists (verified by reading the code)

Entry point: `app/compose/page.tsx:3148` (`Edit video` button) → `editorOpen`
(`:277`) → `<VideoEditor>` (`:3243`).

| Layer | File | What it does today |
|---|---|---|
| Model | `lib/videos/edits.ts` | `EditorTimeline = { aRoll, bRoll[], texts[] }`. A-roll is **one clip with one trim range**. |
| Bake/preview | `lib/videos/bake.ts` (30 KB) | Browser-only canvas + `MediaRecorder` bake. `aspectRatio: 'source' \| '16:9'`. |
| Editor UI | `components/compose/video-editor/` | Modal, 3 tracks, playhead, trim, B-roll, text, caption/avatar preview layers. |
| History | `lib/videos/edit-history.ts` (new, uncommitted) | Snapshot undo/redo, 50 steps. |
| Storage | `lib/storage.ts`, `lib/reels/browser-normalize.ts` | Existing staged-blob + normalize pipeline. |

## 2. Gap against §12 acceptance criteria

| # | Criterion | State | Gap |
|---|---|---|---|
| 1 | Dedicated **full-screen** editor | ⚠️ Partial | `max-w-6xl` modal (`video-editor.tsx:290`), not full-screen |
| 2 | Preview + trim | ✅ Done | — |
| 3 | **Split, remove, reorder segments** | ❌ Missing | Model has a single `trim`; no segment array anywhere |
| 4 | Text overlays add/edit/position/time | ⚠️ Partial | Has text, start/end, x/y, fontScale, color. **Missing** font family, background color, alignment, shadow/outline, stacking control |
| 5 | Video overlays position/resize/time | ⚠️ Partial | B-roll is **full-frame only** (`activeBRollAt` returns one clip), no PiP x/y/width, no layer order, one at a time |
| 6 | Timeline represents sequence | ⚠️ Partial | 3 tracks, but cannot show multiple A-roll segments |
| 7 | **Aspect presets 9:16 / 1:1 / 16:9 / 4:5** | ❌ Missing | Model has no aspect field; bake knows only `source`/`16:9`; no UI selector |
| 8 | Preview matches export | ⚠️ Partial | Matches by construction (both browser), but no aspect switching to test |
| 9 | Export MP4 | ⚠️ Partial | `MediaRecorder` + `pickMimeType()` — prefers `video/mp4`, **falls back to WebM**; realtime capture, not an encode |
| 10 | Saved to existing media storage | ⚠️ Unverified | Bake returns a `File`; publish path reuses storage — needs end-to-end confirmation |
| 11 | Available in Compose | ✅ Done | `onChange` → attached to post |
| 12 | Drafts/captions/scheduling intact | ✅ Done | Untouched by the editor |
| 13 | Reliability | ⚠️ Partial | Undo/redo done; **no editor-project autosave**, no export retry surface |

**Honest summary:** Phase 1 is ~60% done, Phase 2 ~40%, Phase 3 ~30%, Phase 4 ~15%.

## 3. The one risky decision up front

`lib/videos/edits.ts` is explicitly marked **`LOCKED SHARED CONTRACT`**. Criteria #3
(split/remove/reorder) and #7 (aspect presets) both require changing that contract.

`aRoll: ARollClip` → `aRoll: { segments: ARollSegment[] }` ripples into:

- `lib/videos/bake.ts` (29991 B) — timeline playback, per-frame active segment
- `components/compose/video-editor/video-timeline.tsx` (27433 B) — track rendering, drag
- `lib/videos/edit-history.ts` — equality now walks segments
- `video-editor.test.tsx`, `video-timeline.test.tsx`, `bake.test.ts`, `edits.test.ts`
- `app/compose/page.tsx` — persisted draft shape, if drafts store a timeline

This is a deliberate contract migration, not a patch. It should be its own phase with
a compatibility shim (`aRoll.trim` → one segment) so existing drafts keep loading.

## 4. Architecture recommendation

Keep the current shape; do not introduce FFmpeg.

- **Preview (browser):** HTML5 `<video>` + canvas, as today. Already matches export
  because both paths share `bake.ts`.
- **Export (browser, `MediaRecorder`):** retain. It is realtime-capped, but it is the
  only path that guarantees preview/export parity without a server renderer, and it
  needs no new infrastructure.
- **Reject for MVP:** server-side FFmpeg. It would require a render worker, job queue,
  temp-file lifecycle, and a parity test between two renderers — directly against
  §7's "select the simplest reliable architecture" and §13's "do not overengineer".
- **Known cost of that choice:** exports are realtime (a 5:56 clip takes ~6 min),
  and MP4 depends on `MediaRecorder` support (Safari/Chrome yes; fallback WebM).
  Document it; revisit only if measurement shows it is unacceptable.

## 5. Phased plan

### Phase 1a — Full-screen editor (small, low risk) — **DONE 2026-12-13**
- Full-viewport editor shell replacing the `max-w-6xl` modal; Back-to-Compose in header.
- Aspect ratio selector (9:16 / 1:1 / 16:9 / 4:5) + fit/fill, in **preview only**;
  frame state is local to the editor so the locked contract is untouched.
- Deliverable: visible UI change, aspect switch works in preview, no model break.
- Evidence: `docs/tdd/compose-video-editor-phase-1a.tdd.md`

### Phase 1b — A-roll segments (contract migration)
- `edits.ts`: `aRoll.segments: ARollSegment[]` + `aRoll.trim` compatibility shim.
- Split at playhead, delete selected segment, drag-reorder.
- Update bake/timeline/history/tests. Draft migration test with a legacy timeline.
- Deliverable: criteria #3 satisfied.

### Phase 2 — Overlay depth
- Text: font family, background color, alignment, shadow/outline, stacking.
- B-roll: PiP `x/y/width`, layer order, allow overlapping clips.
- Deliverable: criteria #4, #5, #6 satisfied.

### Phase 3 — Export and integration
- Aspect-aware bake output; explicit MP4-vs-WebM labelling; progress + retry.
- Confirm baked `File` reaches existing media storage and the Compose post.
- Deliverable: criteria #8, #9, #10 satisfied.

### Phase 4 — Polish
- Editor-project autosave/restore; unsaved-changes confirm; perf and browser matrix;
  E2E Compose → editor → publish.
- Undo/redo already done (uncommitted).

## 6. Recommendation

Start with **Phase 1a**. It produces the visible change your screenshot shows missing,
carries no contract risk, and is independently testable. Phase 1b is where the real
work and the real risk live, and it deserves its own approval once 1a is reviewed.
