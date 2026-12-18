# TDD Evidence — Local storage driver (full-local plan Phase 1)

Source plan: `docs/local-full-local-plan.md` (recovered 2026-12-16 from the
originating session; decisions recorded there: `local-staged://` scheme,
Neon DB for Phase 2, launchd scheduler in Phase 2, Tauri in Phase 3).

## User journeys

1. As the operator, I want staged media on local disk (`STORAGE_DRIVER=local`)
   so avatar/caption/publish flows never depend on Vercel Blob quota.
2. As a publisher, I want local-staged videos and photos to publish to
   Facebook (chunked/resumable upload streams bytes from disk) exactly like
   blob-staged ones.
3. As a user previewing a draft, I want staged photos to render in
   Facebook/Instagram previews via an authenticated app route.
4. As the operator, I want traversal/foreign URLs rejected by the storage
   seam before any filesystem or network access.

## RED → GREEN

RED (tests written first, run before implementation):
`npx vitest run lib/storage.test.ts lib/format.test.ts lib/publishing/videos.test.ts app/api/stage/route.test.ts "app/api/storage-files/[...path]/route.test.ts"`
→ 13 failed / 90 passed (missing driver, `local-staged://` refused as
"not allowed", stage route took the hf branch, serving route missing).
A second RED cycle for the photo resolver: `lib/publishing/images.test.ts`
failed to load (module missing).

GREEN (same targets after implementation): 107 passed. Broader sweep:
`npx vitest run lib/storage.test.ts lib/storage-stage-error.test.ts lib/avatar/ lib/publishing/ lib/schedule-worker.test.ts lib/facebook.test.ts lib/format.test.ts app/api/avatar app/api/publish app/api/schedule app/api/stage app/api/storage-files`
→ **45 files, 657 passed**. `npx tsc --noEmit` clean; ESLint clean on all
touched files.

## Guarantees

| # | What is guaranteed | Test | Type | Result |
|---|--------------------|------|------|--------|
| 1 | `stageServerFile` writes under `LOCAL_STORAGE_DIR`, returns `local-staged://avatars/ws-1/job-1/avatar-<8hex>.mp4` | `lib/storage.test.ts: stages a server file under the local root…` | unit | PASS |
| 2 | `stageLocalFile` streams a browser `File` with the staged-key suffix; extension reads back correctly | `lib/storage.test.ts: stages a browser File…` | unit | PASS |
| 3 | Closed/open/suffix ranges answer 206 + Content-Range/Length; unsatisfiable rejects like fetch drivers | `lib/storage.test.ts: honours closed… / rejects unsatisfiable…` | unit | PASS |
| 4 | Missing local files report "does not exist" (avatar route maps it to 404-regenerate) | `lib/storage.test.ts: reports missing local files…` | unit | PASS |
| 5 | Traversal (raw and percent-encoded) and foreign URLs are not managed staged URLs and never reach the filesystem | `lib/storage.test.ts: accepts only well-formed… / refuses traversal…` | unit | PASS |
| 6 | Local deletes unlink and ignore missing files; temp copies copy correctly | `lib/storage.test.ts: deletes local files… / copies local files…` | unit | PASS |
| 7 | `/api/stage` local branch streams to disk, tracks the upload, validates media type first | `app/api/stage/route.test.ts: POST (local driver)` | integration | PASS |
| 8 | `/api/storage-files/[...path]` requires auth, forwards Range, maps missing→404, other→502 | `app/api/storage-files/[...path]/route.test.ts` | integration | PASS |
| 9 | `imageSrc` maps `local-staged://` to the authenticated route (encoded per segment) | `lib/format.test.ts: imageSrc` | unit | PASS |
| 10 | Video publishing copies local-staged files with no network fetch; source untouched, temp cleaned up | `lib/publishing/videos.test.ts: copies local-staged files…` | integration | PASS |
| 11 | Photo publishing uploads local-staged photos as bytes (base64), preserving order with https/data images; missing photo fails loudly | `lib/publishing/images.test.ts` | integration | PASS |
| 12 | Existing blob/s3/hf behavior unchanged (incl. the `assertStagedBlob` hf fallthrough regression caught mid-cycle) | full storage/avatar/publish suites above | regression | PASS |
| 13 | Download worker uploads/prunes/deletes through the storage seam: local driver writes attempt folders to disk and prunes superseded attempts (incl. keeping newer attempts); blob path unchanged | `download-worker.blobs.test.ts: local storage driver`, `lib/storage.test.ts: stages an exact local path… / lists local files…` | integration | PASS |
| 14 | Avatar composite URLs staged with the local driver are recognized as composites (the URL parser drops the first key segment as a hostname for `local-staged://`), so the publish claim fences correctly instead of reporting "already been used" | `lib/avatar/media.test.ts: recognizes a composite staged with the local driver` | unit | PASS |
| 15 | Avatar bake captions follow the avatar element playhead, not the wall clock, so bake start delay/stalls cannot offset published subtitles from speech | `lib/videos/slideshow.test.ts: slideshowCaptionTimeSeconds`, `lib/videos/bake.test.ts: bakeCaptionTimeSeconds` | unit | PASS |
| 16 | Outer trim drags/nudges adjust first/last segment bounds in place — segmented edits and A-roll placement survive trimming | `lib/videos/edits.test.ts: outer segment trims`, `video-timeline.test.tsx: trims the first segment in place…` | unit | PASS |
| 17 | Editor preview and imperative seek follow the segment source mapping, not legacy trimStart+playhead math | `video-editor.test.tsx: seeks the visible A-roll preview through the segment mapping…` | component | PASS |
| 18 | Photo-slideshow bakes and previews honor the chosen output frame instead of always 1920×1080 | `lib/videos/slideshow.test.ts: bakes at the chosen frame aspect…`, `slideshow-post-preview.test.tsx: sizes the canvas to the chosen frame aspect` | integration | PASS |
| 19 | Segmented edits survive outer trimming; per-segment edges drag independently; the lane is compacted playback order | `lib/videos/edits.test.ts: outer segment trims / adjustSegmentStart/End`, `video-timeline.test.tsx: trims the first segment in place… / positions later segments…` | unit | PASS |
| 20 | B-roll audio mixes (unity, unless clip muted) in bake and preview; A-roll mute silences footage in both | `lib/videos/audio-mix.test.ts: connects b-roll elements…`, `bake.test.ts: b-roll connects unless muted / silences original audio when A-roll muted`, `video-editor.test.tsx: previews B-roll audio…` | integration | PASS |
| 21 | Image clips render as overlays or full-frame backgrounds in editor preview and bake, stacked by the shared track order with B-roll/text/avatar | `video-editor.test.tsx: renders image overlays and backgrounds…`, `bake.test.ts: drawPlacedImage…` | unit | PASS |
| 22 | Standalone transparent-avatar flatten honors the chosen frame (letterbox fit / cover fill) | `lib/reels/browser-normalize.test.ts: cover-crops/letterboxes to an explicit output size` | unit | PASS |
| 19 | Subtitle size (`captionFontScale`) scales preview and baked caption font size uniformly via `captionFontSize` | `lib/narration-captions.test.ts: captionFontSize…`, `lib/videos/bake.test.ts`, `lib/videos/slideshow.test.ts`, `slideshow-post-preview.test.tsx`, `video-animation-overlay.test.tsx`, `video-editor.test.tsx` | unit/component | PASS |
| 23 | Server-side captioned MOV honors the subtitle-size slider: scale is validated at the route, stored on `avatar_caption_jobs.caption_font_scale`, scoped into the idempotent lookup (a render at another size never satisfies the request), and passed by the worker into `drawCaptionedAvatarFrame`; the panel re-renders instead of instant-downloading a mismatched-size render | `narration-captions.test.ts: normalizeCaptionFontScale…`, `caption-queue.test.ts: stores/scopes…`, `captions/route.test.ts: passes/rejects…`, `caption-worker.test.ts: passes the job's caption font scale…`, `talking-avatar-panel.test.tsx: passes the chosen… / re-renders instead…` | unit/integration | PASS |

## Coverage / known gaps

- No coverage tooling is configured in this repo (`@vitest/coverage-v8`
  absent from dependencies; `npx vitest run --coverage` errors with
  "MISSING DEPENDENCY"), so no percentage is claimed. Evidence is the
  RED→GREEN counts above.
- Full app-level smoke (real server + login + Facebook test Page) was not
  run in this cycle; unit/integration tests exercise the real filesystem
  paths.
- Instagram/TikTok pull-from-URL publishing remains unsupported from
  localhost (documented non-goal in the plan): Meta/YouTube cannot fetch
  `local-staged://` URLs. Facebook video (chunked upload) and Facebook
  photo (bytes upload) work from disk.
- Phase 2 (one-command runtime, Neon-vs-Docker decision, launchd
  scheduler enablement, preflight script) and Phase 3 (Tauri shell) are
  not in this change.
