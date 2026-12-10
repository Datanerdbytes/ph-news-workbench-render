/**
 * Server-only rollout switches. Keep these out of client components and never
 * expose them through NEXT_PUBLIC_ variables.
 */
export function youtubePublishingEnabled(): boolean {
  return process.env.YOUTUBE_PUBLISHING_ENABLED === '1';
}
