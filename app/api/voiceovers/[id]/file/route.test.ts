import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, getMock, openStagedBlobMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  getMock: vi.fn(),
  openStagedBlobMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () =>
    new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
}));
vi.mock("@/lib/storage", () => ({
  openStagedBlob: openStagedBlobMock,
}));
vi.mock("@/lib/voiceovers/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/voiceovers/store")>()),
  getVoiceover: getMock,
}));

import { GET } from "./route";

const access = { user: { id: "u1" }, workspace: { id: "ws1" } };
const context = { params: Promise.resolve({ id: "v1" }) };

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "v1",
    workspace_id: "ws1",
    user_id: "u1",
    title: "Hello from the newsroom",
    script_text: "Hello from the newsroom",
    provider: "azure",
    voice_id: "en-PH-RosaNeural",
    language: "en",
    speed: 1,
    duration_seconds: 4.2,
    status: "done",
    blob_url: "https://blob.public.blob.vercel-storage.com/voiceovers/x.mp3",
    file_name: "voiceover.mp3",
    file_size: 12_345,
    error: null,
    created_at: "2026-12-07T00:00:00.000Z",
    updated_at: "2026-12-07T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  getMock.mockResolvedValue(row());
  openStagedBlobMock.mockResolvedValue(
    new Response(new Blob(["mp3 bytes"], { type: "audio/mpeg" }), {
      status: 200,
      headers: { "Content-Type": "audio/mpeg" },
    }),
  );
});

describe("GET /api/voiceovers/[id]/file", () => {
  it("requires a workspace session", async () => {
    requireWorkspaceMock.mockResolvedValue(null);
    const response = await GET(
      new Request("http://localhost/api/voiceovers/v1/file"),
      context,
    );
    expect(response.status).toBe(401);
    expect(getMock).not.toHaveBeenCalled();
  });

  it("returns 404 for missing or unfinished voiceovers", async () => {
    getMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row({ status: "uploading" }))
      .mockResolvedValueOnce(row({ blob_url: null }));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await GET(
        new Request("http://localhost/api/voiceovers/v1/file"),
        context,
      );
      expect(response.status).toBe(404);
    }
    expect(openStagedBlobMock).not.toHaveBeenCalled();
  });

  it("streams the MP3 with an audio/mpeg content type and attachment filename", async () => {
    const response = await GET(
      new Request("http://localhost/api/voiceovers/v1/file"),
      context,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toContain("attachment;");
    expect(response.headers.get("content-disposition")).toContain('filename="voiceover.mp3"');
    expect(response.headers.get("content-disposition")).toContain("filename*=UTF-8''");
    expect(getMock).toHaveBeenCalledWith("v1", "ws1");
    expect(openStagedBlobMock).toHaveBeenCalledWith(
      "https://blob.public.blob.vercel-storage.com/voiceovers/x.mp3",
    );
    expect(await response.text()).toBe("mp3 bytes");
  });

  it("falls back to voiceover.mp3 when no file name is stored", async () => {
    getMock.mockResolvedValue(row({ file_name: null }));
    const response = await GET(
      new Request("http://localhost/api/voiceovers/v1/file"),
      context,
    );
    expect(response.headers.get("content-disposition")).toContain('filename="voiceover.mp3"');
  });

  it("sanitizes a non-ascii file name in the ascii fallback", async () => {
    getMock.mockResolvedValue(row({ file_name: "Unang balita “live”.mp3" }));
    const response = await GET(
      new Request("http://localhost/api/voiceovers/v1/file"),
      context,
    );
    const disposition = response.headers.get("content-disposition") ?? "";
    expect(disposition).toContain("attachment;");
    expect(disposition).toContain("filename*=UTF-8''");
    // The quoted ascii fallback must not carry raw quotes or backslashes.
    const ascii = /filename="([^"]*)"/.exec(disposition)?.[1] ?? "";
    expect(ascii).not.toContain("“");
    expect(ascii.endsWith(".mp3")).toBe(true);
  });

  it("returns 410 when the staged file is gone", async () => {
    openStagedBlobMock.mockRejectedValue(new Error("missing"));
    const response = await GET(
      new Request("http://localhost/api/voiceovers/v1/file"),
      context,
    );
    expect(response.status).toBe(410);
  });
});
