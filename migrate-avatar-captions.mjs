import { config } from "dotenv";

config();
config({ path: ".env.local" });

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const { neon } = await import("@neondatabase/serverless");
const sql = neon(process.env.DATABASE_URL);

await sql`
  CREATE TABLE IF NOT EXISTS avatar_caption_jobs (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    avatar_job_id TEXT NOT NULL REFERENCES avatar_jobs(id) ON DELETE CASCADE,
    caption_style_id TEXT NOT NULL,
    caption_font_scale REAL NOT NULL DEFAULT 1
      CHECK (caption_font_scale BETWEEN 0.6 AND 2),
    status TEXT NOT NULL DEFAULT 'queued'
      CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
    progress REAL CHECK (progress BETWEEN 0 AND 1),
    status_message TEXT NOT NULL DEFAULT '',
    blob_url TEXT,
    file_size BIGINT,
    duration_seconds REAL,
    error TEXT,
    worker_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    cancel_requested BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;

await sql`
  ALTER TABLE avatar_caption_jobs
  ADD COLUMN IF NOT EXISTS caption_font_scale REAL NOT NULL DEFAULT 1
    CHECK (caption_font_scale BETWEEN 0.6 AND 2)`;

await sql`
  CREATE UNIQUE INDEX IF NOT EXISTS avatar_caption_jobs_active_unique
  ON avatar_caption_jobs (avatar_job_id, caption_style_id)
  WHERE status IN ('queued', 'running')`;

await sql`
  CREATE INDEX IF NOT EXISTS avatar_caption_jobs_workspace_idx
  ON avatar_caption_jobs (workspace_id, created_at DESC)`;

await sql`
  CREATE INDEX IF NOT EXISTS avatar_caption_jobs_queue_idx
  ON avatar_caption_jobs (status, created_at)`;

await sql`
  CREATE INDEX IF NOT EXISTS avatar_caption_jobs_avatar_idx
  ON avatar_caption_jobs (avatar_job_id, created_at DESC)`;

console.log(JSON.stringify({ migrated: "avatar-captions" }));
