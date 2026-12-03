// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useReelsDraft, type ReelsDraftData, type ReelsDraftOptions } from "./use-reels-draft";

/**
 * Minimal in-memory IndexedDB covering only what the draft hook uses:
 * open → upgrade → transaction → get/put/delete, settled via microtasks.
 */
type FakeRequestish = {
  result: unknown;
  error: unknown;
  onupgradeneeded: ((ev?: unknown) => void) | null;
  onsuccess: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
};

function installFakeIndexedDB() {
  const backing = new Map<string, unknown>();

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
        // Read at settle time: like IndexedDB, an earlier queued delete must
        // commit before this get observes the store.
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
  };
}

function makeOptions(overrides: Partial<ReelsDraftOptions> = {}): ReelsDraftOptions {
  return {
    sourceMode: "video",
    videoFile: null,
    photos: [],
    slots: { start: null, middle: null, end: null },
    loops: { start: false, middle: false, end: false },
    presetValues: {},
    effectId: null,
    muteOriginalAudio: false,
    subtitlesEnabled: false,
    showWaveform: false,
    caption: "",
    slideshowPresetId: "default",
    loopPhotos: false,
    narrationEnabled: false,
    narrationText: "",
    narrationLanguage: "en",
    narrationProvider: "elevenlabs",
    narrationVoiceId: "",
    narrationSpeed: 1,
    narrationOriginalVolume: 0.3,
    scheduleOn: false,
    scheduledFor: "",
    onRestore: vi.fn(),
    canRestore: () => true,
    ...overrides,
  };
}

describe("useReelsDraft", () => {
  let removeShim: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    removeShim = installFakeIndexedDB();
  });

  afterEach(() => {
    cleanup();
    removeShim();
    vi.useRealTimers();
  });

  it("auto-saves composer state and restores it on remount", async () => {
    const videoFile = new File(["abc"], "clip.mp4", { type: "video/mp4" });
    const first = renderHook(() =>
      useReelsDraft(
        makeOptions({
          caption: "hello reel",
          videoFile,
          narrationEnabled: true,
          narrationText: "Balik na tayo",
          narrationVoiceId: "voice-1",
          narrationSpeed: 1.2,
        }),
      ),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    first.unmount();

    const onRestore = vi.fn<(draft: ReelsDraftData) => void>();
    renderHook(() => useReelsDraft(makeOptions({ onRestore })));

    // Flush the restore chain (IDB shim settles via microtasks)
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    const draft = onRestore.mock.calls[0][0] as ReelsDraftData;
    expect(draft.caption).toBe("hello reel");
    expect(draft.videoFile).toBe(videoFile);
    expect(draft.sourceMode).toBe("video");
    expect(draft.narration).toEqual({
      enabled: true,
      text: "Balik na tayo",
      language: "en",
      provider: "elevenlabs",
      voiceId: "voice-1",
      speed: 1.2,
      originalVolume: 0.3,
    });
  });

  it("does not persist or restore an empty composer", async () => {
    const first = renderHook(() => useReelsDraft(makeOptions()));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    first.unmount();

    const onRestore = vi.fn<(draft: ReelsDraftData) => void>();
    renderHook(() => useReelsDraft(makeOptions({ onRestore })));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(onRestore).not.toHaveBeenCalled();
  });

  it("clearDraft drops the saved draft", async () => {
    const first = renderHook(() =>
      useReelsDraft(makeOptions({ caption: "keep me", scheduleOn: true, scheduledFor: "2030-01-01T00:00:00Z" })),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    act(() => {
      first.result.current.clearDraft();
    });
    first.unmount();

    const onRestore = vi.fn<(draft: ReelsDraftData) => void>();
    renderHook(() => useReelsDraft(makeOptions({ onRestore })));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(onRestore).not.toHaveBeenCalled();
  });

  it("skips restoration when canRestore is false", async () => {
    const first = renderHook(() => useReelsDraft(makeOptions({ caption: "draft" })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    first.unmount();

    const onRestore = vi.fn<(draft: ReelsDraftData) => void>();
    renderHook(() =>
      useReelsDraft(makeOptions({ onRestore, canRestore: () => false })),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(onRestore).not.toHaveBeenCalled();
  });
});
