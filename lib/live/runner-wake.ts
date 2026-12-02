import { sql } from '@/lib/db';

/**
 * Records that the web app is about to proxy work to the media runner, so
 * the runner host's autostart watcher (scripts/watch-runner.mjs) can boot the
 * runner for actions that touch no live_streams row — a preview of a source
 * URL from the create form happens before any stream exists.
 *
 * Preview relays fire per playlist and per segment while a player is open,
 * so the insert is throttled to one row per minute; a running preview keeps
 * refreshing the signal without flooding the table. Best-effort by design:
 * a missing table (deploy stagger) or a DB hiccup must never break the route
 * the wake rides on.
 */
export async function recordRunnerWake(
  kind: 'preview' | 'resolve' | 'pump'
): Promise<void> {
  try {
    await sql`
      INSERT INTO live_wake_events (kind)
      SELECT ${kind}
      WHERE NOT EXISTS (
        SELECT 1 FROM live_wake_events
        WHERE created_at > now() - interval '60 seconds'
      )
    `;
  } catch {
    // Deliberately swallowed — see the doc comment.
  }
}
