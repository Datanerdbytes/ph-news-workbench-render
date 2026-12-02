import { neon } from "@neondatabase/serverless";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

/**
 * Wake-event channel for the media runner's autostart watcher
 * (scripts/watch-runner.mjs on the runner host). The runner is proxied for
 * actions that touch no live_streams row — previewing a source URL from the
 * create form happens before any stream exists — so the web app records a
 * throttled event here and the watcher wakes the runner on fresh rows.
 */
const sql = neon(process.env.DATABASE_URL);

console.log("Creating live_wake_events...");
await sql`
  CREATE TABLE IF NOT EXISTS live_wake_events (
    id SERIAL PRIMARY KEY,
    kind TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )
`;
await sql`
  CREATE INDEX IF NOT EXISTS live_wake_events_created_idx
  ON live_wake_events (created_at DESC)
`;
console.log("Done: live_wake_events.");
