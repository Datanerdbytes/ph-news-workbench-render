# TDD evidence — compose video editor: undo/redo

Source plan: none. The referenced feature list was not available in this session,
so the scope below was derived from the existing implementation during this run
(see "Scope decisions").

## User journeys

1. As an editor, I want to undo a mistaken cut/text/B-roll change so that I can
   recover without redoing the edit from scratch.
2. As an editor, I want to redo a change I undid too far so that exploration is
   cheap.
3. As an editor, I want one drag of an on-screen caption to be one undo step, so
   that undo is not flooded by per-pointermove commits.

## Scope decisions

The compose `VideoEditor` already implements A-roll trim, B-roll add/move/resize/
delete, text overlay CRUD + drag positioning, playhead scrub/play, keyboard nudge,
focus trapping, and avatar/caption preview layers. The gaps closed here:

- No undo/redo at all for timeline edits (the highest-value missing behaviour).
- A latent focus-trap bug: `lib/dialog-a11y.ts` `FOCUSABLE` matched disabled
  controls that keep `tabindex="0"` (Base UI buttons), so `focusFirstIn` and
  `trapTabFocus` handed focus to an element that ignores it. Adding header
  buttons exposed this; it is fixed at the shared helper.

## Task report

| Step | Command | Result |
|---|---|---|
| RED — history model | `npx vitest run lib/videos/edit-history.test.ts` | FAIL: `Cannot find module './edit-history'` |
| GREEN — history model | same | PASS 27/27 |
| RED — editor wiring | `npx vitest run components/compose/video-editor/video-editor.test.tsx` | FAIL 8/8 new tests: `Unable to find … name "Undo"` |
| RED — focus-trap bug | `npx vitest run lib/dialog-a11y.test.tsx` | FAIL 2/2: focused a `disabled tabindex="0"` button |
| GREEN — editor + helper | `npx vitest run lib/dialog-a11y.test.tsx components/compose/video-editor lib/videos` | PASS 277/277 |
| Regression | `npx vitest run` | PASS 244 files, 3029 passed / 2 skipped |
| Types | `npx tsc --noEmit` | PASS (exit 0) |
| Lint | `npx eslint <changed files>` | PASS (no output) |

## Test specification

| # | What is guaranteed | Test file: name | Type | Result |
|---|---|---|---|---|
| 1 | A fresh history cannot undo or redo | `lib/videos/edit-history.test.ts:createHistory starts with…` | unit | PASS |
| 2 | Committing pushes the previous timeline; equal snapshots are a no-op | `…/commitHistory *` | unit | PASS |
| 3 | A new edit after undo drops the redo branch | `…/drops the redo stack…` | unit | PASS |
| 4 | Undo depth is capped at `MAX_HISTORY`, dropping the oldest | `…/caps the past at MAX_HISTORY…` | unit | PASS |
| 5 | Equality ignores the B-roll `File` instance but catches every visible field | `…/timelinesEqual *` | unit | PASS |
| 6 | Only text anchors moved ⇒ position-only change | `…/isPositionOnlyChange *` | unit | PASS |
| 7 | A whole drag coalesces into one undo step; the first move is still undoable | `…/commitPosition *` | unit | PASS |
| 8 | History functions never mutate their input | `…/does not mutate the history it was given` | unit | PASS |
| 9 | Undo/Redo buttons start disabled and track the stack | `video-editor.test.tsx:starts with Undo and Redo disabled` | component | PASS |
| 10 | Undo restores the previous timeline through `onChange` | `…:undoes the last edit back to the previous timeline` | component | PASS |
| 11 | Redo restores an undone edit and then disables | `…:redoes an undone edit` | component | PASS |
| 12 | New edit after undo clears redo | `…:drops the redo branch…` | component | PASS |
| 13 | Multi-step undo walks back in order | `…:undoes several edits in order` | component | PASS |
| 14 | Cmd/Ctrl+Z undoes, Shift/Ctrl+Y redoes | `…:supports Cmd/Ctrl+Z…` | component | PASS |
| 15 | Shortcuts are ignored while locked, for unrelated chords, and with Alt | `…:ignores history shortcuts while…` / `…:ignores unrelated…` | component | PASS |
| 16 | Native text undo wins inside a text field | `…:leaves text-field undo to the browser…` | component | PASS |
| 17 | A run of position nudges is one undo step end-to-end | `…:coalesces a run of position nudges…` | component | PASS |
| 18 | An external timeline swap resets history | `…:resets the history when the parent swaps…` | component | PASS |
| 19 | Disabled-but-tabindexed controls are not focusable | `lib/dialog-a11y.test.tsx:skips disabled controls…` / `…does not wrap onto a disabled control…` | unit | PASS |

## Coverage and known gaps

- `@vitest/coverage-v8` is not installed, so no numeric report was produced;
  installing it was not authorized in this run.
- Branch-level review of `lib/videos/edit-history.ts`: every branch is exercised
  by tests 1–8, including the `pushCapped` cap and both no-op guards.
- Known trade-off: text typing commits one history entry per keystroke (the
  overlay controls emit `onChange` per input event). Position drags are
  coalesced, typing is not. If that becomes annoying, add a debounce/coalesce
  key to `commitHistory` and cover it with fake timers.
- Not implemented (out of scope, still absent): split clip at playhead,
  duplicate clip, per-clip volume, playback speed, timeline zoom/snapping.

## Merge evidence

Work is left uncommitted on the current branch (`integration`) because another
session has an unrelated staged edit in `app/compose/page.tsx`. Changed files:

- `lib/videos/edit-history.ts` (new)
- `lib/videos/edit-history.test.ts` (new)
- `components/compose/video-editor/video-editor.tsx`
- `components/compose/video-editor/video-editor.test.tsx`
- `lib/dialog-a11y.ts` (focus-trap selector fix)
- `lib/dialog-a11y.test.tsx` (regression tests for the fix)
