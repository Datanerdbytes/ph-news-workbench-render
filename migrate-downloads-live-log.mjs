import { neon } from "@neondatabase/serverless";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const sql = neon(process.env.DATABASE_URL);

await sql`
  ALTER TABLE download_jobs
    ADD COLUMN IF NOT EXISTS log_lines JSONB NOT NULL DEFAULT '[]'::jsonb`;

console.log(JSON.stringify({ migrated: "downloads-live-log" }));
