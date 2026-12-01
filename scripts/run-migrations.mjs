#!/usr/bin/env node

/**
 * Run pending database migrations against the production database.
 *
 * The deploy workflow runs this BEFORE telling Render to deploy, so new code
 * never serves against an old schema (the failure mode behind the Dec 2026
 * outage: the YouTube-transcripts commit shipped code that selected a column
 * its migration had never created, and every workspace-scoped API returned
 * 500).
 *
 * Each `migrate-*.mjs` at the repo root runs at most once, tracked in the
 * `schema_migrations` table. That keeps one-off scripts that are not safe to
 * re-run (backfills, table rebuilds) from executing on every deploy.
 *
 * Baseline: the first run against a database without `schema_migrations`
 * records every discovered migration as applied WITHOUT running them. It must
 * only be pointed at a database that is already up to date — reconcile a
 * drifted database by hand first (set MIGRATIONS_EXECUTE_BASELINE=1 to run
 * them instead, only for a database you know is empty or behind).
 *
 * Legacy `migrate-*.js` (CommonJS one-offs from the auth era) are never run
 * automatically; their names are recorded at baseline so the warning below
 * stays quiet.
 *
 * Required env: DATABASE_URL — the same connection string the app serves with.
 */

import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { neon } from "@neondatabase/serverless";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Hardcoded in every query below — never interpolated, so it cannot be
// injected through env or file names.
const TRACKING_TABLE = "schema_migrations";

/**
 * Discover migration scripts in a directory listing.
 *
 * @param {string[]} entries Directory entries (file names).
 * @returns {{ runnable: string[], legacy: string[] }} `runnable` are the
 *   `migrate-*.mjs` files this runner executes, sorted; `legacy` are the
 *   CommonJS `migrate-*.js` one-offs it only tracks.
 */
export function discoverMigrations(entries) {
  const runnable = entries
    .filter((name) => /^migrate-.+\.mjs$/.test(name))
    .sort();
  const legacy = entries
    .filter((name) => /^migrate-.+\.js$/.test(name))
    .sort();
  return { runnable, legacy };
}

/**
 * @param {string[]} discovered All migration file names, sorted.
 * @param {string[]} applied Names recorded in the tracking table.
 * @returns {string[]} Discovered names not yet applied, in run order.
 */
export function pendingMigrations(discovered, applied) {
  const done = new Set(applied);
  return discovered.filter((name) => !done.has(name));
}

/**
 * Run one migration file. Separated from main() so tests can import it.
 *
 * @param {string} name File name inside the repo root.
 */
export async function runMigration(name) {
  // The migration did its work if importing it did not throw — each script
  // runs at its top level.
  await import(pathToFileURL(path.join(REPO_ROOT, name)).href);
}

/**
 * @param {import('@neondatabase/serverless').NeonQueryFunction} sql
 * @param {string[]} names
 */
async function recordApplied(sql, names) {
  for (const name of names) {
    await sql`INSERT INTO schema_migrations (name) VALUES (${name})
      ON CONFLICT (name) DO NOTHING`;
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required.");
  }
  const sql = neon(process.env.DATABASE_URL);

  const { runnable, legacy } = discoverMigrations(readdirSync(REPO_ROOT));
  if (!runnable.length && !legacy.length) {
    console.log("no migration scripts found — nothing to do");
    return;
  }

  // Create the tracking table and tell whether we just did (baseline time).
  const existing = await sql`
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = ${TRACKING_TABLE}
  `;
  const isFirstRun = existing.length === 0;
  if (isFirstRun) {
    await sql`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
  }

  const appliedRows = await sql`SELECT name FROM schema_migrations`;
  const applied = appliedRows.map((row) => row.name);

  if (isFirstRun) {
    if (process.env.MIGRATIONS_EXECUTE_BASELINE === "1") {
      console.log("baseline with MIGRATIONS_EXECUTE_BASELINE=1: running every migration");
      for (const name of pendingMigrations(runnable, [])) {
        console.log(`running ${name}`);
        await runMigration(name);
      }
    } else {
      console.log(
        "baseline: recording all discovered migrations as applied without running them — " +
          "point this at a database you know is already up to date."
      );
    }
    await recordApplied(sql, [...runnable, ...legacy]);
    console.log(`baseline recorded: ${runnable.length + legacy.length} migrations`);
    return;
  }

  for (const name of pendingMigrations(runnable, applied)) {
    console.log(`running ${name}`);
    try {
      await runMigration(name);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `${name} failed: ${message} — the deploy was aborted; the previous ` +
          "version is still serving. Fix the migration and redeploy."
      );
    }
    await sql`INSERT INTO schema_migrations (name) VALUES (${name})
      ON CONFLICT (name) DO NOTHING`;
  }

  const untrackedLegacy = pendingMigrations(legacy, applied);
  for (const name of untrackedLegacy) {
    console.warn(
      `warning: ${name} is a legacy CommonJS migration and is never run ` +
        "automatically. Run it by hand if this database still needs it."
    );
  }

  console.log(`migrations up to date (${runnable.length} tracked)`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
