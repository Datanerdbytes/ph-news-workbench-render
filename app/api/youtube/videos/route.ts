import { NextResponse } from "next/server";
import { isManagedStagedUrl } from "@/lib/storage";
import { requirePlatformConnection } from "@/lib/publishing/connection";
import { publishYouTubeVideo, YouTubeMediaError } from "@/lib/publishing/youtube";
import { parseYouTubeVideoFormat } from "@/lib/youtube-shorts";
import { ensureFreshYouTubeToken, YouTubeAuthError } from "@/lib/youtube";
import { youtubeErrorResponse } from "@/lib/publishing/errors";
import { recordNativeSchedule } from "@/lib/schedule-mirror";

export const dynamic = "force-dynamic";

type YouTubePrivacy = "public" | "unlisted" | "private";

export async function POST(request: Request) {
  const result = await requirePlatformConnection(
    request,
    "youtube",
    "publish a video",
  );
  if (result.response) return result.response;

  const { access, connection } = result.context;
  const workspaceId = access.workspace.id;
  const body = (await request.json().catch(() => null)) as {
    title?: unknown;
    description?: unknown;
    privacyStatus?: unknown;
    madeForKids?: unknown;
    videoUrl?: unknown;
    scheduledFor?: unknown;
    format?: unknown;
  } | null;

  const format = parseYouTubeVideoFormat(body?.format);
  if (!format) {
    return NextResponse.json(
      { error: "Choose Long-form or Short as the video format.", code: "validation" },
      { status: 400 },
    );
  }

  const title = typeof body?.title === "string" ? body.title.trim() : "";
  const description =
    typeof body?.description === "string" ? body.description.trim() : "";
  const videoUrl =
    typeof body?.videoUrl === "string" ? body.videoUrl.trim() : "";
  const privacyStatus =
    body?.privacyStatus === "public" ||
    body?.privacyStatus === "unlisted" ||
    body?.privacyStatus === "private"
      ? (body.privacyStatus as YouTubePrivacy)
      : null;
  const madeForKids = body?.madeForKids === true;
  const scheduledForKey = "scheduledFor" as const;
  const scheduledForPresent =
    body !== null && Object.hasOwn(body, scheduledForKey);
  const scheduledForRaw = body?.scheduledFor;
  // A present schedule key must carry a usable time: empty or non-string
  // values are client bugs, not a request to publish immediately. Absent
  // (undefined) stays the only way to ask for an immediate upload.
  if (
    scheduledForPresent &&
    (typeof scheduledForRaw !== "string" || scheduledForRaw.trim() === "")
  ) {
    return NextResponse.json(
      { error: "Choose a future publish time.", code: "schedule" },
      { status: 400 },
    );
  }
  const scheduledFor =
    typeof scheduledForRaw === "string" && scheduledForRaw.trim()
      ? scheduledForRaw.trim()
      : null;

  if (!title || title.length > 100) {
    return NextResponse.json(
      {
        error: "Give the video a title between 1 and 100 characters.",
        code: "validation",
      },
      { status: 400 },
    );
  }
  if (description.length > 5000) {
    return NextResponse.json(
      {
        error: "The description must be 5,000 characters or fewer.",
        code: "validation",
      },
      { status: 400 },
    );
  }
  if (!privacyStatus) {
    return NextResponse.json(
      { error: "Choose a visibility level for the video.", code: "validation" },
      { status: 400 },
    );
  }
  if (!videoUrl) {
    return NextResponse.json(
      { error: "Choose a video file to upload.", code: "validation" },
      { status: 400 },
    );
  }
  if (!isManagedStagedUrl(videoUrl)) {
    return NextResponse.json(
      {
        error: "The video is not a staged workbench upload.",
        code: "validation",
      },
      { status: 400 },
    );
  }

  let publishAt: string | undefined;
  if (scheduledFor) {
    const timestamp = Date.parse(scheduledFor);
    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) {
      return NextResponse.json(
        { error: "Choose a future publish time.", code: "schedule" },
        { status: 400 },
      );
    }
    if (!/([zZ]|[+-]\d{2}:?\d{2})$/.test(scheduledFor)) {
      return NextResponse.json(
        {
          error:
            "Send the scheduled time as an ISO timestamp with a timezone offset.",
          code: "schedule",
        },
        { status: 400 },
      );
    }
    if (privacyStatus !== "private") {
      return NextResponse.json(
        {
          error:
            "Scheduled YouTube videos must remain private until publish time.",
          code: "schedule",
        },
        { status: 400 },
      );
    }
    publishAt = new Date(timestamp).toISOString();
  }

  let token: string;
  try {
    token = await ensureFreshYouTubeToken(connection, workspaceId);
  } catch (error) {
    if (error instanceof YouTubeAuthError) {
      return NextResponse.json(
        { error: error.message, code: "permission" },
        { status: 403 },
      );
    }
    return youtubeErrorResponse(
      error,
      "publish_failed",
      "The YouTube session failed.",
      { workspaceId, kind: "youtube-video" },
    );
  }

  try {
    const published = await publishYouTubeVideo({
      accessToken: token,
      metadata: {
        title,
        description,
        privacyStatus,
        madeForKids,
        ...(publishAt ? { publishAt } : {}),
      },
      videoUrl,
      format,
    });

    await recordNativeSchedule({
      workspaceId,
      userId: access.user.id,
      kind: "video",
      text: title,
      scheduledFor: publishAt ? new Date(publishAt) : null,
      results: [
        {
          page: {
            id: connection.platformUserId,
            name: connection.username,
          },
          ok: true,
          id: published.id,
          permalink: published.permalink,
        },
      ],
      platform: "youtube",
    });

    return NextResponse.json(
      {
        id: published.id,
        permalink: published.permalink,
        account: {
          id: connection.platformUserId,
          name: connection.username,
        },
        scheduledFor: publishAt ?? null,
        format,
        shortsUrl: published.shortsUrl ?? null,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof YouTubeMediaError) {
      return NextResponse.json(
        { error: error.message, code: "media" },
        { status: 400 },
      );
    }
    return youtubeErrorResponse(
      error,
      "publish_failed",
      "YouTube rejected the video.",
      { workspaceId, kind: "youtube-video" },
    );
  }
}
