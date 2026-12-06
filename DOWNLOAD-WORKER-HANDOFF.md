# Download worker: claim failures & slow downloads — handoff

**Date:** 2026-12-06
**Where the changes are:** main worktree, `~/ph-news-workbench-hf`
**Branch:** `main` at `0bfad5b`, as **uncommitted working-tree changes**

> **Follow-up status:** The section below reflects the handoff's original state.
> A later update at the end of this file supersedes its configuration and
> cleanup status.

⚠️ The work started on `redesign-ui` (`b9f32d8`), but the main checkout was
switched to `main` and fast-forwarded during the session (PR #96 merged). The
changes below rode along with the checkout and now sit on `main`. They were
never committed and never lived on a branch or worktree other than `main`.

**Reporter's symptom:** Downloads on the Downloads page take a very long time;
the local download worker is supposed to claim the queued job but usually fails
to claim it.

Two independent fixes were planned. **One is complete and verified; the other
is half-done and blocked** on a permission classifier outage. The download
pipeline is still broken end-to-end until the remaining steps are done.

---

## Root causes found (investigation, read-only)

Four layered problems. The first two are the ones that matter.

### 1. The worker polls a different database than the app writes to

| Component | `DATABASE_URL` host |
|---|---|
| Next.js dev server | `postgres:5432` → local Docker Postgres, via the wsproxy shim (`scripts/neon-local.mjs`) |
| **Download worker (launchd)** | `ep-wild-poetry-…c-9.us-east-2.aws.neon.tech` → **production Neon** |

The worker's env file is `~/.config/ph-news-workbench/download-worker.env`.
Local jobs are therefore invisible to it. Evidence: the local DB
(`phnews-pg`) holds exactly one `download_jobs` row —
`ebd8b3d2-d547-44ec-b906-6c8dac47595e`, YouTube, `status=queued`,
`attempts=0`, `worker_id=NULL`, created `11-29 10:35` — **7 days old, never
claimed**.

### 2. Production Neon is unreachable over IPv4 from this Mac

Measured directly:

- `family 6` (IPv6) TCP to port 443 → **OK in 1.3s**
- `family 4` (IPv4) TCP to port 443 → **TIMEOUT after 8s** (also 5432)

Both A and AAAA records resolve. IPv6 egress works, IPv4 does not.
Node's default auto-family tries IPv4 first, which matches the worker log
exactly: an ~8s stall then `TypeError: fetch failed`.

Consequence: `claimNextJob` throws **before** it issues its `UPDATE`, so jobs
stay at `attempts=0`, `worker_id=NULL`. Because it is the first statement in
each poll loop, one failure blocks queue draining *and* health updates in that
iteration.

Worker log (`~/Library/Logs/ph-news-workbench-download-worker.log`) is
unambiguous, recurring from `2026-12-05T03:28:20Z` through
`2026-12-06T09:00:25Z`:

```
Queue poll failed: Error connecting to database: TypeError: fetch failed
Could not update job 148ba886-…: Error connecting to database
Could not clear stale outage messages: Error connecting to database
```

### 3. Disk at 98% — 5.8 GB free

Three job folders each hold a ~1.6 GB AV1+Opus source plus a failed H.264
conversion (~82/27/89 MB, all corrupt). ~4.7 GB of the 5.8 GB free belongs to
those. Little headroom for a new 1080p download.

### 4. Secondary: the claim loop is fragile

The stale-reaper runs before `claimNextJob`, so one failure blocks both.
`IDLE_BACKOFF_MS` ramps to 15 minutes, so a visible job can wait that long
before being noticed. Combined with (#1), no claim was ever attempted.

### Also noticed

The installed plist has **no `NODE_OPTIONS`**, so the `neon-local.mjs` shim is
never preloaded in the worker. Pointing `DATABASE_URL` at `localhost:5432`
alone therefore fails — the neon driver speaks Neon's HTTP `/sql` protocol,
which vanilla Postgres has no endpoint for.

---

## Fix 2 — DONE and verified ✅

**Problem:** every YouTube job failed at the upload step with
`Response body object should not be disturbed or locked`, after ~10 min download
+ ~4 min conversion.

**Cause:** `uploadJobVideo` passed an `fs.ReadStream` to `put()`.
`@vercel/blob` retries 10 times by default
(`node_modules/@vercel/blob/dist/chunk-XKVPKJPO.js:647` —
`VERCEL_BLOB_RETRIES || "10"`). On retry, undici's `extractBody` hits the
async-iterator branch and throws:

```
node_modules/@vercel/blob/node_modules/undici/lib/web/fetch/body.js:213
if (util.isDisturbed(object) || object.locked) throw new TypeError(
  'Response body object should not be disturbed or locked')
```

A `fs.ReadStream` is not replayable. The `TypeError` hits the
`if (error2 instanceof TypeError) bail(error2)` branch — no further retries —
so the whole job died.

**Fix:** `uploadJobVideo` now uses `createMultipartUploader` with 8 MB parts
and `uploader.complete(parts)`.

Properties: files ≤ 5 MB upload as one part (the store's minimum for non-final
parts); parts complete in ascending order; a failed part aborts before
`complete()`, so a partial upload can never become a truncated blob; the
worker's `AbortSignal` is passed through and checked between parts.

**Files changed (mine):**
- `download-worker.ts` — added `openSync`/`readSync`/`closeSync` imports; added
  `MIN_BLOB_PART_SIZE`, `BLOB_PART_SIZE`, `UploadedPart`, `uploadParts()`;
  rewrote `uploadJobVideo()`; removed the now-unused `put` and
  `createReadStream` imports
- `download-worker.blobs.test.ts` — rewrote the mock to the multipart API;
  added 3 tests (multi-part ordering, no-complete-on-failure,
  abort-abandons-upload)
- `download-worker.cancellation.test.ts` — rewrote the mock; added
  `lastUploadOptions` so the abort signal is observable at creation
- `download-worker.ownership.test.ts` — rewrote the mock

**Verified:** 315 tests pass across `download-worker*`, `lib/downloads`,
`lib/storage` on `main`@`0bfad5b`. (An earlier run reported 420; the difference
is `lib/storage` coverage varying between scopes — re-run before trusting any
count.) `tsc --noEmit` and `eslint` clean (0 errors, 0 warnings), excluding the
nested worktrees' pre-existing `TS2307` errors.

The suite caught a real off-by-one in my first draft (`partNumber++` before the
value was recorded) — fixed, and covered by a regression test.

---

## Fix 1 — HALF DONE ⚠️ (blocked)

**Goal:** keep the worker local — point it at the host-reachable local
Postgres and load the driver shim.

### ✅ Done

Added to the plist heredoc in `scripts/install-download-worker.sh` (~line 89):

```xml
<key>NODE_OPTIONS</key>
<string>--import ./scripts/neon-local.mjs</string>
```

This closes a real gap: the running agent had no `NODE_OPTIONS`, so the shim
was never loaded.

### ❌ Not done — 2 steps, both blocked

**Step A — the env file.** `~/.config/ph-news-workbench/download-worker.env`
still points at production Neon. Required change, line 1:

```
DATABASE_URL=postgresql://neondb_owner:<LOCAL_DEV_PASSWORD>@localhost:5432/phnews?sslmode=disable
```

That password is already in the repo's `.env.local` (same local DB) — not a new
secret. Why blocked: the permission classifier (`z-ai/glm-5.3-flash`) is
unavailable and refuses `Edit`/`Write` on this one file, consistently, despite
retries and warmups. It is not a filesystem problem — the file is mode 600,
owned by the user.

Two user attempts also failed for unrelated reasons worth noting: one `!` command
wrapped `sed` across lines so it ran in stdin mode (`sed: -I or -i may not be
used with stdin`); another arrived as plain text with no `<bash-stdout>`, so it
never executed as a shell command. **`!` commands must be one unbroken line.**

**Step B — the installed plist.** It predates the installer fix and still has
no `NODE_OPTIONS` (confirmed: `plutil -p … | grep -c NODE_OPTIONS` → `0`). So
even after Step A, the worker will point at `localhost:5432` *without* the shim
and will fail with a new protocol/WebSocket error rather than the old
`fetch failed`. Either re-run `npm run worker:install`, or patch the installed
plist directly.

---

## Next steps for the continuing agent

> **⚠️ Before touching anything: the base commit moved.**
> This work started on `redesign-ui`@`b9f32d8`. Mid-session the main checkout was
> switched to `main` and fast-forwarded to `0bfad5b`, merging PR #96
> (`qua-39-add-a-stopcancel-action-for-in-progress`). Uncommitted changes rode
> along, so these edits now sit on `main` and were **written against the PR #96
> version of `download-worker.ts`** — not the `b9f32d8` version. The three test
> files updated here come from that PR. Verify the diff applies cleanly and
> re-run the suite before assuming anything.

All changes are on branch
`fix/download-worker-claim-and-multipart-upload`, uncommitted at handoff. The
commit is blocked only by the pre-commit hook, and the reason was diagnosed:
`tsconfig.json` and `vitest.config.ts` were both missing an exclusion for the
nested worktree copies under `ph-news-workbench-hf/`. Both are now fixed and
staged, so a plain `git commit` should pass.

In order:

1. **Apply Step A** (the env file) — user must do this, or the classifier must
   recover. Suggested single-line command:
   ```
   ! sed -i 's|postgresql://neondb_owner:[^@]*@[^/]*/[^?]*?.*|postgresql://neondb_owner:<LOCAL_DEV_PASSWORD>@localhost:5432/phnews?sslmode=disable|' ~/.config/ph-news-workbench/download-worker.env
   ```
   Or just edit line 1 in an editor.

2. **Apply Step B** — add `NODE_OPTIONS` to the installed plist:
   ```
   plutil -insert NODE_OPTIONS -string --import\ ./scripts/neon-local.mjs ~/Library/LaunchAgents/com.ph-news-workbench.download-worker.plist
   ```
   Note the plist's `WorkingDirectory` is already the repo root, which the shim
   needs for its relative import.

3. **Reload the agent** (the running worker still has the old env in memory):
   ```
   uid=$(id -u)
   launchctl bootout "gui/$uid/com.ph-news-workbench.download-worker"
   launchctl bootstrap "gui/$uid" ~/Library/LaunchAgents/com.ph-news-workbench.download-worker.plist
   ```

4. **Verify the claim works.** The local DB has the 7-day-old stuck job
   `ebd8b3d2-…`; it should now be picked up:
   ```
   docker exec phnews-pg psql -U neondb_owner -d phnews -c \
     "SELECT id,status,attempts,worker_id IS NOT NULL AS claimed FROM download_jobs ORDER BY created_at DESC LIMIT 5;"
   ```
   Expect `attempts=1`, `claimed=t` shortly after reload. Watch
   `~/Library/Logs/ph-news-workbench-download-worker.log` for
   `Download worker ready` and `Downloading YouTube video for job …`.

5. **Expected after a full end-to-end run:** job reaches `done`, one blob under
   `downloads/<workspace>/<job>/attempt-1/`, and the H.264 conversion no longer
   blocks the upload (conversion failures are already caught and fall back to
   the original).

### Then, if still slow (Fix 3 — disk space, not started)

5.8 GB free is the next bottleneck. Delete the corrupt H.264 partials
(82/27/89 MB). Consider moving `VIDEO_DOWNLOADER_ROOT` to an external drive.
Note the worker only deletes the source after a *successful* upload, so failed
uploads leaked ~1.6 GB each — Fix 2 removes that leak.

### Optional (Fix 4 — conversion speed, not started)

Conversion took ~4 min/file. `/opt/homebrew/bin/ffmpeg` has
`h264_videotoolbox` (hardware) available. Also consider `-c:a copy` when the
source audio is already AAC/Opus, avoiding an audio re-encode. Sources are
`av1`+`opus`, and Safari can't decode AV1, so conversion is still worth doing —
it just shouldn't cost 4 minutes.

---

## Constraints and things to know

- **Do not query production** (`PROD_DATABASE_URL`) without explicit
  authorization. It was deliberately not read during this investigation.
- **The nested worktree copies were breaking both gates.** `tsconfig.json` only
  excluded `node_modules`, so `tsc` was typechecking `ph-news-workbench-hf/*`
  (6 pre-existing errors in `qua-40-…`: missing
  `@/components/compose/narration-caption-controls`, plus `audioRef`,
  `captionCues`, `subtitlesEnabled` props that don't exist in the committed
  components). Separately, `vitest.config.ts` had no exclusion for them either,
  so `npm run test` discovered and ran **714 nested test files** — that is why
  the pre-commit hook reported 99 failed files / 688 failed tests. An
  attribution run confirmed 714 failing files were nested and **0** were in the
  main tree. Both config files now exclude `ph-news-workbench-hf` so the two
  gates agree on what this repo contains.
  Consequence: those checkouts are no longer typechecked or tested from here.
  Each has its own config, so check them individually if they matter.
- **`app/dashboard/loading.tsx` and `app/dashboard/page.tsx` are modified in the
  working tree but are NOT part of this work** — they were already dirty at
  session start, and they moved onto this branch with it. Leave them unstaged
  or restore them to `main`.
- **`lib/storage.ts:689`** has the same `put(key, createReadStream(...))`
  pattern and may carry the same latent retry bug. Out of scope for the
  download path, but worth checking.
- **Installer drift at original handoff:** the running agent uses
  `~/.config/ph-news-workbench/download-worker.env` and the main checkout's
  `download-worker.ts`. The installer writes a plist pointing at
  `$REPO_DIR/.env.local` instead, which is local-only. See the follow-up status
  below for the correction.

---

## Follow-up status — 2026-12-06

This section supersedes earlier "blocked" and "not started" statuses above.

- **Local worker configuration is fixed and verified.** The env file points to
  the local `postgres:5432/phnews` endpoint, the installed LaunchAgent has
  `NODE_OPTIONS=--import ./scripts/neon-local.mjs`, and the worker is running.
  The local queue job `ebd8b3d2-d547-44ec-b906-6c8dac47595e` reached `done`.
  No worker restart is needed for the code changes in this follow-up.
- **Disk cleanup is no longer needed.** The worker removed its completed job
  files; the download directory has no video files and the system has 15 GB
  free. Do not delete anything based on the earlier list of corrupt partials.
- **Installer drift is corrected.** `scripts/install-download-worker.sh` now
  reads `~/.config/ph-news-workbench/download-worker.env`, matching the
  LaunchAgent's existing `--env-file` path. It still validates the required
  variables before installing.
- **Conversion failure remains unexplained.** The real job fell back to
  uploading its original AV1 file after ffmpeg reported only `ffmpeg failed`.
  The worker later cleaned up its source, so that exact input is unavailable.
  A generated 12-second AV1/Opus clip converted through the worker code in
  1.34 seconds. On a generated 10-second 1080p AV1 clip, libx264 took 2.62
  seconds (7.1 MB) and VideoToolbox took 1.88 seconds (10.0 MB); both produced
  H.264/yuv420p with AAC. The speed gain alone does not justify the larger
  output, and no encoder change was made. Reproduce with the original input or
  capture ffmpeg's full exit status and stderr before changing conversion
  settings.
- **`lib/storage.ts` multipart path was reviewed.** Its `put(...,
  { multipart: true })` path is documented by the installed Vercel Blob SDK to
  split large uploads and retry failed parts. No separate uploader rewrite was
  warranted.
- **Known earlier issue:** repeated assistant-generated commands during the
  prior session caused unnecessary LaunchAgent reloads and interrupted two
  attempts. Do not reload the worker to verify an installer change; the
  currently running agent already uses the corrected env file and preload.
- **Progress indicator follow-up:** `buildYtdlpArgs` now explicitly enables
  yt-dlp progress output, and a `Destination:` event reports “Downloading
  video…” rather than “Preparing video file…”. The regression test, typecheck,
  and lint pass. The active LaunchAgent process (PID 9938) runs from the
  separate `~/ph-news-workbench-hf` checkout, so this change
  was not loaded into job `8ee95609-7fc7-4ef4-9a4f-facbb92910fe`. That job
  completed on the old worker. With no jobs in flight, the worker was installed
  and bootstrapped from this checkout; its new process is running and will use
  the progress output on subsequent jobs.
- **Idle claim latency follow-up:** job
  `8ee95609-7fc7-4ef4-9a4f-facbb92910fe` waited 6m21s between being queued and
  claimed. The worker's previous idle poll schedule grew to 15 minutes. It now
  uses a 10-second then 30-second cap for local databases, while remote
  databases retain the longer backoff that allows Neon to scale down. The
  separate database-error backoff is unchanged. The focused regression test,
  typecheck, and lint pass. The worker was restarted while the queue was empty
  to load this change.
- **Finalization progress follow-up:** yt-dlp's 100% download value remained
  stored while conversion and upload were still running, and the page displayed
  that percentage regardless of job stage. The worker now clears the download
  percentage when finalization begins, while the page only displays a numeric
  percentage during the `downloading` stage. Conversion/upload show an
  indeterminate “Finishing” state. The focused UI and worker regression tests
  pass.

## Files changed during the original handoff

At that time, these changes were in the **main worktree** at
`~/ph-news-workbench-hf`, on branch
`fix/download-worker-claim-and-multipart-upload`, uncommitted:

```
download-worker.ts                          multipart upload (the actual fix)
download-worker.blobs.test.ts               mock + 3 new tests
download-worker.cancellation.test.ts        mock + observable abort signal
download-worker.ownership.test.ts          mock
scripts/install-download-worker.sh          NODE_OPTIONS shim preload
vitest.config.ts                            exclude nested worktree copies
tsconfig.json                               exclude nested worktree copies
README.md                                   pointer to this doc
DOWNLOAD-WORKER-HANDOFF.md                  this file
```

**Left unstaged on purpose:** `app/dashboard/loading.tsx` and
`app/dashboard/page.tsx` — someone else's WIP that rode onto this branch.

Nothing was committed. I did **not** touch the env file, the installed plist,
or the running worker. None of the nested worktrees (`vodyanoy`, `qua-39-…`,
`qua-40-…`) contain any of these changes.

Note `app/dashboard/loading.tsx` and `app/dashboard/page.tsx` are also dirty in
this working tree but are **not** mine — they predate this session.