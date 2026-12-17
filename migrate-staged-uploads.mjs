import { config } from "dotenv";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

config();
config({ path: ".env.local" });

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const { neon } = await import("@neondatabase/serverless");
const sql = neon(process.env.DATABASE_URL);

// staged_uploads backs the orphan sweep (lib/storage.ts
// sweepOrphanedUploads): every client-staged upload is tracked here and
// unreferenced rows older than the TTL are deleted from storage. The table
// existed only in lib/schema.sql (fresh test databases), never in a
// migration — so production databases never got it, tracking inserts failed
// silently, and the sweep no-oped on every tick while orphaned uploads
// accumulated without bound. This migration creates the table everywhere
// and backfills rows for files already on disk under the local driver.

await sql`
  CREATE TABLE IF NOT EXISTS staged_uploads (
    url TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`;

await sql`
  CREATE INDEX IF NOT EXISTS staged_uploads_created_idx
  ON staged_uploads (created_at)`;

// Backfill: rows for files already staged on local disk (the blob/s3/hf
// drivers have no local tree to scan, so this is a no-op there). mtime is
// the upload time, which is what the sweep TTL compares against. Rows are
// attributed to the earliest user — staged uploads predate any per-file
// owner record worth recovering, and the sweep's reference checks (not the
// owner) decide what may be deleted.
const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const storageRoot = process.env.LOCAL_STORAGE_DIR
  ? path.resolve(process.env.LOCAL_STORAGE_DIR)
  : path.join(repoRoot, "storage-data");

let backfilled = 0;
if (existsSync(storageRoot)) {
  const owners = await sql`
    SELECT id FROM "user" ORDER BY created_at ASC LIMIT 1`;
  const ownerId = owners[0]?.id;
  if (ownerId) {
    const SKIP_TOP_LEVEL = new Set(["pids", "logs"]);
    const files = [];
    const stack = [storageRoot];
    while (stack.length > 0) {
      const current = stack.pop();
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          if (current === storageRoot && SKIP_TOP_LEVEL.has(entry.name)) continue;
          stack.push(full);
        } else if (entry.isFile()) {
          files.push(full);
        }
      }
    }
    for (const file of files) {
      const relative = path.relative(storageRoot, file).split(path.sep).join("/");
      const { mtime } = statSync(file);
      const inserted = await sql`
        INSERT INTO staged_uploads (url, user_id, created_at)
        VALUES (${`local-staged://${relative}`}, ${ownerId}, ${mtime.toISOString()})
        ON CONFLICT (url) DO NOTHING
        RETURNING url`;
      backfilled += inserted.length;
    }
  }
}

console.log(JSON.stringify({ migrated: "staged-uploads", backfilled }));
