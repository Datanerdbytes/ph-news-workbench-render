import { sql } from "@/lib/db";
import { avatarLimits } from "./config";
import { ACTIVE_AVATAR_STATUSES } from "./jobs";

/**
 * How much of today's workspace avatar allowance is left. The caps live in
 * `avatarLimits()`; this snapshot only reports the counters the enqueue path
 * enforces, so the panel can show the wall before the user hits it.
 */
export type AvatarUsageSnapshot = {
  /** UTC accounting day, matching the day the enqueue path reserves against. */
  day: string;
  dailyJobs: number;
  jobsUsed: number;
  jobsRemaining: number;
  dailySeconds: number;
  secondsUsed: number;
  secondsRemaining: number;
  maxActive: number;
  activeJobs: number;
  /** Next UTC midnight (the allowance reset) as an ISO timestamp. */
  resetsAt: string;
};

type UsageRow = {
  day: string;
  jobs: number | string | null;
  seconds: number | string | null;
  active: number | string | null;
  resets_at: string;
};

export async function getAvatarUsage(
  workspaceId: string,
): Promise<AvatarUsageSnapshot> {
  const limits = avatarLimits();
  const rows = (await sql`
    SELECT
      to_char((now() AT TIME ZONE 'utc')::date, 'YYYY-MM-DD') AS day,
      to_char(((now() AT TIME ZONE 'utc')::date + 1), 'YYYY-MM-DD')
        || 'T00:00:00.000Z' AS resets_at,
      COALESCE(usage.jobs, 0)::int AS jobs,
      (COALESCE(usage.seconds_reserved, 0) + COALESCE(usage.seconds_actual, 0))::int AS seconds,
      (SELECT count(*)::int FROM avatar_jobs
        WHERE workspace_id = ${workspaceId}
          AND status = ANY(${ACTIVE_AVATAR_STATUSES}::text[])) AS active
    FROM (SELECT 1) AS anchor
    LEFT JOIN avatar_usage_daily usage
      ON usage.workspace_id = ${workspaceId}
     AND usage.day = (now() AT TIME ZONE 'utc')::date`) as unknown as UsageRow[];

  const row = rows[0];
  const jobsUsed = Math.max(0, Number(row?.jobs ?? 0));
  const secondsUsed = Math.max(0, Number(row?.seconds ?? 0));
  const activeJobs = Math.max(0, Number(row?.active ?? 0));

  return {
    day: row?.day ?? "",
    dailyJobs: limits.dailyJobs,
    jobsUsed,
    jobsRemaining: Math.max(0, limits.dailyJobs - jobsUsed),
    dailySeconds: limits.dailySeconds,
    secondsUsed,
    secondsRemaining: Math.max(0, limits.dailySeconds - secondsUsed),
    maxActive: limits.maxActive,
    activeJobs,
    resetsAt: row?.resets_at ?? "",
  };
}
