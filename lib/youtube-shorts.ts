export type YouTubeVideoFormat = 'longform' | 'short';

export type YouTubeVideoMetadata = {
  durationSeconds: number;
  width: number;
  height: number;
};

export const YOUTUBE_SHORT_MAX_SECONDS = 180;

/** YouTube, not this app, decides classification and Shorts-shelf placement. */
export function youtubeShortEligibilityError(
  metadata: YouTubeVideoMetadata
): string | null {
  const { durationSeconds, width, height } = metadata;
  if (
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0 ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return 'We could not read the video duration and dimensions. Choose a valid MP4 or MOV video.';
  }
  if (durationSeconds > YOUTUBE_SHORT_MAX_SECONDS) {
    return 'Shorts must be 3 minutes or shorter. Choose a shorter video or switch to Long-form.';
  }
  if (width > height) {
    return 'Shorts must be vertical or square. Choose a vertical video or switch to Long-form.';
  }
  return null;
}

export function parseYouTubeVideoFormat(value: unknown): YouTubeVideoFormat | null {
  if (value === undefined) return 'longform';
  return value === 'longform' || value === 'short' ? value : null;
}
