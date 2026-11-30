import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, getMock, deleteMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  getMock: vi.fn(),
  deleteMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
}));
vi.mock("@/lib/transcripts/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transcripts/store")>()),
  getYouTubeTranscript: getMock,
  deleteYouTubeTranscript: deleteMock,
}));

import { DELETE, GET } from "./route";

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
    title: "A captioned video",
    language: "en",
    duration_seconds: 125,
    length_text: "2:05",
    segments: [{ text: "Hello", start: 0, duration: 1 }],
    plain_text: "Hello\n",
    segment_count: 1,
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
  deleteMock.mockResolvedValue(true);
});

describe("GET /api/youtube-transcripts/[id]", () => {
  it("requires a workspace session", async () => {
    requireWorkspaceMock.mockResolvedValue(null);
    expect((await GET(new Request("http://localhost/api/youtube-transcripts/t1"), context)).status).toBe(401);
  });

  it("returns workspace-scoped transcript detail", async () => {
    const response = await GET(new Request("http://localhost/api/youtube-transcripts/t1"), context);
    expect(response.status).toBe(200);
    expect(getMock).toHaveBeenCalledWith("t1", "ws1");
    expect(await response.json()).toMatchObject({
      transcript: { id: "t1", status: "done", plainText: "Hello\n" },
    });
  });

  it("returns 404 for a missing transcript", async () => {
    getMock.mockResolvedValue(null);
    const response = await GET(new Request("http://localhost/api/youtube-transcripts/t1"), context);
    expect(response.status).toBe(404);
  });
});

describe("DELETE /api/youtube-transcripts/[id]", () => {
  it("rejects deletion while fetching", async () => {
    getMock.mockResolvedValue(row({ status: "fetching", claim_token: "claim" }));

    const response = await DELETE(new Request("http://localhost/api/youtube-transcripts/t1"), context);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "in_progress" });
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("deletes a finished transcript in the current workspace", async () => {
    const response = await DELETE(
      new Request("http://localhost/api/youtube-transcripts/t1", { method: "DELETE" }),
      context,
    );
    expect(response.status).toBe(200);
    expect(deleteMock).toHaveBeenCalledWith("t1", "ws1");
    expect(await response.json()).toEqual({ deleted: true });
  });

  it("returns 404 when the row disappeared before deletion", async () => {
    deleteMock.mockResolvedValue(false);
    const response = await DELETE(
      new Request("http://localhost/api/youtube-transcripts/t1", { method: "DELETE" }),
      context,
    );
    expect(response.status).toBe(404);
  });
});
