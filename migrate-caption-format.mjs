import { config } from "dotenv";

config();
config({ path: ".env.local" });

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const { neon } = await import("@neondatabase/serverless");
const sql = neon(process.env.DATABASE_URL);

// Caption renders can now be WebM (compact VP9 alpha, default) or MOV
// (ProRes 4444 alpha, for desktop editors that ignore VP9 alpha). The
// format is part of a job's identity: idempotent enqueue and the active
// uniqueness scope must include it, or a WebM render would incorrectly
// satisfy a MOV request (and vice versa). Existing rows backfill from
// their blob URL extension (staged keys end ".mov-<suffix>").

await sql`
  ALTER TABLE avatar_caption_jobs
  ADD COLUMN IF NOT EXISTS output_format TEXT NOT NULL DEFAULT 'webm'`;

// Backfill legacy completed ProRes renders. Rows without a blob yet
// (queued/running/failed) keep the 'webm' default — they re-render in
// WebM, which is the current default format.
const backfilled = await sql`
  UPDATE avatar_caption_jobs
  SET output_format = 'mov'
  WHERE output_format = 'webm'
    AND blob_url ~* '\.mov($|[^a-z0-9])'
  RETURNING id`;

await sql`
  DROP INDEX IF EXISTS avatar_caption_jobs_active_unique`;

await sql`
  CREATE UNIQUE INDEX avatar_caption_jobs_active_unique
  ON avatar_caption_jobs (avatar_job_id, caption_style_id, output_format)
  WHERE status IN ('queued', 'running')`;

console.log(
  `caption-format migration done: output_format column ready, ${backfilled.length} legacy MOV row(s) backfilled, active-uniqueness index rescoped.`,
);
