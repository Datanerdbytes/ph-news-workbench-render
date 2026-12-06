import { neon } from "@neondatabase/serverless";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const sql = neon(process.env.DATABASE_URL);

// Cancellation is a terminal status, not a failed attempt: the worker must not
// claim the job again or overwrite it when an in-flight process exits.
await sql`
  ALTER TABLE download_jobs
  DROP CONSTRAINT IF EXISTS download_jobs_status_check
`;
await sql`
  ALTER TABLE download_jobs
  ADD CONSTRAINT download_jobs_status_check
  CHECK (status IN (
    'queued', 'fetching', 'downloading', 'finalizing',
    'done', 'failed', 'cancelled'
  ))
`;
