import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, getCaptionMock, cancelMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  getCaptionMock: vi.fn(),
  cancelMock: vi.fn(),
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
  requestAvatarCaptionCancellation: cancelMock,
}));

import { DELETE, GET } from "./route";

const access = { user: { id: "u1" }, workspace: { id: "ws-1" } };

function captionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "cap-1",
    workspace_id: "ws-1",
    user_id: "u1",
    avatar_job_id: "avatar-1",
    caption_style_id: "bounce",
    status: "running",
    progress: 0.4,
    status_message: "Encoding…",
    blob_url: null,
    file_size: null,
    duration_seconds: null,
    error: null,
    worker_id: "worker-1",
    attempts: 1,
    cancel_requested: false,
    created_at: "2026-12-15T10:00:00.000Z",
    updated_at: "2026-12-15T10:00:00.000Z",
    ...overrides,
  };
}

function call(method: string, fn: (req: Request, ctx: { params: Promise<{ jobId: string }> }) => Promise<Response>) {
  return fn(
    new Request("http://localhost/api/avatar/captions/cap-1", { method }),
    { params: Promise.resolve({ jobId: "cap-1" }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  getCaptionMock.mockResolvedValue(captionRow());
  cancelMock.mockResolvedValue(captionRow({ status: "running", cancel_requested: true }));
});

describe("/api/avatar/captions/[jobId]", () => {
  it("GET returns the public job without a download URL while running", async () => {
    const res = await call("GET", GET);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ id: "cap-1", status: "running", downloadUrl: null });
  });

  it("GET 404s for unknown jobs", async () => {
    getCaptionMock.mockResolvedValue(null);
    const res = await call("GET", GET);
    expect(res.status).toBe(404);
  });

  it("DELETE requests cancellation scoped to the workspace", async () => {
    const res = await call("DELETE", DELETE);
    expect(res.status).toBe(200);
    expect(cancelMock).toHaveBeenCalledWith("cap-1", "ws-1");
    const data = await res.json();
    expect(data.id).toBe("cap-1");
  });

  it("DELETE 404s when nothing cancellable exists", async () => {
    cancelMock.mockResolvedValue(null);
    const res = await call("DELETE", DELETE);
    expect(res.status).toBe(404);
  });
});
