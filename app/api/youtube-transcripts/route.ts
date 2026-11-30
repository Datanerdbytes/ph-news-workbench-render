import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { decryptTranscriptApiKey } from "@/lib/facebook-token";
import { sql } from "@/lib/db";
import { requireWorkspace, unauthorized } from "@/lib/session";
import { youtubeTranscriptsEnabled } from "@/lib/transcripts/config";
import {
  claimYouTubeTranscript,
  completeYouTubeTranscript,
  failYouTubeTranscript,
  publicTranscriptDetail,
  TranscriptStoreError,
} from "@/lib/transcripts/store";
import {
  fetchYouTubeTranscript,
  TranscriptApiError,
} from "@/lib/transcripts/transcriptapi";
import { parseYouTubeVideoUrl } from "@/lib/transcripts/youtube-url";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

function errorResponse(
  status: number,
  code: string,
  error: string,
  correlationId: string,
) {
  return NextResponse.json(
    { error, code, correlationId },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const correlationId = randomUUID();
  if (!youtubeTranscriptsEnabled()) {
    return errorResponse(
      403,
      "feature_disabled",
      "YouTube transcript extraction is currently disabled.",
      correlationId,
    );
  }

  const body = (await request.json().catch(() => null)) as { url?: unknown } | null;
  const video = parseYouTubeVideoUrl(body?.url);
  if (!video) {
    return errorResponse(
      400,
      "invalid_youtube_url",
      "Enter a valid YouTube video URL.",
      correlationId,
    );
  }

  try {
    const claim = await claimYouTubeTranscript({
      workspaceId: access.workspace.id,
      userId: access.user.id,
      videoId: video.videoId,
      sourceUrl: video.canonicalUrl,
    });
    if (claim.kind === "cached") {
      return NextResponse.json(
        { transcript: publicTranscriptDetail(claim.row), cached: true },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    if (claim.kind === "in_progress") {
      return NextResponse.json(
        { id: claim.row.id, status: "fetching" },
        { status: 202, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (claim.kind === "quota_exceeded") {
      throw new TranscriptStoreError(
        429,
        "quota_exceeded",
        "The daily transcript allowance has been reached. Try again tomorrow.",
      );
    }

    const keyRows = (await sql`
      SELECT transcript_api_key_encrypted
      FROM workspaces
      WHERE id = ${access.workspace.id}`) as unknown as Array<{
      transcript_api_key_encrypted: string | null;
    }>;
    const encryptedKey = keyRows[0]?.transcript_api_key_encrypted;
    if (!encryptedKey) {
      await failYouTubeTranscript({
        id: claim.row.id,
        workspaceId: access.workspace.id,
        claimToken: claim.claimToken,
        code: "not_configured",
        message: "TranscriptAPI is not configured for this workspace.",
        mayHaveChargedCredit: false,
      });
      throw new TranscriptApiError(
        503,
        "not_configured",
        "TranscriptAPI is not configured for this workspace.",
        false,
      );
    }

    let apiKey: string;
    try {
      apiKey = decryptTranscriptApiKey(encryptedKey);
    } catch {
      await failYouTubeTranscript({
        id: claim.row.id,
        workspaceId: access.workspace.id,
        claimToken: claim.claimToken,
        code: "not_configured",
        message: "The saved TranscriptAPI key cannot be read. Save it again in Settings.",
        mayHaveChargedCredit: false,
      });
      throw new TranscriptApiError(
        503,
        "not_configured",
        "The saved TranscriptAPI key cannot be read. Save it again in Settings.",
        false,
      );
    }

    try {
      const result = await fetchYouTubeTranscript({
        videoId: video.videoId,
        canonicalUrl: video.canonicalUrl,
        apiKey,
        signal: request.signal,
      });
      const completed = await completeYouTubeTranscript({
        id: claim.row.id,
        workspaceId: access.workspace.id,
        claimToken: claim.claimToken,
        result,
      });
      if (!completed) {
        return NextResponse.json(
          { id: claim.row.id, status: "fetching" },
          { status: 202, headers: { "Cache-Control": "no-store" } },
        );
      }
      return NextResponse.json(
        { transcript: publicTranscriptDetail(completed), cached: false },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      const apiError =
        error instanceof TranscriptApiError
          ? error
          : new TranscriptApiError(
              502,
              "provider_error",
              "The transcript service could not complete this request.",
              true,
              undefined,
              true,
            );
      await failYouTubeTranscript({
        id: claim.row.id,
        workspaceId: access.workspace.id,
        claimToken: claim.claimToken,
        code: apiError.code,
        message: apiError.message,
        mayHaveChargedCredit: apiError.mayHaveChargedCredit,
      });
      console.warn(
        JSON.stringify({
          route: "youtube-transcripts",
          event: "provider_request_failed",
          correlationId,
          workspaceId: access.workspace.id,
          videoId: video.videoId,
          code: apiError.code,
          status: apiError.status,
          mayHaveChargedCredit: apiError.mayHaveChargedCredit,
        }),
      );
      const headers = new Headers({ "Cache-Control": "no-store" });
      if (apiError.retryAfterSeconds !== undefined) {
        headers.set("Retry-After", String(apiError.retryAfterSeconds));
      }
      return NextResponse.json(
        {
          error: apiError.message,
          code: apiError.code,
          correlationId,
          mayHaveChargedCredit: apiError.mayHaveChargedCredit,
        },
        { status: apiError.status, headers },
      );
    }
  } catch (error) {
    if (error instanceof TranscriptStoreError || error instanceof TranscriptApiError) {
      return errorResponse(error.status, error.code, error.message, correlationId);
    }
    console.error(
      JSON.stringify({
        route: "youtube-transcripts",
        event: "unexpected_error",
        correlationId,
      }),
    );
    return errorResponse(
      500,
      "internal_error",
      "The transcript could not be extracted. Please try again.",
      correlationId,
    );
  }
}
