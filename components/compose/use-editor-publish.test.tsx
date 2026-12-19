// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useEditorPublish } from "./use-editor-publish";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const fetchMock = vi.fn();
const confirmMock = vi.fn(() => true);

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload } as Response;
}

function deps(overrides: Record<string, unknown> = {}) {
  return {
    draft: "Script line for publishing.",
    storyTitle: "Headline",
    hasVideo: true,
    firstImageUrl: null,
    narrationUnavailableReason: null,
    frameWidth: 1920,
    frameHeight: 1080,
    durationSeconds: 60,
    resolveVideoUrl: vi.fn(async () => "local-staged://compose/clip.mp4-x"),
    tryLock: vi.fn(() => true),
    unlock: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  confirmMock.mockReturnValue(true);
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "confirm").mockImplementation(confirmMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useEditorPublish", () => {
  it("publishes to YouTube with the derived private payload after confirmation", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ id: "yt1", permalink: "https://youtu.be/yt1" }, true, 201),
    );
    const d = deps();
    const { result } = renderHook(() => useEditorPublish(d));

    await act(async () => {
      await result.current.publishYouTube();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/youtube/videos");
    expect(JSON.parse(String(init.body))).toEqual({
      title: "Headline",
      description: "Script line for publishing.",
      privacyStatus: "private",
      madeForKids: false,
      format: "longform",
      videoUrl: "local-staged://compose/clip.mp4-x",
    });
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining("YouTube"),
      expect.anything(),
    );
    expect(d.unlock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.busyPlatform).toBeNull());
  });

  it("derives Shorts format for vertical timelines within the limit", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ id: "yt1", permalink: "https://youtu.be/yt1" }, true, 201),
    );
    const d = deps({ frameWidth: 1080, frameHeight: 1920, durationSeconds: 45 });
    const { result } = renderHook(() => useEditorPublish(d));

    await act(async () => {
      await result.current.publishYouTube();
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).format).toBe("short");
  });

  it("does not post when the confirmation is declined", async () => {
    confirmMock.mockReturnValue(false);
    const d = deps();
    const { result } = renderHook(() => useEditorPublish(d));

    await act(async () => {
      await result.current.publishYouTube();
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(d.unlock).toHaveBeenCalledTimes(1);
  });

  it("reports ineligibility without posting when no final video resolves", async () => {
    const d = deps({ resolveVideoUrl: vi.fn(async () => null) });
    const { result } = renderHook(() => useEditorPublish(d));

    await act(async () => {
      await result.current.publishYouTube();
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        description: expect.stringContaining("video"),
      }),
    );
    expect(d.unlock).toHaveBeenCalledTimes(1);
  });

  it("does not resolve media when the editor lock is denied", async () => {
    const d = deps({ tryLock: vi.fn(() => false) });
    const { result } = renderHook(() => useEditorPublish(d));

    await act(async () => {
      await result.current.publishYouTube();
    });

    expect(d.resolveVideoUrl).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(d.unlock).not.toHaveBeenCalled();
  });

  it("surfaces narration readiness instead of locking or posting", async () => {
    const d = deps({ narrationUnavailableReason: "Regenerate the avatar first" });
    const { result } = renderHook(() => useEditorPublish(d));

    await act(async () => {
      await result.current.publishYouTube();
    });

    expect(d.tryLock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Narration is not ready",
      expect.objectContaining({
        description: "Regenerate the avatar first",
      }),
    );
  });

  it("publishes a photo post to Instagram with the stripped caption", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { id: "ig1", permalink: "https://instagram.com/p/ig1" },
        true,
        201,
      ),
    );
    const d = deps({
      draft: "Read [the story](https://example.com/a) today.",
      hasVideo: false,
      firstImageUrl: "local-staged://compose/photo.jpg-abc",
    });
    const { result } = renderHook(() => useEditorPublish(d));

    await act(async () => {
      await result.current.publishInstagram();
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/instagram/posts");
    expect(JSON.parse(String(init.body))).toEqual({
      message: "Read the story (https://example.com/a) today.",
      imageUrl: "local-staged://compose/photo.jpg-abc",
    });
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining("Instagram"),
      expect.anything(),
    );
  });

  it("refuses Instagram publishing for video drafts without posting", async () => {
    const d = deps({
      hasVideo: true,
      firstImageUrl: "local-staged://compose/photo.jpg-abc",
    });
    const { result } = renderHook(() => useEditorPublish(d));

    await act(async () => {
      await result.current.publishInstagram();
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        description: expect.stringMatching(/video|photo/i),
      }),
    );
  });
});
