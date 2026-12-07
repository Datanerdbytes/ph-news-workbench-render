// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTtsNarration } from "./use-tts-narration";

const fetchMock = vi.fn();
let objectUrlId = 0;

function workspaceResponse(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    json: async () => ({
      ttsProvider: "azure",
      ttsConfigured: true,
      assemblyAiVoiceIds: [],
      ...overrides,
    }),
  };
}

function ttsResponse(overrides: Record<string, string> = {}) {
  return {
    ok: true,
    headers: new Headers({
      "X-TTS-Provider": "azure",
      "X-TTS-Voice": "en-PH-RosaNeural",
      ...overrides,
    }),
    blob: async () => new Blob(["speech"], { type: "audio/mpeg" }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  objectUrlId = 0;
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("AudioContext", class {});
  vi.stubGlobal("MediaRecorder", class {});
  vi.stubGlobal("HTMLCanvasElement", class {});
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => `blob:narration-${++objectUrlId}`),
    revokeObjectURL: vi.fn(),
  });
  fetchMock.mockImplementation(async (url: string) =>
    url === "/api/workspace" ? workspaceResponse() : ttsResponse(),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setupNarration(hasMedia = true) {
  const hook = renderHook(
    (props: { hasMedia: boolean; disabled: boolean }) =>
      useTtsNarration(props),
    { initialProps: { hasMedia, disabled: false } },
  );
  await waitFor(() => expect(hook.result.current.providerLoading).toBe(false));
  return hook;
}

async function enableNarration(
  hook: Awaited<ReturnType<typeof setupNarration>>,
  text = "[Hello](https://example.com) **world**",
) {
  act(() => {
    hook.result.current.setEnabled(true);
    hook.result.current.setText(text);
  });
  await waitFor(() => expect(hook.result.current.canGenerate).toBe(true));
}

describe("useTtsNarration", () => {
  it("loads workspace settings and generates normalized narration", async () => {
    const hook = await setupNarration();
    await enableNarration(hook);

    await act(async () => {
      await hook.result.current.generate();
    });

    const request = fetchMock.mock.calls.find(([url]) => url === "/api/tts");
    expect(request).toBeDefined();
    expect(JSON.parse(String(request![1].body))).toEqual({
      text: "Hello world",
      voiceId: "en-PH-RosaNeural",
      speed: 1,
      language: "en",
      includeWordBoundaries: true,
    });
    expect(hook.result.current.audio?.text).toBe("Hello world");
    expect(hook.result.current.ready).toBe(true);
    expect(hook.result.current.stale).toBe(false);
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
  });

  it("generates standalone MP3 narration without media or recording APIs", async () => {
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("MediaRecorder", undefined);
    vi.stubGlobal("HTMLCanvasElement", undefined);
    const hook = renderHook(() =>
      useTtsNarration({
        hasMedia: false,
        initiallyEnabled: true,
        requiresMedia: false,
        requiresRecordingSupport: false,
        includeWordBoundaries: false,
      }),
    );
    await waitFor(() => expect(hook.result.current.providerLoading).toBe(false));
    act(() => hook.result.current.setText("Standalone voiceover"));
    await waitFor(() => expect(hook.result.current.canGenerate).toBe(true));
    expect(hook.result.current.browserSupported).toBe(true);

    await act(async () => {
      await hook.result.current.generate();
    });

    const request = fetchMock.mock.calls.find(([url]) => url === "/api/tts");
    expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({
      text: "Standalone voiceover",
      includeWordBoundaries: false,
    });
    expect(hook.result.current.audio?.blob.type).toBe("audio/mpeg");
    expect(hook.result.current.ready).toBe(true);
  });

  it("stores multipart word boundaries with the generated audio", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/workspace") return workspaceResponse();
      const formData = new FormData();
      formData.append(
        "audio",
        new Blob(["speech"], { type: "audio/mpeg" }),
        "narration.mp3",
      );
      formData.append(
        "metadata",
        JSON.stringify({
          wordBoundaries: [
            { text: "Hello", offsetMs: 0, durationMs: 250 },
            { text: "world", offsetMs: 250, durationMs: 300 },
          ],
        }),
      );
      return {
        ok: true,
        headers: new Headers({
          "Content-Type": "multipart/form-data; boundary=test",
          "X-TTS-Provider": "azure",
          "X-TTS-Voice": "en-PH-RosaNeural",
        }),
        formData: async () => formData,
      };
    });
    const hook = await setupNarration();
    await enableNarration(hook);

    await act(async () => {
      await hook.result.current.generate();
    });

    expect(hook.result.current.audio?.wordBoundaries).toEqual([
      { text: "Hello", offsetMs: 0, durationMs: 250 },
      { text: "world", offsetMs: 250, durationMs: 300 },
    ]);
  });

  it("marks audio stale when the script or voice settings change", async () => {
    const hook = await setupNarration();
    await enableNarration(hook);
    await act(async () => {
      await hook.result.current.generate();
    });

    act(() => hook.result.current.setText("A different script"));
    expect(hook.result.current.stale).toBe(true);
    expect(hook.result.current.ready).toBe(false);
    expect(hook.result.current.unavailableReason).toContain("Regenerate");

    act(() => hook.result.current.setSpeed(1.25));
    expect(hook.result.current.stale).toBe(true);
  });

  it("refreshes provider settings on focus and invalidates incompatible audio", async () => {
    const hook = await setupNarration();
    await enableNarration(hook);
    await act(async () => {
      await hook.result.current.generate();
    });
    fetchMock.mockImplementationOnce(async () =>
      workspaceResponse({ ttsProvider: "assemblyai" }),
    );

    act(() => window.dispatchEvent(new Event("focus")));

    await waitFor(() => expect(hook.result.current.provider).toBe("assemblyai"));
    expect(hook.result.current.voiceId).toBe("aai-kyla");
    expect(hook.result.current.stale).toBe(true);
    expect(hook.result.current.ready).toBe(false);
  });

  it("cancels an in-flight regeneration and keeps the previous audio", async () => {
    const hook = await setupNarration();
    await enableNarration(hook);
    await act(async () => {
      await hook.result.current.generate();
    });
    const previousUrl = hook.result.current.audio?.url;
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    act(() => hook.result.current.setText("A new script"));
    let request: Promise<void> | undefined;
    act(() => {
      request = hook.result.current.generate();
    });
    await waitFor(() => expect(hook.result.current.generating).toBe(true));

    act(() => hook.result.current.cancel());
    await act(async () => {
      await request;
    });

    expect(hook.result.current.generating).toBe(false);
    expect(hook.result.current.audio?.url).toBe(previousUrl);
    expect(hook.result.current.stale).toBe(true);
  });

  it("keeps generated audio across media replacement but blocks publishing without media", async () => {
    const hook = await setupNarration();
    await enableNarration(hook);
    await act(async () => {
      await hook.result.current.generate();
    });
    const audio = hook.result.current.audio;

    hook.rerender({ hasMedia: false, disabled: false });
    expect(hook.result.current.ready).toBe(false);
    expect(hook.result.current.audio).toBe(audio);
    expect(hook.result.current.unavailableReason).toContain("Choose a video");

    hook.rerender({ hasMedia: true, disabled: false });
    expect(hook.result.current.ready).toBe(true);
  });

  it("revokes replaced, removed, and unmounted audio URLs", async () => {
    const hook = await setupNarration();
    await enableNarration(hook);
    await act(async () => {
      await hook.result.current.generate();
    });
    const firstUrl = hook.result.current.audio?.url;
    await act(async () => {
      await hook.result.current.generate();
    });
    const secondUrl = hook.result.current.audio?.url;
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(firstUrl);

    act(() => hook.result.current.remove());
    expect(hook.result.current.audio).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(secondUrl);

    await act(async () => {
      await hook.result.current.generate();
    });
    const thirdUrl = hook.result.current.audio?.url;
    hook.unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(thirdUrl);
  });

  it("rejects a provider or voice mismatch from the synthesis response", async () => {
    const hook = await setupNarration();
    await enableNarration(hook);
    fetchMock.mockImplementationOnce(async () =>
      ttsResponse({ "X-TTS-Voice": "aai-kyla" }),
    );

    await act(async () => {
      await hook.result.current.generate();
    });

    expect(hook.result.current.audio).toBeNull();
    expect(hook.result.current.error).toContain("settings changed");
  });

  it("surfaces quota errors from the synthesis endpoint", async () => {
    const hook = await setupNarration();
    await enableNarration(hook);
    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: "Daily voice-over limit reached." }),
    }));

    await act(async () => {
      await hook.result.current.generate();
    });

    expect(hook.result.current.audio).toBeNull();
    expect(hook.result.current.error).toBe("Daily voice-over limit reached.");
    expect(hook.result.current.generating).toBe(false);
  });

  it("blocks generation for overlong scripts and unsupported browsers", async () => {
    const hook = await setupNarration();
    act(() => {
      hook.result.current.setEnabled(true);
      hook.result.current.setText("x".repeat(5001));
    });
    expect(hook.result.current.canGenerate).toBe(false);
    expect(hook.result.current.validationError).toContain("5000");

    vi.stubGlobal("MediaRecorder", undefined);
    cleanup();
    const unsupported = await setupNarration();
    act(() => {
      unsupported.result.current.setEnabled(true);
      unsupported.result.current.setText("Short script");
    });
    expect(unsupported.result.current.browserSupported).toBe(false);
    expect(unsupported.result.current.canGenerate).toBe(false);
  });
});
