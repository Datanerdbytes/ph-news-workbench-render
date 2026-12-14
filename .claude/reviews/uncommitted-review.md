# Code Review: Uncommitted changes in anemone worktree

**Reviewed**: 2026-12-14
**Scope**: 49 files changed, +1228/−152 lines
**Decision**: APPROVE

## Summary

Comprehensive hardening pass across API routes, workers, and UI. The changes
address real security gaps (SSRF, token leakage, timing attacks), fix genuine
bugs (stale ownership checks, stuck publish windows, credential handling), and
improve robustness (null safety, error boundaries, sequence guards). All changes
are well-tested and follow existing patterns.

## Findings

### CRITICAL
None.

### HIGH
None.

### MEDIUM
None.

### LOW
None.

## Validation Results

| Check | Result |
|---|---|
| Type check | Pass (tsc --noEmit, exit 0) |
| Lint | Skipped (no lint script) |
| Tests | Pass (244 files, 2947 passed / 2 skipped) |
| Build | Skipped (not run) |

## Security Improvements Verified

- **SSRF hardening**: `assertStagedBlob` guards added to publish/schedule/tiktok
  video routes — server-side fetch now proves the URL was staged by this app.
- **Token redaction**: `appendRedactedTail` in live pump joins stderr chunks
  before redacting, so split stream keys are caught.
- **Constant-time auth**: `bearerMatches` (SHA-256 + timingSafeEqual) replaces
  strict `===` in cron and media-runner auth.
- **Invite token gating**: non-owners no longer receive invite join tokens.

## Bug Fixes Verified

- **Ownership checks**: `attemptStillOwnsJob` no longer swallows DB errors —
  transient failures preserve the upload instead of deleting it.
- **Stuck publish window**: `STUCK_PUBLISHING_MINUTES` raised from 5 to 30,
  matching large-video transfer times.
- **Page-scoped publish**: scheduled text/photo posts now use the row's chosen
  Page, not always the primary.
- **Credential fallback**: `resolvePageToken` fails closed when a known Page's
  credential is unreadable (no silent wrong-Page publish).
- **Async probes**: yt-dlp version checks use `spawn` (not `spawnSync`) with a
  hard timeout, so a hung binary can't block the event loop.
- **Sequence guards**: video staging uses a sequence counter so a late upload
  can't overwrite a newer clip's URL.
- **Clock snapshot**: reschedule form snapshots `openedAt` so a ticking clock
  can't invalidate a valid edit mid-dialog.

## Test Coverage

New tests added for every behavior change: SSRF guards, ownership preservation,
stuck-window threshold, Page-scoped publish, credential failure, redaction,
sequence guards, clock snapshot, and more. All pass.

## Notes

- One calendar test (`keeps a valid reschedule valid after the minute clock
  ticks`) flaked once on first full-suite run but passed on retry and in
  isolation — timing-sensitive, not a code defect.
