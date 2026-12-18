# Full-local plan — run the workbench entirely on this Mac

Status: **Phase 1 + Phase 2 implemented** (2026-12-16; Phase 3 Tauri shell
not started). Decisions recorded 2026-12-16: `local-staged://` scheme,
Neon DB for Phase 2, in-process scheduler while the local web server runs,
Tauri for Phase 3. Created after the
Vercel Blob free-tier Data Transfer quota (10 GB) was exhausted by
repeat media reads, and Render was retired in favour of a fresh Vercel
Hobby deployment. The goal is a setup with **zero hosting/storage
providers**: everything runs on the user's machine, at zero marginal
cost, accepting that scheduled work only runs while the machine is on.

## Goals / non-goals

**Goals**

- No Vercel Blob (or any object storage) dependency: media files live on
  local disk, reads/writes are unmetered.
- No hosting provider for the web app: the Next.js server, workers, and
  database all run locally.
- Preserve every current feature that works locally: compose, avatar
  generation + server-side caption renders, Facebook Page publishing
  (chunked upload from disk), YouTube publishing (resumable upload from
  disk), downloads, reels.
- One-command start/stop for the whole stack; graceful degradation when
  the machine sleeps (work resumes on wake).

**Non-goals**

- Eliminating per-call API costs: Azure Speech/avatar minutes,
  OpenRouter tokens, and Meta/YouTube API quotas remain metered by those
  providers regardless of where the app runs. (Avatar generation is
  likely the largest recurring cost of the whole system.)
- 24/7 unattended scheduling. Scheduled posts fire only while the app
  runs. Accepted tradeoff.
- Instagram/TikTok "pull-from-URL" publishing from localhost — those
  platforms' servers must fetch a public URL, which a local file is not.
  (Facebook chunked upload and YouTube resumable upload stream bytes
  *from* the app, so they keep working.)

## Current state (what runs where, today)

| Piece | Runs on | Storage | Database |
| --- | --- | --- | --- |
| Web app (Next.js) | Vercel (Hobby, new account) | Vercel Blob (fresh store) | Neon prod |
| Avatar worker (+ caption renders) | This Mac, launchd (`com.ph-news-workbench.avatar-worker*`, from `~/ph-news-workbench-hf`) | Vercel Blob (token in `~/.config/ph-news-workbench/avatar-worker.env`) | Neon prod |
| Download worker | This Mac, launchd | Vercel Blob (token in `download-worker.env`) | Neon prod |
| Media runner | Fly.io (`ph-news-media-runner`) | — (live sandbox only) | — |
| Scheduler sweep | **Nowhere reliably** (Render suspended; local plist `.disabled`) | — | Neon prod |
| Local dev stack | This Mac: `next dev` + Docker Postgres (`phnews-pg` + `phnews-wsproxy`, neon-local routing) | Vercel Blob (dev token in main `.env.local`, updated to new store) | Local Docker PG |

All media reads/writes already funnel through `lib/storage.ts`
(`stageServerFile`, `openStagedBlob`, `stagedFileToTempFile`,
`deleteStagedBlobs`, `assertStagedBlob`, `isManagedStagedUrl`). That
single seam is what makes a local driver feasible without touching
feature code.

## Target architecture

```
┌─────────────────────────────── this Mac ───────────────────────────────┐
│  Next.js server (localhost:300x)          launchd / supervisor         │
│    ├─ compose, avatar panel, publishing UI                             │
│    ├─ /api/storage-files/*  (local media serving, range support)      │
│    ├─ avatar worker (generation + caption renders: Chromium+ffmpeg)   │
│    ├─ download worker                                                  │
│    └─ scheduler sweep (due posts, only while running)                  │
│                                                                        │
│  Postgres (Docker today → embedded later)     storage-data/ (local)   │
│    avatar_jobs, avatar_caption_jobs, …        avatars/<ws>/<id>/…    │
│                                               captions/<job>.mov     │
c└────────────────────────────────────────────────────────────────────────┘
        │ outbound HTTPS only            │
        ▼                                ▼
  Azure Speech/Avatar            Meta Graph · YouTube · OpenRouter · Neon (only if prod DB kept — see Phase 2 decision)
```

## Phase 1 — Local storage driver (the quota fix)

Add a `local` driver to `lib/storage.ts`, selected by
`STORAGE_DRIVER=local` (+ `NEXT_PUBLIC_STORAGE_DRIVER=local` for the
client staging branch, which already falls through to multipart
`POST /api/stage` for non-blob/s3 drivers — no client change needed).

Design decisions:

- **Root:** `LOCAL_STORAGE_DIR` env, default `<repo>/storage-data/`
  (gitignored). Keys map to paths `<root>/<key>` with traversal guards
  (resolve + prefix check, reject `..`).
- **URL scheme (recommended):** `local-staged://<key>` stored in DB.
  Server-side reads (`openStagedBlob`) resolve locally — no HTTP hop,
  range support implemented in-driver. Browser only ever receives media
  through authenticated app routes (`/api/avatar/.../video`,
  `/api/avatar/captions/.../video`, voiceover/download file routes),
  which already proxy via `openStagedBlob`. Pros: no port coupling, no
  public route, no new auth surface. Cons: thumbnails that use staged
  URLs as raw `<img src>` (Facebook/Instagram previews in compose)
  break — those inputs are object URLs for freshly picked files and
  staged URLs only after staging; audit needed (see below).
- **Alternative:** `http://localhost:<port>/api/storage-files/<key>`
  public serving route. Pros: `<img src>` and external pulls work if
  the port matches; cons: port coupling via
  `LOCAL_STORAGE_PUBLIC_BASE`, unauthenticated file exposure to anyone
  who can reach the Mac + knows a key (keys contain job UUIDs + random
  suffixes, so effectively unguessable, but still).
  *Recommendation:* custom scheme + fix the few direct-`src` usages to
  go through an authenticated app route if needed; decide after audit.
- **`stageServerFile`:** copy stream into `<root>/<key>` (mkdir -p),
  honour `maxBytes` + `abortSignal` like other drivers.
- **`stageLocalFile`** (new export for `/api/stage`): stream multipart
  `File` to `<root>/<stagedKey(pathname)>`; route branch mirrors the
  `hf` path (validate type/size, `trackStagedUpload`).
- **`openStagedBlob`:** local branch *before* the fetch/redirect logic:
  stat + `createReadStream({start,end})`, honour `bytes=` ranges
  (open/suffix/closed), return 206/416 semantics the avatar route and
  `stagedFileToTempFile` already handle. Missing file throws
  `The staged file does not exist.` (matches the avatar route's
  missing-blob 404 mapping).
- **`assertStagedBlob`:** local stat check (no network).
- **`isManagedStagedUrl`:** scheme + key shape validation (no `..`, no
  absolute paths).
- **`deleteStagedBlobs`:** unlink resolved paths, ignore missing.
- **`deleteStagedBlobsInFolder`:** falls back to recorded-file deletion
  (existing behaviour for non-blob drivers) — acceptable; folder
  listing for orphans is a Phase 2 nicety (`readdir` walk).
- **Publish path:** in `lib/schedule-worker.ts` (and any other
  `downloadVideoFromUrl` caller), when driver is `local`, use
  `stagedFileToTempFile` instead — `downloadVideoFromUrl` rightly
  rejects localhost URLs (SSRF guard), and the local file is already on
  disk. Facebook chunked upload and YouTube resumable upload then work
  unchanged. Instagram/TikTok pull-from-URL remain unsupported locally
  (documented limitation).
- **Thumbnails audit:** `FacebookPreview`/`InstagramPreview` receive
  staged URLs after staging in compose; with the custom scheme they
  need object URLs (already used pre-staging) or an app serving route.
  Resolve during implementation by routing staged-image previews
  through existing authenticated media routes where available, else
  keep object URLs until publish.

Acceptance: storage test suite gains a `local` describe block
(stage→read→range→delete round-trip, traversal rejection, missing-file
errors); full local flow (stage attachment → avatar generate → caption
render → Facebook publish) works with `STORAGE_DRIVER=local` and zero
Blob calls (verify via storage-driver logging/assertions).

## Phase 2 — One-command local runtime

- npm scripts: `dev:local`, `worker:avatar:local`,
  `worker:download:local` — env presets (`STORAGE_DRIVER=local`,
  `NEXT_PUBLIC_STORAGE_DRIVER=local`,
  `LOCAL_STORAGE_PUBLIC_BASE` if that scheme wins) composed with the
  existing neon-local preload so the local Docker Postgres is used
  exactly as today.
- `scripts/check-local.mjs` preflight: Node ≥22, Docker daemon + 
  `phnews-pg`/`phnews-wsproxy` up, `ffmpeg`/`ffprobe` on PATH, Chromium
  resolvable (Playwright cache or `CAPTION_CHROME_PATH` or the Chrome
  app), ports free, `DATABASE_URL` reachable. Prints actionable fixes,
  exits non-zero on blockers.
- Start/stop orchestration script (`scripts/local.mjs start|stop|status`)
  spawning dev server + workers with logs to `storage-data/logs/` and
  PID files; **or** document the launchd plists as the supported path
  (they already exist and work — lowest effort, recommended first).
- `.env.local.example` listing every variable with local-mode values
  (secrets blank), so a fresh machine can bootstrap without copying the
  author's env file.
- **DB decision (pick one):**
  - *Keep Docker Postgres* (recommended for Phase 2): zero SQL changes,
    launchd/Docker Desktop already in the user's setup.
  - *Embedded Postgres binaries* (Phase 3, with the shell): ship
    `embedded-postgres` npm package binaries per-OS; data dir under the
    app data folder. More moving parts (arch, initdb lifecycle), do it
    only with the desktop shell.
  - *Keep Neon prod DB* while serving locally: possible (workers/app
    point at Neon), negates most hosting cost savings only if Neon free
    tier suffices — it did not for transfer-heavy media reads via the
    API routes, but those reads go to local disk now; DB queries are
    tiny. Actually viable and lowest-risk: local app+storage, Neon DB.
    **This is the recommended Phase 2 default** (no Docker dependency
    for the DB, no data migration), with full-local DB as Phase 3.
- Scheduler: enable `com.ph-news-workbench.scheduler.plist` (rename from
  `.disabled`, bootstrap) *or* document that scheduled posts fire only
  while the stack runs and provide the one-line enable command.
  Decision needed from user.

## Phase 3 — Desktop shell (optional packaging)

Only after Phase 1+2 are proven in daily use.

- **Tauri (recommended):** Rust host spawns the Next server + workers as
  sidecars, opens the UI in WKWebView. Small footprint, signing/notarization
  still required for distribution. Server-side caption rendering means
  WebKit canvas limitations don't matter (it's just a browser shell).
- **Electron (fallback):** Chromium everywhere, bigger bundle, simpler
  Node sidecar story (workers can even run in-process).
- Either way: per-OS data dir (`~/Library/Application Support/…` on macOS)
  for `storage-data/` + embedded DB data, first-run wizard (env keys for
  Azure/OpenRouter/Meta entered locally, stored in env file with 0600
  perms), auto-update (Sparkle/Tauri updater) deferred to v2.
- Embedded Postgres via `embedded-postgres` (binaries per platform) or
  keep Docker requirement in the wizard with a clear error.

## Data migration (existing Blob objects)

- Objects in the *new* Vercel store: copy via `openStagedBlob` →
  `stageServerFile` per recorded `blob_url` (script in `scripts/`,
  resumable by key, deletes source only with `--purge` flag).
- Objects in the *old paused* store: inaccessible until quota reset or
  upgrade; regenerating an avatar is usually cheaper than migrating.
  Plan: migrate new-store objects opportunistically; treat old-store
  media as lost unless the pause lifts.

## Risks & mitigations

| Risk | Mitigation |
| --- | --- |
| Disk fills with ProRes MOVs (~1 GB per long HD clip) | Post-publish deletion already exists for source+composite; extend cleanup to caption MOVs after download TTL, plus orphan sweep (already sweeps unreferenced staged uploads) |
| Machine sleeps/off → scheduled posts miss | Document; local scheduler plist enable; optional external cron ping to a local endpoint is impossible inbound — accept or keep a tiny cloud cron for the sweep script against prod DB |
| Single machine = single point of failure | `storage-data/` is a plain folder — any backup tool (Time Machine) covers it; DB via Docker volume or Neon (Phase 2 default) |
| Localhost storage route exposure (if public-base scheme chosen) | Prefer custom scheme + authenticated app routes; if public route used, bind server to loopback only |

## Open decisions

Resolved 2026-12-16:

1. Storage URL scheme: **custom `local-staged://`** (no public-base route).
2. Database home for local mode: **Neon prod for Phase 2** (local
   app+storage); Docker/embedded Postgres remains a later option.
3. Scheduler: **enable the local launchd sweep** in Phase 2
   (machine-on publishing).
4. Desktop shell (Phase 3): **Tauri** — supersedes the Electron choice
   recorded in the originating session.

## Verification checklist (per phase)

- Phase 1: storage driver tests (round-trip, ranges, traversal,
  missing-file errors, delete); stage→publish smoke with
  `STORAGE_DRIVER=local` and Blob network calls asserted absent.
- Phase 2: cold start from scripts on a clean env; avatar generate +
  caption render + Facebook publish (test page) fully local; quota
  dashboards untouched.
- Phase 3: packaged app cold start, data-dir persistence across
  updates, caption render inside the shell.
