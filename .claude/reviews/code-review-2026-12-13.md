# Full Codebase Review — 2026-12-13

**Scope**: entire `anemone` repo (~137k LOC; branch == origin/main tip, 0 commits ahead, clean tree).
**Mode**: local review of all production source (not uncommitted diff). 8 parallel reviewers + parent verification.
**TDD**: fixes applied failing-test-first. No commits (per instruction); evidence kept here.

## Baseline validation
| Check | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm run lint` | 0 errors, 62 warnings (unused vars, one `set-state-in-effect`) |
| `npm test` | 2905 passed, 1 flaky (`app/sources/page.test.tsx:197` passes solo — flake, not regression) |

## Fix phases (status)

### Phase 1 — Security: cross-workspace + credential hygiene
| # | Finding | Sev | Status |
|---|---|---|---|
| 1a | **TikTok publish swallowed staged-blob check** — `app/api/tiktok/videos/route.ts:76` `await assertStagedBlob(videoUrl).catch(() => null)` discarded rejection → any public blob URL (incl. other workspaces') could be published. Fixed to mirror Instagram: 400 on throw. Test: rejects unverifiable upload (400, no publish). | HIGH | ✅ FIXED (RED→GREEN, 3 tests) |
| 1b | **YouTube scope separator asymmetry** — refresh wrote `scopes.join(', ')` (`lib/youtube.ts:147`) but readers `split(',')` (connection.ts:351,424; status/route.ts:35) → post-refresh scopes get leading space → spurious `scope_missing` 403. Fixed writer to `join(',')` + readers trim. | MED | ✅ FIXED (RED→GREEN, 20 tests) |
| 1c | **Media-runner + cron bearer compared with `!==`** — `media-runner.ts:144` + `lib/cron.ts:8` strict string compare leaks tokens via timing. Fixed: new `lib/safe-compare.ts` (`bearerMatches`: SHA-256 both sides, `timingSafeEqual`), wired into both gates. | HIGH | ✅ FIXED (helper 9 + runner 42 + cron 4 tests green) |
| 1d | **Workspace invite token readable by non-owners** — `app/api/workspace/invites/route.ts` GET returns `i.id` (the join token) to any member; only POST/DELETE are owner-gated. Fixed: GET strips `id` to null for non-owners (rows stay visible for team-page counts); team page hides "Copy link" when `id` is null, `Invite.id` typed `string \| null`. New test file: owner sees token, editor gets null. | MED | ✅ FIXED (RED→GREEN, 2 tests new file) |
| 1e | **`/api/publish` + `/api/schedule` fetch arbitrary external video URLs** — `videoUrl` flows to `downloadVideoFromUrl` with only hostname-string private-IP block, no `assertStagedBlob`/`isManagedStagedUrl` (unlike `/api/reels`). SSRF to public hosts + DNS-rebinding. Fixed: intent verified — no URL-import feature exists anywhere in the UI (`videoUrl` producers are only `stageUpload` results and avatar claims), so both routes now `assertStagedBlob(videoUrl)` when no avatar is claimed; foreign URL → 400 before any server-side fetch. Tests: unverifiable URL → 400, no download/publish/insert. | HIGH | ✅ FIXED (RED→GREEN, publish 17 + schedule 11 tests) |

### Phase 2 — Correctness: publish/schedule pipeline
| # | Finding | Sev | Status |
|---|---|---|---|
| 2a | **Scheduled text/photo posts ignore `page_id`, publish to primary Page** — `schedule-worker.ts` else-branch always `getPrimaryPage`; video branch honors `post.page_id`. Fixed: else-branch resolves `post.page_id` via `resolvePageToken` like the video branch. Test: text post with `page_id:"pg2"` publishes to pg2. | HIGH | ✅ FIXED (66 schedule-worker tests) |
| 2b | **`resolvePageToken` falls through to primary on decrypt failure** — `facebook-page-token.ts`: specific Page's broken token silently substituted with primary → wrong-Page publish. Fixed: returns null when requested pageId's row exists but is undecryptable; only unknown pageId falls to primary. Test: undecryptable requested page → null. | HIGH | ✅ FIXED (9 page-token + 66 worker tests) |
| 2c | **`requeueStuckPosts` aborts in-flight large videos** — 5-min stuck window < claim→publish duration (5-min download + chunk upload); `publish_started_at`/`facebook_post_id` NULL during transfer → requeued, attempts burned, large video never publishes. Fixed: `STUCK_PUBLISHING_MINUTES` 5 → 30 (window now comfortably exceeds any in-flight transfer). Test: recovery query's stuck parameter ≥ 15. | HIGH | ✅ FIXED (RED→GREEN, 67 worker tests) |
| 2d | **`syncNativeSchedules` completes publication for all Pages when only primary probed** — iterates single `row.page_id`, ignores `facebookTargets(row)`; partial fan-out marked fully published. Fixed: probe loop iterates every `facebookTargets(row)` target; row completes only when ALL targets confirmed live; viaQueue fallback requires every target gone from its Page queue past the slot. Tests: pg1 live + pg2 unpublished → no completion; all live → completes. | HIGH | ✅ FIXED (RED→GREEN, 69 worker tests) |
| 2e | **Email-keyed sign-in lockout = victim-lockout DoS** — `lib/auth.ts:210-232` 5 bad passwords lock any email 15min. Fix: key tally on (email,IP). | MED | ⬜ QUEUED (design tradeoff) |

### Phase 3 — Correctness: video compose/bake + UI
| # | Finding | Sev | Status |
|---|---|---|---|
| 3a | **Narrated bake truncates video when voice-over shorter** — `lib/videos/bake.ts:354-364` finish driven only by narration clock; 30s clip + 10s VO publishes 10s video. Fixed: `finishIfReady` narration branch now requires `narrationDone && videoEnded` (mirrors reels bake). Test: 5s clip + 2s VO keeps recording past 2s, finishes at clip end. | HIGH | ✅ FIXED (RED→GREEN, 37 bake tests) |
| 3b | **Compose video stage-upload race** — `app/compose/page.tsx:1455-1474` `stageVideo` sets URL/progress with no sequence guard; slow upload A overwrites newer clip B's staged URL → wrong footage published. Fixed: `videoStageSequence` ref bumped in `applyVideoFile`; `stageVideo` guards URL/progress/error/finally with `ownsStage()` (tts/avatar pattern). Test: removed clip A's straggling upload no longer publishes A's URL over B's. | HIGH | ✅ FIXED (RED→GREEN, 37 compose tests) |
| 3c | **LivePage poll effect churn** — `app/live/page.tsx:145-200` deps `[streams]`, updater always returns new array → effect tears down/recreates every 5s, aborts in-flight. Fix: stable derived key + shallow-equal skip. | MED | ⬜ QUEUED |
| 3d | **AssistantChat `draftRef` passive-effect lag** — `components/assistant-chat.tsx:55-57` draft ref synced via `useEffect` while adjacent `revisionRef` uses `useLayoutEffect`; narrow race lets stale draft clobber. Investigated: the proposed `useLayoutEffect` does NOT close the race (act() flush order proof), and the reachable interleavings all pass with the original `useEffect` (10/10 tests). Kept a strictly stronger guard anyway: `draftRef.current = draft` synchronously in render (React's adjust-during-render pattern), plus a regression test for the clear-before-reply path. | MED | ✅ HARDENED (race unreachable in practice; render-time sync kept, 10 tests) |
| 3e | **Calendar `RescheduleForm` re-validates on 60s tick** — `app/calendar/page.tsx:200-201` `resolution`/`bounds` recompute with live `now`; valid input flips invalid mid-edit. Fixed: `const [openedAt] = useState(now)` snapshots the clock at mount; bounds/resolution use it. Test: valid value stays valid + schedulable after the clock advances past the 10-min minimum (RED without fix, GREEN with). | MED | ✅ FIXED (RED→GREEN, 14 calendar tests) |

### Phase 4 — Smaller / lower-risk fixes
| # | Finding | Sev | Status |
|---|---|---|---|
| 4a | **Notifications poll wipes loaded history** — `components/notifications.tsx:164` `setRows(data.rows)` replace; `loadMore` pages lost every 30s. | MED | ✅ FIXED (merge via `mergeRows`; +1 test, fixtures corrected to DESC order) |
| 4b | **Downloads `selectHistory` never clears `previewErrorId`** — `app/downloads/page.tsx:368-371`: one failed preview = permanent "Preview unavailable" on reselect. Fixed: `selectHistory` clears `previewErrorId` alongside `transcriptPreviewError`. Test: error video → reselect same record → error gone. | MED | ✅ FIXED (RED→GREEN, 15 downloads tests) |
| 4c | **Avatar quota burned for never-submitted jobs** — `lib/avatar/worker.ts:108-126` marker set before submit; refund predicate only refunds when marker NULL → dead key burns daily cap. Fixed: new `unrecordAvatarSubmission` (`lib/avatar/queue.ts`, mirror-fenced on worker_id/attempts/status='submitting' AND provider_synthesis_id=id) resets the marker; worker's `submitAvatarSynthesis` catch calls `unrecordIfRejected` for definite non-retryable rejections only — ambiguous network failures keep the marker (idempotent PUT may have landed). Tests: definite rejection clears marker + retries refund; retryable failure leaves marker. | HIGH | ✅ FIXED (RED→GREEN, 54 avatar tests + 65 syntheses route tests) |
| 4d | **`attemptStillOwnsJob` swallows SQL errors as "lost ownership"** — `download-worker.ts:498-509` catch→false → deletes completed upload on transient DB blip. Fixed: removed the catch→false (throws on query failure); both call sites wrapped so a thrown error preserves the upload and rethrows — only a confirmed `false` deletes the blob. Test: query failure propagates instead of reading as lost ownership. | MED | ✅ FIXED (RED→GREEN, 26 download-worker tests) |
| 4e | **VoiceoverPanel double-click duplicates library entry** — `components/downloads/voiceover-panel.tsx:41` `saving` state not synchronous guard. **Verified NON-BUG (false positive)**: the button already has `disabled={saving}`, and React 19's discrete-event flush disables it synchronously before the second click. Added a regression test proving the button is disabled after click 1 and only 1 upload + 1 POST occur. No code change needed. | LOW | ✅ NOT-A-BUG (regression test added, 16 downloads tests) |
| 4f | **`sweepOrphanedUploads` `NOT IN` null-poisoning** — `lib/storage.ts:679-695` `jsonb_array_elements_text` yields SQL NULL for JSON null → NOT IN becomes UNKNOWN → sweep deletes nothing. Fixed: `NOT EXISTS` per reference table + null-filtered array subquery. Tests: 3 sweep tests (delete returned urls, guarded query shape, db-failure returns 0). | MED | ✅ FIXED (RED→GREEN, 45 storage tests) |
| 4g | **Malformed feed `pubDate` halts ingestion** — `lib/feeds.ts:406` `new Date(item.pubDate)` unvalidated → Invalid Date → driver `toISOString()` throws → feed stuck. Fixed: NaN-guard → null before the INSERT. Test: malformed pubDate ingests both stories with null date. | MED | ✅ FIXED (RED→GREEN, 53 feeds tests) |
| 4h | **`/api/image-edit` unbounded base64 + unguarded json** — `app/api/image-edit/route.ts:18-27` OOM risk; `/api/draft`, `/api/image` unguarded `req.json()` → 500 not 400. Fixed: image-edit guards `req.json()` (400), caps base64 at 30M chars → 413 before decode, null-safe prompt; draft/image both guard `req.json()` → 400. New test files for image-edit (3) and image (1); draft +1 test. | HIGH/MED | ✅ FIXED (RED→GREEN, 16 tests across 3 files) |
| 4i | **`redactStreamKey` naive substring; key fragments survive chunk boundary** — `lib/live/pump.ts:393-401` per-chunk redaction lets a key split across two reads through; both fragments join the tail. Fixed: new `appendRedactedTail` joins then redacts (and trims after); `appendStderr` routes through it so every chunk writer (source/publisher/feeder) redacts across chunk boundaries. Tests: split key redacted from joined tail; tail stays bounded. | HIGH | ✅ FIXED (RED→GREEN, 80 pump tests + 270 lib/live) |
| 4j | **Web pump route strands `pump_status='starting'`** — `app/api/live/[id]/pump/route.ts:65-87` non-unreachable runner failure (400/503) never writes `failed`. Fixed: `outcome.status >= 400` in the runner start branch now writes `pump_status='failed'` with the runner's error before relaying the status. Test: runner reachable but 503 → failed row written, no stranded `starting`. | MED | ✅ FIXED (RED→GREEN, 7 pump route tests) |
| 4k | **`spawnSync` probes block event loop in request path** — `lib/live/resolve.ts:352` up to 45s sync block per resolve. Fixed: new async `probeYtdlpVersion` (spawn + 15s SIGKILL timeout, resolves boolean) replaces `spawnSync`; `spawnSync` import removed. Test harness now auto-answers probe spawns; RED: `spawnSyncMock` called → now never called. | MED | ✅ FIXED (RED→GREEN, 270 lib/live tests) |
| 4l | **`findStream` id ambiguity** — `media-runner.ts:86-93` + `pump/route.ts:36-42`: numeric facebook_video_id can collide with serial id, `rows[0]` no ORDER. Fixed: both queries add `ORDER BY (id::text = $id) DESC LIMIT 1` so the exact serial-id match wins. Test: id matching both facebook_video_id and a serial id resolves to the serial row. | MED | ✅ FIXED (RED→GREEN, 43 media-runner + 7 pump route tests) |

## Explicitly NOT fixing (verified non-bugs / out of scope)
- Sources `loadItems`/`loadMore` generation window (components review P6) — self-contradictory, not confirmed.
- `crosspostResponse` 207 partial status — design choice; bell notification mitigates.
- Preview-proxy binary sniff 64KiB cap — forced octet-stream + nosniff + CSP headers prevent execution; defense-in-depth holds.
- Multi-image fan-out non-transactional orphan photos — Meta caps unattached retention; hygiene, not correctness.
- `claimScheduledPost` reschedule race (publishing #7) — narrow window, both ops individually atomic; noted for hardening.
- `straightImageIndex` NaN on duration=0 — only reachable via direct test calls, all real callers clamp.
- TimeAgo 30s interval for static old dates — negligible perf.
- All auth/OAuth token storage, SSRF in live routes, sandbox gating, workspace-scoped SQL — verified clean.

## Deferred to report-only (needs design decision, not a clear bug)
- TTS quota consumed pre-call with no refund (`lib/tts/shared.ts`) — mirrors avatar pre-submit issue but no refund path exists at all; intent unclear.
- Avatar-worker poll loop lacks error backoff/watchdog (download-worker has both) — reliability gap, not active bug.
- `/api/sources` RSS fetch lacks public-host policy — owner-gated, lower blast radius.
- `/api/downloads/[id]` disk-` ids not workspace-scoped — dev-only in practice.
- `/api/activity` pagination dedupe/cursor instability — structural; needs redesign not a spot fix.
- `syncNativeSchedules` dead "removed before slot" branch (`schedule-worker.ts:1071-1108`) — unreachable code, needs gate redesign.
