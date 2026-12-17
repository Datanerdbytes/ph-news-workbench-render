import { beforeEach, describe, expect, it, vi } from "vitest";

const { sqlMock } = vi.hoisted(() => ({ sqlMock: vi.fn() }));

vi.mock("@/lib/db", () => ({ sql: sqlMock }));

import type { AvatarCaptionJobRow } from "./caption-jobs";
import {
  AvatarCaptionQueueError,
  claimNextAvatarCaptionJob,
  completeAvatarCaptionJob,
  enqueueAvatarCaptionJob,
  failAvatarCaptionJob,
  getLatestAvatarCaptionJob,
  recoverStaleAvatarCaptionJobs,
  requestAvatarCaptionCancellation,
} from "./caption-queue";

function row(overrides: Partial<AvatarCaptionJobRow> = {}): AvatarCaptionJobRow {
  return {
    id: "cap-1",
    workspace_id: "ws-1",
    user_id: "user-1",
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

function owner() {
  return row({ status: "running", worker_id: "worker-1", attempts: 1 });
}

function queryOf(call: unknown[]) {
  return (call[0] as TemplateStringsArray).join("?");
}

beforeEach(() => {
  vi.clearAllMocks();
  sqlMock.mockResolvedValue([]);
});

describe("enqueueAvatarCaptionJob", () => {
  it("returns an existing active/completed job without inserting", async () => {
    const existing = row({ status: "running" });
    sqlMock.mockResolvedValueOnce([existing]);
    const result = await enqueueAvatarCaptionJob({
      workspaceId: "ws-1",
      userId: "user-1",
      avatarJobId: "avatar-1",
      captionStyleId: "bounce",
    });
    expect(result).toBe(existing);
    expect(sqlMock).toHaveBeenCalledTimes(1);
  });

  it("inserts a new job when none exists and capacity remains", async () => {
    const inserted = row();
    sqlMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ count: 0 }])
      .mockResolvedValueOnce([inserted]);
    const result = await enqueueAvatarCaptionJob({
      workspaceId: "ws-1",
      userId: "user-1",
      avatarJobId: "avatar-1",
      captionStyleId: "wave",
    });
    expect(result).toBe(inserted);
    expect(queryOf(sqlMock.mock.calls[2])).toContain("INSERT INTO avatar_caption_jobs");
  });

  it("stores the requested caption font scale on insert", async () => {
    const inserted = row({ caption_font_scale: 1.5 });
    sqlMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ count: 0 }])
      .mockResolvedValueOnce([inserted]);
    const result = await enqueueAvatarCaptionJob({
      workspaceId: "ws-1",
      userId: "user-1",
      avatarJobId: "avatar-1",
      captionStyleId: "bounce",
      captionFontScale: 1.5,
    });
    expect(result).toBe(inserted);
    expect(queryOf(sqlMock.mock.calls[2])).toContain("caption_font_scale");
    expect(sqlMock.mock.calls[2].slice(1)).toContain(1.5);
  });

  it("scopes the existing-job lookup to the requested font scale", async () => {
    const existing = row({ caption_font_scale: 1.5 });
    sqlMock.mockResolvedValueOnce([existing]);
    const result = await enqueueAvatarCaptionJob({
      workspaceId: "ws-1",
      userId: "user-1",
      avatarJobId: "avatar-1",
      captionStyleId: "bounce",
      captionFontScale: 1.5,
    });
    expect(result).toBe(existing);
    // A finished 1x render must not satisfy a 1.5x request, so the lookup
    // filters on the stored scale (legacy NULLs read as the 1x default).
    expect(queryOf(sqlMock.mock.calls[0])).toContain("caption_font_scale");
    expect(sqlMock.mock.calls[0].slice(1)).toContain(1.5);
  });

  it("rejects with queue_full at the active cap", async () => {
    sqlMock.mockResolvedValueOnce([]).mockResolvedValueOnce([{ count: 3 }]);
    await expect(
      enqueueAvatarCaptionJob({
        workspaceId: "ws-1",
        userId: "user-1",
        avatarJobId: "avatar-1",
        captionStyleId: "bounce",
      }),
    ).rejects.toMatchObject({
      status: 429,
      code: "queue_full",
    });
    expect(sqlMock).toHaveBeenCalledTimes(2);
  });

  it("returns the winning job when a concurrent insert races the unique index", async () => {
    const winner = row({ status: "queued" });
    sqlMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ count: 0 }])
      .mockRejectedValueOnce(
        new Error("duplicate key value violates unique constraint"),
      )
      .mockResolvedValueOnce([winner]);
    const result = await enqueueAvatarCaptionJob({
      workspaceId: "ws-1",
      userId: "user-1",
      avatarJobId: "avatar-1",
      captionStyleId: "bounce",
    });
    expect(result).toBe(winner);
  });

  it("propagates non-duplicate insert errors", async () => {
    sqlMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ count: 0 }])
      .mockRejectedValueOnce(new Error("connection lost"));
    await expect(
      enqueueAvatarCaptionJob({
        workspaceId: "ws-1",
        userId: "user-1",
        avatarJobId: "avatar-1",
        captionStyleId: "bounce",
      }),
    ).rejects.toThrow("connection lost");
  });
});

describe("claim/complete/fail/cancel", () => {
  it("claims with SKIP LOCKED and fencing fields", async () => {
    const claimed = owner();
    sqlMock.mockResolvedValueOnce([claimed]);
    const result = await claimNextAvatarCaptionJob("worker-1");
    expect(result).toBe(claimed);
    const q = queryOf(sqlMock.mock.calls[0]);
    expect(q).toContain("FOR UPDATE SKIP LOCKED");
    expect(q).toContain("status = 'queued'");
  });

  it("completes only a running, owned, uncancelled job", async () => {
    sqlMock.mockResolvedValueOnce([{ id: "cap-1" }]);
    const ok = await completeAvatarCaptionJob(owner(), {
      blobUrl: "https://store.test/caption.mov",
      fileSize: 123,
      durationSeconds: 8,
    });
    expect(ok).toBe(true);
    const q = queryOf(sqlMock.mock.calls[0]);
    expect(q).toContain("status = 'running'");
    expect(q).toContain("cancel_requested = false");
    expect(sqlMock.mock.calls[0]).toContain("https://store.test/caption.mov");
  });

  it("fails retryable jobs back to queued", async () => {
    sqlMock.mockResolvedValueOnce([{ status: "queued" }]);
    const status = await failAvatarCaptionJob(owner(), {
      message: "boom",
      retryable: true,
    });
    expect(status).toBe("queued");
  });

  it("requests cancellation for queued and running jobs", async () => {
    const cancelled = row({ status: "cancelled", cancel_requested: true });
    sqlMock.mockResolvedValueOnce([cancelled]);
    const result = await requestAvatarCaptionCancellation("cap-1", "ws-1");
    expect(result).toBe(cancelled);
    expect(queryOf(sqlMock.mock.calls[0])).toContain("cancel_requested = true");
  });
});

describe("latest + recovery", () => {
  it("returns the latest job for an avatar in a workspace", async () => {
    const latest = row({ status: "completed" });
    sqlMock.mockResolvedValueOnce([latest]);
    expect(await getLatestAvatarCaptionJob("avatar-1", "ws-1")).toBe(latest);
    expect(queryOf(sqlMock.mock.calls[0])).toContain("ORDER BY created_at DESC");
  });

  it("recovers stale running jobs and reports the count", async () => {
    sqlMock.mockResolvedValueOnce([{ id: "a" }, { id: "b" }]);
    expect(await recoverStaleAvatarCaptionJobs()).toBe(2);
    expect(queryOf(sqlMock.mock.calls[0])).toContain("interval '1 minute'");
  });

  it("exposes queue errors with status/code", () => {
    const err = new AvatarCaptionQueueError(429, "queue_full", "full");
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(429);
    expect(err.code).toBe("queue_full");
  });
});
