# YouTube publishing platform — implementation plan

Status: **plan only** · No application code is changed by this document.
Target: add YouTube as a first-class video publishing platform in
`ph-news-workbench`, with a `/youtube` composer that copies the layout of the
existing Facebook videos page (`app/videos/page.tsx`), without changing the
Facebook page.

---

## 0. TL;DR

1. **Restore the YouTube HTTP surface deleted in `23691aa`**: `connect`,
   `callback`, `disconnect`, `status`, and `insights`. The sidebar, Accounts,
   Platforms, and Analytics already call these endpoints, so today they 404.
2. **Write a new `/youtube` page** modelled section-for-section on
   `app/videos/page.tsx`: same `PlatformPublishPage` shell, two-column
   composer + sticky preview rail, file picker, title/thumbnail row,
   description, schedule field, publish button with XHR upload progress,
   `ResultList`, `AssistantChat`, and schedule-retry dialog.
3. **Replace the old JSON + staged-blob YouTube publish route** with a
   browser multipart route (`POST /api/youtube/videos`) that streams the file
   to a temp file and then stream-uploads it to YouTube's resumable upload
   session — the same architecture as `POST /api/videos`.
4. **Add the YouTube-only fields**: tags, category, playlist, custom
   thumbnail, visibility, required self-declared audience (made-for-kids),
   synthetic-media disclosure, and native scheduling via `status.publishAt`.
5. **Add quota accounting** (100 `videos.insert` calls/day bucket + 10,000
   shared units/day as of the December 2026 API docs) and a
   `youtube_videos` processing-status table.
6. **Introduce a narrow `VideoPlatformAdapter` seam** so the new route and
   future platforms share validation/publish orchestration. Only YouTube is
   wired in this phase; `/api/videos` and the Facebook page stay untouched.
7. **Ship behind `YOUTUBE_PUBLISHING_ENABLED`**, in the phased rollout in §10.

---

## 1. Scope

### In scope

- YouTube OAuth connect / callback / disconnect / status / insights.
- `/youtube` video composer with the Facebook videos page layout.
- Multipart upload with browser progress, resumable server→YouTube upload.
- Metadata: title, description, tags, category, visibility, self-declared
  audience, synthetic-media disclosure, thumbnail, playlist.
- Immediate and scheduled publishing (`status.publishAt`).
- Quota ledger and quota-aware UI.
- Processing status polling and a background reconciliation sweep.
- Credentials/settings UI in Settings, Accounts, and Platforms.
- Unit, route, component, and Playwright tests.
- Migration, schema checks, env docs, feature flag, rollout/rollback.

### Out of scope (explicitly)

- Changing `app/videos/page.tsx`, `app/api/videos/route.ts`, or any Facebook
  publish behaviour.
- Multi-channel selection under one Google account.
- YouTube comments, captions, live streams, monetization, or analytics beyond
  the existing channel overview.
- A dedicated Shorts composer or Shorts-specific API flag. YouTube classifies
  Shorts automatically from aspect ratio + duration.
- Moving upload work to a queue/worker. The first version uses the proven
  request-scoped streaming pattern; a worker is the fallback if request
  timeouts or temp-disk limits make it necessary.
- Cross-posting a YouTube upload to Facebook/Instagram.

---

## 2. Current state

### 2.1 What already exists

| Area | File | State |
| --- | --- | --- |
| Google OAuth + token refresh | `lib/youtube.ts` | Complete: auth URL, code exchange, refresh-token rotation, channel stats, recent videos, resumable upload session, streamed file upload, status probe, quota error text. |
| Publish pipeline | `lib/publishing/youtube.ts` | Staged blob → temp file → resumable upload. Only used by tests today because the route was deleted. |
| Connection gate | `lib/publishing/connection.ts` | `requirePlatformConnection('youtube')`, `resolvePlatformAccount`, `PLATFORM_PROVIDERS.youtube` with `youtube.upload` required. |
| Token encryption | `lib/facebook-token.ts` | `youtubeToken` HKDF label, `encryptYouTubeSecret` / `decryptYouTubeSecret`. |
| Schema | `lib/schema.sql` | `youtube_connections` keyed by `workspace_id` (one channel per workspace). |
| Scheduling mirror | `lib/schedule-mirror.ts` | Already accepts `platform:'youtube'`, kind `'video'`. |
| Schedule worker | `lib/schedule-worker.ts` | Already probes YouTube `publishAt`, backs off inconclusive probes, flips rows to published/failed, notifies. |
| Connection UI | `components/youtube-connection.tsx` | Provider + `useYouTubeConnection`, reads `/api/youtube/status`, redirects to `/api/youtube/connect`, handles `?google=` outcomes. |
| Preview | `components/youtube-preview.tsx` | YouTube watch-card mock. |
| Shared composer shell | `components/publishing/publish-page.tsx` | `PlatformPublishPage`, `ComposerCard`, `FieldLabel`, `FilePicker`, `PageSelector`, `ScheduleField`, `ResultList`, `inputClass`, `textareaClass`, `mediaFileError`. |
| Shared preview shell | `components/publishing/media-preview-card.tsx` | `MediaPreviewCard` + `MediaPreviewMedia` used by the Facebook videos page. |
| Gate copy | `components/publishing/gate-hints.ts` | `GATE_HINTS.youtube`. |
| Nav/chrome | `components/app-frame.tsx` | Sidebar links `/youtube`, status call to `/api/youtube/status`, external channel link, platform section. |
| Analytics | `app/analytics/page.tsx` | Fetches `/api/youtube/insights`. |
| Accounts / Platforms | `app/accounts/page.tsx`, `app/platforms/page.tsx` | Both know YouTube; Platforms already uses `useYouTubeConnection`. |
| Layout provider | `app/layout.tsx` | `YouTubeConnectionProvider` already mounted. |

### 2.2 What is missing / broken

The YouTube surface was removed in commit **`23691aa`** ("Accounts: remove
YouTube routes, add consolidated accounts mockup"). Recover the old sources
with `git show 23691aa^:<path>`:

- `app/api/youtube/connect/route.ts`
- `app/api/youtube/callback/route.ts`
- `app/api/youtube/disconnect/route.ts`
- `app/api/youtube/status/route.ts`
- `app/api/youtube/insights/route.ts`
- `app/api/youtube/videos/route.ts` (old JSON + staged blob contract)
- `app/youtube/page.tsx` (old simple composer)
- their tests

Consequences today:

- `/youtube` → 404, while the sidebar and notification deep links point there.
- `app-frame.tsx`, `accounts`, and `analytics` call `/api/youtube/status` and
  `/api/youtube/insights`, which 404.
- The only live YouTube publish path (`lib/publishing/youtube.ts`) has no
  route or page.

The old `/youtube` page is **not** restored. It is a reference only; the new
page is modelled on `app/videos/page.tsx`.

---

## 3. Locked design decisions

These are the decisions an implementer should follow unless the owner
overrides them in §12.

| # | Decision | Rationale |
| --- | --- | --- |
| D1 | **Multipart-to-disk, not blob staging**, for the new route. | Gives the FB-style XHR progress bar, avoids the 1 GB blob staging cap, and reuses the proven `parseMultipartToDisk` / `uploadYouTubeFile` streaming path. |
| D2 | **One YouTube channel per workspace** in v1. | Matches the existing `youtube_connections` PK. Multi-channel is a schema + UI change deferred behind an owner decision. |
| D3 | **Upload now, schedule on YouTube** via `status.publishAt`. | Matches the existing schedule worker, which already probes YouTube until the video flips public. No local video queue is needed. |
| D4 | **Do not refactor Facebook.** Introduce a `VideoPlatformAdapter` seam and wire only YouTube. A Facebook adapter is a reference implementation for contract tests, not a new code path for `/api/videos`. | Keeps the requirement that Facebook's page and route stay unchanged. |
| D5 | **Audience declaration is required.** The UI must make the user choose made-for-kids yes/no; the server rejects a missing value. | YouTube requires `status.selfDeclaredMadeForKids` on every upload. A defaulted checkbox is not a declaration. |
| D6 | **Soft quota ledger, hard block at the limit.** Count successful `videos.insert` calls per workspace per Pacific day; block *before* upload when the limit is reached. | Prevents wasting a multi-minute upload on a request YouTube will reject. |
| D7 | **Persist processing state** in `youtube_videos`, poll it from the page, and sweep it from the existing scheduler. | Upload success != playable video; thumbnail/Shorts and failure states need a durable record. |
| D8 | **Default visibility is Private.** | Safest for a newsroom; the user can opt into Unlisted/Public. |
| D9 | **App-level schedule window stays 10 minutes → 75 days.** | YouTube documents no maximum, but the Calendar and every other composer share the 75-day window. Keeping it consistent avoids a second scheduling model. |
| D10 | **Custom thumbnail and playlist are best-effort**, never fail the upload. | Thumbnail needs channel verification; playlist needs a broader OAuth scope. The video is already live/processing; report a warning instead. |

---

## 4. Architecture

```
┌──────────────────────────── Browser ────────────────────────────┐
│ app/youtube/page.tsx (server wrapper, feature flag)              │
│   └─ app/youtube/youtube-composer.tsx (client)                   │
│        ├─ PlatformPublishPage / ComposerCard / FilePicker        │
│        ├─ YouTube-only fields (tags, category, playlist, etc.)   │
│        ├─ MediaPreviewCard + YouTube watch-card body             │
│        └─ XHR multipart POST + progress + processing poll        │
└───────────────────────────────┬──────────────────────────────────┘
                                │ multipart/form-data
┌───────────────────────────────▼──────────────────────────────────┐
│ app/api/youtube/videos/route.ts                                  │
│   1. requirePlatformConnection('youtube')                        │
│   2. parseMultipartToDisk (video → temp file, thumbnail → Buffer)│
│   3. getVideoPlatform('youtube').parse(fields)                   │
│   4. adapter.publish(...)                                        │
│        ├─ quota reserve                                          │
│        ├─ ensureFreshYouTubeToken                                │
│        ├─ createYouTubeUploadSession                             │
│        ├─ uploadYouTubeFileResumable                             │
│        ├─ setYouTubeThumbnail (best effort)                      │
│        └─ insertYouTubePlaylistItem (best effort)                │
│   5. INSERT youtube_videos + recordNativeSchedule                │
│   6. 201 { id, permalink, scheduledFor, warnings, quota }        │
│   7. finally cleanupParsedMultipart                              │
└───────────────────────────────┬──────────────────────────────────┘
                                │ HTTPS
┌───────────────────────────────▼──────────────────────────────────┐
│ Google / YouTube Data API v3                                     │
│   oauth2.googleapis.com · youtube/v3/videos · upload/youtube/v3   │
└──────────────────────────────────────────────────────────────────┘

Background:
  app/api/schedule/run → publishDuePosts()
    ├─ syncNativeSchedules()   (existing: flips publishAt rows)
    └─ syncYouTubeVideos()     (new: processing + thumbnail retry)
```

### 4.1 Layers and ownership

- **Transport / HTTP**: `app/api/youtube/*` — auth, multipart, response
  shaping, notifications.
- **Platform adapter**: `lib/publishing/platforms/youtube.ts` — YouTube
  metadata parsing, quota, upload orchestration, best-effort extras.
- **Low-level API client**: `lib/youtube.ts` — Google HTTP calls only. No
  database writes except the existing token refresh update.
- **Persistence**: route + `lib/schedule-mirror.ts` + `lib/youtube-quota.ts`.
- **UI**: page/composer + shared publishing primitives.
- **Background**: `lib/schedule-worker.ts` additions.

This keeps `lib/youtube.ts` unit-testable with `fetch` mocks and keeps
database/HTTP concerns out of the page.

---

## 5. Platform abstraction

### 5.1 Why this seam

The app already has a connection abstraction (`PLATFORM_PROVIDERS`,
`requirePlatformConnection`) and a composer shell (`PlatformPublishPage`).
What is missing is a shared **video publish contract** for platform-specific
metadata, limits, and post-upload side effects. YouTube is the first adopter;
TikTok can adopt it later without another bespoke route shape.

Do **not** rewrite Facebook onto it in this phase. The Facebook page and
`/api/videos` remain the source of truth for Facebook.

### 5.2 Contract

New file: `lib/publishing/video-platform.ts`

```ts
export type VideoPlatformId = 'youtube' | 'facebook';

export type VideoFile = {
  path: string;
  size: number;
  type: string;
  filename: string;
};

export type VideoThumbnail = {
  buffer: Buffer;
  type: string;
  filename: string;
};

export type VideoPublishWarning = {
  field: 'thumbnail' | 'playlist' | 'calendar';
  message: string;
};

export type VideoPublishOutcome = {
  id: string;
  permalink: string;
  scheduledFor: string | null;
  warnings: VideoPublishWarning[];
  extras?: {
    thumbnailStatus?: 'set' | 'pending' | 'failed' | 'none';
    playlistStatus?: 'set' | 'failed' | 'none';
  };
};

export type VideoPublishContext = {
  workspaceId: string;
  userId: string;
  connection: PlatformConnection;
  file: VideoFile;
  thumbnail: VideoThumbnail | null;
  scheduledFor: string | null;
};

export type VideoPlatformAdapter<Metadata> = {
  id: VideoPlatformId;
  label: string;
  limits: {
    maxBytes: number;
    maxDurationSeconds: number;
    acceptedTypes: readonly string[];
    acceptedExtensions: readonly string[];
  };
  capabilities: {
    scheduling: boolean;
    thumbnail: boolean;
    tags: boolean;
    category: boolean;
    playlist: boolean;
    audienceDeclaration: boolean;
    syntheticDisclosure: boolean;
    multiTarget: boolean;
  };
  parse(fields: Record<string, string>):
    | { ok: true; metadata: Metadata }
    | { ok: false; error: string; field?: string };
  publish(
    context: VideoPublishContext & { metadata: Metadata }
  ): Promise<VideoPublishOutcome>;
};
```

Registry:

```ts
const adapters: Record<VideoPlatformId, VideoPlatformAdapter<unknown>> = {
  youtube: youtubeVideoAdapter,
  facebook: facebookVideoAdapter, // reference only in this phase
};

export function getVideoPlatform(id: VideoPlatformId) {
  return adapters[id];
}
```

### 5.3 Implementations

| File | Role |
| --- | --- |
| `lib/publishing/platforms/youtube.ts` | YouTube adapter: `parse()` delegates to `lib/youtube-metadata.ts`; `publish()` reserves quota, refreshes the token, uploads, then tries thumbnail + playlist. Throws typed errors for quota/auth/invalid metadata. |
| `lib/publishing/platforms/facebook.ts` | Thin reference adapter over `publishPageVideo` for one Page. Used by contract tests; **not** imported by `/api/videos`. It proves the interface fits a second platform. |
| `lib/publishing/youtube.ts` | Upload pipeline (`publishYouTubeVideoFile`) used by the adapter. Replaces the old staged-blob `publishYouTubeVideo`. |
| `lib/youtube.ts` | Raw Google HTTP: upload session, resumable upload, thumbnail, playlist, status. |

### 5.4 What stays shared

- `requirePlatformConnection` and `PLATFORM_PROVIDERS` for auth.
- `parseScheduledPublishTime` / `resolveScheduledFor` for the schedule window.
- `recordNativeSchedule` for Calendar/Analytics mirroring.
- `notifyPublishAttemptFailure` / `youtubeErrorResponse` for failures.
- `PlatformPublishPage`, `ComposerCard`, etc. for UI.

---

## 6. Server design

### 6.1 OAuth and credentials

Restore and adapt the deleted routes from `23691aa^`.

#### `GET /api/youtube/connect`

- Requires a session; redirects to `/login` when absent.
- `?next=` is passed through `safeNext` and stored in the `yt_oauth_next`
  cookie.
- Generates a random `state`, stores `yt_oauth_state` (httpOnly, sameSite
  lax, 10-minute max age), redirects to Google.
- Preserves the existing `/youtube` default return path.
- If `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are missing, redirects back
  with `?google=unconfigured`.

#### `GET /api/youtube/callback`

- Verifies `state` with `timingSafeEqual`.
- Exchanges the code, probes `channels.list(mine=true)` for the channel
  name/id, encrypts the tokens, and upserts `youtube_connections`.
- Returns to `/youtube` on success (`resolveReturnPath`), or to the page that
  started the flow on failure/denial.
- Clears the one-shot cookies in every branch.
- Keeps the channel probe cosmetic: a failed probe must not discard a valid
  grant.

#### `POST /api/youtube/disconnect`

- Deletes the workspace's `youtube_connections` row.
- **New:** best-effort revoke the refresh token at
  `https://oauth2.googleapis.com/revoke?token=...` before deleting. If Google
  is unreachable, still delete locally and return `{ ok: true }`.
- Never returns the token in the response.

#### Scopes

Current:

```ts
YOUTUBE_UPLOAD_SCOPE   = 'https://www.googleapis.com/auth/youtube.upload';
YOUTUBE_READONLY_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
```

Playlist writes need `https://www.googleapis.com/auth/youtube` (or
`youtube.force-ssl`). Do **not** add it unconditionally: it broadens the
consent screen and Google's sensitive-scope review.

Add a capability flag:

```ts
export function youtubePlaylistWritesEnabled(): boolean {
  return process.env.YOUTUBE_PLAYLIST_SCOPE === '1';
}
```

- When on: `YOUTUBE_SCOPES` includes the manage scope; the connect URL asks
  for it; the playlist field is enabled only when the stored grant has it.
- When off: playlist listing still works with `youtube.readonly`; the
  selector is disabled with a "Reconnect with playlist access" hint.
- Existing connections never silently gain the scope; the status response
  exposes `capabilities.playlist` and the UI offers Reconnect.

#### Google app setup (owner-facing)

Document in `README.md`:

- Google Cloud project, OAuth consent screen, Data API v3 enabled.
- Authorized redirect URI `https://<host>/api/youtube/callback`.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, optional
  `GOOGLE_REDIRECT_URI`.
- **Testing mode implications**: only listed test users can connect, and
  refresh tokens expire after 7 days. Production requires publishing the app
  and completing Google's sensitive-scope verification. Budget for this
  before calling the feature generally available.

### 6.2 Status and insights

#### `GET /api/youtube/status`

Restore the old shape and extend it. This endpoint is called by the global
provider, app frame, Accounts, and Platforms, so keep it cheap.

```json
{
  "configured": true,
  "connected": true,
  "account": { "id": "UC...", "name": "Channel name" },
  "scopes": ["https://www.googleapis.com/auth/youtube.upload", "..."],
  "hasRefresh": true,
  "tokenExpiresAt": "2026-12-10T12:00:00.000Z",
  "connectedAt": "2026-12-01T08:00:00.000Z",
  "capabilities": {
    "upload": true,
    "thumbnail": true,
    "playlist": false
  },
  "quota": {
    "used": 12,
    "limit": 100,
    "remaining": 88,
    "resetsAt": "2026-12-11T08:00:00.000Z"
  }
}
```

- `capabilities.upload` = configured + connected + upload scope present.
- `capabilities.playlist` = stored grant contains the manage scope.
- `quota` is read from `lib/youtube-quota.ts`; omit or return `null` when the
  database read fails, but do not fail the whole status request.
- Always `cache-control: no-store`.

#### `GET /api/youtube/insights`

Restore verbatim from `23691aa^`. It returns `{ connected, channel, recent }`
or `{ connected, channel: null, reason }`. The Analytics page already handles
that shape. No new quota fields are needed here.

#### `GET /api/youtube/playlists`

New, only used by the composer.

- `requirePlatformConnection('youtube', 'read YouTube playlists')`.
- Refresh the token, then call
  `GET /youtube/v3/playlists?part=snippet,contentDetails&mine=true&maxResults=50`.
- Return `{ playlists: [{ id, title, itemCount, privacyStatus }] }`.
- On a missing scope, return `403 { error, code: 'scope_missing' }`.
- Cache for 5 minutes in memory per workspace (the list changes rarely); a
  cold cache must not block the composer.

### 6.3 `POST /api/youtube/videos` — request contract

`Content-Type: multipart/form-data`.

| Part | Type | Required | Rules |
| --- | --- | --- | --- |
| `video` | file | yes | MP4 / MOV / WebM; non-empty; ≤ `YOUTUBE_MAX_BYTES` (1 GB v1); duration ≤ 12 h when readable from an MP4. |
| `thumbnail` | file | no | JPEG or PNG; ≤ 2 MB; 1280×720 recommended. Zero-byte parts are ignored (the browser posts an empty part for an untouched input). |
| `title` | text | yes | 1–100 characters; trim; reject `<` and `>`. |
| `description` | text | no | ≤ 5,000 characters; trim trailing whitespace only. |
| `tags` | text | no | JSON array of strings; total ≤ 500 characters; drop empty/duplicate values; reject `<`/`>` in each tag. |
| `categoryId` | text | no | One of the curated category IDs; default `25` (News & Politics). |
| `playlistId` | text | no | Empty means no playlist. Requires the manage scope; otherwise ignored with a warning. |
| `privacyStatus` | text | no | `public` / `unlisted` / `private`; default `private`. Forced to `private` when scheduled. |
| `madeForKids` | text | **yes** | `'true'` or `'false'`. Missing/other → 400. This is the self-declared audience. |
| `containsSyntheticMedia` | text | no | `'true'` / `'false'`; default `false`. |
| `scheduledFor` | text | no | ISO 8601. Must satisfy the shared 10-minute → 75-day window. |
| `channelId` | text | no | When present, must equal the connected channel id; otherwise 409. Reserved for multi-channel later. |

Limits live in `lib/youtube-constants.ts` (no server-only imports so the
client page can render counters from the same source):

```ts
export const YOUTUBE_TITLE_MAX = 100;
export const YOUTUBE_DESCRIPTION_MAX = 5000;
export const YOUTUBE_TAGS_MAX_CHARS = 500;
export const YOUTUBE_THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;
export const YOUTUBE_MAX_BYTES = 1024 * 1024 * 1024;
export const YOUTUBE_MAX_DURATION_SECONDS = 12 * 60 * 60;
export const YOUTUBE_ACCEPTED_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'] as const;
export const YOUTUBE_ACCEPTED_EXTENSIONS = ['.mp4', '.mov', '.webm'] as const;
export const YOUTUBE_CATEGORIES = [
  { id: '25', label: 'News & Politics' },
  { id: '22', label: 'People & Blogs' },
  { id: '24', label: 'Entertainment' },
  { id: '27', label: 'Education' },
  { id: '28', label: 'Science & Technology' },
  { id: '23', label: 'Comedy' },
  { id: '26', label: 'Howto & Style' },
  { id: '17', label: 'Sports' },
  { id: '20', label: 'Gaming' },
  { id: '10', label: 'Music' },
] as const;
```

### 6.4 Route flow (exact order)

```ts
export async function POST(request: Request) {
  // 1. Auth + connection gate
  const result = await requirePlatformConnection(request, 'youtube', 'publish a video');
  if (result.response) return result.response;
  const { access, connection } = result.context;

  if (!youtubePublishingEnabled()) {
    return NextResponse.json({ error: 'YouTube publishing is not enabled.' }, { status: 404 });
  }

  // 2. Parse the multipart body straight to disk
  let parsed: ParsedMultipart;
  try {
    parsed = await parseMultipartToDisk(request, {
      video: { maxBytes: YOUTUBE_MAX_BYTES, spool: 'file' },
      thumbnail: { maxBytes: YOUTUBE_THUMBNAIL_MAX_BYTES, spool: 'memory' },
    });
  } catch (error) {
    // 413 for MultipartTooLargeError, 400 otherwise
  }

  try {
    // 3. Envelope validation (type, size, duration)
    // 4. adapter.parse(parsed.fields) → metadata or 400 with { field }
    // 5. parseScheduledPublishTime(parsed.fields.scheduledFor) → 400
    // 6. adapter.publish(...) → outcome
    // 7. Persist + mirror:
    //      INSERT INTO youtube_videos (...)
    //      recordNativeSchedule({ platform: 'youtube', kind: 'video', ... })
    //      UPDATE youtube_videos SET scheduled_post_id = ...
    //    A persistence or mirror failure must NOT turn a successful upload
    //    into a 5xx: the video already exists on YouTube. Log it and return
    //    201 with a { field: 'calendar' } warning instead.
    // 8. Return 201
  } finally {
    await cleanupParsedMultipart(parsed);
  }
}
```

Response 201:

```json
{
  "id": "dQw4w9WgXcQ",
  "permalink": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "scheduledFor": "2027-01-01T09:00:00.000Z",
  "account": { "id": "UC...", "name": "Channel name" },
  "warnings": [
    { "field": "thumbnail", "message": "Thumbnail skipped — verify your channel to set custom thumbnails." }
  ],
  "quota": { "used": 13, "limit": 100, "remaining": 87, "resetsAt": "..." }
}
```

Failure responses:

| Status | `code` | When |
| --- | --- | --- |
| 400 | `invalid_fields` | Bad/missing title, description, tags, category, audience, schedule, file. Include `field` when known. |
| 401 | — | No session. |
| 403 | `permission` | Revoked grant, missing upload scope, `youtubeSignupRequired`. |
| 409 | `not_connected` | No `youtube_connections` row. |
| 413 | `too_large` | Video/thumbnail over the cap. |
| 415 | `unsupported_type` | Not MP4/MOV/WebM. |
| 429 | `quota_exceeded` | Local ledger or Google `quotaExceeded` / `uploadLimitExceeded`. Include `retryAt`. |
| 502 | `publish_failed` | Google 5xx, network failure, rejected upload. |
| 504 | `upload_timeout` | Optional mapping if the request is cut off; see risks. |

### 6.5 Metadata validation

New file: `lib/youtube-metadata.ts`

```ts
export type YouTubePublishMetadata = {
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  privacyStatus: 'public' | 'unlisted' | 'private';
  selfDeclaredMadeForKids: boolean;
  containsSyntheticMedia: boolean;
  playlistId: string | null;
  publishAt?: string; // RFC 3339, only when scheduled
};

export function parseYouTubeMetadata(
  fields: Record<string, string>,
  { scheduledFor }: { scheduledFor: string | null }
): { ok: true; metadata: YouTubePublishMetadata } | { ok: false; error: string; field?: string };
```

Rules:

1. `title = readText(fields.title, 100)`. Reject empty or containing `<`/`>`.
2. `description = readText(fields.description, 5000)`.
3. `tags`: accept a JSON array only (the UI sends `JSON.stringify(tags)`);
   fall back to comma-splitting for hand-written requests. Trim, drop empty,
   dedupe, reject any tag containing `<`/`>`, then enforce the 500-character
   total (sum of tag lengths + separators). On overflow, return a field error
   rather than silently truncating.
4. `categoryId`: default `'25'`; must be in `YOUTUBE_CATEGORIES`.
5. `privacyStatus`: default `'private'`; scheduled uploads force `'private'`.
6. `selfDeclaredMadeForKids`: `'true'`/`'false'` only; anything else is a 400.
7. `containsSyntheticMedia`: `'true'` only when explicitly set.
8. `playlistId`: trim; empty → `null`. If `youtubePlaylistWritesEnabled()` is
   false or the stored grant lacks the manage scope, keep the value but let
   the adapter return a warning and skip the insert (do not reject the
   upload).
9. `publishAt`: set from `scheduledFor` only; the shared parser already
   enforces the window.

### 6.6 Upload pipeline

#### Extend `YouTubeMetadata`

In `lib/youtube.ts` (or a shared type module):

```ts
export type YouTubeMetadata = {
  title: string;
  description: string;
  privacyStatus: 'public' | 'unlisted' | 'private';
  selfDeclaredMadeForKids: boolean; // renamed from madeForKids
  containsSyntheticMedia?: boolean;
  tags?: string[];
  categoryId?: string;
  publishAt?: string;
};
```

The upload session body becomes:

```json
{
  "snippet": {
    "title": "…",
    "description": "…",
    "tags": ["…"],
    "categoryId": "25"
  },
  "status": {
    "privacyStatus": "private",
    "selfDeclaredMadeForKids": false,
    "containsSyntheticMedia": false,
    "publishAt": "2027-01-01T09:00:00.000Z"
  }
}
```

`part=snippet,status` stays. Do not set `license`, `embeddable`, or
`defaultLanguage` in v1.

#### Resumable upload with resume support

Replace the single-shot `uploadYouTubeFile` with
`uploadYouTubeFileResumable(location, filePath, size, contentType)`:

1. `PUT` the whole file (or the remainder) with `fileUploadInit`.
2. On `308 Resume Incomplete`, read the `Range` response header
   (`bytes=0-12345`), set `offset = end + 1`, and send the remainder with a
   `Content-Range: bytes <offset>-<size-1>/<size>` header.
3. Retry a 5xx/network failure at most twice with a short backoff, resuming
   from the last acknowledged offset when the server gave one.
4. On `200/201`, parse the JSON and require `id`.
5. On `4xx`, parse Google's `error.errors[0].reason` and throw a typed
   `YouTubeApiError`.

Add to `lib/media-file.ts`:

```ts
export function fileBodyStreamFrom(filePath: string, start: number): ReadableStream<Uint8Array>;
export function fileUploadInitFrom(
  filePath: string,
  size: number,
  start: number,
  base?: RequestInit
): RequestInit;
```

Keep the existing `fileUploadInit` as `start = 0` for other callers.

#### Pipeline function

`lib/publishing/youtube.ts`:

```ts
export async function publishYouTubeVideoFile({
  accessToken,
  metadata,
  file,
}: {
  accessToken: string;
  metadata: YouTubeMetadata;
  file: { path: string; size: number; type: string };
}): Promise<{ id: string; permalink: string }>;
```

- Validate `file.size > 0` and `<= YOUTUBE_MAX_BYTES`.
- Create the session with the exact byte size and content type.
- Stream from the temp file; no heap copy.
- Return `https://www.youtube.com/watch?v=<id>`.
- Delete the old staged-blob `publishYouTubeVideo` (no callers after the new
  route lands) and rewrite its tests.

#### Thumbnail

`lib/youtube.ts`:

```ts
export async function setYouTubeThumbnail({
  accessToken,
  videoId,
  bytes,
  contentType,
}: {
  accessToken: string;
  videoId: string;
  bytes: Buffer;
  contentType: string;
}): Promise<void>;
```

- `POST https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=...&uploadType=media`
  with the raw image body and `content-type`.
- Cost: 50 units.
- If Google returns 403 `forbidden` / `insufficientPermissions` (channel not
  verified), do not fail the publish. Return a warning and set
  `thumbnail_status='failed'`.
- If the video is a Short that is still processing, `thumbnails.set` can
  fail. Set `thumbnail_status='pending'` and let `syncYouTubeVideos()` retry
  after `processingStatus === 'succeeded'`.

#### Playlist

`lib/youtube.ts`:

```ts
export async function listYouTubePlaylists(accessToken: string): Promise<PlaylistSummary[]>;
export async function insertYouTubePlaylistItem({
  accessToken,
  playlistId,
  videoId,
}: { accessToken: string; playlistId: string; videoId: string }): Promise<void>;
```

- `insert` is `POST /youtube/v3/playlistItems?part=snippet`, body
  `{ snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } }`.
- Cost: 50 units.
- Requires `https://www.googleapis.com/auth/youtube`. If the grant lacks it,
  skip, return `{ field: 'playlist', message: 'Reconnect YouTube with
  playlist access to add this video to a playlist.' }`, and set
  `playlist_status='failed'`.
- Any other playlist failure is a warning, never a failed publish.

### 6.7 Scheduling

- The upload is created with `privacyStatus:'private'` and
  `status.publishAt = scheduledFor` in the **insert** call. This is atomic;
  no second `videos.update` is needed.
- `publishAt` is only valid on a private, never-published video. Every new
  upload satisfies that. Rescheduling after the video is public is not
  supported; a failed scheduled video must be re-uploaded.
- The UI forces visibility to Private and disables the visibility select
  while scheduling (copy the old YouTube page behaviour).
- Mirror with `recordNativeSchedule`:

```ts
await recordNativeSchedule({
  workspaceId,
  userId,
  kind: 'video',
  text: title,
  scheduledFor: scheduledFor ? new Date(scheduledFor) : null,
  results: [{
    page: { id: connection.platformUserId, name: connection.username },
    ok: true,
    id: outcome.id,
    permalink: outcome.permalink,
  }],
  platform: 'youtube',
});
```

- The existing `syncNativeSchedules()` already probes `privacyStatus` every
  minute, applies the grace window, and flips the row. Do not duplicate that
  logic.
- The Calendar link is `/youtube` via `kindComposerPath('youtube-video')`.
  Ensure `app/api/youtube/videos` failures use kind `'youtube-video'` for the
  notification bell (existing `youtubeErrorResponse` callers use that kind).

### 6.8 Quota

New file: `lib/youtube-quota.ts`.

As of the December 2026 YouTube Data API quota docs:

- `videos.insert` and `search.list` each have their **own** default bucket of
  **100 calls/day**.
- All other endpoints share **10,000 units/day**.
- Daily quotas reset at **midnight Pacific Time**.
- Costs: `videos.insert` 1 (upload bucket), `thumbnails.set` 50,
  `playlistItems.insert` 50, `videos.list` 1, `channels.list` 1,
  `playlists.list` 1.

Do not hardcode the old "~1,600 units per upload / ~6 per day" assumption.
The owner must still confirm the project's actual quota tier in Google Cloud
Console; the code reads a configurable soft limit.

Table:

```sql
CREATE TABLE IF NOT EXISTS youtube_upload_daily (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  day DATE NOT NULL,              -- Pacific calendar date
  uploads INTEGER NOT NULL DEFAULT 0,
  units INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, day)
);
```

Functions:

```ts
export function pacificDay(now?: Date): string; // YYYY-MM-DD
export async function readYouTubeQuota(workspaceId: string): Promise<{
  used: number; limit: number; remaining: number; resetsAt: string;
}>;
export async function reserveYouTubeUpload(workspaceId: string): Promise<boolean>;
export async function releaseYouTubeUpload(workspaceId: string): Promise<void>;
export async function recordYouTubeUnits(workspaceId: string, units: number): Promise<void>;
```

Reserve atomically:

```sql
INSERT INTO youtube_upload_daily (workspace_id, day, uploads)
VALUES (${workspaceId}, ${day}, 1)
ON CONFLICT (workspace_id, day)
DO UPDATE SET uploads = youtube_upload_daily.uploads + 1
WHERE youtube_upload_daily.uploads < ${limit}
RETURNING uploads;
```

- No returned row → `YouTubeQuotaExceededError` → 429 with `retryAt`.
- Release only when the failure happened **before** YouTube accepted the
  upload (session creation/upload failure). Once a video id exists, keep the
  reservation. Release uses `GREATEST(uploads - 1, 0)` so a double release
  cannot go negative.
- `limit = Number(process.env.YOUTUBE_DAILY_UPLOAD_LIMIT ?? 100)`. Recommend
  starting at `20` until the owner confirms volume.
- `resetsAt` = next midnight `America/Los_Angeles` as ISO.
- If the ledger read fails, log and allow the upload (do not block publishing
  on a bookkeeping table).

UI: show `remaining / limit uploads left today` in the composer card header
and a warning banner when `remaining <= 5`. On 429, show "YouTube's daily
upload limit is reached. Try again after {local reset time}."

### 6.9 Processing status

Table:

```sql
CREATE TABLE IF NOT EXISTS youtube_videos (
  id BIGSERIAL PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  title TEXT NOT NULL,
  privacy_status TEXT NOT NULL,
  publish_at TIMESTAMPTZ,
  upload_status TEXT NOT NULL DEFAULT 'uploaded',
  processing_status TEXT,
  failure_reason TEXT,
  thumbnail_status TEXT NOT NULL DEFAULT 'none',
  playlist_id TEXT,
  playlist_status TEXT NOT NULL DEFAULT 'none',
  scheduled_post_id BIGINT REFERENCES scheduled_posts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, video_id)
);

CREATE INDEX IF NOT EXISTS youtube_videos_workspace_created_idx
  ON youtube_videos (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS youtube_videos_processing_idx
  ON youtube_videos (created_at)
  WHERE upload_status = 'uploaded';
CREATE INDEX IF NOT EXISTS youtube_videos_thumbnail_idx
  ON youtube_videos (updated_at)
  WHERE thumbnail_status = 'pending';
```

Values:

- `upload_status`: `uploaded` → `processed` | `failed` | `rejected` | `deleted`.
- `processing_status`: `processing` | `succeeded` | `failed` | `terminated`
  | `null` (unknown).
- `thumbnail_status`: `none` | `pending` | `set` | `failed`.
- `playlist_status`: `none` | `set` | `failed`.

Extend `fetchYouTubeVideoStatus` to request
`part=status,processingDetails,snippet` and return:

```ts
{
  uploadStatus: string | null;
  processingStatus: string | null;
  failureReason: string | null;
  rejectionReason: string | null;
  privacyStatus: string | null;
  publishAt: string | null;
  thumbnail: string | null;
}
```

New route `GET /api/youtube/videos/[videoId]/status`:

- Auth via `requireWorkspace`; the row must belong to the workspace.
- Refresh the token with the stored connection.
- Call `fetchYouTubeVideoStatus`.
- Update `youtube_videos` (`upload_status`, `processing_status`,
  `failure_reason`, `thumbnail_status` when a custom thumbnail now appears).
- If `thumbnail_status='pending'` and processing succeeded, retry the
  thumbnail once.
- Return `{ id, uploadStatus, processingStatus, privacyStatus, ready,
  failureReason, thumbnail, publishAt }`.
- A non-OK/malformed Google response must be `503 { retryable: true }`, not a
  fake failure.

Page polling:

- After a 201, if `uploadStatus !== 'processed'`, poll every 5 seconds for up
  to 5 minutes.
- Stop on `processed`, `failed`, `rejected`, unmount, or user cancellation.
- Show "Uploaded. YouTube is processing this video." and then "Ready on
  YouTube." with a Studio link.
- Do not re-upload on a processing failure; show the failure and a link to
  YouTube Studio.

Background sweep `syncYouTubeVideos()` in `lib/schedule-worker.ts`:

- Called from `publishDuePosts()` (so the existing cron/manual trigger covers
  it) after `syncNativeSchedules()`.
- Select up to 20 rows where:
  - `upload_status='uploaded'` and `created_at < now() - 5 minutes`, or
  - `thumbnail_status='pending'` and `updated_at < now() - 10 minutes`.
- Probe with a fresh token; update the row.
- On terminal failure, notify the workspace once (`notifyWorkspace`) and stop
  polling. Reuse `scheduled_publish_failure` for scheduled rows; for immediate
  rows use the existing failure notification type or add a
  `youtube_processing_failed` type (owner decision, §12).
- Each row is its own try/catch so one bad video cannot starve the sweep.

### 6.10 Error mapping and retry

Extend `lib/publishing/errors.ts`:

```ts
export class YouTubeApiError extends Error {
  status: number;
  reason: string | null;   // Google errors[0].reason
  retryable: boolean;
  retryAt?: string;
}
```

`youtubeErrorResponse` should return:

| Google reason / condition | HTTP | `code` | UI message |
| --- | --- | --- | --- |
| local ledger full | 429 | `quota_exceeded` | "YouTube's daily upload limit is reached. Try again after …" |
| `quotaExceeded`, `uploadLimitExceeded` | 429 | `quota_exceeded` | Same; include `retryAt` = next midnight PT. |
| `youtubeSignupRequired` | 403 | `permission` | "This Google account has no YouTube channel." |
| `insufficientPermissions`, missing scope | 403 | `permission` | "Reconnect YouTube to grant the missing permission." |
| `invalidTitle`, `invalidDescription`, `invalidTags`, `invalidCategoryId`, `invalidPublishAt`, `invalidPrivacyStatus` | 400 | `invalid_fields` | Field-specific message; no bell notification. |
| `videoTooLong`, `uploadTooLarge`, `invalidVideoMetadata` | 400 | `invalid_fields` | Field-specific message; no bell notification. |
| `forbidden` on thumbnail | 201 + warning | — | "Thumbnail skipped — verify your channel." |
| `forbidden` on playlist | 201 + warning | — | "Reconnect with playlist access." |
| network / 5xx after retries | 502 | `publish_failed` | "YouTube could not be reached. Try again." + bell. |
| processing `failed`/`terminated` | status endpoint | — | "YouTube could not process this video: …" |

Retry policy:

- **Automatic**: one retry for session creation and idempotent reads on
  network/5xx; up to two resume attempts for an interrupted resumable upload.
- **Manual**: quota, auth, invalid metadata, processing failure. Keep the
  selected file and fields in the composer so the user can fix and retry
  without re-picking.
- **Never** retry a `videos.insert` that already returned an id; that creates
  duplicates.
- Redact tokens in every message (`redactTokens`).

### 6.11 Notifications and analytics

- Upload/auth/quota failures: `notifyPublishAttemptFailure` with
  `kind: 'youtube-video'` (existing link `/youtube`).
- Post-upload bookkeeping failures (`youtube_videos` insert,
  `recordNativeSchedule`) are logged and returned as warnings, never as a
  failed publish. The YouTube video is already the source of truth; a
  `calendar` warning tells the user the Calendar entry may be missing.
- Scheduled success/failure: the existing schedule worker already notifies.
- Processing failure: one notification per video, deduped by
  `youtube_videos.updated_at`/a `notified_at` column if needed.
- Analytics: no new code beyond restoring `/api/youtube/insights`. The
  existing recent-video list is enough for v1.

### 6.12 Config and environment

Add to `README.md` and the deployment docs:

| Variable | Required | Purpose |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | yes (for YouTube) | OAuth client. Already documented. |
| `GOOGLE_CLIENT_SECRET` | yes (for YouTube) | OAuth client secret. |
| `GOOGLE_REDIRECT_URI` | optional | Defaults to `${BETTER_AUTH_URL}/api/youtube/callback`. |
| `YOUTUBE_PUBLISHING_ENABLED` | yes for rollout | `1` enables the page + publish route; anything else keeps it off. |
| `YOUTUBE_DAILY_UPLOAD_LIMIT` | optional | Soft workspace limit; default `100`, recommend `20` initially. |
| `YOUTUBE_PLAYLIST_SCOPE` | optional | `1` requests the `youtube` manage scope for playlist writes. |

`scripts/verify-render-env.mjs`: add `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET` only when `YOUTUBE_PUBLISHING_ENABLED=1` is part of the
deployment, so non-YouTube deployments are not blocked. The script is static;
the simplest implementation is to add them to `REQUIRED_ENV_VARS` once the
owner turns the flag on for production, and document that in the rollout
checklist.

---

## 7. UI design

### 7.1 Route and component split

| File | Kind | Responsibility |
| --- | --- | --- |
| `app/youtube/page.tsx` | server component | Reads `youtubePublishingEnabled()`. Renders the composer or a rollout notice. No client hooks. |
| `app/youtube/youtube-composer.tsx` | client component | All state, XHR upload, polling, fields, preview, assistant. |
| `app/youtube/youtube-composer.test.tsx` | test | Component tests. |

The server wrapper exists so the feature flag never leaks into the client
bundle and so `/youtube` can show a truthful "not enabled" state instead of
404 while the sidebar still links to it.

### 7.2 Layout

Copy the Facebook videos page anatomy. Keep the same max width, header,
grid, card, sticky rail, and footer behaviours.

```
PlatformPublishPage (AppFrame + header + connect gate)
┌─────────────────────────────────────────────────────────────────────┐
│ eyebrow: Publishing                                                 │
│ h1: YouTube                                                         │
├─────────────────────────────────────────────────────────────────────┤
│ ┌ main column: minmax(0,1fr) ─────────────┐ ┌ aside: 360px ───────┐ │
│ │ ComposerCard "New video"                │ │ MediaPreviewCard    │ │
│ │  badge: MP4/MOV/WebM · 1 GB max         │ │  status: Draft /    │ │
│ │  headerRight: "88 uploads left today"   │ │  Ready to publish   │ │
│ │                                         │ │  label: YouTube     │ │
│ │  FilePicker                             │ │                     │ │
│ │  file meta row (size · duration)        │ │  MediaPreviewMedia  │ │
│ │                                         │ │   <video> or        │ │
│ │  Title                 | Thumbnail      │ │   thumbnail image   │ │
│ │  Description                            │ │                     │ │
│ │  Tags                                   │ │  body:              │ │
│ │  Category              | Playlist       │ │   title             │ │
│ │  Visibility            | Audience       │ │   channel row       │ │
│ │  [ ] Altered/synthetic content          │ │   visibility pill   │ │
│ │  Channel (single)                       │ │   tags chips        │ │
│ │  ScheduleField                          │ │   schedule chip     │ │
│ │  [Publish video] [Uploading 42%…]       │ │   checklist         │ │
│ │  ResultList                             │ │                     │ │
│ └─────────────────────────────────────────┘ └─────────────────────┘ │
│ AssistantChat (description draft)                                   │
└─────────────────────────────────────────────────────────────────────┘
```

Order rationale: file first (so the preview appears), then the title +
thumbnail row copied from `app/videos/page.tsx`, then description, then the
YouTube-only metadata, then destination + schedule + publish. The Facebook
page's mute/animation/narration blocks are omitted because they are Facebook
media-processing features, not YouTube upload metadata. This is a layout
copy, not a feature-for-feature copy.

### 7.3 Field specification

| Field | Control | Default | Validation / copy |
| --- | --- | --- | --- |
| Video | `FilePicker` | none | MP4/MOV/WebM, ≤1 GB. `mediaFileError` with `typeLabel: 'an MP4, MOV, or WebM file'`. |
| Thumbnail | `<input type="file">` in the title row | none | JPEG/PNG, ≤2 MB. Hint: "JPEG/PNG · 2 MB · 1280×720". Preview shows the image once picked. |
| Title | `input` | empty | `maxLength={100}`, counter `${n}/100`. Placeholder: "The headline, YouTube edition". |
| Description | `textarea` | empty | `maxLength={5000}`, counter. Placeholder: "Context for the video — sourced stories, credits, links." `AssistantChat` targets this field. |
| Tags | `input` (comma-separated) or chip field | empty | Hint: `${chars}/500 characters · comma-separated`. Parse on submit; show chips under the input when non-empty. |
| Category | `select` | `25` News & Politics | Static `YOUTUBE_CATEGORIES`. |
| Playlist | `select` | empty | Options from `/api/youtube/playlists`; "No playlist" first. Disabled with a hint when the manage scope is missing. |
| Visibility | `select` | `private` | Public / Unlisted / Private. Disabled + forced Private when scheduling. |
| Audience | radio group, **required** | none | "Yes, made for kids" / "No, not made for kids". Hint: "YouTube requires this declaration for every upload." Publish disabled until chosen. |
| Synthetic media | checkbox | unchecked | "Altered or synthetic content" + hint "Disclose realistic content generated or meaningfully altered by AI." Maps to `containsSyntheticMedia`. |
| Channel | `PageSelector` with `label="Channel"` | connected channel | One synthetic `ManagedPage` built from `connection.account`; it renders "Posting to <channel>." Add optional `label`/`emptyLabel` props to `PageSelector` (defaults preserve Facebook). |
| Schedule | `ScheduleField` | off | `label="Schedule on YouTube"`, `hint="Uploads now. YouTube keeps it Private and publishes it at this time."` |
| Publish | `Button variant="brand"` | — | Label: `Publish video` / `Schedule video` / `Uploading ${pct}%…` / `Processing on YouTube…`. |

### 7.4 Reused vs duplicated

| Item | Decision |
| --- | --- |
| `PlatformPublishPage` | **Reuse unchanged.** Pass `useYouTubeConnection()` as the connection state; `mark={<PlatformMark platform="youtube" />}`; `gateHint={GATE_HINTS.youtube}`; `connectLabel="Connect YouTube"`. |
| `ComposerCard`, `FieldLabel`, `FilePicker`, `ScheduleField`, `ResultList`, `inputClass`, `textareaClass`, `mediaFileError`, `PublishResult` | **Reuse unchanged.** |
| `PageSelector` | **Reuse with a backwards-compatible optional `label` prop** (default `'Pages'`). Facebook rendering is unchanged. |
| `MediaPreviewCard`, `MediaPreviewMedia` | **Reuse unchanged** for the sticky rail shell. |
| `YouTubePreview` | **Reuse body**, add optional `chrome?: boolean` (default `true`) and `thumbnailUrl?: string | null`. The `/youtube` page renders it inside `MediaPreviewCard` with `chrome={false}` so the rail matches the Facebook page's preview card. Existing callers keep the framed card. |
| `AssistantChat` | **Reuse unchanged**, draft = description, `contextLabel="YouTube description (5,000 character limit)"`. |
| `useScheduleRetry` | **Reuse unchanged**; on a schedule rejection with `earliest`, reopen the retry dialog. |
| Composer state + XHR upload loop | **Duplicate from `app/videos/page.tsx`** with YouTube fields. Extracting a shared hook would touch the Facebook page and risk regressions; duplicate with a `// Mirrors app/videos/page.tsx` comment, and extract later if a third platform appears. |
| FB mute audio / animation / narration / avatar / audience targeting / multi-page / 45-min check / 200-char title | **Do not copy.** Replace with YouTube-specific metadata. |

### 7.5 Composer states

1. **Disconnected / not configured** — `PlatformPublishPage` connect gate.
2. **Connected, empty** — form enabled, preview says "Choose a video".
3. **File picked** — preview shows the local video; file meta row shows size;
   publish disabled until title + audience are set.
4. **Uploading** — XHR progress 0–100%; fields and picker disabled; schedule
   field locked; show "Keep this tab open."
5. **Uploaded / processing** — progress 100%, button says "Processing on
   YouTube…"; poll status; toast "Uploaded. YouTube is processing this
   video."
6. **Scheduled** — toast "Video scheduled on YouTube"; Calendar link;
   visibility stays Private.
7. **Success** — `ResultList` row with channel name and watch URL; reset
   title/description/tags/thumbnail/file; keep the category, audience, and
   visibility defaults? Reset to safe defaults (Private, audience unset).
8. **Failure** — `ResultList` error row, toast, fields and file retained for
   retry. Quota failures show the reset time and disable the button until
   then.

### 7.6 Client upload and polling

Copy the `app/videos/page.tsx` XHR wrapper, simplified:

```ts
const xhr = new XMLHttpRequest();
xhr.open('POST', '/api/youtube/videos');
xhr.upload.onprogress = (event) => {
  if (event.lengthComputable) setUploadPct(Math.round(event.loaded / event.total * 100));
};
xhr.onload = () => { /* parse JSON, handle 201/400/403/409/429/502 */ };
xhr.onerror = () => { /* network failure */ };
xhr.send(form);
```

FormData fields:

```
video, thumbnail?, title, description, tags (JSON), categoryId,
playlistId, privacyStatus, madeForKids ('true'|'false'),
containsSyntheticMedia ('true'|'false'), scheduledFor?
```

After 201:

```ts
const id = data.id;
// poll /api/youtube/videos/${id}/status until processed or 5 minutes
```

Keep `xhrRef` and abort on unmount; a response that arrives after the file
was replaced must not overwrite the new composer state (copy the
`fileGeneration` guard from the Facebook page).

### 7.7 Other surfaces

#### Settings → Publishing

Add `components/youtube/youtube-settings-card.tsx` below the Facebook card:

- Status line: configured / connected / unreachable.
- Channel name + id; scope chips; token expiry; quota used/limit.
- **Connect** / **Reconnect** (when a scope is missing) / **Disconnect**
  (confirm, then `POST /api/youtube/disconnect`, then `refresh()`).
- Link to `/youtube`.
- Feature-flag off: card explains that YouTube publishing is not enabled.

#### Accounts

`app/accounts/page.tsx` currently lists YouTube only in the `DESIGNED`
array and counts only Facebook + Instagram as live. Add a live YouTube
section (same pattern as Facebook/Instagram) when the feature flag is on:

- Uses `useYouTubeConnection()`.
- Shows connected channel, scopes, quota, and a Connect/Disconnect action.
- Remove YouTube from `DESIGNED` (or keep it only when the flag is off) so
  the same channel is not listed twice.

#### Platforms

`app/platforms/page.tsx` already renders YouTube from
`useYouTubeConnection()` and links to `/youtube`. Update only the
capability/copy rows to mention tags, category, thumbnail, and playlists
once those land. No structural change.

#### App frame

No code change required: restoring `/api/youtube/status` fixes the status
call, the sidebar link, and the external channel link. Verify the
`platformSection === 'youtube'` composer link still points to `/youtube`
(it already does).

### 7.8 Accessibility

- Every input has a label via `FieldLabel` / `htmlFor`.
- Counters use plain text, not `aria-live` (they would announce every key).
- Upload progress: `role="progressbar"` with `aria-valuenow` /
  `aria-valuemin` / `aria-valuemax`, plus a polite status message.
- Audience radio group: `role="radiogroup"` + `aria-label="Audience"`;
  error linked with `aria-describedby`.
- Errors use `role="alert"` and `aria-invalid` on the field.
- Disabled publish has an adjacent reason (missing file/title/audience),
  not just a disabled attribute.
- Chips are removable with labelled buttons ("Remove tag <tag>").
- Preview media is decorative; the title/channel text carries the meaning.

---

## 8. File-by-file change list

### New

| Path | Purpose |
| --- | --- |
| `docs/plans/youtube-platform.md` | This plan. |
| `app/youtube/page.tsx` | Server wrapper + feature flag. |
| `app/youtube/youtube-composer.tsx` | Client composer. |
| `app/youtube/youtube-composer.test.tsx` | Component tests. |
| `app/api/youtube/connect/route.ts` (+ test) | OAuth start. |
| `app/api/youtube/callback/route.ts` (+ test) | OAuth callback. |
| `app/api/youtube/disconnect/route.ts` (+ test) | Delete + revoke. |
| `app/api/youtube/status/route.ts` (+ test) | Status + capabilities + quota. |
| `app/api/youtube/insights/route.ts` (+ test) | Restore Analytics feed. |
| `app/api/youtube/videos/route.ts` (+ test) | Multipart publish. |
| `app/api/youtube/videos/[videoId]/status/route.ts` (+ test) | Processing status. |
| `app/api/youtube/playlists/route.ts` (+ test) | Playlist options. |
| `lib/youtube-constants.ts` | Shared limits/categories (client-safe). |
| `lib/youtube-metadata.ts` (+ test) | Field parsing/validation. |
| `lib/youtube-quota.ts` (+ test) | Pacific-day ledger. |
| `lib/publishing/video-platform.ts` (+ test) | Adapter contract + registry. |
| `lib/publishing/platforms/youtube.ts` (+ test) | YouTube adapter. |
| `lib/publishing/platforms/facebook.ts` | Reference adapter (tests only). |
| `components/youtube/youtube-settings-card.tsx` (+ test) | Settings UI. |
| `scripts/migrate-youtube-publishing.mjs` | `youtube_videos` + `youtube_upload_daily`. |
| `e2e/youtube-publish.spec.ts` | Playwright flow. |

### Modified

| Path | Change |
| --- | --- |
| `lib/youtube.ts` | Add `categoryId`, `containsSyntheticMedia`, `selfDeclaredMadeForKids`; resumable resume; thumbnail/playlist helpers; `YouTubeApiError`; richer status probe. |
| `lib/publishing/youtube.ts` | Replace staged-blob `publishYouTubeVideo` with `publishYouTubeVideoFile`; rewrite tests. |
| `lib/publishing/errors.ts` | 429/`retryAt`, field-specific 400s, typed YouTube errors. |
| `lib/media-file.ts` | `fileBodyStreamFrom` / `fileUploadInitFrom` for resume. |
| `lib/schedule-worker.ts` | `syncYouTubeVideos()` after `syncNativeSchedules()`; tests. |
| `components/publishing/publish-page.tsx` | Optional `label`/`emptyLabel` on `PageSelector`; optional progress primitives if not kept in the page. |
| `components/youtube-preview.tsx` | Optional `chrome` / `thumbnailUrl`; keep default behaviour. |
| `app/settings/page.tsx` | Mount the YouTube settings card. |
| `app/accounts/page.tsx` | Add live YouTube section; remove from `DESIGNED` when enabled. |
| `app/platforms/page.tsx` | Copy only (capabilities/notes). |
| `lib/schema.sql` | Append the two tables. |
| `scripts/prepare-e2e-db.mjs` | Required tables/columns. |
| `scripts/verify-production-schema.mjs` | Required tables/columns. |
| `scripts/run-migrations.test.ts` | Include the new migration in the fixture expectation. |
| `README.md` | Env vars, Google setup, rollout flag. |
| `scripts/verify-render-env.mjs` | Add Google vars only when YouTube is enabled in the deployment. |
| `app/api/schedule/run` | No code change if `syncYouTubeVideos()` is called inside `publishDuePosts()`; otherwise call it here. |

### Explicitly untouched

- `app/videos/page.tsx`
- `app/api/videos/route.ts`
- `lib/publishing/videos.ts`
- `lib/publishing/crosspost.ts`
- All Facebook/Instagram/TikTok behaviour.

---

## 9. Tests

### 9.1 Unit — lib

`lib/youtube-metadata.test.ts`

- Accepts a valid payload; defaults category to 25 and privacy to private.
- Rejects empty/101-char title; rejects `<`/`>`.
- Rejects description > 5,000 (server also slices; assert explicit error).
- Parses JSON tags; falls back to comma-separated; trims/dedupes; enforces
  500-character total; rejects tags with `<`/`>`.
- Rejects an unknown category.
- Requires `madeForKids` `'true'`/`'false'`; rejects missing/`'yes'`.
- Forces private when `scheduledFor` is set.
- `containsSyntheticMedia` only true when explicitly `'true'`.
- Playlist id is preserved but marked unavailable without the manage scope.

`lib/youtube-quota.test.ts`

- `pacificDay` around UTC midnight (e.g. 2026-12-11T07:59Z is Dec 10 PT;
  08:00Z is Dec 11 PT).
- Reserve increments; no row at limit; release decrements; read returns
  remaining/resetsAt.
- DB failure allows the upload and logs.

`lib/youtube.test.ts` (extend)

- Upload session body includes `snippet.categoryId`, `status.selfDeclaredMadeForKids`,
  `status.containsSyntheticMedia`, `status.publishAt`.
- Resumable upload resumes after a 308 with a `Range` header; sends
  `Content-Range`; succeeds on the second attempt.
- Maps `quotaExceeded` to a 429-shaped error with `retryAt`.
- `setYouTubeThumbnail` posts the raw image and maps 403 to a typed
  permission error.
- `listYouTubePlaylists` / `insertYouTubePlaylistItem` request shapes.
- `fetchYouTubeVideoStatus` parses `processingDetails`, `failureReason`,
  `publishAt`.

`lib/publishing/platforms/youtube.test.ts`

- Reserved quota → upload → thumbnail → playlist happy path.
- Upload failure releases the reservation.
- Thumbnail failure returns a warning and does not throw.
- Playlist failure returns a warning and does not throw.
- Missing manage scope skips playlist without an API call.
- Missing upload scope throws a typed permission error.

`lib/publishing/video-platform.test.ts`

- Registry returns the YouTube adapter.
- Facebook reference adapter satisfies the contract with a mocked
  `publishPageVideo`.

`lib/schedule-worker.test.ts` (extend)

- `syncYouTubeVideos` updates processing/thumbnail status.
- Inconclusive probe backs off and does not mark failed.
- A failing row does not abort the rest of the sweep.

### 9.2 Route tests

`app/api/youtube/videos/route.test.ts`

Mock `@/lib/db`, `@/lib/publishing/connection`,
`@/lib/publishing/platforms/youtube`, `@/lib/schedule-mirror`,
`@/lib/media-file`, `@/lib/notifications`, and the adapter.

Cases:

- 201 immediate upload; mirrors a `published` row with platform youtube.
- 201 scheduled upload; metadata has `publishAt`; privacy forced private.
- 400 missing `madeForKids`.
- 400 invalid title/tags/category.
- 400 schedule inside the 10-minute floor / beyond 75 days.
- 413 oversized video; 415 wrong type.
- 409 `channelId` mismatch.
- 429 local quota; 429 Google quota with `retryAt`.
- 403 revoked token; 409 not connected.
- 502 upload failure; failure notification fired.
- `cleanupParsedMultipart` called on success and failure.
- Thumbnail/playlist warnings are returned in 201, not converted to errors.

`app/api/youtube/status`, `connect`, `callback`, `disconnect`, `insights`
tests: restore the old tests from `23691aa^` and add:

- status includes `capabilities.playlist` and `quota`.
- disconnect revokes best-effort and still deletes on revoke failure.
- callback stores encrypted tokens and clears cookies.
- insights returns `connected:false` when unconfigured.

`app/api/youtube/videos/[videoId]/status/route.test.ts`

- 401/404 for another workspace's video.
- Updates `youtube_videos` on `processing` → `succeeded`.
- Retries a pending thumbnail once processing succeeds.
- Returns 503 for an inconclusive Google response.

`app/api/youtube/playlists/route.test.ts`

- Returns playlists on a manage/readonly grant.
- 403 `scope_missing` when the grant lacks the manage scope.
- 502 on Google failure.

### 9.3 Component tests

`app/youtube/youtube-composer.test.tsx`

Mock `sonner`, `AssistantChat`, `MediaPreviewCard` (as in
`app/videos/page.test.tsx`), `YouTubePreview`, `useYouTubeConnection`, and
`XMLHttpRequest`.

Cases:

- Renders the FB-compatible sections: file picker, title, thumbnail,
  description, tags, category, playlist, visibility, audience, schedule,
  publish, result list.
- Publish disabled until file + title + audience are present.
- Audience radio is required; selecting "No" enables publish.
- Selecting a schedule forces visibility to Private and disables the select.
- Title counter stops at 100; description counter stops at 5,000.
- Tags over 500 characters show a field error and block publish.
- Playlist select is disabled with a reconnect hint when the scope is
  missing.
- XHR progress updates the button text (`Uploading 42%…`).
- 201 shows the result row and starts processing polling.
- 429 shows the quota message and disables publish until reset.
- 400 schedule `earliest` opens `useScheduleRetry`.
- Successful publish resets the composer; failed publish retains the file
  and fields.

`components/youtube/youtube-settings-card.test.tsx`

- Disconnected/configured/connected states.
- Connect calls `connect`; disconnect calls the endpoint then `refresh`.
- Reconnect is offered when the manage scope is missing.

### 9.4 E2E

`e2e/youtube-publish.spec.ts`

Using the existing `page.route("**/api/**")` pattern:

- Seed `/api/auth/get-session` and `/api/youtube/status` as connected.
- Seed `/api/youtube/playlists` with two playlists.
- Load `/youtube` (run the server with `YOUTUBE_PUBLISHING_ENABLED=1`).
- Assert the composer layout and preview rail.
- Try publish with no file/title/audience → inline reasons, no request.
- Attach a tiny fixture video (or intercept the file input), fill title,
  choose audience, choose category/playlist, and submit.
- Intercept `POST /api/youtube/videos` and assert the multipart fields
  (`madeForKids`, `categoryId`, `tags`, `privacyStatus`, `scheduledFor`).
- Fulfil 201 and assert the result row + processing message.
- Enable scheduling and assert the visibility select is Private/disabled.

A second spec can cover the quota 429 banner. Keep the E2E suite fast; do
not upload a real GB file.

### 9.5 Manual verification before rollout

- Real Google test user, private upload from the composer.
- Scheduled upload → appears Private in YouTube Studio → Calendar row is
  `scheduled` → after the slot the worker flips it to `published`.
- Thumbnail on a verified channel; thumbnail warning on an unverified one.
- Playlist with the manage scope; disabled field without it.
- Quota: temporarily set `YOUTUBE_DAILY_UPLOAD_LIMIT=1`, upload once, verify
  the second attempt is blocked with the reset time.
- Disconnect: token row deleted, page returns to the connect gate.

---

## 10. Rollout and feature flag

### 10.1 Flag

`lib/feature-flags.ts`:

```ts
export function youtubePublishingEnabled(): boolean {
  return process.env.YOUTUBE_PUBLISHING_ENABLED === '1';
}
```

- `app/youtube/page.tsx`: flag off → rollout notice with an explanation and
  a link to Settings; flag on → composer.
- `POST /api/youtube/videos`, `GET /api/youtube/playlists`: flag off → 404.
- `status` / `insights` / `connect` / `callback` / `disconnect` remain
  available (read-only surfaces) so the sidebar, Accounts, Platforms, and
  Analytics do not 404 even before the composer ships.
- The flag is server-only. Do not add `NEXT_PUBLIC_`.

### 10.2 Phases

| Phase | Ship | Exit criteria |
| --- | --- | --- |
| 0. Repair | Restore connect/callback/disconnect/status/insights + tests. Page still gated. | No 404s; `npm run typecheck`, unit tests, and the existing E2E suite pass. |
| 1. Internal upload | `/youtube` composer with file/title/description/privacy/audience; immediate upload only; no schedule/thumbnail/playlist. | One real private upload on a test channel; quota ledger increments; failure path shows a useful error. |
| 2. Scheduling + metadata | Tags, category, schedule, synthetic disclosure, processing poll, `youtube_videos`. | Scheduled test upload appears Private in Studio and flips in the Calendar; processing states render. |
| 3. Extras | Thumbnail, playlist (flag), settings/accounts surfaces, background sweep. | Thumbnail warning/success verified; playlist scope flow verified; sweep updates a processing row. |
| 4. General availability | `YOUTUBE_PUBLISHING_ENABLED=1` for production workspaces; update docs/copy. | Owner sign-off on Google verification, quota limit, and support runbook. |

### 10.3 Rollback

- Set `YOUTUBE_PUBLISHING_ENABLED=0` and redeploy: the page shows the
  rollout notice and the publish/playlist routes 404. Existing uploads on
  YouTube are unaffected; the schedule worker keeps probing existing
  `scheduled` rows.
- If the worker change is suspect, revert `syncYouTubeVideos` independently;
  `syncNativeSchedules` is untouched.
- Keep the restored status/insights routes in place — removing them
  re-breaks the sidebar and Analytics.

### 10.4 Observability

Add structured logs on every publish:

```json
{
  "route": "youtube-publish",
  "event": "uploaded",
  "workspaceId": "...",
  "videoId": "...",
  "bytes": 123456789,
  "durationMs": 45000,
  "scheduled": true,
  "thumbnail": "skipped",
  "playlist": "set",
  "outcome": "ok"
}
```

Log failures with `reason`, Google status/reason, and `retryable`. Never log
tokens or full Google response bodies. Add a `youtube-publish` line to the
existing JSON log conventions.

---

## 11. Risks and unknowns

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Google OAuth app still in Testing mode | Only test users; refresh tokens expire after 7 days; uploads fail after a week. | Complete Google verification before GA; show a clear reconnect error. Track token age in Settings. |
| Sensitive-scope review (upload/readonly/manage) delays launch | No production OAuth. | Ship behind the flag; keep playlist scope off until verification; use a test channel for phase 1–3. |
| Playlist scope escalation | Re-consent + review; existing connections lose playlist access. | `YOUTUBE_PLAYLIST_SCOPE` flag; playlist is best-effort; reconnect prompt. |
| Quota tier differs from docs | Uploads blocked earlier than expected. | Configurable `YOUTUBE_DAILY_UPLOAD_LIMIT`; surface Google's real 429; verify the project in Google Cloud Console. |
| Account-level upload limits (unverified channel, 15-minute limit) | Long news videos rejected. | Surface Google's `videoTooLong` message; owner verifies the channel; document the 12 h app cap separately from the channel limit. |
| Request timeout on GB-scale uploads | Browser sees a 504 after the file transfer; YouTube may still have the video. | Measure on Render; fall back to staged blob + background worker if needed. Log the created video id before the response. |
| Temp-disk capacity | `parseMultipartToDisk` fails mid-upload. | 1 GB cap; monitor free space; worker fallback. |
| Browser closes during server→YouTube upload | The request aborts; YouTube may have a partial session. | Resumable session expires; no duplicate because no new insert is sent; user retries. |
| Duplicate upload after a lost 201 | User retries and creates two videos. | Keep the `youtube_videos` row; check for a recent matching title/size and warn? At minimum, return the id as soon as `videos.insert` succeeds and log it before post-processing. |
| Custom thumbnail requires channel verification | Thumbnail silently missing. | Best-effort warning; thumbnail status in Settings/processing row; retry once processing succeeds. |
| Shorts thumbnail must wait for processing | Immediate thumbnail call fails. | `thumbnail_status='pending'` + worker retry. |
| `publishAt` cannot be changed after public | A failed schedule cannot be rescheduled in place. | Only set it on a new private upload; explain in the retry copy; re-upload if it already went public. |
| Timezone confusion (PT reset, PT watch dates) | Quota/publish times look wrong. | Show quota reset in the user's local time; schedule field uses local time and sends ISO; hint that YouTube displays PT. |
| One channel per workspace | A newsroom with multiple channels cannot use one workspace. | Owner decision; future `(workspace_id, channel_id)` migration. |
| Processing failure notifications | Bell noise or missed failures. | Dedupe by video; one notification per terminal state; surface in the composer immediately. |
| Model/API drift | Google changes quota/scope docs. | Keep limits in one constants module; link the docs in the README; re-check before GA. |

---

## 12. Owner decisions

These need an explicit answer before or during implementation. Recommended
defaults are noted.

1. **One Google account, multiple channels.** Ship one channel per workspace
   (recommended v1), or add a channel picker + schema migration now?
2. **Upload quota policy.** Default soft limit 100/day per workspace (API
   bucket), or a lower newsroom limit such as 20/day? Recommended: 20 until
   the project's quota tier and audit status are confirmed.
3. **Playlist in v1.** Playlist writes require the broader `youtube` scope
   and Google sensitive-scope review. Recommended: defer the playlist field
   until the manage scope is approved; keep listing read-only.
4. **Shorts.** Is Shorts in scope for v1? No special API is needed; YouTube
   auto-classifies square/vertical ≤3-minute videos. Recommended: show a
   hint/badge only, no separate workflow.
5. **Upload size/duration.** Keep the Facebook-compatible 1 GB cap and a
   12-hour app cap, or raise to 2 GB / 12 h? Recommended: 1 GB / 12 h first,
   measure request time and disk.
6. **Default visibility.** Private (recommended), Unlisted, or Public?
7. **Made-for-kids default.** Recommended: no default; the user must choose.
   If legal insists on a default, choose "No, not made for kids" and record
   the policy in the UI.
8. **Synthetic-media disclosure.** Should the checkbox be required for every
   upload, or optional? Recommended: visible, default off, with a hint that
   YouTube requires disclosure for realistic altered/generated content.
9. **Processing-failure notification.** In-app only, or the bell too?
   Recommended: the bell once per terminal failure, deduped.
10. **Google project ownership and verification.** Who owns the Google Cloud
    project, consent screen, brand verification, and sensitive-scope
    submission? What is the target GA date?
11. **Data retention.** Confirm that disconnecting deletes the token row and
    revokes the grant; confirm how long `youtube_videos` rows are retained.
12. **Language metadata.** Should uploads set `defaultLanguage` /
    `defaultAudioLanguage` (`en`, `fil`, or per-post)? Recommended: omit in
    v1.
13. **Calendar/analytics expectations.** Confirm that a YouTube upload
    should count as a `video` publish in Analytics and appear on the
    Calendar exactly like a Facebook video.
14. **Support runbook.** Who handles a stuck `processing` video or a quota
    lockout, and where is the YouTube Studio link documented?

---

## 13. Implementation checklist

### Phase 0 — repair the surface

- [x] Restore `app/api/youtube/{connect,callback,disconnect,status,insights}/route.ts`
      and their tests from `23691aa^`.
- [x] Restore `lib/oauth-return.ts` usage in those routes; confirm cookies and
      return paths.
- [x] Add best-effort token revocation to disconnect.
- [x] Extend status with `capabilities` + `quota` (quota can be `null` until
      the table exists).
- [x] Verify `/youtube`, sidebar, Accounts, Platforms, Analytics no longer
      404.
- [x] Run `npm run lint`, `npm run typecheck`, `npm run test`.

### Phase 1 — constants, schema, quota

- [ ] Add `lib/youtube-constants.ts`.
- [ ] Add `scripts/migrate-youtube-publishing.mjs`, update `lib/schema.sql`,
      `prepare-e2e-db`, `verify-production-schema`.
- [ ] Add `lib/youtube-quota.ts` + tests.
- [ ] Add `youtube_videos` write/read helpers (or inline SQL in the route).

### Phase 2 — API client and adapter

- [ ] Extend `lib/youtube.ts`: metadata fields, resumable resume, thumbnail,
      playlist, status probe, typed errors.
- [ ] Add `lib/media-file.ts` range helpers.
- [ ] Replace `lib/publishing/youtube.ts` with `publishYouTubeVideoFile`;
      rewrite its tests.
- [ ] Add `lib/youtube-metadata.ts` + tests.
- [ ] Add `lib/publishing/video-platform.ts` + YouTube adapter + tests.
- [ ] Update `lib/publishing/errors.ts` for 429/retryAt and field errors.

### Phase 3 — route

- [ ] Write `app/api/youtube/videos/route.ts` with multipart parsing,
      validation, adapter call, persistence, mirroring, cleanup.
- [ ] Write `app/api/youtube/playlists/route.ts`.
- [ ] Write `app/api/youtube/videos/[videoId]/status/route.ts`.
- [ ] Add route tests.
- [ ] Add `syncYouTubeVideos()` to the schedule worker and tests.

### Phase 4 — page

- [ ] Add `app/youtube/page.tsx` (server wrapper + flag).
- [ ] Add `app/youtube/youtube-composer.tsx` using the FB layout.
- [ ] Add optional `label` to `PageSelector`; optional `chrome` /
      `thumbnailUrl` to `YouTubePreview`.
- [ ] Add the composer test suite.
- [ ] Verify the layout side-by-side with `/videos` at mobile and desktop.

### Phase 5 — settings/accounts/docs

- [ ] Add `components/youtube/youtube-settings-card.tsx`; mount in Settings.
- [ ] Update Accounts (live YouTube section; remove duplicate designed row).
- [ ] Update Platforms copy.
- [ ] Update `README.md` env/setup/rollout.
- [ ] Update `scripts/verify-render-env.mjs` when the flag is on in prod.

### Phase 6 — verification and rollout

- [ ] `npm run lint`, `npm run typecheck`, `npm run test`.
- [ ] `npm run test:e2e` (with `YOUTUBE_PUBLISHING_ENABLED=1`).
- [ ] Real test-channel upload, scheduled upload, thumbnail, playlist,
      quota lockout, disconnect.
- [ ] Enable for internal workspaces; monitor logs/quota.
- [ ] Owner sign-off; enable for all.

---

## Appendix A — API payload examples

### A.1 Create upload session

```http
POST https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status
Authorization: Bearer <token>
Content-Type: application/json; charset=UTF-8
X-Upload-Content-Length: 734003200
X-Upload-Content-Type: video/mp4
```

```json
{
  "snippet": {
    "title": "Marcos signs the 2027 budget",
    "description": "Full report and analysis. Sources linked below.",
    "tags": ["philippines", "budget", "news"],
    "categoryId": "25"
  },
  "status": {
    "privacyStatus": "private",
    "selfDeclaredMadeForKids": false,
    "containsSyntheticMedia": false,
    "publishAt": "2027-01-01T09:00:00.000Z"
  }
}
```

### A.2 Resumable upload

```http
PUT <session-location>
Content-Type: video/mp4
Content-Length: 734003200
```

On `308`:

```http
PUT <session-location>
Content-Type: video/mp4
Content-Range: bytes 10485760-734003199/734003200
Content-Length: 723517440
```

### A.3 Thumbnail

```http
POST https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=<id>&uploadType=media
Authorization: Bearer <token>
Content-Type: image/jpeg
Content-Length: 184320
<raw bytes>
```

### A.4 Playlist item

```http
POST https://www.googleapis.com/youtube/v3/playlistItems?part=snippet
Authorization: Bearer <token>
Content-Type: application/json
```

```json
{
  "snippet": {
    "playlistId": "PL...",
    "resourceId": { "kind": "youtube#video", "videoId": "<id>" }
  }
}
```

### A.5 Status probe

```http
GET https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails,snippet&id=<id>
Authorization: Bearer <token>
```

Response fields used:

```json
{
  "items": [{
    "status": {
      "uploadStatus": "processed",
      "privacyStatus": "private",
      "publishAt": "2027-01-01T09:00:00.000Z",
      "madeForKids": false,
      "selfDeclaredMadeForKids": false,
      "failureReason": null,
      "rejectionReason": null
    },
    "processingDetails": { "processingStatus": "succeeded" },
    "snippet": { "thumbnails": { "high": { "url": "..." } } }
  }]
}
```

---

## Appendix B — UI copy

| Context | Copy |
| --- | --- |
| Page eyebrow | `Publishing` |
| Page title | `YouTube` |
| Card title | `New video` |
| Card badge | `MP4/MOV/WebM · 1 GB max` |
| File picker | `Choose an MP4, MOV, or WebM` / hint `1 GB max` |
| Title placeholder | `The headline, YouTube edition` |
| Description placeholder | `Context for the video — sourced stories, credits, links.` |
| Tags hint | `Comma-separated · 500 characters total` |
| Playlist empty | `No playlist` |
| Playlist disabled | `Reconnect YouTube with playlist access to add this video to a playlist.` |
| Audience legend | `Audience` |
| Audience options | `Yes, made for kids` / `No, not made for kids` |
| Audience hint | `YouTube requires this declaration for every upload.` |
| Synthetic checkbox | `Altered or synthetic content` |
| Synthetic hint | `Disclose realistic content generated or meaningfully altered by AI.` |
| Schedule toggle | `Schedule on YouTube` |
| Schedule hint | `Uploads now. YouTube keeps it Private and publishes it at this time.` |
| Publish button | `Publish video` / `Schedule video` |
| Uploading | `Uploading ${pct}%…` / `Keep this tab open.` |
| Processing | `Processing on YouTube…` / `Uploaded. YouTube is processing this video.` |
| Ready | `Ready on YouTube.` |
| Success toast | `Published to YouTube` / `Video scheduled on YouTube` |
| Quota warning | `YouTube's daily upload limit is reached. Try again after ${reset}.` |
| Missing audience | `Choose the audience setting YouTube requires.` |
| Missing title | `Give the video a title.` |
| Missing file | `Choose a video file to upload.` |

---

## Appendix C — References

- YouTube Data API quota calculator (December 2026 docs): 100
  `videos.insert` calls/day in their own bucket, 10,000 units/day shared for
  other endpoints, reset at midnight Pacific.
- `videos.insert` reference: media upload required; `snippet` + `status`
  parts; `status.selfDeclaredMadeForKids`, `status.containsSyntheticMedia`,
  `status.publishAt`.
- `videos` resource reference: `publishAt` requires `private` and a
  never-published video; a past time publishes immediately.
- `thumbnails.set` reference: 2 MB max; call after processing for Shorts.
- `playlistItems.insert` reference: requires `youtube` / `youtube.force-ssl`
  / `youtubepartner`; 50 units.
- YouTube API Services compliance/quota audits: default quota uploads do not
  require an audit for public/unlisted within quota; quota increases do.
- YouTube Shorts: no API flag; square/vertical ≤3 minutes are classified
  automatically.
- Google OAuth: sensitive-scope verification, testing-mode refresh-token
  expiry, redirect URI configuration.

Verify these against the current Google documentation and the project's
Google Cloud Console before GA; quota and review rules change.
