import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";
import {
  normalizeCaptionFontScale,
  type NarrationCaptionStyleId,
} from "@/lib/narration-captions";
import {
  ACTIVE_CAPTION_STATUSES,
  normalizeCaptionOutputFormat,
  type AvatarCaptionJobRow,
  type AvatarCaptionJobStatus,
  type AvatarCaptionOutputFormat,
} from "./caption-jobs";

const MAX_ATTEMPTS = 3;
const STALE_MINUTES = 20;
const MAX_ACTIVE_PER_WORKSPACE = 3;

export class AvatarCaptionQueueError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AvatarCaptionQueueError";
  }
}

type CaptionJobOwner = Pick<
  AvatarCaptionJobRow,
  "id" | "workspace_id" | "attempts"
> & {
  worker_id: string | null;
};

type EnqueueInput = {
  workspaceId: string;
  userId: string;
  avatarJobId: string;
  captionStyleId: NarrationCaptionStyleId;
  /** Subtitle-size scale; defaults/clamps via normalizeCaptionFontScale. */
  captionFontScale?: number;
  /** Deliverable container; defaults to compact WebM. */
  outputFormat?: AvatarCaptionOutputFormat;
};

async function selectExistingCaptionJob(
  avatarJobId: string,
  captionStyleId: string,
  captionFontScale: number,
  outputFormat: AvatarCaptionOutputFormat,
): Promise<AvatarCaptionJobRow | null> {
  const rows = (await sql`
    SELECT * FROM avatar_caption_jobs
    WHERE avatar_job_id = ${avatarJobId}
      AND caption_style_id = ${captionStyleId}
      AND COALESCE(caption_font_scale, 1) = ${captionFontScale}
      AND COALESCE(output_format, 'webm') = ${outputFormat}
      AND status IN ('queued', 'running', 'completed')
    ORDER BY created_at DESC
    LIMIT 1`) as unknown as AvatarCaptionJobRow[];
  return rows[0] ?? null;
}

/**
 * Idempotent enqueue: an active or completed job for the same avatar +
 * style + font scale is returned as-is (the partial unique index enforces
 * at most one active row; the completed row is the reusable download).
 * A different scale is a different render, so it enqueues a fresh job.
 */
export async function enqueueAvatarCaptionJob(
  input: EnqueueInput,
): Promise<AvatarCaptionJobRow> {
  const captionFontScale = normalizeCaptionFontScale(input.captionFontScale);
  const outputFormat = normalizeCaptionOutputFormat(input.outputFormat);
  const existing = await selectExistingCaptionJob(
    input.avatarJobId,
    input.captionStyleId,
    captionFontScale,
    outputFormat,
  );
  if (existing) return existing;

  const activeRows = (await sql`
    SELECT count(*)::int AS count FROM avatar_caption_jobs
    WHERE workspace_id = ${input.workspaceId}
      AND status = ANY(${ACTIVE_CAPTION_STATUSES}::text[])`) as unknown as Array<{
    count: number;
  }>;
  if ((activeRows[0]?.count ?? 0) >= MAX_ACTIVE_PER_WORKSPACE) {
    throw new AvatarCaptionQueueError(
      429,
      "queue_full",
      "Too many caption renders are already in progress. Try again shortly.",
    );
  }

  const id = randomUUID();
  try {
    const rows = (await sql`
      INSERT INTO avatar_caption_jobs
        (id, workspace_id, user_id, avatar_job_id, caption_style_id, caption_font_scale, output_format)
      VALUES
        (${id}, ${input.workspaceId}, ${input.userId}, ${input.avatarJobId}, ${input.captionStyleId}, ${captionFontScale}, ${outputFormat})
      RETURNING *`) as unknown as AvatarCaptionJobRow[];
    if (rows[0]) return rows[0];
  } catch (error) {
    // A concurrent enqueue won the partial unique index; return theirs.
    if (
      !(error instanceof Error) ||
      !/duplicate|unique/i.test(error.message)
    ) {
      throw error;
    }
  }
  const raced = await selectExistingCaptionJob(
    input.avatarJobId,
    input.captionStyleId,
    captionFontScale,
    outputFormat,
  );
  if (raced) return raced;
  throw new AvatarCaptionQueueError(
    409,
    "enqueue_conflict",
    "A caption render for this avatar is already in progress.",
  );
}

export async function getAvatarCaptionJob(
  id: string,
  workspaceId: string,
): Promise<AvatarCaptionJobRow | null> {
  const rows = (await sql`
    SELECT * FROM avatar_caption_jobs
    WHERE id = ${id} AND workspace_id = ${workspaceId}`) as unknown as AvatarCaptionJobRow[];
  return rows[0] ?? null;
}

export async function getLatestAvatarCaptionJob(
  avatarJobId: string,
  workspaceId: string,
  outputFormat?: AvatarCaptionOutputFormat,
): Promise<AvatarCaptionJobRow | null> {
  const rows = (outputFormat
    ? await sql`
    SELECT * FROM avatar_caption_jobs
    WHERE avatar_job_id = ${avatarJobId} AND workspace_id = ${workspaceId}
      AND COALESCE(output_format, 'webm') = ${outputFormat}
    ORDER BY created_at DESC
    LIMIT 1`
    : await sql`
    SELECT * FROM avatar_caption_jobs
    WHERE avatar_job_id = ${avatarJobId} AND workspace_id = ${workspaceId}
    ORDER BY created_at DESC
    LIMIT 1`) as unknown as AvatarCaptionJobRow[];
  return rows[0] ?? null;
}

export async function claimNextAvatarCaptionJob(
  workerId: string,
): Promise<AvatarCaptionJobRow | null> {
  const rows = (await sql`
    UPDATE avatar_caption_jobs
    SET status = 'running', worker_id = ${workerId}, attempts = attempts + 1,
        progress = 0.02, status_message = 'Preparing caption render…',
        error = NULL, updated_at = now()
    WHERE id = (
      SELECT id FROM avatar_caption_jobs
      WHERE status = 'queued' AND attempts < ${MAX_ATTEMPTS}
      ORDER BY created_at ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING *`) as unknown as AvatarCaptionJobRow[];
  return rows[0] ?? null;
}

export async function heartbeatAvatarCaptionJob(
  job: CaptionJobOwner,
): Promise<boolean> {
  const rows = (await sql`
    UPDATE avatar_caption_jobs SET updated_at = now()
    WHERE id = ${job.id} AND workspace_id = ${job.workspace_id}
      AND worker_id = ${job.worker_id} AND attempts = ${job.attempts}
      AND status = 'running'
    RETURNING id`) as unknown as { id: string }[];
  return rows.length > 0;
}

export async function updateAvatarCaptionProgress(
  job: CaptionJobOwner,
  progress: number,
  statusMessage: string,
): Promise<boolean> {
  const clamped = Math.min(1, Math.max(0, progress));
  const rows = (await sql`
    UPDATE avatar_caption_jobs
    SET progress = ${clamped}, status_message = ${statusMessage}, updated_at = now()
    WHERE id = ${job.id} AND workspace_id = ${job.workspace_id}
      AND worker_id = ${job.worker_id} AND attempts = ${job.attempts}
      AND status = 'running'
    RETURNING id`) as unknown as { id: string }[];
  return rows.length > 0;
}

export async function completeAvatarCaptionJob(
  job: CaptionJobOwner,
  result: { blobUrl: string; fileSize: number; durationSeconds: number },
): Promise<boolean> {
  const rows = (await sql`
    UPDATE avatar_caption_jobs
    SET status = 'completed', progress = 1,
        status_message = 'Captioned video is ready.',
        blob_url = ${result.blobUrl}, file_size = ${result.fileSize},
        duration_seconds = ${result.durationSeconds}, error = NULL,
        worker_id = NULL, updated_at = now()
    WHERE id = ${job.id} AND workspace_id = ${job.workspace_id}
      AND worker_id = ${job.worker_id} AND attempts = ${job.attempts}
      AND status = 'running' AND cancel_requested = false
    RETURNING id`) as unknown as { id: string }[];
  return rows.length > 0;
}

export async function failAvatarCaptionJob(
  job: CaptionJobOwner,
  error: { message: string; retryable: boolean },
): Promise<"queued" | "failed" | "cancelled" | null> {
  const rows = (await sql`
    UPDATE avatar_caption_jobs
    SET status = CASE
          WHEN cancel_requested THEN 'cancelled'
          WHEN ${error.retryable} AND attempts < ${MAX_ATTEMPTS} THEN 'queued'
          ELSE 'failed'
        END,
        progress = CASE
          WHEN cancel_requested OR NOT ${error.retryable} OR attempts >= ${MAX_ATTEMPTS}
            THEN NULL ELSE progress END,
        status_message = CASE
          WHEN cancel_requested THEN 'Caption render cancelled.'
          WHEN ${error.retryable} AND attempts < ${MAX_ATTEMPTS} THEN 'Retrying caption render…'
          ELSE 'Caption render failed.'
        END,
        error = CASE WHEN ${error.retryable} AND attempts < ${MAX_ATTEMPTS}
          AND NOT cancel_requested THEN NULL ELSE ${error.message} END,
        worker_id = NULL, updated_at = now()
    WHERE id = ${job.id} AND workspace_id = ${job.workspace_id}
      AND worker_id = ${job.worker_id} AND attempts = ${job.attempts}
      AND status = 'running'
    RETURNING status`) as unknown as Array<{
    status: "queued" | "failed" | "cancelled";
  }>;
  return rows[0]?.status ?? null;
}

export async function requestAvatarCaptionCancellation(
  id: string,
  workspaceId: string,
): Promise<AvatarCaptionJobRow | null> {
  const rows = (await sql`
    UPDATE avatar_caption_jobs
    SET cancel_requested = true,
        status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
        status_message = CASE WHEN status = 'queued' THEN 'Caption render cancelled.' ELSE status_message END,
        worker_id = CASE WHEN status = 'queued' THEN NULL ELSE worker_id END,
        updated_at = now()
    WHERE id = ${id} AND workspace_id = ${workspaceId}
      AND status IN ('queued', 'running')
    RETURNING *`) as unknown as AvatarCaptionJobRow[];
  return rows[0] ?? null;
}

export async function recoverStaleAvatarCaptionJobs(): Promise<number> {
  const rows = (await sql`
    UPDATE avatar_caption_jobs
    SET status = CASE
          WHEN cancel_requested THEN 'cancelled'
          WHEN attempts >= ${MAX_ATTEMPTS} THEN 'failed'
          ELSE 'queued'
        END,
        status_message = CASE
          WHEN cancel_requested THEN 'Caption render cancelled.'
          WHEN attempts >= ${MAX_ATTEMPTS} THEN 'Caption render stopped responding.'
          ELSE 'Resuming caption render…'
        END,
        error = CASE WHEN NOT cancel_requested AND attempts < ${MAX_ATTEMPTS} THEN NULL
          ELSE 'Caption render stopped responding.' END,
        worker_id = NULL, updated_at = now()
    WHERE status = 'running'
      AND updated_at < now() - ${STALE_MINUTES} * interval '1 minute'
    RETURNING id`) as unknown as { id: string }[];
  return rows.length;
}

export type { AvatarCaptionJobStatus };
