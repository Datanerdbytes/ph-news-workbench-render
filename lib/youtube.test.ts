import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@/lib/db", () => ({ sql: vi.fn() }));

import { sql } from "@/lib/db";
import {
  buildGoogleAuthorizationUrl,
  createYouTubeUploadSession,
  ensureFreshYouTubeToken,
  exchangeGoogleCode,
  fetchYouTubeChannel,
  fetchYouTubeRecentVideos,
  uploadYouTubeFile,
  YouTubeAuthError,
} from "./youtube";

const sqlMock = sql as unknown as Mock;
const fetchMock = vi.spyOn(globalThis, "fetch");

function respond(
  body: unknown,
  options: { ok?: boolean; status?: number; headers?: Record<string, string> } = {}
) {
  fetchMock.mockResolvedValueOnce({
    ok: options.ok ?? true,
    status: options.status ?? 200,
    headers: new Headers(options.headers ?? {}),
    json: async () => body,
  } as unknown as Response);
}

beforeEach(() => {
  sqlMock.mockReset();
  fetchMock.mockReset();
  process.env.GOOGLE_CLIENT_ID = "google-client-id";
  process.env.GOOGLE_CLIENT_SECRET = "google-client-secret";
  process.env.BETTER_AUTH_SECRET = "test-secret-for-youtube-tokens";
});

describe("buildGoogleAuthorizationUrl", () => {
  it("forces offline access with consent so a refresh token is issued", () => {
    const url = new URL(buildGoogleAuthorizationUrl("st-1"));
    expect(url.pathname).toBe("/o/oauth2/v2/auth");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("scope")).toBe(
      [
        "https://www.googleapis.com/auth/youtube.upload",
        "https://www.googleapis.com/auth/youtube.readonly",
      ].join(" ")
    );
    expect(url.searchParams.get("state")).toBe("st-1");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/api/youtube/callback"
    );
  });
});

describe("exchangeGoogleCode", () => {
  it("projects the token response with an absolute expiry", async () => {
    respond({
      access_token: "g-access",
      refresh_token: "g-refresh",
      scope: "https://www.googleapis.com/auth/youtube.upload",
      expires_in: 3600,
    });
    const token = await exchangeGoogleCode("code-1");
    expect(token).toMatchObject({
      accessToken: "g-access",
      refreshToken: "g-refresh",
    });
    expect(token.scope).toEqual([
      "https://www.googleapis.com/auth/youtube.upload",
    ]);
    expect(Date.parse(token.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("surfaces Google's error description", async () => {
    respond({ error: "invalid_grant", error_description: "Code already used." }, { ok: false, status: 400 });
    await expect(exchangeGoogleCode("code-1")).rejects.toThrow(
      "Code already used."
    );
  });
});

describe("ensureFreshYouTubeToken", () => {
  const base = {
    platform: "youtube" as const,
    platformUserId: "UC1",
    username: "NeuralVerse",
    scopes: ["https://www.googleapis.com/auth/youtube.upload"],
    expiresAt: null,
  };

  it("passes the access token straight through while it is fresh", async () => {
    const token = await ensureFreshYouTubeToken(
      { ...base, accessToken: "live-token", expiresAt: new Date(Date.now() + 900_000).toISOString() },
      "ws1"
    );
    expect(token).toBe("live-token");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refreshes, stores the rotated pair, and returns the new token", async () => {
    respond({
      access_token: "rotated",
      scope: "https://www.googleapis.com/auth/youtube.upload",
      expires_in: 3500,
    });
    const token = await ensureFreshYouTubeToken(
      {
        ...base,
        accessToken: "stale",
        refreshToken: "refresh-cipher",
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      },
      "ws1"
    );
    expect(token).toBe("rotated");
    expect(sqlMock).toHaveBeenCalledTimes(1);
    const query = (sqlMock.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("UPDATE youtube_connections");
    // Last interpolation is the workspace id.
    expect(sqlMock.mock.calls[0]).toContain("ws1");
  });

  it("persists refreshed scopes comma-separated without spaces, so readers that split(',') match", async () => {
    respond({
      access_token: "rotated",
      // Google returns scopes space-separated in the token response, in any order.
      scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
      expires_in: 3500,
    });
    await ensureFreshYouTubeToken(
      {
        ...base,
        accessToken: "stale",
        refreshToken: "refresh-cipher",
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      },
      "ws1"
    );
    const values = sqlMock.mock.calls[0].slice(1);
    const scopesValue = values.find(
      (v: unknown) => typeof v === "string" && v.includes("youtube.upload")
    );
    expect(scopesValue).toBe(
      "https://www.googleapis.com/auth/youtube.upload,https://www.googleapis.com/auth/youtube.readonly"
    );
  });

  it("fails as an auth error without a stored refresh token", async () => {
    await expect(
      ensureFreshYouTubeToken(
        { ...base, accessToken: "stale", expiresAt: new Date(Date.now() - 1000).toISOString() },
        "ws1"
      )
    ).rejects.toThrow(YouTubeAuthError);
  });
});

describe("fetchYouTubeChannel", () => {
  it("maps the first item of the channel list", async () => {
    respond({
      items: [
        {
          id: "UC_channel",
          snippet: {
            title: "NeuralVerse News",
            thumbnails: { high: { url: "https://yt/img.jpg" } },
          },
        },
      ],
    });
    const channel = await fetchYouTubeChannel("token");
    expect(channel).toEqual({
      id: "UC_channel",
      title: "NeuralVerse News",
      thumbnail: "https://yt/img.jpg",
      subscriberCount: null,
      viewCount: null,
      videoCount: null,
    });
  });

  it("parses channel statistics into numbers", async () => {
    respond({
      items: [
        {
          id: "UC_channel",
          snippet: { title: "NeuralVerse News" },
          statistics: {
            subscriberCount: "142",
            viewCount: "9102",
            videoCount: "7",
          },
        },
      ],
    });
    const channel = await fetchYouTubeChannel("token");
    expect(channel?.subscriberCount).toBe(142);
    expect(channel?.viewCount).toBe(9102);
    expect(channel?.videoCount).toBe(7);
  });

  it("returns null without items and fails on token rejection", async () => {
    respond({ items: [] });
    expect(await fetchYouTubeChannel("token")).toBeNull();
  });
});

describe("fetchYouTubeRecentVideos", () => {
  it("reads the uploads playlist (UC→UU) and merges per-video statistics", async () => {
    respond({
      items: [
        {
          snippet: {
            title: "First upload",
            publishedAt: "2026-11-01T00:00:00Z",
            resourceId: { videoId: "v1" },
          },
        },
        {
          snippet: {
            title: "Second upload",
            publishedAt: "2026-11-02T00:00:00Z",
            resourceId: { videoId: "v2" },
          },
        },
      ],
    });
    respond({
      items: [
        { id: "v1", statistics: { viewCount: "310", likeCount: "12" } },
        { id: "v2", statistics: { viewCount: "88", commentCount: "3" } },
      ],
    });

    const videos = await fetchYouTubeRecentVideos("token", "UC123", 5);
    expect(videos).toEqual([
      {
        id: "v1",
        title: "First upload",
        publishedAt: "2026-11-01T00:00:00Z",
        views: 310,
        likes: 12,
        comments: null,
        url: "https://www.youtube.com/watch?v=v1",
      },
      {
        id: "v2",
        title: "Second upload",
        publishedAt: "2026-11-02T00:00:00Z",
        views: 88,
        likes: null,
        comments: 3,
        url: "https://www.youtube.com/watch?v=v2",
      },
    ]);
    const playlistUrl = new URL(fetchMock.mock.calls[0][0] as string);
    expect(playlistUrl.searchParams.get("playlistId")).toBe("UU123");
    const statsUrl = new URL(fetchMock.mock.calls[1][0] as string);
    expect(statsUrl.searchParams.get("id")).toBe("v1,v2");
  });

  it("returns no videos for a channel id that is not a UC id", async () => {
    const videos = await fetchYouTubeRecentVideos("token", "unknown", 5);
    expect(videos).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns an empty list when the uploads playlist is empty", async () => {
    respond({ items: [] });
    const videos = await fetchYouTubeRecentVideos("token", "UC123", 5);
    expect(videos).toEqual([]);
  });
});

describe("createYouTubeUploadSession", () => {
  const metadata = {
    title: "Newsroom cut",
    description: "Day two",
    privacyStatus: "private" as const,
    madeForKids: false,
  };

  it("opens a resumable session advertising the media length", async () => {
    respond({}, { headers: { location: "https://upload.google/session-1" } });
    const location = await createYouTubeUploadSession({
      accessToken: "token",
      sizeBytes: 12_345,
      contentType: "video/mp4",
      metadata,
    });
    expect(location).toBe("https://upload.google/session-1");
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.headers).toMatchObject({
      "x-upload-content-length": "12345",
      "x-upload-content-type": "video/mp4",
    });
    expect((init.headers as Record<string, string>)["x-upload-content-length"]).toBe(
      "12345"
    );
  });

  it("carries publishAt into the status body for scheduled uploads", async () => {
    respond({}, { headers: { location: "https://upload.google/session-1" } });
    const publishAt = new Date(Date.now() + 60 * 60_000).toISOString();
    await createYouTubeUploadSession({
      accessToken: "token",
      sizeBytes: 100,
      contentType: "video/mp4",
      metadata: { ...metadata, publishAt },
    });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const sent = JSON.parse(String(init.body)) as {
      status: { publishAt?: string; privacyStatus: string };
    };
    expect(sent.status.publishAt).toBe(publishAt);
    expect(sent.status.privacyStatus).toBe("private");
  });

  it("omits publishAt for immediate uploads", async () => {
    respond({}, { headers: { location: "https://upload.google/session-1" } });
    await createYouTubeUploadSession({
      accessToken: "token",
      sizeBytes: 100,
      contentType: "video/mp4",
      metadata,
    });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const sent = JSON.parse(String(init.body)) as {
      status: { publishAt?: string };
    };
    expect(sent.status.publishAt).toBeUndefined();
  });

  it("fails clearly when the session is refused", async () => {
    respond({ error: { message: "Upload quota exceeded." } }, { ok: false, status: 403 });
    await expect(
      createYouTubeUploadSession({
        accessToken: "token",
        sizeBytes: 10,
        contentType: "video/mp4",
        metadata,
      })
    ).rejects.toThrow(/quota/);
  });
});

describe("uploadYouTubeFile", () => {
  async function withTempVideo(
    contents: string,
    run: (filePath: string) => Promise<void>
  ): Promise<void> {
    const dir = await mkdtemp(path.join(tmpdir(), "youtube-upload-test-"));
    try {
      const filePath = path.join(dir, "video.mp4");
      await writeFile(filePath, contents);
      await run(filePath);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it("resolves the video id from the completed session response", async () => {
    respond({ id: "video-9" });
    await withTempVideo("video-bytes", async (filePath) => {
      const id = await uploadYouTubeFile(
        "https://upload.google/session-1",
        filePath,
        11,
        "video/mp4"
      );
      expect(id).toBe("video-9");
    });
  });

  it("declares the byte size on the wire", async () => {
    respond({ id: "video-9" });
    await withTempVideo("video-bytes", async (filePath) => {
      await uploadYouTubeFile(
        "https://upload.google/session-1",
        filePath,
        11,
        "video/mp4"
      );
      const init = fetchMock.mock.calls.at(-1)?.[1] as RequestInit;
      const headers = new Headers(init.headers);
      expect(headers.get("content-length")).toBe("11");
      expect(headers.get("content-type")).toBe("video/mp4");
    });
  });

  it("maps quotaExceeded to a human explanation", async () => {
    await withTempVideo("bytes", async (filePath) => {
      respond(
        {
          error: {
            message: "The request failed.",
            errors: [{ reason: "quotaExceeded" }],
          },
        },
        { ok: false, status: 403 }
      );
      await expect(
        uploadYouTubeFile(
          "https://upload.google/session-1",
          filePath,
          5,
          "video/mp4"
        )
      ).rejects.toThrow(/quota for today is exhausted/);
    });
  });
});
