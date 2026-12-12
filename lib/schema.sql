CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  tts_provider TEXT NOT NULL DEFAULT 'azure' CHECK (tts_provider IN ('azure', 'assemblyai')),
  assemblyai_api_key_encrypted TEXT,
  assemblyai_voice_ids JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(assemblyai_voice_ids) = 'array'),
  transcript_api_key_encrypted TEXT
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'ink-white',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('owner', 'editor')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX IF NOT EXISTS workspace_members_user_idx ON workspace_members (user_id);

CREATE TABLE IF NOT EXISTS workspace_invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('owner', 'editor')),
  created_by TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  accepted_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  accepted_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workspace_invites_workspace_idx ON workspace_invites (workspace_id);

CREATE TABLE IF NOT EXISTS feeds (
  id SERIAL PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT,
  category TEXT,
  etag TEXT,
  last_modified TEXT,
  last_fetched_at TIMESTAMPTZ,
  error_message TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (workspace_id, url)
);

CREATE TABLE IF NOT EXISTS news_items (
  id SERIAL PRIMARY KEY,
  feed_id INTEGER REFERENCES feeds(id) ON DELETE SET NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  guid TEXT,
  link TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT,
  image_url TEXT,
  published_at TIMESTAMPTZ,
  raw_payload JSONB,
  dedup_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (workspace_id, dedup_hash)
);

CREATE INDEX IF NOT EXISTS feeds_workspace_idx ON feeds (workspace_id);
CREATE INDEX IF NOT EXISTS news_items_workspace_idx ON news_items (workspace_id);
CREATE INDEX IF NOT EXISTS news_items_feed_idx ON news_items (feed_id);
CREATE INDEX IF NOT EXISTS news_items_workspace_published_idx
  ON news_items (workspace_id, published_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS drafts (
  id SERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  news_item_id INTEGER REFERENCES news_items(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  estimated_cost NUMERIC(10,6) NOT NULL,
  status TEXT NOT NULL DEFAULT 'drafted',
  correlation_id UUID NOT NULL,
  error_message TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS drafts_user_item_idx ON drafts (user_id, news_item_id, id DESC);
CREATE INDEX IF NOT EXISTS drafts_workspace_idx ON drafts (workspace_id, id DESC);

CREATE TABLE IF NOT EXISTS scheduled_posts (
  id SERIAL PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  news_item_id INTEGER REFERENCES news_items(id) ON DELETE SET NULL,
  draft_id INTEGER REFERENCES drafts(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  image_url TEXT,
  scheduled_for TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled',
  kind TEXT NOT NULL DEFAULT 'post',
  source TEXT NOT NULL DEFAULT 'local',
  facebook_post_id TEXT,
  publish_started_at TIMESTAMPTZ,
  facebook_post_ids JSONB,
  page_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_by TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS scheduled_workspace_time_idx ON scheduled_posts (workspace_id, scheduled_for);
CREATE INDEX IF NOT EXISTS scheduled_due_idx ON scheduled_posts (status, scheduled_for);
CREATE INDEX IF NOT EXISTS scheduled_native_idx ON scheduled_posts (source, status, scheduled_for);

CREATE TABLE IF NOT EXISTS scheduled_post_events (
  id BIGSERIAL PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  scheduled_post_id INTEGER NOT NULL,
  news_item_id INTEGER,
  event TEXT NOT NULL,
  source TEXT NOT NULL,
  actor_user_id TEXT,
  facebook_post_id TEXT,
  error_message TEXT,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS scheduled_post_events_post_idx
  ON scheduled_post_events (scheduled_post_id, created_at DESC);

CREATE INDEX IF NOT EXISTS scheduled_post_events_workspace_idx
  ON scheduled_post_events (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS usage_daily (
  day DATE PRIMARY KEY,
  total_tokens INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tts_usage_daily (
  day DATE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
  characters INTEGER NOT NULL DEFAULT 0 CHECK (characters >= 0),
  PRIMARY KEY (day, workspace_id)
);

CREATE TABLE IF NOT EXISTS avatar_jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  avatar_id TEXT NOT NULL,
  avatar_kind TEXT NOT NULL CHECK (avatar_kind IN ('video', 'photo')),
  avatar_style TEXT,
  voice_id TEXT NOT NULL,
  speed NUMERIC(4, 2) NOT NULL CHECK (speed BETWEEN 0.75 AND 1.25),
  text TEXT NOT NULL,
  characters INTEGER NOT NULL CHECK (characters > 0),
  estimated_seconds INTEGER NOT NULL CHECK (estimated_seconds > 0),
  provider_synthesis_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'submitting', 'running', 'downloading', 'finalizing', 'completed', 'failed', 'cancelled')),
  progress REAL CHECK (progress BETWEEN 0 AND 1),
  status_message TEXT NOT NULL DEFAULT '',
  blob_url TEXT,
  file_size BIGINT,
  duration_seconds REAL,
  error TEXT,
  worker_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  cancel_requested BOOLEAN NOT NULL DEFAULT false,
  publish_state TEXT NOT NULL DEFAULT 'ready'
    CHECK (publish_state IN ('ready', 'publishing', 'scheduled', 'published')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS avatar_jobs_workspace_idx
  ON avatar_jobs (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS avatar_jobs_queue_idx
  ON avatar_jobs (status, created_at);
CREATE INDEX IF NOT EXISTS avatar_jobs_active_idx
  ON avatar_jobs (workspace_id, status);

CREATE TABLE IF NOT EXISTS avatar_usage_daily (
  day DATE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  jobs INTEGER NOT NULL DEFAULT 0 CHECK (jobs >= 0),
  characters INTEGER NOT NULL DEFAULT 0 CHECK (characters >= 0),
  seconds_reserved INTEGER NOT NULL DEFAULT 0 CHECK (seconds_reserved >= 0),
  seconds_actual INTEGER NOT NULL DEFAULT 0 CHECK (seconds_actual >= 0),
  PRIMARY KEY (day, workspace_id)
);

ALTER TABLE scheduled_posts
  ADD COLUMN IF NOT EXISTS avatar_job_id TEXT REFERENCES avatar_jobs(id) ON DELETE RESTRICT;

ALTER TABLE scheduled_posts
  ADD COLUMN IF NOT EXISTS publish_started_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS scheduled_posts_avatar_idx
  ON scheduled_posts (avatar_job_id);

CREATE TABLE IF NOT EXISTS facebook_connections (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL,
  page_name TEXT NOT NULL,
  access_token TEXT NOT NULL,
  scopes TEXT,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS facebook_pages (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL,
  page_name TEXT NOT NULL,
  access_token TEXT NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, page_id)
);

CREATE INDEX IF NOT EXISTS facebook_pages_workspace_idx
  ON facebook_pages (workspace_id, is_primary DESC);

-- Instagram has no connection table on purpose: it rides the Facebook
-- OAuth (an IG pro account is linked to a managed Page), so its status
-- derives from facebook_connections plus a Graph probe.

CREATE TABLE IF NOT EXISTS youtube_connections (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  youtube_user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  scopes TEXT,
  expires_at TIMESTAMPTZ,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tiktok_connections (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  tiktok_user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  scopes TEXT,
  expires_at TIMESTAMPTZ,
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS live_streams (
  id SERIAL PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  facebook_video_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'created',
  stream_key TEXT,
  secure_stream_url TEXT,
  permalink_url TEXT,
  source_url TEXT,
  source_mode TEXT,
  pump_status TEXT NOT NULL DEFAULT 'idle',
  pump_started_at TIMESTAMPTZ,
  pump_error TEXT,
  planned_start_time TIMESTAMPTZ,
  created_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, facebook_video_id)
);

CREATE INDEX IF NOT EXISTS live_streams_workspace_idx
  ON live_streams (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id BIGSERIAL PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  dedupe_key TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notifications_user_idx
  ON notifications (user_id, id DESC);

CREATE INDEX IF NOT EXISTS notifications_workspace_idx
  ON notifications (workspace_id, created_at DESC);

-- One UNREAD notification per workspace + dedupe key. Once the row is read,
-- a new occurrence of the same condition may insert again.
CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe_unread_idx
  ON notifications (workspace_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND read_at IS NULL;

-- Download queue shared by the web app and the local downloader worker
-- (download-worker.ts). The API only enqueues and reads rows; the worker
-- claims queued jobs, runs yt-dlp on the user's machine, and uploads the
-- finished file to Vercel Blob so the live app can serve it.
CREATE TABLE IF NOT EXISTS download_jobs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  url TEXT NOT NULL,
  quality TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'fetching', 'downloading', 'finalizing', 'done', 'failed')),
  progress REAL,
  status_message TEXT NOT NULL DEFAULT '',
  file_name TEXT,
  blob_url TEXT,
  file_size BIGINT,
  save_location TEXT,
  error TEXT,
  log_lines JSONB NOT NULL DEFAULT '[]'::jsonb,
  worker_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS download_jobs_workspace_idx
  ON download_jobs (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS download_jobs_queue_idx
  ON download_jobs (status, created_at);

CREATE TABLE IF NOT EXISTS youtube_transcripts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL,
  source_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'fetching'
    CHECK (status IN ('fetching', 'done', 'failed')),
  claim_token TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  title TEXT,
  language TEXT,
  duration_seconds INTEGER,
  length_text TEXT,
  segments JSONB,
  plain_text TEXT,
  segment_count INTEGER,
  provider_cache_status TEXT,
  error_code TEXT,
  error_message TEXT,
  may_have_charged_credit BOOLEAN NOT NULL DEFAULT false,
  usage_day DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, video_id)
);

CREATE INDEX IF NOT EXISTS youtube_transcripts_workspace_idx
  ON youtube_transcripts (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS youtube_transcript_usage_daily (
  day DATE NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  credits_reserved INTEGER NOT NULL DEFAULT 0 CHECK (credits_reserved >= 0),
  PRIMARY KEY (day, workspace_id)
);

CREATE TABLE IF NOT EXISTS voiceovers (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  title TEXT,
  script_text TEXT,
  provider TEXT,
  voice_id TEXT,
  language TEXT,
  speed REAL,
  duration_seconds REAL,
  status TEXT NOT NULL DEFAULT 'done'
    CHECK (status IN ('uploading', 'done', 'failed')),
  blob_url TEXT,
  file_name TEXT,
  file_size BIGINT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS voiceovers_workspace_idx
  ON voiceovers (workspace_id, created_at DESC);

-- Tracks every file staged into blob storage so orphaned uploads (sessions
-- that ended before publish) can be swept after a TTL.  Rows are deleted
-- together with their blob by sweepOrphanedUploads in lib/schedule-worker.ts.
CREATE TABLE IF NOT EXISTS staged_uploads (
  url TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS staged_uploads_created_idx
  ON staged_uploads (created_at);
