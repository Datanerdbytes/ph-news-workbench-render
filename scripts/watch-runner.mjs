#!/usr/bin/env node
/**
 * Watches the production live_streams table and starts/stops this machine's
 * media runner (scripts/start-runner.sh) around actual livestream activity,
 * so the runner does not have to run (or keep the Mac awake) around the clock.
 *
 * Wake conditions — the runner comes up when any live_streams row shows:
 *   - pump_status = 'running'      a broadcast pump is live (runner-owned),
 *   - a non-archived stream was    the user is working on a stream right now
 *     updated recently             (created, scheduled, source resolved), or
 *   - a planned_start_time within  a scheduled broadcast is imminent.
 * It stops the runner again after the stream goes quiet for a grace period.
 *
 * Designed to run under launchd (scripts/install-runner-watcher.sh). DB access
 * reuses the production credentials in .env.runner:
 *   node --env-file=.env.runner scripts/watch-runner.mjs
 *
 * A failed DB poll never stops the runner — only a successful poll that finds
 * no activity does. And a watcher exit never stops the runner either: a
 * mid-broadcast crash must not tear down the pump the runner is holding.
 */

import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { neon } from '@neondatabase/serverless';

const execFileAsync = promisify(execFile);

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

const POLL_MS = Number(process.env.RUNNER_WATCH_POLL_MS ?? 15_000);
// Quiet time after the last activity before the runner is torn down again.
const GRACE_MS = Number(process.env.RUNNER_WATCH_GRACE_MS ?? 5 * 60_000);
// How recent a non-archived stream's updated_at counts as "working on it now".
const LOOKBACK_MS = Number(process.env.RUNNER_WATCH_LOOKBACK_MS ?? 15 * 60_000);
// How far ahead of a planned_start_time the runner wakes up.
const LEAD_MS = Number(process.env.RUNNER_WATCH_LEAD_MS ?? 10 * 60_000);
// How recent a live_wake_events row (recordRunnerWake from the web app)
// counts as "the runner is being dialed right now". Must exceed the 60s
// insert throttle so an ongoing preview keeps the runner up continuously.
const WAKE_EVENT_WINDOW_MS = Number(process.env.RUNNER_WATCH_EVENT_MS ?? 2 * 60_000);
const RUNNER_PORT = Number(process.env.RUNNER_PORT ?? 8080);
const START_SCRIPT = `${REPO_ROOT}scripts/start-runner.sh`;
// A broadcast gone quiet can leave at most this many interesting rows; a
// stream scheduled weeks out sorts by updated_at, so give the coarse query
// generous headroom and let decideRunnerWake do the precise time math.
const QUERY_LIMIT = 500;

/** Milliseconds for a DB timestamp value, or null when absent/unparseable. */
export function toTime(value) {
  if (value == null) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

/**
 * The wake decision, pure so the tests can drive it with synthetic rows.
 * Mirrors the web app's ARCHIVED_LIVE_STATUSES (app/api/live/route.ts):
 * ENDED/VOD rows are history and never wake the runner.
 */
export function decideRunnerWake(
  rows,
  now,
  { lookbackMs = LOOKBACK_MS, leadMs = LEAD_MS } = {}
) {
  return rows.some((row) => {
    // The runner owns this column; a running pump means a live broadcast
    // regardless of how stale the other columns look.
    if (row.pump_status === 'running') return true;
    if (row.status === 'ENDED' || row.status === 'VOD') return false;
    const updatedAt = toTime(row.updated_at);
    if (updatedAt != null && now - updatedAt < lookbackMs) return true;
    // A scheduled broadcast: wake just before it starts, and stay up for a
    // window after it should have started (the pump may start late).
    const plannedAt = toTime(row.planned_start_time);
    if (
      plannedAt != null &&
      plannedAt >= now - lookbackMs &&
      plannedAt <= now + leadMs
    ) {
      return true;
    }
    return false;
  });
}

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`);
}

/** The local runner answers healthz with sandbox ready only when usable. */
async function runnerHealthy() {
  try {
    const response = await fetch(`http://127.0.0.1:${RUNNER_PORT}/healthz`, {
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.sandbox === 'ready';
  } catch {
    return false;
  }
}

async function runRunnerScript(args) {
  // The runner must be configured by its own .env.runner (loaded via
  // --env-file inside start-runner.sh). Node's --env-file never overrides an
  // inherited variable, so drop this process's DATABASE_URL — otherwise any
  // mismatch between the watcher's environment and .env.runner would silently
  // repoint the runner's database.
  const { DATABASE_URL: _dropped, ...childEnv } = process.env;
  // launchd agents run with a minimal PATH (/usr/bin:/bin…) that lacks node,
  // rg, and the homebrew tools start-runner.sh and the sandbox probe shell
  // out to. Prepend this process's node directory plus the standard
  // toolchain directories — whichever node install launchd picked must not
  // decide which tools the runner can find.
  const pathParts = [
    dirname(process.execPath),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
  childEnv.PATH = [...new Set([pathParts[0], ...(childEnv.PATH ?? '').split(':'), ...pathParts.slice(1)])]
    .filter(Boolean)
    .join(':');
  await execFileAsync('sh', [START_SCRIPT, ...args], {
    cwd: REPO_ROOT,
    env: childEnv,
    // start-runner.sh waits out Funnel/TLS warmup (up to ~2.5 min worst case).
    timeout: 300_000,
  });
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required (run with --env-file=.env.runner).');
    process.exit(1);
  }
  const sql = neon(process.env.DATABASE_URL);

  log(
    `watching live_streams every ${POLL_MS / 1000}s ` +
      `(grace ${GRACE_MS / 1000}s, lookback ${LOOKBACK_MS / 1000}s, lead ${LEAD_MS / 1000}s)`
  );

  let busy = false;
  let quietSince = null;
  let consecutiveDbFailures = 0;
  let lastStateKey = '';

  while (true) {
    if (!busy) {
      let rows = null;
      let recentWakeEvent = false;
      try {
        rows = await sql`
          SELECT status, pump_status, planned_start_time, updated_at
          FROM live_streams
          WHERE pump_status = 'running'
             OR status NOT IN ('ENDED', 'VOD')
             OR planned_start_time IS NOT NULL
          ORDER BY updated_at DESC
          LIMIT ${QUERY_LIMIT}
        `;
        consecutiveDbFailures = 0;
      } catch (error) {
        consecutiveDbFailures += 1;
        log(
          `db poll failed (${consecutiveDbFailures} in a row): ${error.message}` +
            ' — holding the current runner state'
        );
      }

      if (rows !== null) {
        // The web app records a throttled wake event before proxying work
        // that touches no live_streams row — previewing a source URL from
        // the create form, or a resolve, happens before any stream exists.
        // Kept independent of the live_streams poll: a missing table (deploy
        // stagger) must not disable stream detection. Old rows are pruned
        // here; the watcher is the only writer's janitor.
        try {
          const windowSeconds = Math.round(WAKE_EVENT_WINDOW_MS / 1000);
          const event = await sql`
            SELECT EXISTS (
              SELECT 1 FROM live_wake_events
              WHERE created_at > now() - (${windowSeconds} * interval '1 second')
            ) AS recent
          `;
          recentWakeEvent = event[0]?.recent === true;
          await sql`
            DELETE FROM live_wake_events
            WHERE created_at < now() - interval '1 hour'
          `;
        } catch {
          // No wake-event table yet — stream-based detection still applies.
        }
        const now = Date.now();
        const wake = recentWakeEvent || decideRunnerWake(rows, now);
        const healthy = await runnerHealthy();
        const stateKey = `${wake ? 'wake' : 'quiet'}/${healthy ? 'up' : 'down'}`;
        if (stateKey !== lastStateKey) {
          log(
            wake
              ? 'livestream activity detected in live_streams.'
              : `no livestream activity; media runner is ${healthy ? 'running' : 'not running'}.`
          );
          lastStateKey = stateKey;
        }

        if (wake) {
          quietSince = null;
          if (!healthy) {
            busy = true;
            log('livestream activity detected — starting the media runner…');
            try {
              await runRunnerScript([]);
              log('media runner started.');
            } catch (error) {
              log(`starting the media runner failed: ${error.message}`);
            } finally {
              busy = false;
            }
          }
        } else if (healthy) {
          quietSince ??= now;
          if (now - quietSince >= GRACE_MS) {
            busy = true;
            log(
              `no livestream activity for ${GRACE_MS / 1000}s — stopping the media runner…`
            );
            try {
              await runRunnerScript(['stop']);
              quietSince = null;
              log('media runner stopped.');
            } catch (error) {
              log(`stopping the media runner failed: ${error.message}`);
            } finally {
              busy = false;
            }
          }
        } else {
          // Not awake and not running: nothing to hold a grace window for.
          quietSince = null;
        }
      }
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

// Only the launched process runs the loop — the tests import this module for
// decideRunnerWake and must not trigger a DB poll.
const invokedDirectly =
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`watcher crashed: ${error?.stack ?? error}`);
    process.exit(1);
  });
}
