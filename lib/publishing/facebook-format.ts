import {
  MIN_REEL_SECONDS,
  REEL_API_MAX_SECONDS,
} from "@/lib/reels/limits";

/**
 * Facebook delivery format for a video leaving the Compose editor: a
 * vertical/square clip inside the native-Reels window publishes as a Reel
 * (Page `/video_reels`); everything else is a Page feed video (`/videos`,
 * which accepts any aspect). Mirrors the YouTube Shorts derivation in
 * `lib/youtube-shorts.ts` — pure, so the editor, the page, and
 * `/api/publish` all agree on the classification.
 */
export type FacebookVideoFormat = "reel" | "video";

/** Caption cap the native-Reels path enforces (see `/api/reels`). */
export const FACEBOOK_REEL_CAPTION_MAX = 2200;

export type FacebookVideoMetadata = {
  durationSeconds?: number;
  frameWidth?: number;
  frameHeight?: number;
};

/** Vertical/square frames within the Reels window are Reels; unknown or
 * out-of-window metadata stays a feed video (the safe, always-valid path). */
export function deriveFacebookVideoFormat(
  input: FacebookVideoMetadata,
): FacebookVideoFormat {
  const { durationSeconds, frameWidth, frameHeight } = input;
  if (
    frameWidth === undefined ||
    frameHeight === undefined ||
    !Number.isFinite(frameWidth) ||
    !Number.isFinite(frameHeight) ||
    frameWidth <= 0 ||
    frameHeight <= 0 ||
    frameWidth > frameHeight ||
    durationSeconds === undefined ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < MIN_REEL_SECONDS ||
    durationSeconds > REEL_API_MAX_SECONDS
  ) {
    return "video";
  }
  return "reel";
}

/** Server-side pre-Graph guard for an explicit Reel publish: the route
 * must prove from the file itself that the clip fits the native-Reels
 * window, exactly as `/api/reels` does before calling `publishPageReel`. */
export function facebookReelDurationError(
  durationSeconds: number | null | undefined,
): string | null {
  if (durationSeconds === null || durationSeconds === undefined || !Number.isFinite(durationSeconds)) {
    return "Could not read the video length. Upload an MP4 or MOV file, or publish it as a feed video instead.";
  }
  if (durationSeconds < MIN_REEL_SECONDS) {
    return `Reels must be at least ${MIN_REEL_SECONDS} seconds. This clip is ${Math.round(durationSeconds)} seconds.`;
  }
  if (durationSeconds > REEL_API_MAX_SECONDS) {
    return `A native Reel is at most ${REEL_API_MAX_SECONDS} seconds. This clip is ${Math.round(durationSeconds)} seconds — publish it as a feed video instead.`;
  }
  return null;
}

/** `undefined` defaults to a feed video; anything unrecognized is rejected. */
export function parseFacebookVideoFormat(
  value: unknown,
): FacebookVideoFormat | null {
  if (value === undefined) return "video";
  return value === "reel" || value === "video" ? value : null;
}
