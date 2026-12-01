const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export type YouTubeVideoRef = {
  videoId: string;
  canonicalUrl: string;
};

export function parseYouTubeVideoUrl(input: unknown): YouTubeVideoRef | null {
  if (typeof input !== "string") return null;
  if (!input || input.length > 2048 || /[\u0000-\u001f\u007f]/.test(input)) {
    return null;
  }
  const value = input.trim();
  if (!value) return null;

  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.port
    ) {
      return null;
    }
    const hostname = url.hostname.toLowerCase();
    if (!YOUTUBE_HOSTS.has(hostname)) return null;

    let videoId: string | null = null;
    if (hostname === "youtu.be" || hostname === "www.youtu.be") {
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts.length !== 1) return null;
      videoId = parts[0];
    } else if (url.pathname === "/watch") {
      videoId = url.searchParams.get("v");
    } else {
      const match = /^\/(?:shorts|live|embed|v)\/([^/]+)\/?$/.exec(url.pathname);
      videoId = match?.[1] ?? null;
    }

    if (!videoId || !VIDEO_ID.test(videoId)) return null;
    return {
      videoId,
      canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    };
  } catch {
    return null;
  }
}
