import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  AvatarCaptionQueueError,
  enqueueAvatarCaptionJob,
  getLatestAvatarCaptionJob,
} from "@/lib/avatar/caption-queue";
import { normalizeCaptionOutputFormat } from "@/lib/avatar/caption-jobs";
import { publicAvatarCaptionJob } from "@/lib/avatar/caption-jobs";
import { getAvatarJob } from "@/lib/avatar/queue";
import { requireWorkspace, unauthorized } from "@/lib/session";
import {
  NARRATION_CAPTION_STYLES,
  normalizeCaptionFontScale,
  type NarrationCaptionStyleId,
} from "@/lib/narration-captions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

function failure(status: number, code: string, error: string, correlationId: string) {
  return NextResponse.json(
    { error, code, correlationId },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

const STYLE_IDS = new Set<string>(
  NARRATION_CAPTION_STYLES.map((style) => style.id),
);

export async function GET(request: Request, context: Context) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const { id } = await context.params;
  const formatParam = new URL(request.url).searchParams.get("format");
  const outputFormat =
    formatParam === null ? undefined : normalizeCaptionOutputFormat(formatParam);
  const job = await getLatestAvatarCaptionJob(id, access.workspace.id, outputFormat);
  return NextResponse.json(
    { job: job ? publicAvatarCaptionJob(job) : null },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request, context: Context) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const correlationId = randomUUID();
  const { id } = await context.params;

  let body: unknown = {};
  try {
    body = await request.json().catch(() => ({}));
  } catch {
    body = {};
  }
  const payload = (body ?? {}) as Record<string, unknown>;
  const styleValue =
    payload.captionStyleId === undefined ? "bounce" : payload.captionStyleId;
  if (typeof styleValue !== "string" || !STYLE_IDS.has(styleValue)) {
    return failure(
      400,
      "invalid_caption_style",
      "Choose a supported subtitle animation.",
      correlationId,
    );
  }
  const formatValue = payload.outputFormat;
  if (
    formatValue !== undefined &&
    formatValue !== "webm" &&
    formatValue !== "mov"
  ) {
    return failure(
      400,
      "invalid_caption_format",
      "Choose WebM or MOV for the captioned download.",
      correlationId,
    );
  }
  const scaleValue = payload.captionFontScale;
  if (
    scaleValue !== undefined &&
    (typeof scaleValue !== "number" || !Number.isFinite(scaleValue))
  ) {
    return failure(
      400,
      "invalid_caption_font_scale",
      "Choose a subtitle size between 60% and 200%.",
      correlationId,
    );
  }

  const avatarJob = await getAvatarJob(id, access.workspace.id);
  if (!avatarJob) {
    return failure(404, "not_found", "Avatar video not found.", correlationId);
  }
  if (
    avatarJob.status !== "completed" ||
    !avatarJob.blob_url ||
    avatarJob.output_format !== "webm" ||
    avatarJob.has_alpha !== true
  ) {
    return failure(
      400,
      "captioned_unavailable",
      "Captioned downloads are available only for completed transparent avatars.",
      correlationId,
    );
  }

  try {
    const job = await enqueueAvatarCaptionJob({
      workspaceId: access.workspace.id,
      userId: access.user.id,
      avatarJobId: id,
      captionStyleId: styleValue as NarrationCaptionStyleId,
      captionFontScale: normalizeCaptionFontScale(scaleValue),
      outputFormat: normalizeCaptionOutputFormat(formatValue),
    });
    return NextResponse.json(publicAvatarCaptionJob(job), {
      status: 202,
      headers: { "Cache-Control": "no-store", "X-Correlation-Id": correlationId },
    });
  } catch (error) {
    if (error instanceof AvatarCaptionQueueError) {
      return failure(error.status, error.code, error.message, correlationId);
    }
    console.error(
      JSON.stringify({ route: "avatar-captions", event: "unexpected_error", correlationId }),
    );
    return failure(
      500,
      "internal_error",
      "The caption render could not be started.",
      correlationId,
    );
  }
}
