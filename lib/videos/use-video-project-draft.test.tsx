// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useVideoProjectDraft,
  VIDEO_DRAFT_KEY,
  type VideoDraftData,
} from "./use-video-project-draft";
import { emptyTimeline } from "./edits";
import { TIMELINE_SNAPSHOT_VERSION } from "./project-storage";

/**
 * Minimal in-memory IndexedDB covering only what the draft hook uses:
 * open → upgrade → transaction → get/put/delete, settled via microtasks.
 * Mirrors the shim in lib/reels/use-reels-draft.test.tsx.
 */
type FakeRequestish = {
  result: unknown;
  error: unknown;
  onupgradeneeded: ((ev?: unknown) => void) | null;
  onsuccess: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
};

const backing = new Map<string, unknown>();

function installFakeIndexedDB() {
  const db = {
    objectStoreNames: { contains: (name: string) => name === "drafts" },
    createObjectStore: (name: string) => {
      if (name !== "drafts") throw new Error(`unexpected store ${name}`);
      return {};
    },
    close: () => {},
  };

  const store = {
    get: (key: string) => {
      const request: FakeRequestish = {
        result: undefined,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        request.result = backing.has(key) ? backing.get(key) : undefined;
        request.onsuccess?.({});
      });
      return request;
    },
    put: (value: unknown, key: string) => {
      const request: FakeRequestish = {
        result: key,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        backing.set(key, value);
        request.onsuccess?.({});
      });
      return request;
    },
    delete: (key: string) => {
      const request: FakeRequestish = {
        result: undefined,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        backing.delete(key);
        request.onsuccess?.({});
      });
      return request;
    },
  };

  const indexedDbShim = {
    open: () => {
      const request: FakeRequestish = {
        result: db,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        request.onupgradeneeded?.({});
        request.onsuccess?.({});
      });
      return request;
    },
  };

  const transaction = () => ({ objectStore: () => store, oncomplete: null });
  (db as unknown as { transaction: typeof transaction }).transaction = transaction;

  globalThis.indexedDB = indexedDbShim as unknown as IDBFactory;
  return () => {
    delete (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    backing.clear();
  };
}

function makeFile(name: string): File {
  return new File(["x"], name, { type: "video/mp4" });
}

describe("useVideoProjectDraft", () => {
  let uninstall: () => void;

  beforeEach(() => {
    backing.clear();
    uninstall = installFakeIndexedDB();
  });

  afterEach(() => {
    cleanup();
    uninstall();
  });

  function hookProps(overrides: Record<string, unknown> = {}) {
    return {
      videoFile: null as File | null,
      timeline: emptyTimeline,
      hasEdits: false,
      onRestore: vi.fn(),
      canRestore: () => true,
      ...overrides,
    };
  }

  it("clears an existing draft when the editor state becomes empty", async () => {
    // Seed a stale draft, then run the hook with empty state: the armed
    // auto-save must delete it rather than leave a phantom recovery offer.
    backing.set(VIDEO_DRAFT_KEY, {
      version: TIMELINE_SNAPSHOT_VERSION,
      videoFile: makeFile("old.mp4"),
      timeline: serializeForTest(emptyTimeline),
      savedAt: Date.now(),
    });

    const { result, rerender } = renderHook(
      (props) => useVideoProjectDraft(props),
      { initialProps: hookProps() },
    );
    await waitFor(() => expect(result.current.restoreSettled).toBe(true));
    // The seeded draft auto-applied (mock onRestore), but it stays
    // "loaded" until a non-empty save confirms the restored state stuck:
    // an empty save right after apply must preserve it, so a story-load
    // reset racing the restore cannot delete the only copy.
    act(() => result.current.saveNow());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(backing.has(VIDEO_DRAFT_KEY)).toBe(true);

    // Restored state lands and saves: the draft is now the live project.
    rerender(hookProps({ videoFile: makeFile("old.mp4"), hasEdits: true }));
    act(() => result.current.saveNow());
    await waitFor(() => expect(backing.has(VIDEO_DRAFT_KEY)).toBe(true));

    // Only now does an empty state clear it.
    rerender(hookProps());
    act(() => result.current.saveNow());
    await waitFor(() => expect(backing.has(VIDEO_DRAFT_KEY)).toBe(false));
  });

  it("saves and restores the timeline and video file", async () => {
    const videoFile = makeFile("story.mp4");
    const timeline = {
      ...emptyTimeline,
      texts: [
        {
          id: "t1",
          text: "Hi",
          startSec: 0,
          endSec: 1,
          x: 0.5,
          y: 0.5,
          fontScale: 0.05,
          color: "#ffffff",
        },
      ],
    };
    const { result, rerender } = renderHook(
      (props) => useVideoProjectDraft(props),
      { initialProps: hookProps({ videoFile, timeline, hasEdits: true }) },
    );
    await waitFor(() => expect(result.current.restoreSettled).toBe(true));
    act(() => result.current.saveNow());

    await waitFor(() => expect(backing.has(VIDEO_DRAFT_KEY)).toBe(true));
    const stored = backing.get(VIDEO_DRAFT_KEY) as VideoDraftData;
    expect(stored.videoFile).toBeInstanceOf(File);
    expect(stored.timeline.texts).toHaveLength(1);

    // A fresh hook instance (simulating a page reload) restores it.
    const onRestore = vi.fn();
    const second = renderHook((props) => useVideoProjectDraft(props), {
      initialProps: hookProps({ onRestore }),
    });
    await waitFor(() => expect(onRestore).toHaveBeenCalled());
    const draft = onRestore.mock.calls[0][0] as VideoDraftData;
    expect(draft.videoFile).toBeInstanceOf(File);
    expect(draft.videoFile!.name).toBe("story.mp4");
    expect(draft.timeline.texts).toHaveLength(1);
    second.unmount();
  });

  it("saves and restores avatar placement with the project", async () => {
    const avatarPlacement = { x: 0, y: 0.1, width: 1 };
    const { result } = renderHook(() => useVideoProjectDraft(hookProps({
      videoFile: makeFile("story.mp4"), hasEdits: true, avatarPlacement,
    })));
    await waitFor(() => expect(result.current.restoreSettled).toBe(true));
    act(() => result.current.saveNow());
    await waitFor(() => expect(backing.has(VIDEO_DRAFT_KEY)).toBe(true));
    const stored = backing.get(VIDEO_DRAFT_KEY) as VideoDraftData;
    expect(stored.avatarPlacement).toEqual(avatarPlacement);
    const onRestore = vi.fn();
    renderHook((props) => useVideoProjectDraft(props), { initialProps: hookProps({ onRestore }) });
    await waitFor(() => expect(onRestore).toHaveBeenCalledWith(expect.objectContaining({ avatarPlacement })));
  });

  it("exposes a blocked draft for manual resume and preserves it on empty saves", async () => {
    backing.set(VIDEO_DRAFT_KEY, {
      version: TIMELINE_SNAPSHOT_VERSION,
      videoFile: makeFile("saved.mp4"),
      timeline: serializeForTest({
        ...emptyTimeline,
        texts: [
          {
            id: "t1",
            text: "Kept",
            startSec: 0,
            endSec: 1,
            x: 0.5,
            y: 0.5,
            fontScale: 0.05,
            color: "#ffffff",
          },
        ],
      }),
      savedAt: Date.now(),
    });
    const onRestore = vi.fn();
    const { result, rerender } = renderHook(
      (props) => useVideoProjectDraft(props),
      { initialProps: hookProps({ onRestore, canRestore: () => false }) },
    );

    // Blocked auto-restore still surfaces the draft for a manual resume...
    await waitFor(() =>
      expect(result.current.savedDraft?.videoFile?.name).toBe("saved.mp4"),
    );
    expect(onRestore).not.toHaveBeenCalled();

    // ...and the empty-state auto-save must not delete the unapplied draft.
    act(() => result.current.saveNow());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(backing.has(VIDEO_DRAFT_KEY)).toBe(true);

    // Manual resume applies it; the draft stays loaded until the resumed
    // state actually saves, after which an empty save clears it again.
    act(() => result.current.applySavedDraft());
    expect(onRestore).toHaveBeenCalledWith(
      expect.objectContaining({ videoFile: expect.any(File) }),
    );
    rerender(
      hookProps({
        onRestore,
        canRestore: () => false,
        videoFile: makeFile("saved.mp4"),
        hasEdits: true,
      }),
    );
    act(() => result.current.saveNow());
    await waitFor(() => expect(backing.has(VIDEO_DRAFT_KEY)).toBe(true));
    rerender(hookProps({ onRestore, canRestore: () => false }));
    act(() => result.current.saveNow());
    await waitFor(() => expect(backing.has(VIDEO_DRAFT_KEY)).toBe(false));
  });

  it("persists and restores the avatar session with the draft", async () => {
    const avatarSession = {
      avatarId: "meg-formal",
      voiceId: "en-PH-JamesNeural",
      speed: 1.5,
      transparent: true,
    };
    const { result } = renderHook(() =>
      useVideoProjectDraft(
        hookProps({
          videoFile: makeFile("story.mp4"),
          hasEdits: true,
          avatarSession,
        }),
      ),
    );
    await waitFor(() => expect(result.current.restoreSettled).toBe(true));
    act(() => result.current.saveNow());
    await waitFor(() =>
      expect(
        (backing.get(VIDEO_DRAFT_KEY) as VideoDraftData).avatarSession,
      ).toEqual(avatarSession),
    );

    const onRestore = vi.fn();
    renderHook((props) => useVideoProjectDraft(props), {
      initialProps: hookProps({ onRestore }),
    });
    await waitFor(() =>
      expect(onRestore).toHaveBeenCalledWith(
        expect.objectContaining({ avatarSession }),
      ),
    );
  });

  it("exposes the draft after saving edits", async () => {
    const { result } = renderHook(() =>
      useVideoProjectDraft(
        hookProps({ videoFile: makeFile("story.mp4"), hasEdits: true }),
      ),
    );
    await waitFor(() => expect(result.current.restoreSettled).toBe(true));
    expect(result.current.savedDraft).toBeNull();
    act(() => result.current.saveNow());
    await waitFor(() =>
      expect(result.current.savedDraft?.videoFile?.name).toBe("story.mp4"),
    );
  });

  it("offers no restore when the draft is older than the max age", async () => {
    backing.set(VIDEO_DRAFT_KEY, {
      version: TIMELINE_SNAPSHOT_VERSION,
      videoFile: makeFile("old.mp4"),
      timeline: serializeForTest(emptyTimeline),
      savedAt: Date.now() - 25 * 60 * 60 * 1000,
    });
    const onRestore = vi.fn();
    renderHook((props) => useVideoProjectDraft(props), {
      initialProps: hookProps({ onRestore }),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onRestore).not.toHaveBeenCalled();
  });
});

/** Helper to build a minimal valid payload for seeding storage directly. */
function serializeForTest(timeline: typeof emptyTimeline) {
  return {
    aRoll: { trim: null, segments: undefined },
    bRoll: [],
    texts: timeline.texts.map((t) => ({ ...t })),
  };
}
