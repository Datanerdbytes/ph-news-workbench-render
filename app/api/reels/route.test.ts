import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@/lib/db", () => ({ sql: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requirePublishingConnection: vi.fn(),
}));
vi.mock("@/lib/blob", () => ({
  stagedFileToTempFile: vi.fn(),
  deleteStagedBlobs: vi.fn(),
}));
vi.mock("@/lib/facebook", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/facebook")>();
  return { ...actual, publishPageReel: vi.fn() };
});
vi.mock("@/lib/publishing/videos", () => ({
  MAX_VIDEO_BYTES: 1024 * 1024 * 1024,
  publishPageVideo: vi.fn(),
}));
vi.mock("@/lib/publishing/connection", () => ({
  requirePublishingConnection: vi.fn(),
}));
vi.mock("@/lib/publishing/crosspost", () => ({
  publishToSelectedPages: vi.fn(),
  crosspostResponse: vi.fn(),
}));
vi.mock("@/lib/schedule-mirror", () => ({ recordNativeSchedule: vi.fn() }));
vi.mock("@/lib/reel-meta", () => ({ readMp4DurationSecondsFromFile: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  notifyPublishAttemptFailure: vi.fn(),
}));

import { deleteStagedBlobs, stagedFileToTempFile } from "@/lib/blob";
import { publishPageReel } from "@/lib/facebook";
import { notifyPublishAttemptFailure } from "@/lib/notifications";
import { crosspostResponse, publishToSelectedPages } from "@/lib/publishing/crosspost";
import { requirePublishingConnection } from "@/lib/publishing/connection";
import { publishPageVideo } from "@/lib/publishing/videos";
import { readMp4DurationSecondsFromFile } from "@/lib/reel-meta";
import { POST } from "./route";

const requireMock = requirePublishingConnection as unknown as Mock;
const stageMock = stagedFileToTempFile as unknown as Mock;
const delMock = deleteStagedBlobs as unknown as Mock;
const publishMock = publishToSelectedPages as unknown as Mock;
const responseMock = crosspostResponse as unknown as Mock;
const reelMock = publishPageReel as unknown as Mock;
const videoMock = publishPageVideo as unknown as Mock;
const durationMock = readMp4DurationSecondsFromFile as unknown as Mock;
const notifyMock = notifyPublishAttemptFailure as unknown as Mock;

const access = {
  user: { id: "u1" },
  workspace: { id: "ws_1", role: "owner" },
};

function post(body: Record<string, unknown>) {
  return new Request("http://localhost/api/reels", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function readEvents(res: Response) {
  const text = await res.text();
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
async function finalEvent(res: Response) {
  const events = await readEvents(res);
  return events[events.length - 1] as Record<string, unknown>;
}

beforeEach(async () => {
  vi.clearAllMocks();
  requireMock.mockResolvedValue({ response: null, context: { access } });
  // Real temp dir so the route's rm(workDir) cleanup acts on real disk.
  const workDir = await mkdtemp(path.join(tmpdir(), "reels-route-test-"));
  stageMock.mockResolvedValue({
    workDir,
    path: path.join(workDir, "video"),
    size: 64 * 1024 * 1024, // 64 MB
  });
  delMock.mockResolvedValue(undefined);
  publishMock.mockImplementation(async ({ publish }) => {
    const result = await publish({ id: "p1", accessToken: "token", name: "NeuralVerse" });
    return { results: [{ page: { id: "p1", name: "NeuralVerse" }, ok: true, ...result }] };
  });
  reelMock.mockResolvedValue({ id: "fb_1", permalink: null });
  videoMock.mockResolvedValue({ id: "fb_video_1", permalink: null });
  durationMock.mockResolvedValue(30); // a plausible 30-second reel
  responseMock.mockReturnValue(new Response(JSON.stringify({ ok: true }), { status: 201 }));
});

describe("POST /api/reels (Blob-staged)", () => {
  it("rejects requests without a staged video url", async () => {
    const res = await POST(post({ caption: "no video" }));
    expect(res.status).toBe(400);
    expect(stageMock).not.toHaveBeenCalled();
  });

  it("rejects a blob that fails store authentication", async () => {
    stageMock.mockRejectedValueOnce(new Error("Blob not found"));

    const res = await POST(post({
      videoUrl: "https://evil.example/fake.mp4",
      pageIds: ["p1"],
    }));

    const evt = await finalEvent(res);
    expect(evt.status).toBe(400);
    expect(evt.error).toBe("Blob not found");
    expect(publishMock).not.toHaveBeenCalled();
    expect(delMock).not.toHaveBeenCalled();
  });

  it("stages, publishes, and deletes the staging copy in the same order", async () => {
    const res = await POST(post({
      videoUrl: "https://store.public.blob.vercel-storage.com/reels/a.mp4",
      filename: "clip.mp4",
      videoType: "video/mp4",
      caption: "My reel",
      pageIds: ["p1"],
    }));

    const e7 = await finalEvent(res);
    expect(e7.status).toBe(201);
    expect(stageMock).toHaveBeenCalledWith(
      "https://store.public.blob.vercel-storage.com/reels/a.mp4",
      expect.anything()
    );
    const page = publishMock.mock.calls[0][0];
    await page.publish({ id: "p1", accessToken: "token", name: "NeuralVerse" });
    expect(reelMock).toHaveBeenCalledWith(
      expect.objectContaining({
        video: {
          path: expect.any(String),
          size: 64 * 1024 * 1024,
          type: "video/mp4",
          filename: "clip.mp4",
        },
        caption: "My reel",
        scheduledPublishTime: null,
      })
    );
    expect(delMock).toHaveBeenCalledWith([
      "https://store.public.blob.vercel-storage.com/reels/a.mp4",
    ]);
  });

  it("deletes the staging copy even when the publish fails", async () => {
    publishMock.mockRejectedValueOnce(new Error("Facebook rejected the reel"));

    const res = await POST(post({
      videoUrl: "https://store.public.blob.vercel-storage.com/reels/b.mp4",
      pageIds: ["p1"],
    }));

    const e5 = await finalEvent(res);
    expect(e5.status).toBe(500); // non-Facebook error → generic 500 branch
    expect(delMock).toHaveBeenCalledWith([
      "https://store.public.blob.vercel-storage.com/reels/b.mp4",
    ]);
  });

  it("rejects unreadable video lengths", async () => {
    durationMock.mockReturnValueOnce(null);

    const res = await POST(post({
      videoUrl: "https://store.public.blob.vercel-storage.com/reels/c.mp4",
      pageIds: ["p1"],
    }));

    const evt2 = await finalEvent(res);
    expect(evt2.status).toBe(400);
    expect(evt2.error).toMatch(/Could not read the video length/i);
    expect(publishMock).not.toHaveBeenCalled();
    expect(delMock).not.toHaveBeenCalled();
  });

  it("publishes 90s-and-under clips through the Reels API", async () => {
    durationMock.mockReturnValueOnce(88);

    const res = await POST(post({
      videoUrl: "https://store.public.blob.vercel-storage.com/reels/short.mp4",
      pageIds: ["p1"],
    }));

    const e8 = await finalEvent(res);
    expect(e8.status).toBe(201);
    expect(reelMock).toHaveBeenCalledTimes(1);
    expect(videoMock).not.toHaveBeenCalled();
    expect(delMock).toHaveBeenCalledWith([
      "https://store.public.blob.vercel-storage.com/reels/short.mp4",
    ]);
  });

  it("routes clips over 90 seconds through the chunked Video API", async () => {
    durationMock.mockReturnValueOnce(150);

    const resLong = await POST(post({
      videoUrl: "https://store.public.blob.vercel-storage.com/reels/long.mp4",
      pageIds: ["p1"],
    }));
    await finalEvent(resLong);

    expect(reelMock).not.toHaveBeenCalled();
    expect(videoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        description: "", // no caption
        video: {
          path: expect.any(String),
          size: 64 * 1024 * 1024,
          type: "video/mp4",
          filename: "reel.mp4",
        },
        scheduledPublishTime: null,
      })
    );
    expect(videoMock.mock.calls[0][0]).not.toHaveProperty("title");
    // The staging copy still deletes even on the Video API path.
    expect(delMock).toHaveBeenCalledWith([
      "https://store.public.blob.vercel-storage.com/reels/long.mp4",
    ]);
  });

  it("keeps native scheduling on the long path", async () => {
    durationMock.mockReturnValueOnce(300);

    const resSched = await POST(
      post({
        videoUrl: "https://store.public.blob.vercel-storage.com/reels/long.mp4",
        scheduledFor: new Date(Date.now() + 11 * 60_000).toISOString(),
        pageIds: ["p1"],
      })
    );
    await finalEvent(resSched);

    expect(videoMock).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduledPublishTime: expect.any(Number),
      })
    );
  });

  it("rejects reels over the 45-minute resumable-upload envelope", async () => {
    durationMock.mockReturnValueOnce(2760); // 46 minutes

    const res = await POST(post({
      videoUrl: "https://store.public.blob.vercel-storage.com/reels/c.mp4",
      pageIds: ["p1"],
    }));

    const evt3 = await finalEvent(res);
    expect(evt3.status).toBe(400);
    expect(evt3.error).toBe(
      "Reels must be 3 seconds to 45 minutes. This clip is 46 minutes."
    );
    expect(publishMock).not.toHaveBeenCalled();
    expect(delMock).not.toHaveBeenCalled();
  });

  it("keeps the notification context on the shared response builder", async () => {
    const resCtx = await POST(post({
      videoUrl: "https://store.public.blob.vercel-storage.com/reels/a.mp4",
      pageIds: ["p1"],
    }));
    await finalEvent(resCtx);

    expect(responseMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ scheduledFor: null }),
      expect.objectContaining({ workspaceId: "ws_1", actorUserId: "u1", kind: "reel" })
    );
  });

  it("records headline-limited reels in the bell, actor included", async () => {
    notifyMock.mockClear();
    durationMock.mockReturnValueOnce(2760);

    const res = await POST(post({
      videoUrl: "https://store.public.blob.vercel-storage.com/reels/c.mp4",
      pageIds: ["p1"],
    }));

    const evt4 = await finalEvent(res);
    expect(evt4.status).toBe(400);
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      kind: "reel",
      reason: "Reels must be 3 seconds to 45 minutes. This clip is 46 minutes.",
    });
  });

  it("records unexpected publish errors in the bell with the response copy", async () => {
    notifyMock.mockClear();
    publishMock.mockRejectedValueOnce(new Error("Facebook rejected the reel"));

    const res = await POST(post({
      videoUrl: "https://store.public.blob.vercel-storage.com/reels/b.mp4",
      pageIds: ["p1"],
    }));

    const e6 = await finalEvent(res);
    expect(e6.status).toBe(500);
    expect(notifyMock).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      kind: "reel",
      reason: "Facebook rejected the reel",
    });
  });

  it("records unexpected reel preparation errors in the activity log", async () => {
    notifyMock.mockClear();
    durationMock.mockRejectedValueOnce(new Error("Video analysis timed out."));

    const res = await POST(post({
      videoUrl: "https://store.public.blob.vercel-storage.com/reels/c.mp4",
      pageIds: ["p1"],
    }));

    const event = await finalEvent(res);
    expect(event.status).toBe(500);
    expect(notifyMock).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      kind: "reel",
      reason: "Video analysis timed out.",
    });
  });
});
