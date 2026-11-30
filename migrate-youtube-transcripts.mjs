import { neon } from "@neondatabase/serverless";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const sql = neon(process.env.DATABASE_URL);

await sql`
  ALTER TABLE workspaces
    ADD COLUMN IF NOT EXISTS transcript_api_key_encrypted TEXT`;

await sql`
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
  )`;

await sql`
  CREATE INDEX IF NOT EXISTS youtube_transcripts_workspace_idx
  ON youtube_transcripts (workspace_id, created_at DESC)`;

await sql`
  CREATE TABLE IF NOT EXISTS youtube_transcript_usage_daily (
    day DATE NOT NULL,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    credits_reserved INTEGER NOT NULL DEFAULT 0 CHECK (credits_reserved >= 0),
    PRIMARY KEY (day, workspace_id)
  )`;

console.log(JSON.stringify({ migrated: "youtube-transcripts" }));
