# Avatar preview playback and overlay handoff

## Current symptoms

Reported against the live app at `https://ph-news-workbench.onrender.com/compose`, reproduced while testing the talking avatar:

1. The talking-avatar preview buffers repeatedly instead of playing continuously.
2. The avatar is not visible in the avatar-overlay editor over an attached image.
3. Earlier avatar-download attempts also failed. Download must be re-tested; this has not yet been isolated to a separate bug.

The user explicitly reports that playback buffering and the invisible overlay remain after the previous fixes. Treat these as current, unresolved defects.

## Relevant code

- `app/api/avatar/syntheses/[id]/video/route.ts`
  - Authenticated avatar-media endpoint.
  - Calls `openStagedBlob(job.blob_url)` **without passing the request's `Range` header**.
  - Streams the whole upstream body through `validatedAvatarBody`.
  - Always responds `200`; there is no `206`, `Content-Range`, or `Accept-Ranges` handling.
  - Includes `Content-Length` only when supplied upstream.
- `lib/storage.ts`
  - `openStagedBlob(url, { range })` already supports forwarding a range such as `bytes=1024-` to storage.
- `lib/videos/use-avatar-preview.ts`
  - Both preview components use this hook.
  - Currently calls `prepareAvatarVideoSource(source, { progressive: true })`.
- `lib/videos/avatar-video.ts`
  - `prepareAvatarVideoSource` with `progressive: true` returns a same-origin media-route URL directly to the `<video>` element instead of fetching the entire file first.
  - `fetchValidatedAvatarBlob` remains the full-file fetch used by the source-avatar Download button and by composition.
  - `loadAvatarVideo` still buffers the file before composition; do not accidentally make composition use an unvalidated direct stream.
- `components/compose/talking-avatar-panel.tsx`
  - Source-avatar preview and Download button.
- `components/compose/avatar-overlay-editor.tsx`
  - Overlay preview; creates a `<video>` for the avatar and overlays it on the attachment.
  - `AvatarOverlayEditor` is rendered by `app/compose/page.tsx` only when `avatarReady && hasMedia && avatarJob?.videoUrl`.
  - `Preview` uses `togglePlayback`; `isPlaying` must become true to play the base and avatar video elements.
- `lib/videos/composition.ts`
  - Avatar placement and sizing.
- `lib/avatar/output.ts`
  - Transparent-preview support detection and avatar media validation.

## Changes already merged and deployed

PRs #120 and #121 were merged into `main`; merge commit `b0fabe5`.

- #120 / commit `970a210`: download bake concurrency, stale-result guards, editor locking.
- #121 / commit `d53dc23`:
  - Same-origin preview switched from full-Blob buffering to direct URL streaming (`progressive: true`).
  - Missing stored blob now produces `404` with a regenerate hint instead of generic `502`.
  - Single alert when preview and download errors coexist.
  - Test pins the 1-second Blob URL revoke delay.

Render API confirmed:

- Service: `srv-dbrultd6e07s738ai8qg`
- Live deploy: `dep-dcei5j6gekts73bv9tgg`
- Commit: `b0fabe536`
- Finished: `2026-12-12T10:34:45Z`

A Chrome page loaded before the deploy initially showed the old code/error. After reloading, the source-avatar preview loaded without the old timeout message, but the user still reports repeated buffering and invisible overlay.

## Main hypothesis to verify first

**Progressive streaming likely regressed playback because the media route does not implement HTTP Range requests.**

The `<video>` element is now handed `/api/avatar/syntheses/<id>/video` directly. That route always returns the entire file with status `200` and no `Accept-Ranges`. A browser may have to buffer/download the whole file, cannot efficiently seek, and may repeatedly wait for data. This is a strong explanation for the new playback behavior, but must be verified against actual browser/media state.

The same route streams through Render/Cloudflare; do not assume behavior is identical to a local Node `fetch` test.

## Diagnostics requested

Inspect the real browser rather than only timing `fetch()` calls:

1. Record the preview video's `readyState`, `networkState`, `currentTime`, `duration`, `videoWidth`, `videoHeight`, `paused`, `ended`, `buffered`, `seekable`, `error`, and `currentSrc`.
2. Check whether `currentTime` advances continuously during playback, whether `waiting`/`stalled` events repeat, and whether the duration becomes `Infinity` (common without byte-range support).
3. Inspect network requests for `/api/avatar/syntheses/<id>/video`:
   - Does Chrome send `Range`?
   - Does it receive `200` or `206`?
   - Are `Accept-Ranges`, `Content-Range`, and `Content-Length` present?
   - Is there any buffering/replay caused by the server or Cloudflare?
4. For the invisible overlay, determine whether:
   - The overlay editor is actually rendered (`avatarReady` and `hasMedia` true).
   - The avatar `<video>` has nonzero intrinsic dimensions and decoded frames.
   - The video has `currentSrc` and no media error.
   - It is transparent by content/alpha, hidden by CSS/layout, or simply paused at an empty first frame.
   - Clicking the overlay editor's **Preview** button makes it appear or play.
5. Re-test the source-avatar Download button separately. It intentionally uses the full validated Blob path; it should not be “fixed” by switching it to an unvalidated direct stream.

An Orca embedded-browser page was opened for local reproduction:

- Page ID: `00a3a613-c384-411f-9d5f-36214e3f7754`
- URL: `http://localhost:3000/compose`
- It may need to be reopened if the local dev server or tab is gone.

A local test image exists at `/tmp/orca-upload/test-image.png`.

## Suggested fix direction

Implement proper Range support in the avatar media route rather than reverting immediately to full-file buffering:

- Forward `request.headers.get("range")` to `openStagedBlob`.
- For a valid single-byte range, return upstream `206` status and preserve `Content-Range`, `Content-Length`, and `Accept-Ranges: bytes`.
- Preserve `Content-Type`, `Cache-Control`, and `X-Content-Type-Options` behavior.
- Keep authentication, workspace/job ownership checks, the size cap, and validated media handling.
- Do not blindly trust/forward arbitrary or multipart ranges; define behavior for malformed, unsatisfiable, and `bytes=0-` ranges.
- Check that the upstream storage driver's `206` and `Content-Range` semantics are preserved.
- Add route tests for:
  - Full response (`200`).
  - Valid single range (`206` and correct headers/body).
  - Unsatisfiable range (`416` with `Content-Range: bytes */<size>` where appropriate).
  - Invalid/multipart range behavior.
  - Existing missing-blob `404` behavior.

If Range support proves not to be the cause, consider restoring the previous validated Blob preview while retaining the missing-blob error fix. Do not trade the playback regression for another full-download timeout without measuring.

## Testing and acceptance criteria

- Source-avatar preview plays continuously with advancing `currentTime`, without repeated `waiting` events under normal connectivity.
- Seeking does not force a complete redownload.
- The avatar is visibly rendered in the overlay editor above an attached image; overlay Preview plays both sources as designed.
- Source-avatar Download saves the complete original WebM/MP4 successfully.
- Existing full test suite and typecheck pass.
- Re-verify on the **deployed Render app**, not just local Node fetch timings.

## Current worktree

Branch: `Datanerdbytes/feat-download-avatar-preview`.

Both previous commits are already pushed and merged; any new fix should be committed separately with an appropriate branch/PR.

The full suite was green after the previous work: 240 test files, 2868 tests passed, 2 skipped. These symptoms are runtime/browser behavior not covered by those tests.

## Update from completed analysis and concurrent work

The background analysis has completed. It confirms that the original media route ignored `Range` and returned only full `200` responses. That is consistent with the buffering/seeking regression introduced by progressive preview mode.

**Concurrent implementation detected:** `app/api/avatar/syntheses/[id]/video/route.ts` has since been modified on disk to add byte-range parsing, forward ranges to `openStagedBlob`, return `206`/`Content-Range` when upstream honors the range, and advertise `Accept-Ranges: bytes`. This work was not made by the parent session. Do not revert or duplicate it. Review and test the current file before making further edits.

The analysis also identified a second, independent hypothesis for the invisible overlay:

- The source-avatar panel uses a native `<video controls preload="metadata">`, which normally displays a decoded first frame.
- The overlay has no controls or poster, resets to `currentTime = 0` on metadata, and waits for **Preview** to play.
- A transparent WebM whose first frame is empty/transparent can therefore appear invisible over the attachment even if loading succeeds.
- Check `readyState >= 2`, intrinsic dimensions, `currentTime`, and whether clicking **Preview** makes the avatar visible before changing layout/CSS or adding a poster/first-frame preload fix.

The route's new `Accept-Ranges` implementation needs browser verification against both an MP4 and a transparent WebM. Its presence alone does not prove the buffering or invisible-overlay issues are fixed.

A background analysis workflow may still be running from the parent session; do not treat its eventual output as verification of browser behavior.
