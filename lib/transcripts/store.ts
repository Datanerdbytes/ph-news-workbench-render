import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";
import { transcriptLimits } from "./config";
import { formatTranscriptText, type TranscriptFormat } from "./formats";
import type { TranscriptMetadata, TranscriptResult, TranscriptSegment } from "./transcriptapi";

export type TranscriptStatus = "fetching" | "done" | "failed";

export type TranscriptRow = {
  id: string;
  workspace_id: string;
  user_id: string;
  video_id: string;
  source_url: string;
  status: TranscriptStatus;
  claim_token: string | null;
  attempts: number;
  title: string | null;
  language: string | null;
  duration_seconds: number | null;
  length_text: string | null;
  segments: TranscriptSegment[] | null;
  plain_text: string | null;
  segment_count: number | null;
  provider_cache_status: string | null;
  error_code: string | null;
  error_message: string | null;
  may_have_charged_credit: boolean;
  usage_day: string | null;
  created_at: string;
  updated_at: string;
};

export type TranscriptClaim =
  | { kind: "cached"; row: TranscriptRow }
  | { kind: "in_progress"; row: TranscriptRow }
  | { kind: "claimed"; row: TranscriptRow; claimToken: string }
  | { kind: "quota_exceeded" };

export class TranscriptStoreError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TranscriptStoreError";
  }
}

function row(value: unknown): TranscriptRow | null {
  return value && typeof value === "object" ? (value as TranscriptRow) : null;
}

export async function claimYouTubeTranscript(input: {
  workspaceId: string;
  userId: string;
  videoId: string;
  sourceUrl: string;
}): Promise<TranscriptClaim> {
  const id = randomUUID();
  const claimToken = randomUUID();
  const limits = transcriptLimits();
  const results = await sql.transaction(
    [
      sql`SELECT id FROM workspaces WHERE id = ${input.workspaceId} FOR UPDATE`,
      sql`
        WITH existing AS (
          SELECT * FROM youtube_transcripts
          WHERE workspace_id = ${input.workspaceId} AND video_id = ${input.videoId}
        ), reserved AS (
          INSERT INTO youtube_transcript_usage_daily (day, workspace_id, credits_reserved)
          SELECT (now() AT TIME ZONE 'utc')::date, ${input.workspaceId}, 1
          FROM workspaces w
          WHERE w.id = ${input.workspaceId}
            AND NOT EXISTS (SELECT 1 FROM existing WHERE status = 'done')
            AND NOT EXISTS (
              SELECT 1 FROM existing
              WHERE status = 'fetching' AND updated_at > now() - interval '2 minutes'
            )
            AND ${limits.dailyCredits} > 0
          ON CONFLICT (day, workspace_id) DO UPDATE
            SET credits_reserved = youtube_transcript_usage_daily.credits_reserved + 1
            WHERE youtube_transcript_usage_daily.credits_reserved < ${limits.dailyCredits}
          RETURNING *
        ), claimed AS (
          INSERT INTO youtube_transcripts
            (id, workspace_id, user_id, video_id, source_url, status, claim_token, attempts, usage_day)
          SELECT ${id}, ${input.workspaceId}, ${input.userId}, ${input.videoId},
                 ${input.sourceUrl}, 'fetching', ${claimToken}, 1, reserved.day
          FROM reserved
          ON CONFLICT (workspace_id, video_id) DO UPDATE SET
            status = 'fetching',
            claim_token = EXCLUDED.claim_token,
            attempts = youtube_transcripts.attempts + 1,
            user_id = EXCLUDED.user_id,
            source_url = EXCLUDED.source_url,
            title = NULL,
            language = NULL,
            duration_seconds = NULL,
            length_text = NULL,
            segments = NULL,
            plain_text = NULL,
            segment_count = NULL,
            provider_cache_status = NULL,
            error_code = NULL,
            error_message = NULL,
            may_have_charged_credit = false,
            usage_day = EXCLUDED.usage_day,
            updated_at = now()
          WHERE youtube_transcripts.status <> 'fetching'
            OR youtube_transcripts.updated_at < now() - interval '2 minutes'
          RETURNING *
        )
        SELECT
          (SELECT to_jsonb(existing) FROM existing) AS existing,
          (SELECT to_jsonb(claimed) FROM claimed) AS claimed,
          (SELECT status = 'fetching' AND updated_at > now() - interval '2 minutes'
           FROM existing) AS existing_in_progress`,
    ],
    { isolationLevel: "ReadCommitted" },
  );

  const result = (results[1] as unknown as Array<{
    existing: TranscriptRow | null;
    claimed: TranscriptRow | null;
    existing_in_progress: boolean | null;
  }>)[0];
  const existing = row(result.existing);
  const claimed = row(result.claimed);
  if (claimed) return { kind: "claimed", row: claimed, claimToken };
  if (existing?.status === "done") return { kind: "cached", row: existing };
  if (existing && result.existing_in_progress) {
    return { kind: "in_progress", row: existing };
  }
  return { kind: "quota_exceeded" };
}

export async function completeYouTubeTranscript(input: {
  id: string;
  workspaceId: string;
  claimToken: string;
  result: TranscriptResult;
}): Promise<TranscriptRow | null> {
  const rows = (await sql`
    UPDATE youtube_transcripts
    SET status = 'done',
        title = ${input.result.metadata.title},
        language = ${input.result.language},
        duration_seconds = ${input.result.durationSeconds},
        length_text = ${input.result.lengthText},
        segments = ${JSON.stringify(input.result.segments)}::jsonb,
        plain_text = ${formatTranscriptText(input.result.segments)},
        segment_count = ${input.result.segments.length},
        provider_cache_status = ${input.result.providerCacheStatus},
        error_code = NULL,
        error_message = NULL,
        may_have_charged_credit = true,
        claim_token = NULL,
        updated_at = now()
    WHERE id = ${input.id}
      AND workspace_id = ${input.workspaceId}
      AND claim_token = ${input.claimToken}
      AND status = 'fetching'
    RETURNING *`) as unknown as TranscriptRow[];
  return rows[0] ?? null;
}

export async function failYouTubeTranscript(input: {
  id: string;
  workspaceId: string;
  claimToken: string;
  code: string;
  message: string;
  mayHaveChargedCredit: boolean;
}): Promise<TranscriptRow | null> {
  const results = await sql.transaction(
    [
      sql`
        WITH updated AS (
          UPDATE youtube_transcripts
          SET status = 'failed',
              error_code = ${input.code},
              error_message = ${input.message},
              may_have_charged_credit = ${input.mayHaveChargedCredit},
              claim_token = NULL,
              updated_at = now()
          WHERE id = ${input.id}
            AND workspace_id = ${input.workspaceId}
            AND claim_token = ${input.claimToken}
            AND status = 'fetching'
          RETURNING *
        ), settled AS (
          UPDATE youtube_transcript_usage_daily usage
          SET credits_reserved = GREATEST(0, usage.credits_reserved - 1)
          FROM updated
          WHERE usage.day = updated.usage_day
            AND usage.workspace_id = updated.workspace_id
            AND updated.may_have_charged_credit = false
          RETURNING usage.workspace_id
        )
        SELECT * FROM updated`,
    ],
    { isolationLevel: "ReadCommitted" },
  );
  const rows = results[0] as unknown as TranscriptRow[];
  return rows[0] ?? null;
}

export async function getYouTubeTranscript(
  id: string,
  workspaceId: string,
): Promise<TranscriptRow | null> {
  const rows = (await sql`
    SELECT * FROM youtube_transcripts
    WHERE id = ${id} AND workspace_id = ${workspaceId}`) as unknown as TranscriptRow[];
  return rows[0] ?? null;
}

export async function deleteYouTubeTranscript(
  id: string,
  workspaceId: string,
): Promise<boolean> {
  const rows = (await sql`
    DELETE FROM youtube_transcripts
    WHERE id = ${id} AND workspace_id = ${workspaceId} AND status <> 'fetching'
    RETURNING id`) as unknown as Array<{ id: string }>;
  return rows.length > 0;
}

export async function listYouTubeTranscripts(
  workspaceId: string,
  limit = 20,
) {
  const rows = (await sql`
    SELECT id, video_id, title, language, status, duration_seconds,
           segment_count, error_code, error_message, may_have_charged_credit,
           extract(epoch from created_at) * 1000 AS created_at_ms
    FROM youtube_transcripts
    WHERE workspace_id = ${workspaceId}
    ORDER BY created_at DESC
    LIMIT ${limit}`) as unknown as Array<{
    id: string;
    video_id: string;
    title: string | null;
    language: string | null;
    status: TranscriptStatus;
    duration_seconds: number | null;
    segment_count: number | null;
    error_code: string | null;
    error_message: string | null;
    may_have_charged_credit: boolean;
    created_at_ms: number | string;
  }>;
  return rows.map((item) => ({
    id: item.id,
    kind: "transcript" as const,
    videoId: item.video_id,
    title: item.title,
    language: item.language,
    status: item.status,
    durationSeconds: item.duration_seconds,
    segmentCount: item.segment_count,
    errorCode: item.error_code,
    error: item.error_message,
    mayHaveChargedCredit: item.may_have_charged_credit,
    createdAt: Number(item.created_at_ms),
  }));
}

export type TranscriptSummary = Awaited<ReturnType<typeof listYouTubeTranscripts>>[number];

export function publicTranscriptDetail(row: TranscriptRow) {
  return {
    id: row.id,
    kind: "transcript" as const,
    videoId: row.video_id,
    sourceUrl: row.source_url,
    title: row.title,
    language: row.language,
    status: row.status,
    durationSeconds: row.duration_seconds,
    lengthText: row.length_text,
    segments: row.segments ?? [],
    plainText: row.plain_text ?? "",
    segmentCount: row.segment_count ?? 0,
    providerCacheStatus: row.provider_cache_status,
    errorCode: row.error_code,
    error: row.error_message,
    mayHaveChargedCredit: row.may_have_charged_credit,
    createdAt: Date.parse(row.created_at),
  };
}

export function transcriptFormat(value: string | null): TranscriptFormat | null {
  return value === "txt" || value === "srt" || value === "vtt" ? value : null;
}

export type { TranscriptMetadata };
