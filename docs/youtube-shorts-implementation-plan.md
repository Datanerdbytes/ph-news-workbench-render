# YouTube Shorts implementation plan

## Goal and boundary

Add a **Long-form / Short** mode to the existing `/youtube` composer, using the same Google connection, staged upload, scheduling, and YouTube resumable-upload pipeline. Do not create a second publishing service or a separate Shorts connection.

A selected **Short is upload intent**, not a promise of YouTube classification or Shorts-shelf distribution. The Data API has no `isShort` field or Shorts-shelf status field. For standard channels, square or vertical uploads up to three minutes generally qualify. An active Content ID claim can block a Short over one minute. `/shorts/<id>` is a convenient viewing link, not proof of classification.

## 1. Shared Shorts media rules

Add a small dependency-free policy module for the browser, route tests, and publisher.

- Accept MP4/MOV only, retaining the existing 1 GB staging cap.
- Require a positive duration of at most 180 seconds in Short mode.
- Require `displayWidth <= displayHeight`; square and portrait are valid.
- Derive display dimensions from encoded dimensions, sample aspect ratio, and rotation metadata. Do not use encoded dimensions alone.
- Do not require a 9:16 file, re-encode, crop, or alter the title/description in the initial milestone.
- Provide precise errors for too long, landscape, invalid media, and unavailable probing.
- Keep long-form behavior unchanged when `format` is omitted or `longform`.

## 2. Browser selection and early feedback

In `app/youtube/page.tsx`:

- Add an accessible Long-form/Short toggle; preserve metadata, visibility, made-for-kids, and scheduling when switching.
- Capture a local object URL and use a temporary video element's `loadedmetadata` to read duration, width, and height before staging. Bound metadata loading, handle errors, and revoke every local object URL on completion or unmount.
- Show an inline file error and file metadata (duration and dimensions) before uploading. An invalid Short selection is never staged.
- Disable mode and file controls while staging or publishing.
- Preserve the staging generation guard and clean up replaced/abandoned staged files where possible.
- Keep server validation authoritative; browser metadata is only early feedback.

## 3. Short-specific preview

Extend `components/youtube-preview.tsx` with a Short mode:

- Use a vertical phone-style media frame and preserve the real selected video, title, channel, and privacy.
- Keep the landscape preview for long-form.
- Label the preview as Short intent; do not imply guaranteed Shorts-shelf placement.
- Make the mobile layout usable without a fixed-height overflow trap.

## 4. Authoritative server validation

Add a narrowly scoped video-probe helper rather than passing user input to a shell.

- Spawn `ffprobe` with a fixed argument list, stdin ignored, bounded stdout/stderr, and a timeout that kills the process group on expiry.
- Request stream dimensions, sample aspect ratio, rotation/side-data display matrix, codec type, and format duration.
- Reject missing or malformed metadata instead of guessing.
- Reuse the existing staged-file download and cleanup pipeline in `lib/publishing/youtube.ts`; only probe when Short intent is requested.
- Do not invoke network-facing yt-dlp, transcode, or introduce a new sandbox boundary for local metadata probing.
- Long-form publishing keeps its existing path and does not pay the probing cost.

In `app/api/youtube/videos/route.ts`, accept optional `format: "longform" | "short"`; reject unknown values. Pass that intent into the publisher. Return media failures as `400` with `code: "media"` and a safe, actionable message. Preserve authentication, workspace isolation, scheduling validation, and existing response/error contracts.

## 5. Honest upload results and links

Keep the canonical watch URL as the stored/permanent result. For Short-intent uploads, additionally return a `shortsUrl` of `/shorts/<id>`, and show it as **View on YouTube**. Never report that YouTube confirmed a Short or its shelf placement.

Use upload-intent-specific button and success copy. Explain that YouTube decides classification after processing. A Shorts media rejection occurs before a YouTube upload session or schedule mirror is created; no second upload/retry should occur without a new user action.

## 6. Tests and browser verification

Unit-test the policy and probe:

- 9:16 at 59, 60, 179, and 180 seconds: accepted.
- 1:1 at 180 seconds: accepted.
- 16:9 at 30 seconds in Short mode: rejected with switch-to-long-form guidance.
- 180.1 seconds: rejected.
- Rotation and sample-aspect-ratio cases use display dimensions correctly.
- Empty/malformed media, ffprobe failure, timeout, and oversized probe output fail closed.
- Long-form remains valid without media metadata.

Route and component tests:

- Omitted format preserves the existing request and upload behavior.
- Short mode passes intent to the publisher and does not mutate metadata.
- Invalid format/media returns the appropriate safe code; no upload or schedule record occurs.
- The composer rejects invalid media before staging, switches modes accessibly, shows the vertical preview, and displays Short-intent success text.

Run lint, TypeScript, targeted YouTube tests, full unit suite, and production build. Exercise mobile/desktop previews, keyboard selection, invalid/valid media, scheduling, and a real private test upload only with explicit approval. Do not claim Shorts-shelf verification from an upload response.

## 7. Rollout

Include the long-form composer required by QUA-49 and Shorts support in one reviewed PR based on current `origin/main`, retaining the newer OAuth/disconnect/insights work. Keep the existing `YOUTUBE_PUBLISHING_ENABLED` rollout behavior; do not silently enable it in production.

Commit and push the branch, open a PR, and allow GitHub Actions to run. Do not deploy through a local CLI or dashboard. Production release follows the repository's normal PR, required checks, and deployment workflow.

## Out of scope for this milestone

- Automatic cropping, reformatting, or transcoding to 9:16.
- Guessing classification from a `/shorts` URL.
- A dedicated Shorts OAuth grant, database table, or separate publishing endpoint.
- Copyright/Content ID preflight or guaranteed monetization/distribution.
- Uploading arbitrary files without valid media metadata.
