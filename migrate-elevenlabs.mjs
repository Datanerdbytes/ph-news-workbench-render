import { neon } from "@neondatabase/serverless";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const sql = neon(process.env.DATABASE_URL);

await sql`
  ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS elevenlabs_api_key_encrypted TEXT`;

await sql`
  ALTER TABLE workspaces
  ADD COLUMN IF NOT EXISTS elevenlabs_voice_ids jsonb`;

// Widen the provider check constraint to include elevenlabs. Drop and re-add
// under the same name so the tts-provider migration's existence check stays valid.
await sql`
  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'workspaces_tts_provider_check'
    ) THEN
      ALTER TABLE workspaces
        DROP CONSTRAINT workspaces_tts_provider_check;
    END IF;
    ALTER TABLE workspaces
      ADD CONSTRAINT workspaces_tts_provider_check
      CHECK (tts_provider IN ('azure', 'assemblyai', 'elevenlabs'));
  END
  $$`;

const rows = await sql`SELECT count(*)::int AS workspaces FROM workspaces`;
console.log(JSON.stringify({ migrated: "elevenlabs", ...rows[0] }));
