import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@/lib/storage", () => ({ isManagedStagedUrl: () => true }));
vi.mock("@/lib/publishing/connection", () => ({
  requirePlatformConnection: vi.fn(),
}));
vi.mock("@/lib/publishing/youtube", () => ({
  publishYouTubeVideo: vi.fn(),
}));
vi.mock("@/lib/youtube", () => ({
  ensureFreshYouTubeToken: vi.fn(),
  YouTubeAuthError: class YouTubeAuthError extends Error {},
}));
vi.mock("@/lib/publishing/errors", () => ({
  youtubeErrorResponse: vi.fn(
    () =>
      new Response(JSON.stringify({ error: "YouTube rejected the video." }), {
        status: 502,
      }),
  ),
}));
vi.mock("@/lib/schedule-mirror", () => ({
  recordNativeSchedule: vi.fn(),
}));

import { requirePlatformConnection } from "@/lib/publishing/connection";
import { publishYouTubeVideo } from "@/lib/publishing/youtube";
import { ensureFreshYouTubeToken } from "@/lib/youtube";
import { recordNativeSchedule } from "@/lib/schedule-mirror";
import { POST } from "./route";

const requireMock = requirePlatformConnection as unknown as Mock;
const publishMock = publishYouTubeVideo as unknown as Mock;
const tokenMock = ensureFreshYouTubeToken as unknown as Mock;
const mirrorMock = recordNativeSchedule as unknown as Mock;

const access = {
  user: { id: "u1" },
  workspace: { id: "ws_1", role: "owner" },
};
const connection = {
  platform: "youtube" as const,
  platformUserId: "channel-1",
  username: "Daily News",
  accessToken: "cipher-token",
  scopes: ["https://www.googleapis.com/auth/youtube.upload"],
  expiresAt: null,
};

function post(body: Record<string, unknown>) {
  return new Request("http://localhost/api/youtube/videos", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireMock.mockResolvedValue({ context: { access, connection } });
  tokenMock.mockResolvedValue("fresh-token");
  publishMock.mockResolvedValue({
    id: "video-1",
    permalink: "https://www.youtube.com/watch?v=video-1",
  });
  mirrorMock.mockResolvedValue(undefined);
});

describe("POST /api/youtube/videos", () => {
  it("publishes an immediate YouTube upload and mirrors the result", async () => {
    const response = await POST(
      post({
        title: "Morning bulletin",
        description: "Top local stories",
        privacyStatus: "public",
        madeForKids: false,
        videoUrl: "https://bucket.example/youtube/news.mp4",
      }),
    );

    expect(response.status).toBe(201);
    expect(publishMock).toHaveBeenCalledWith({
      accessToken: "fresh-token",
      metadata: {
        title: "Morning bulletin",
        description: "Top local stories",
        privacyStatus: "public",
        madeForKids: false,
      },
      videoUrl: "https://bucket.example/youtube/news.mp4",
      format: "longform",
    });
    expect(mirrorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws_1",
        platform: "youtube",
        scheduledFor: null,
      }),
    );
  });

  it("rejects a scheduled upload that is not private", async () => {
    const response = await POST(
      post({
        title: "Scheduled bulletin",
        privacyStatus: "public",
        videoUrl: "https://bucket.example/youtube/news.mp4",
        scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
      }),
    );

    expect(response.status).toBe(400);
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("accepts a private scheduled upload with an explicit offset and mirrors the publish time", async () => {
    const publishTime = new Date(Date.now() + 3600_000);
    const response = await POST(
      post({
        title: "Scheduled bulletin",
        privacyStatus: "private",
        videoUrl: "https://bucket.example/youtube/news.mp4",
        scheduledFor: publishTime.toISOString(),
      }),
    );

    expect(response.status).toBe(201);
    expect(publishMock).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          privacyStatus: "private",
          publishAt: publishTime.toISOString(),
        }),
      }),
    );
    expect(mirrorMock).toHaveBeenCalledWith(
      expect.objectContaining({ scheduledFor: publishTime }),
    );
  });

  it("rejects a zone-less scheduledFor instead of parsing in the server timezone", async () => {
    const response = await POST(
      post({
        title: "Scheduled bulletin",
        privacyStatus: "private",
        videoUrl: "https://bucket.example/youtube/news.mp4",
        scheduledFor: "2099-01-01T09:00",
      }),
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("schedule");
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("rejects a present-but-empty scheduledFor", async () => {
    const response = await POST(
      post({
        title: "Bulletin",
        privacyStatus: "private",
        videoUrl: "https://bucket.example/youtube/news.mp4",
        scheduledFor: "   ",
      }),
    );

    expect(response.status).toBe(400);
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("rejects a null scheduledFor rather than treating it as an immediate upload", async () => {
    const response = await POST(
      post({
        title: "Bulletin",
        privacyStatus: "private",
        videoUrl: "https://bucket.example/youtube/news.mp4",
        scheduledFor: null,
      }),
    );

    expect(response.status).toBe(400);
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("routes schedule validation failures under the schedule code, not generic validation", async () => {
    const response = await POST(
      post({
        title: "Bulletin",
        privacyStatus: "private",
        videoUrl: "https://bucket.example/youtube/news.mp4",
        scheduledFor: new Date(Date.now() - 3600_000).toISOString(),
      }),
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("schedule");
    expect(publishMock).not.toHaveBeenCalled();
  });

  it("keeps non-schedule validation failures under the generic validation code", async () => {
    const response = await POST(
      post({
        title: "",
        privacyStatus: "private",
        videoUrl: "https://bucket.example/youtube/news.mp4",
      }),
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("validation");
  });
});
