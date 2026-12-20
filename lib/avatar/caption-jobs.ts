import {
  normalizeCaptionFontScale,
  type NarrationCaptionStyleId,
} from "@/lib/narration-captions";

/**
 * Server-side captioned-render jobs: an avatar caption job takes a
 * completed transparent avatar source, burns the animated subtitles in
 * on the worker (headless Chromium frame rendering + native ffmpeg
 * encode), and stores the result for download. Two formats: WebM
 * (compact VP9 alpha, default) and MOV (ProRes 4444 alpha, for desktop
 * editors that ignore VP9 alpha — at ~150 Mbps it is enormous).
 * This replaces the in-browser realtime bake, which needed the tab
 * open/visible and only worked in Chromium.
 */

export type AvatarCaptionOutputFormat = "webm" | "mov";

export function normalizeCaptionOutputFormat(
  value: unknown,
): AvatarCaptionOutputFormat {
  return value === "mov" ? "mov" : "webm";
}

export type AvatarCaptionJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export const ACTIVE_CAPTION_STATUSES: AvatarCaptionJobStatus[] = [
  "queued",
  "running",
];

export type AvatarCaptionJobRow = {
  id: string;
  workspace_id: string;
  user_id: string;
  avatar_job_id: string;
  caption_style_id: string;
  /** Subtitle-size scale chosen at enqueue; NULL on pre-scale rows reads as 1. */
  caption_font_scale: number | null;
  /** Deliverable container; absent on pre-format rows reads as webm. */
  output_format?: string | null;
  status: AvatarCaptionJobStatus;
  progress: number | null;
  status_message: string;
  blob_url: string | null;
  file_size: string | number | null;
  duration_seconds: number | null;
  error: string | null;
  worker_id: string | null;
  attempts: number;
  cancel_requested: boolean;
  created_at: Date | string;
  updated_at: Date | string;
};

export type PublicAvatarCaptionJob = {
  id: string;
  avatarJobId: string;
  captionStyleId: NarrationCaptionStyleId;
  /** Subtitle-size scale this render was (or will be) drawn at. */
  captionFontScale: number;
  /** Container this render produces: compact WebM or ProRes MOV. */
  outputFormat: AvatarCaptionOutputFormat;
  status: AvatarCaptionJobStatus;
  statusMessage: string;
  progress: number | null;
  fileSize: number | null;
  durationSeconds: number | null;
  error: string | null;
  /** Same-origin download URL, present only once completed. */
  downloadUrl: string | null;
  createdAt: string;
  updatedAt: string;
};

export function avatarCaptionVideoUrl(captionJobId: string): string {
  return `/api/avatar/captions/${encodeURIComponent(captionJobId)}/video`;
}

export function publicAvatarCaptionJob(
  row: AvatarCaptionJobRow,
): PublicAvatarCaptionJob {
  return {
    id: row.id,
    avatarJobId: row.avatar_job_id,
    captionStyleId: row.caption_style_id as NarrationCaptionStyleId,
    captionFontScale: normalizeCaptionFontScale(
      row.caption_font_scale === null || row.caption_font_scale === undefined
        ? undefined
        : Number(row.caption_font_scale),
    ),
    outputFormat: normalizeCaptionOutputFormat(row.output_format),
    status: row.status,
    statusMessage: row.status_message,
    progress: row.progress === null ? null : Number(row.progress),
    fileSize: row.file_size === null ? null : Number(row.file_size),
    durationSeconds:
      row.duration_seconds === null ? null : Number(row.duration_seconds),
    error: row.error,
    downloadUrl:
      row.status === "completed" && row.blob_url
        ? avatarCaptionVideoUrl(row.id)
        : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function readAvatarCaptionJobResponse(
  response: Response,
  fallback: string,
): Promise<PublicAvatarCaptionJob> {
  const data = await response.json().catch(() => null);
  if (
    !response.ok ||
    typeof data?.id !== "string" ||
    typeof data?.status !== "string"
  ) {
    throw new Error(data?.error ?? fallback);
  }
  return data as PublicAvatarCaptionJob;
}
