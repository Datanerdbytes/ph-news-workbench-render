#!/usr/bin/env node

/**
 * Post-deploy schema verification — catches un-migrated production databases.
 *
 * Reads `information_schema` only; never writes. Runs AFTER the deploy goes
 * live so that a half-applied or reverted migration turns the whole pipeline
 * red instead of leaving a broken production service looking healthy.
 *
 * Uses Neon's HTTP SQL endpoint directly (no npm dependency) so this step
 * works in the deploy job without an `npm ci` — the deploy job checks out
 * the repo but never installs dependencies, and adding a full install for
 * two read-only queries would be wasteful.
 *
 * Required env: DATABASE_URL — the production connection string.
 */

/**
 * Required tables in the `public` schema, sourced from lib/schema.sql and
 * every migrate-*.mjs. Add new tables here when a migration introduces them.
 * @type {string[]}
 */
export const REQUIRED_TABLES = [
  "user",
  "account",
  "session",
  "verification",
  "sign_in_locks",
  "workspaces",
  "workspace_members",
  "workspace_invites",
  "user_preferences",
  "feeds",
  "news_items",
  "drafts",
  "scheduled_posts",
  "scheduled_post_events",
  "usage_daily",
  "tts_usage_daily",
  "avatar_jobs",
  "avatar_usage_daily",
  "avatar_caption_jobs",
  "facebook_connections",
  "facebook_pages",
  "youtube_connections",
  "tiktok_connections",
  "live_streams",
  "live_wake_events",
  "notifications",
  "download_jobs",
  "voiceovers",
  "youtube_transcripts",
  "youtube_transcript_usage_daily",
];

/**
 * Columns the app queries that live in tables added or altered by migrations.
 * Add new entries here whenever a migration adds a column the app reads or
 * writes. @type {Array<[string, string]>}
 */
export const REQUIRED_COLUMNS = [
  ["drafts", "user_id"],
  ["drafts", "workspace_id"],
  ["feeds", "workspace_id"],
  ["news_items", "workspace_id"],
  ["news_items", "image_url"],
  ["feeds", "category"],
  ["feeds", "enabled"],
  ["feeds", "error_message"],
  ["facebook_connections", "workspace_id"],
  ["facebook_pages", "page_picture_url"],
  ["scheduled_posts", "avatar_job_id"],
  ["scheduled_posts", "publish_started_at"],
  ["scheduled_posts", "kind"],
  ["scheduled_posts", "source"],
  ["scheduled_posts", "facebook_post_ids"],
  ["scheduled_posts", "page_id"],
  ["scheduled_posts", "attempts"],
  ["scheduled_posts", "image_urls"],
  ["workspaces", "ai_model"],
  ["workspaces", "tts_provider"],
  ["workspaces", "assemblyai_api_key_encrypted"],
  ["workspaces", "assemblyai_voice_ids"],
  ["workspaces", "elevenlabs_api_key_encrypted"],
  ["workspaces", "elevenlabs_voice_ids"],
  ["workspaces", "transcript_api_key_encrypted"],
  ["avatar_jobs", "output_format"],
  ["avatar_jobs", "has_alpha"],
  ["avatar_jobs", "cancel_requested"],
  ["download_jobs", "log_lines"],
  ["live_streams", "source_url"],
  ["live_streams", "source_mode"],
  ["live_streams", "source_audio_url"],
  ["live_streams", "pump_status"],
  ["live_streams", "pump_started_at"],
  ["live_streams", "pump_error"],
  ["youtube_transcripts", "segments"],
  ["youtube_transcripts", "plain_text"],
  ["youtube_transcript_usage_daily", "credits_reserved"],
];

/**
 * Run a single SQL statement via Neon's HTTP API and return the rows as
 * plain objects (array mode is off so rows come back as {col: value}).
 * @param {string} databaseUrl
 * @param {string} query
 * @returns {Promise<Array<Record<string, string>>>}
 */
async function sqlQuery(databaseUrl, query) {
  // Neon HTTP endpoint: replace the leading subdomain with "api." — matches
  // the driver default: hostname.replace(/^[^.]+\./, "api.") + "/sql".
  const url = new URL(databaseUrl);
  const host = url.hostname.replace(/^[^.]+\./, "api.");
  const endpoint = `https://${host}/sql`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Neon-Connection-String": databaseUrl,
      "Neon-Raw-Text-Output": "true",
    },
    body: JSON.stringify({ query, params: [] }),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Neon HTTP query failed ${response.status}: ${text}`);
  }

  const data = /** @type {{ rows?: Array<Record<string, string>> }} */ (
    await response.json()
  );
  return data.rows ?? [];
}

/**
 * @param {{ table_name: string }[]} rows
 * @returns {string[]}
 */
export function missingTables(rows) {
  const present = new Set(rows.map((r) => r.table_name));
  return REQUIRED_TABLES.filter((t) => !present.has(t));
}

/**
 * @param {{ table_name: string, column_name: string }[]} rows
 * @returns {string[]}
 */
export function missingColumns(rows) {
  const present = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
  return REQUIRED_COLUMNS
    .filter(([t, c]) => !present.has(`${t}.${c}`))
    .map(([t, c]) => `${t}.${c}`);
}

/**
 * Run the check against an injected query function (makes testing trivial).
 * @param {(query: string) => Promise<Array<Record<string, string>>>} queryFn
 * @returns {Promise<void>}
 */
export async function verifySchema(queryFn) {
  const tables = await queryFn(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
  );
  const missing_t = missingTables(tables);
  if (missing_t.length) {
    throw new Error(
      `post-deploy schema check failed — missing table(s): ${missing_t.join(", ")}. ` +
        "The production database is not fully migrated. " +
        "Run the pending migrate-*.mjs scripts or restore from a consistent backup.",
    );
  }

  const columns = await queryFn(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`,
  );
  const missing_c = missingColumns(columns);
  if (missing_c.length) {
    throw new Error(
      `post-deploy schema check failed — missing column(s): ${missing_c.join(", ")}. ` +
        "The production database is not fully migrated. " +
        "Run the pending migrate-*.mjs scripts or restore from a consistent backup.",
    );
  }

  console.log(
    `schema verified: ${REQUIRED_TABLES.length} tables, ${REQUIRED_COLUMNS.length} columns checked — all present`,
  );
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is required for the post-deploy schema check.");
  }
  const queryFn = (/** @type {string} */ q) => sqlQuery(url, q);
  await verifySchema(queryFn);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
