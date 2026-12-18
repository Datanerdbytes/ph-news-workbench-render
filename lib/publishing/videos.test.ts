// @vitest-environment node
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { downloadVideoFromUrl, publishPageVideo } from "./videos";

function responseFor(body: Uint8Array, init?: { status?: number; type?: string }) {
  // Uint8Array<ArrayBufferLike> vs BodyInit: a narrow cast keeps the stub simple.
    return new Response(body as unknown as BodyInit, {
    status: init?.status ?? 200,
    headers: { "content-type": init?.type ?? "video/mp4" },
  });
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("publishPageVideo", () => {
  it("persists the publish marker after transfer and immediately before finish", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ph-video-test-"));
    const filePath = path.join(dir, "video.mp4");
    await writeFile(filePath, new Uint8Array([1, 2, 3, 4, 5]));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ upload_session_id: "session-1", video_id: "video-1" }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ id: "video-1" }))
      .mockResolvedValueOnce(jsonResponse({ permalink_url: "https://facebook.example/video-1" }));
    vi.stubGlobal("fetch", fetchMock);
    const beforePublish = vi.fn().mockResolvedValue(undefined);

    try {
      await expect(
        publishPageVideo({
          pageId: "pg1",
          accessToken: "tok",
          video: { path: filePath, size: 5, type: "video/mp4", filename: "video.mp4" },
          beforePublish,
        }),
      ).resolves.toEqual({ id: "video-1", permalink: "https://facebook.example/video-1" });

      expect(beforePublish).toHaveBeenCalledTimes(1);
      expect(beforePublish).toHaveBeenCalledWith("video-1");
      // The marker is written after the transfer — an interruption while the
      // bytes are moving stays retryable — and before the finish request,
      // which is the request that actually publishes.
      expect(beforePublish.mock.invocationCallOrder[0]).toBeGreaterThan(
        fetchMock.mock.invocationCallOrder[1]
      );
      expect(beforePublish.mock.invocationCallOrder[0]).toBeLessThan(
        fetchMock.mock.invocationCallOrder[2]
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("marks a failed finish request as ambiguous", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ph-video-test-"));
    const filePath = path.join(dir, "video.mp4");
    await writeFile(filePath, new Uint8Array([1, 2, 3, 4, 5]));
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ upload_session_id: "session-1", video_id: "video-1" }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(new Response("upstream unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      // The finish request publishes the video. A gateway failure there does
      // not prove Graph refused it, so the outcome stays ambiguous and the
      // scheduler must not republish on its own.
      await expect(
        publishPageVideo({
          pageId: "pg1",
          accessToken: "tok",
          video: { path: filePath, size: 5, type: "video/mp4", filename: "video.mp4" },
        }),
      ).rejects.toMatchObject({ ambiguous: true });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("downloadVideoFromUrl", () => {
  it("streams the video to a temp file and cleans it up", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(responseFor(bytes)));

    const { upload, cleanup } = await downloadVideoFromUrl(
      "https://store.example/v.mp4"
    );

    expect(existsSync(upload.path)).toBe(true);
    expect(upload.size).toBe(5);
    expect(upload.type).toBe("video/mp4");
    expect(upload.filename).toBe("video.mp4");

    await cleanup();
    expect(existsSync(upload.path)).toBe(false);
  });

  it("refuses loopback and private hosts before any request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    for (const url of [
      "http://127.0.0.1:8080/v.mp4",
      "http://localhost/v.mp4",
      "http://192.168.1.10/v.mp4",
      "http://10.0.0.5/v.mp4",
      "http://169.254.169.254/latest/meta-data",
      "file:///etc/passwd",
    ]) {
      await expect(downloadVideoFromUrl(url)).rejects.toThrow(
        /not allowed/
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses redirect responses instead of following them", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(null, { status: 302, headers: { location: "http://127.0.0.1/x" } })
      )
    );

    await expect(
      downloadVideoFromUrl("https://store.example/v.mp4")
    ).rejects.toThrow(/could not be read/);
  });

  it("rejects empty bodies", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(responseFor(new Uint8Array(0))));

    await expect(
      downloadVideoFromUrl("https://store.example/v.mp4")
    ).rejects.toThrow(/could not be read/);
  });

  it("copies local-staged files from disk without any network fetch", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ph-local-publish-"));
    const keyDir = path.join(root, "reels");
    await mkdir(keyDir, { recursive: true });
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    await writeFile(path.join(keyDir, "clip.mp4-1234abcd"), bytes);
    vi.stubEnv("STORAGE_DRIVER", "local");
    vi.stubEnv("LOCAL_STORAGE_DIR", root);
    const fetchMock = vi.fn(() => {
      throw new Error("network must not be used for local files");
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const { upload, cleanup } = await downloadVideoFromUrl(
        "local-staged://reels/clip.mp4-1234abcd",
      );

      expect(fetchMock).not.toHaveBeenCalled();
      expect(existsSync(upload.path)).toBe(true);
      expect(upload.size).toBe(5);
      expect(upload.type).toBe("video/mp4");

      await cleanup();
      expect(existsSync(upload.path)).toBe(false);
      // The staged source file itself is untouched.
      expect(existsSync(path.join(keyDir, "clip.mp4-1234abcd"))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("refuses local-staged urls when the local driver is not active", async () => {
    vi.stubEnv("STORAGE_DRIVER", "blob");

    await expect(
      downloadVideoFromUrl("local-staged://reels/clip.mp4-1234abcd"),
    ).rejects.toThrow(/not allowed/);
    vi.unstubAllEnvs();
  });
});
