import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  requireWorkspaceMock,
  getAvatarJobMock,
  enqueueMock,
  getLatestMock,
  CaptionQueueErrorMock,
} = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  getAvatarJobMock: vi.fn(),
  enqueueMock: vi.fn(),
  getLatestMock: vi.fn(),
  CaptionQueueErrorMock: class extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
      this.name = "AvatarCaptionQueueError";
    }
  },
}));

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () =>
    new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    }),
}));
vi.mock("@/lib/avatar/queue", () => ({
  getAvatarJob: getAvatarJobMock,
}));
vi.mock("@/lib/avatar/caption-queue", () => ({
  enqueueAvatarCaptionJob: enqueueMock,
  getLatestAvatarCaptionJob: getLatestMock,
  AvatarCaptionQueueError: CaptionQueueErrorMock,
}));

import { GET, POST } from "./route";

const access = { user: { id: "u1" }, workspace: { id: "ws-1" } };

function avatarJob(overrides: Record<string, unknown> = {}) {
  return {
    id: "avatar-1",
    workspace_id: "ws-1",
    status: "completed",
    blob_url: "https://store.test/avatar.webm",
    output_format: "webm",
    has_alpha: true,
    ...overrides,
  };
}

function captionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "cap-1",
    workspace_id: "ws-1",
    user_id: "u1",
    avatar_job_id: "avatar-1",
    caption_style_id: "bounce",
    caption_font_scale: 1,
    status: "queued",
    progress: 0,
    status_message: "",
    blob_url: null,
    file_size: null,
    duration_seconds: null,
    error: null,
    worker_id: null,
    attempts: 0,
    cancel_requested: false,
    created_at: "2026-12-15T10:00:00.000Z",
    updated_at: "2026-12-15T10:00:00.000Z",
    ...overrides,
  };
}

function post(body: unknown = { captionStyleId: "bounce" }) {
  return POST(
    new Request("http://localhost/api/avatar/syntheses/avatar-1/captions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: "avatar-1" }) },
  );
}

function get() {
  return GET(new Request("http://localhost/api/avatar/syntheses/avatar-1/captions"), {
    params: Promise.resolve({ id: "avatar-1" }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  getAvatarJobMock.mockResolvedValue(avatarJob());
  enqueueMock.mockResolvedValue(captionRow());
  getLatestMock.mockResolvedValue(null);
});

describe("POST /api/avatar/syntheses/[id]/captions", () => {
  it("enqueues a caption render for a completed transparent avatar", async () => {
    enqueueMock.mockResolvedValue(captionRow({ caption_style_id: "wave" }));
    const res = await post({ captionStyleId: "wave" });
    expect(res.status).toBe(202);
    const data = await res.json();
    expect(data).toMatchObject({
      id: "cap-1",
      avatarJobId: "avatar-1",
      captionStyleId: "wave",
      status: "queued",
      downloadUrl: null,
    });
    expect(enqueueMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      userId: "u1",
      avatarJobId: "avatar-1",
      captionStyleId: "wave",
      captionFontScale: 1,
      outputFormat: "webm",
    });
  });

  it("passes the requested caption font scale to the queue", async () => {
    enqueueMock.mockResolvedValue(captionRow({ caption_font_scale: 1.5 }));
    const res = await post({ captionStyleId: "bounce", captionFontScale: 1.5 });
    expect(res.status).toBe(202);
    expect((await res.json()).captionFontScale).toBe(1.5);
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.objectContaining({ captionFontScale: 1.5 }),
    );
  });

  it("passes the requested MOV format through and rejects unknown formats", async () => {
    const res = await post({ captionStyleId: "bounce", outputFormat: "mov" });
    expect(res.status).toBe(202);
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.objectContaining({ outputFormat: "mov" }),
    );

    const bad = await post({ captionStyleId: "bounce", outputFormat: "avi" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).code).toBe("invalid_caption_format");
  });

  it("rejects a non-numeric caption font scale", async () => {
    const res = await post({ captionStyleId: "bounce", captionFontScale: "big" });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_caption_font_scale");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("defaults the style to bounce when omitted", async () => {
    const res = await post({});
    expect(res.status).toBe(202);
    expect(enqueueMock).toHaveBeenCalledWith(
      expect.objectContaining({ captionStyleId: "bounce" }),
    );
  });

  it("rejects unknown styles and missing avatars", async () => {
    const badStyle = await post({ captionStyleId: "sparkle" });
    expect(badStyle.status).toBe(400);
    expect((await badStyle.json()).code).toBe("invalid_caption_style");

    getAvatarJobMock.mockResolvedValue(null);
    const missing = await post();
    expect(missing.status).toBe(404);
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("rejects opaque or incomplete avatars", async () => {
    getAvatarJobMock.mockResolvedValue(
      avatarJob({ output_format: "mp4", has_alpha: false }),
    );
    const res = await post();
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("captioned_unavailable");
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("surfaces queue capacity errors", async () => {
    enqueueMock.mockRejectedValue(
      new CaptionQueueErrorMock(429, "queue_full", "Too many renders."),
    );
    const res = await post();
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("queue_full");
  });

  it("requires a workspace session", async () => {
    requireWorkspaceMock.mockResolvedValue(null);
    const res = await post();
    expect(res.status).toBe(401);
    expect(enqueueMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/avatar/syntheses/[id]/captions", () => {
  it("returns job null when no render exists yet", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ job: null });
  });

  it("returns the latest render in public shape", async () => {
    getLatestMock.mockResolvedValue(
      captionRow({ status: "completed", blob_url: "https://store.test/c.mov" }),
    );
    const res = await get();
    const data = await res.json();
    expect(data.job).toMatchObject({
      id: "cap-1",
      status: "completed",
      downloadUrl: "/api/avatar/captions/cap-1/video",
    });
  });
});
