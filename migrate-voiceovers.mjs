import { neon } from "@neondatabase/serverless";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const sql = neon(process.env.DATABASE_URL);

// Saved voiceover MP3s generated on the Downloads page. The audio is staged
// to blob/s3/hf storage first; this row records the metadata and the blob_url
// so the file can be served and deleted later. Idempotent (IF NOT EXISTS).
await sql`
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
  )`;

await sql`
  CREATE INDEX IF NOT EXISTS voiceovers_workspace_idx
  ON voiceovers (workspace_id, created_at DESC)`;

console.log(JSON.stringify({ migrated: "voiceovers" }));
