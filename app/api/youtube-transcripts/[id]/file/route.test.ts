import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, getMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  getMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
}));
vi.mock("@/lib/transcripts/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transcripts/store")>()),
  getYouTubeTranscript: getMock,
}));

import { GET } from "./route";

const access = { user: { id: "u1" }, workspace: { id: "ws1" } };
const context = { params: Promise.resolve({ id: "t1" }) };

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "t1",
    workspace_id: "ws1",
    user_id: "u1",
    video_id: "dQw4w9WgXcQ",
    source_url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    status: "done",
    claim_token: null,
    attempts: 1,
    title: "News: 2026 / Update?!",
    language: "en",
    duration_seconds: 125,
    length_text: "2:05",
    segments: [
      { text: "Hello & <world>", start: 0, duration: 1.25 },
      { text: "Unang linya", start: 2, duration: 1 },
    ],
    plain_text: "Hello & <world>\nUnang linya\n",
    segment_count: 2,
    provider_cache_status: null,
    error_code: null,
    error_message: null,
    may_have_charged_credit: true,
    usage_day: "2026-11-30",
    created_at: "2026-11-30T00:00:00.000Z",
    updated_at: "2026-11-30T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  getMock.mockResolvedValue(row());
});

describe("GET /api/youtube-transcripts/[id]/file", () => {
  it("requires a workspace session", async () => {
    requireWorkspaceMock.mockResolvedValue(null);
    const response = await GET(
      new Request("http://localhost/api/youtube-transcripts/t1/file?format=txt"),
      context,
    );
    expect(response.status).toBe(401);
    expect(getMock).not.toHaveBeenCalled();
  });

  it.each(["json", "mp4", "", "TXT"])("rejects unsupported format %s", async (format) => {
    const response = await GET(
      new Request(`http://localhost/api/youtube-transcripts/t1/file?format=${format}`),
      context,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "invalid_format" });
    expect(getMock).not.toHaveBeenCalled();
  });

  it("returns 404 for missing or unfinished transcripts", async () => {
    getMock.mockResolvedValueOnce(null).mockResolvedValueOnce(row({ status: "fetching" }));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await GET(
        new Request("http://localhost/api/youtube-transcripts/t1/file?format=txt"),
        context,
      );
      expect(response.status).toBe(404);
    }
  });

  it.each([
    ["txt", "text/plain; charset=utf-8", "Hello & <world>\nUnang linya\n"],
    ["srt", "application/x-subrip; charset=utf-8", "00:00:00,000 --> 00:00:01,250"],
    ["vtt", "text/vtt; charset=utf-8", "Hello &amp; &lt;world&gt;"],
  ])("serves %s with safe attachment headers", async (format, contentType, contains) => {
    const response = await GET(
      new Request(`http://localhost/api/youtube-transcripts/t1/file?format=${format}`),
      context,
    );
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(contentType);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toContain("attachment;");
    expect(response.headers.get("content-disposition")).toContain(`.${format}`);
    expect(response.headers.get("content-disposition")).toContain("filename*=UTF-8''");
    expect(text).toContain(contains);
    expect(getMock).toHaveBeenCalledWith("t1", "ws1");
  });
});
