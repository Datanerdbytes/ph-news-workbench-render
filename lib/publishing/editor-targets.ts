import {
  deriveFacebookVideoFormat,
  FACEBOOK_REEL_CAPTION_MAX,
  type FacebookVideoFormat,
} from "@/lib/publishing/facebook-format";
import { stripMarkdown } from "@/lib/format";
import { YOUTUBE_SHORT_MAX_SECONDS } from "@/lib/youtube-shorts";

/**
 * Payload + eligibility mapping for publishing directly from the Compose
 * editor to other platforms. The dedicated platform composers
 * (/youtube, /instagram) remain the full-featured path; these builders
 * derive a safe payload from what the editor already has (draft text,
 * story title, final staged media) and fail explicitly — never silently
 * truncate — when a platform limit would be exceeded.
 */

export type EditorTargetEligibility<Payload> =
  | { eligible: true; payload: Payload }
  | { eligible: false; reason: string };

export type YouTubeEditorPayload = {
  title: string;
  description: string;
  privacyStatus: "private";
  madeForKids: false;
  /** Derived from frame dimensions + duration (see builder). */
  format: "longform" | "short";
  videoUrl: string;
};

export type InstagramEditorPayload = {
  message: string;
  imageUrl: string;
};

export type FacebookEditorPayload = {
  message: string;
  /** Derived from frame dimensions + duration (see facebook-format). */
  format: FacebookVideoFormat;
  videoUrl: string;
};

const YOUTUBE_TITLE_MAX = 100;
const YOUTUBE_DESCRIPTION_MAX = 5000;
const INSTAGRAM_CAPTION_MAX = 2200;

function firstDraftLine(draft: string): string {
  for (const line of draft.split("\n")) {
    const cleaned = stripMarkdown(line).trim();
    if (cleaned) return cleaned;
  }
  return "";
}

/**
 * YouTube needs a video plus a title/description. The editor has no title
 * field, so the title derives from the story headline, falling back to
 * the first non-empty draft line. Uploads default to private so a
 * cross-post never surprises anyone by going public.
 */
export function buildYouTubeEditorPayload(input: {
  draft: string;
  storyTitle: string | null;
  videoUrl: string | null;
  /** Output frame dimensions; with durationSeconds they derive Shorts format. */
  frameWidth?: number;
  frameHeight?: number;
  durationSeconds?: number;
}): EditorTargetEligibility<YouTubeEditorPayload> {
  if (!input.videoUrl) {
    return {
      eligible: false,
      reason: "Attach a video first — YouTube posts need a video file.",
    };
  }

  const storyTitle = stripMarkdown(input.storyTitle ?? "").trim();
  const openingLine = firstDraftLine(input.draft);
  const title =
    [storyTitle, openingLine].find(
      (candidate) => candidate.length >= 1 && candidate.length <= YOUTUBE_TITLE_MAX,
    ) ?? "";
  if (!title) {
    const tooLong = [storyTitle, openingLine].some(
      (candidate) => candidate.length > YOUTUBE_TITLE_MAX,
    );
    return {
      eligible: false,
      reason: tooLong
        ? "The story title and first draft line are both over YouTube's 100-character title limit. Shorten one, or use the YouTube composer."
        : "Add a story title or a first line of draft text to use as the YouTube title.",
    };
  }

  const description = input.draft.trim();
  if (description.length > YOUTUBE_DESCRIPTION_MAX) {
    return {
      eligible: false,
      reason: `The draft is ${description.length.toLocaleString()} characters — over YouTube's 5,000-character description limit. Shorten it, or use the YouTube composer.`,
    };
  }

  // Shorts classification mirrors lib/youtube-shorts: vertical/square
  // frames within the duration limit go to Shorts, everything else stays
  // long-form (unknown dimensions/duration also stay long-form).
  const format: YouTubeEditorPayload["format"] =
    input.frameWidth !== undefined &&
    input.frameHeight !== undefined &&
    input.frameWidth <= input.frameHeight &&
    input.durationSeconds !== undefined &&
    input.durationSeconds > 0 &&
    input.durationSeconds <= YOUTUBE_SHORT_MAX_SECONDS
      ? "short"
      : "longform";

  return {
    eligible: true,
    payload: {
      title,
      description,
      privacyStatus: "private",
      madeForKids: false,
      format,
      videoUrl: input.videoUrl,
    },
  };
}

/**
 * Instagram publishing from the editor is photo-only for now (the API
 * path publishes image posts; Reels would be a separate server-side
 * builder). The caption is the draft with markdown stripped — the same
 * text the route derives — length-checked against Instagram's limit
 * because the route slices silently instead of rejecting.
 */
export function buildInstagramEditorPayload(input: {
  draft: string;
  imageUrl: string | null;
  hasVideo: boolean;
}): EditorTargetEligibility<InstagramEditorPayload> {
  if (input.hasVideo) {
    return {
      eligible: false,
      reason:
        "This draft has a video. Instagram publishing from Compose supports photos only for now — open the Instagram composer for Reels.",
    };
  }
  if (!input.imageUrl) {
    return {
      eligible: false,
      reason: "Attach at least one photo first.",
    };
  }

  const message = stripMarkdown(input.draft).trim();
  if (message.length > INSTAGRAM_CAPTION_MAX) {
    return {
      eligible: false,
      reason: `The caption is ${message.length.toLocaleString()} characters — over Instagram's 2,200-character limit. Shorten it, or use the Instagram composer.`,
    };
  }

  return {
    eligible: true,
    payload: { message, imageUrl: input.imageUrl },
  };
}

/**
 * Facebook publishing from the editor derives its delivery format the same
 * way YouTube does: vertical/square frames inside the native-Reels window
 * (3–90s) go to `/api/publish` as a Reel, everything else as a feed video.
 * The caption is the draft with markdown stripped — the same text the
 * route derives — and a Reel caption over the Reels limit fails explicitly
 * instead of truncating, matching the sibling builders. Feed videos keep
 * the route's existing (uncapped) message behavior.
 */
export function buildFacebookEditorPayload(input: {
  draft: string;
  videoUrl: string | null;
  frameWidth?: number;
  frameHeight?: number;
  durationSeconds?: number;
}): EditorTargetEligibility<FacebookEditorPayload> {
  if (!input.videoUrl) {
    return {
      eligible: false,
      reason: "Attach a video first — Facebook video posts need a video file.",
    };
  }

  const format = deriveFacebookVideoFormat({
    frameWidth: input.frameWidth,
    frameHeight: input.frameHeight,
    durationSeconds: input.durationSeconds,
  });
  const message = stripMarkdown(input.draft).trim();
  if (format === "reel" && message.length > FACEBOOK_REEL_CAPTION_MAX) {
    return {
      eligible: false,
      reason: `The caption is ${message.length.toLocaleString()} characters — over the 2,200-character Reel limit. Shorten it, or use the Reels composer.`,
    };
  }

  return {
    eligible: true,
    payload: { message, format, videoUrl: input.videoUrl },
  };
}
