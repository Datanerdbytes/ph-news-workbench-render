export const MIN_REEL_SECONDS = 3;
export const MAX_REEL_SECONDS = 45 * 60;
/** Meta's native Reels endpoint (`/video_reels`) caps at 90s; longer clips
 * ride the chunked Video API instead. */
export const REEL_API_MAX_SECONDS = 90;
export const MAX_REEL_BYTES = 1024 * 1024 * 1024;
export const MAX_REEL_PHOTOS = 10;
export const MAX_REEL_PHOTO_BYTES = 20 * 1024 * 1024;
export const MAX_BROWSER_AUDIO_STRIP_BYTES = 256 * 1024 * 1024;
export const REEL_PHOTO_MAX_DIMENSION = 1920;
export const DEFAULT_REEL_PHOTO_SECONDS = 3;
