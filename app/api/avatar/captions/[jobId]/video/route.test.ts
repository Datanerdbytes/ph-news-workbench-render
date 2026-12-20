import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, getCaptionMock, openBlobMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  getCaptionMock: vi.fn(),
  openBlobMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () =>
    new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    }),
}));
vi.mock("@/lib/avatar/caption-queue", () => ({
  getAvatarCaptionJob: getCaptionMock,
}));
vi.mock("@/lib/storage", () => ({
  openStagedBlob: openBlobMock,
}));

import { GET } from "./route";

const access = { user: { id: "u1" }, workspace: { id: "ws-1" } };

function captionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "cap-1",
    workspace_id: "ws-1",
    user_id: "u1",
    avatar_job_id: "avatar-1",
    caption_style_id: "bounce",
    status: "completed",
    progress: 1,
    status_message: "Captioned video is ready.",
    blob_url: "https://store.test/caption.webm",
    file_size: 9,
    duration_seconds: 8,
    error: null,
    worker_id: null,
    attempts: 1,
    cancel_requested: false,
    created_at: "2026-12-15T10:00:00.000Z",
    updated_at: "2026-12-15T10:00:00.000Z",
    ...overrides,
  };
}

function get() {
  return GET(
    new Request("http://localhost/api/avatar/captions/cap-1/video"),
    { params: Promise.resolve({ jobId: "cap-1" }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  getCaptionMock.mockResolvedValue(captionRow());
  openBlobMock.mockResolvedValue(
    new Response("webm-bytes", {
      status: 200,
      headers: { "content-length": "9" },
    }),
  );
});

describe("GET /api/avatar/captions/[jobId]/video", () => {
  it("streams the finished WebM as an attachment", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/webm");
    expect(res.headers.get("content-disposition")).toContain(
      'attachment; filename="avatar-avatar-1-subtitles.webm"',
    );
    expect(res.headers.get("content-length")).toBe("9");
    expect(res.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable",
    );
    expect(await res.text()).toBe("webm-bytes");
    expect(openBlobMock).toHaveBeenCalledWith("https://store.test/caption.webm");
  });

  it("still serves legacy ProRes MOV renders as QuickTime", async () => {
    getCaptionMock.mockResolvedValue(
      captionRow({ blob_url: "https://store.test/caption.mov" }),
    );
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/quicktime");
    expect(res.headers.get("content-disposition")).toContain(
      'attachment; filename="avatar-avatar-1-subtitles.mov"',
    );
  });

  it("404s while the render is still running", async () => {
    getCaptionMock.mockResolvedValue(
      captionRow({ status: "running", blob_url: null }),
    );
    const res = await get();
    expect(res.status).toBe(404);
    expect(openBlobMock).not.toHaveBeenCalled();
  });

  it("404s for unknown jobs", async () => {
    getCaptionMock.mockResolvedValue(null);
    const res = await get();
    expect(res.status).toBe(404);
  });
});
