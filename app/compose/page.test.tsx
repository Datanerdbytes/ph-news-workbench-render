// @vitest-environment jsdom
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TtsProviderId } from "@/lib/tts/providers";
import type { TtsVoiceId } from "@/lib/tts/voices";
import { bakeAndFinalizeVideo } from "@/lib/videos/bake";
import { bakeAndFinalizeNarratedSlideshow } from "@/lib/videos/slideshow";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children?: ReactNode;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/components/app-frame", () => ({
  AppFrame: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/facebook-connection", () => ({
  useFacebookConnection: () => ({
    loading: false,
    configured: true,
    connected: true,
    scopes: ["pages_manage_posts"],
    page: { id: "page-1", name: "Test Page" },
    connect: vi.fn(),
    disconnect: vi.fn(),
  }),
}));

vi.mock("@/components/publishing/publish-page", () => ({
  ComposerCard: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
  FieldLabel: () => null,
  FilePicker: ({ onPick }: { onPick: (file: File) => void }) => (
    <button
      type="button"
      onClick={() =>
        onPick(new File(["video"], "story.mp4", { type: "video/mp4" }))
      }
    >
      Attach video
    </button>
  ),
  PageSelector: () => null,
  defaultScheduleValue: () => "2026-11-27T09:00",
  mediaFileError: () => null,
  scheduleBounds: () => ({ min: "", max: "" }),
  useManagedPages: () => ({
    pages: [{ id: "page-1", name: "Test Page" }],
    selected: ["page-1"],
    selectOne: vi.fn(),
    loading: false,
  }),
  useScheduleClock: () => new Date("2026-11-26T10:00:00Z"),
}));

vi.mock("@/components/publishing/schedule-retry-dialog", () => ({
  useScheduleRetry: () => ({
    resolveSubmit: vi.fn().mockResolvedValue({ kind: "submit", iso: "2026-11-29T09:00:00.000Z" }),
    cancel: vi.fn(),
    dialog: null,
  }),
}));

vi.mock("@/components/assistant-chat", () => ({ AssistantChat: () => null }));
vi.mock("@/components/facebook-preview", () => ({
  // Surfaces the media slot so the rail's slideshow gate is observable; the
  // real preview's tile-vs-slot behaviour is covered by its own unit test.
  FacebookPreview: ({ media }: { media?: ReactNode }) => <div>{media}</div>,
}));
vi.mock("@/components/compose/avatar-overlay-editor", () => ({
  AvatarOverlayEditor: () => null,
}));
vi.mock("@/components/videos/video-animation-picker", () => ({
  VideoAnimationPicker: () => null,
}));
const { overlayProps } = vi.hoisted(() => ({
  overlayProps: [] as Record<string, unknown>[],
}));
vi.mock("@/components/videos/video-animation-overlay", () => ({
  VideoAnimationOverlay: (props: Record<string, unknown>) => {
    overlayProps.push(props);
    return null;
  },
}));
vi.mock("@/components/compose/slideshow-style-picker", () => ({
  SlideshowStylePicker: ({
    presetId,
    loopPhotos,
    onSelect,
    onLoopChange,
  }: {
    presetId: string;
    loopPhotos: boolean;
    onSelect: (presetId: string) => void;
    onLoopChange: (loop: boolean) => void;
  }) => (
    <section aria-label="Slideshow animation">
      <button
        type="button"
        aria-pressed={presetId === "straight"}
        onClick={() => onSelect("straight")}
      >
        Straight cuts
      </button>
      <button
        type="button"
        aria-pressed={presetId === "carousel"}
        onClick={() => onSelect("carousel")}
      >
        Carousel
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={loopPhotos}
        aria-label="Loop the photos"
        onClick={() => onLoopChange(!loopPhotos)}
      >
        Loop the photos
      </button>
    </section>
  ),
}));
vi.mock("@/lib/avatar/use-avatar-job-polling", () => ({
  useAvatarJobPolling: vi.fn(),
}));
vi.mock("@/lib/videos/bake", () => ({ bakeAndFinalizeVideo: vi.fn() }));
vi.mock("@/lib/videos/slideshow", () => ({
  bakeAndFinalizeNarratedSlideshow: vi.fn().mockResolvedValue(
    new File(["video"], "narration.mp4", { type: "video/mp4" }),
  ),
}));
vi.mock("@/lib/videos/avatar-video", () => ({
  flattenTransparentAvatar: vi.fn(),
}));
vi.mock("@/lib/stage-client", () => ({
  stageUpload: vi.fn().mockResolvedValue({ url: "https://example.com/narration.mp4" }),
}));
vi.mock("@/lib/blob-cleanup", () => ({ deleteStagedBlob: vi.fn() }));
const { toastMock } = vi.hoisted(() => ({
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: toastMock }));

vi.mock("@/components/compose/voice-over-panel", () => ({
  VoiceOverPanel: ({
    provider,
    providerConfigured,
    providerLoading,
    providerRefreshing,
    providerLoadError,
    clonedVoiceIds,
    language,
    voiceId,
    speed,
    audio,
    stale,
    onVoiceChange,
    onGenerate,
    onPlay,
    onOriginalVolumeChange,
    children,
  }: {
    provider: TtsProviderId;
    providerConfigured: boolean;
    providerLoading: boolean;
    providerRefreshing: boolean;
    providerLoadError: string;
    clonedVoiceIds: readonly string[];
    language: "en" | "tl";
    voiceId: string;
    speed: number;
    audio: { text: string } | null;
    stale: boolean;
    onVoiceChange: (voiceId: string) => void;
    onGenerate: () => void;
    onPlay?: () => void;
    onOriginalVolumeChange?: (volume: number) => void;
    children?: ReactNode;
  }) => (
    <section aria-label="Voice-over panel">
      <output data-testid="voice-over-provider">{provider}</output>
      <output data-testid="voice-over-configured">{String(providerConfigured)}</output>
      <output data-testid="voice-over-loading">{String(providerLoading)}</output>
      <output data-testid="voice-over-refreshing">{String(providerRefreshing)}</output>
      <output data-testid="voice-over-ready">{String(Boolean(audio && !stale))}</output>
      <output data-testid="voice-over-load-error">{providerLoadError}</output>
      <output data-testid="voice-over-cloned-voices">{clonedVoiceIds.join(",")}</output>
      <output data-testid="voice-over-language">{language}</output>
      <output data-testid="voice-over-speed">{speed}</output>
      <output data-testid="voice-over-text">{audio?.text ?? ""}</output>
      {/* Stand-in for the real panel's player: it starts the same narration
          URL and fires the host's onPlay so Compose pauses its paired video. */}
      <audio
        data-testid="voice-over-preview"
        aria-label="Voice-over preview"
        onPlay={() => onPlay?.()}
      />
      {/* Lets tests move the original-video-volume slider like a user. */}
      <button
        type="button"
        onClick={() => onOriginalVolumeChange?.(0.75)}
      >
        Raise original volume
      </button>
      <button
        type="button"
        onClick={onGenerate}
        disabled={
          providerLoading ||
          providerRefreshing ||
          Boolean(providerLoadError) ||
          !providerConfigured
        }
      >
        Generate voice-over
      </button>
      <label>
        Voice-over voice
        <select
          value={voiceId}
          onChange={(event) => onVoiceChange(event.target.value)}
          disabled={providerLoading || providerRefreshing || Boolean(providerLoadError) || !providerConfigured}
        >
          <option value="en-PH-RosaNeural">Rosa</option>
          <option value="en-US-ChristopherNeural">Christopher</option>
          <option value="fil-PH-BlessicaNeural">Blessica</option>
          <option value="aai-kyla">Kyla</option>
          <option value="aai-peter">Peter</option>
          {provider === "assemblyai" && clonedVoiceIds.includes("cloned-voice-id") ? (
            <option value="cloned-voice-id">Cloned · cloned-voice-id</option>
          ) : null}
        </select>
      </label>
      {children}
    </section>
  ),
}));

vi.mock("@/components/compose/talking-avatar-panel", () => ({
  TalkingAvatarPanel: ({
    voiceId,
    speed,
    onVoiceChange,
  }: {
    voiceId: TtsVoiceId;
    speed: number;
    onVoiceChange: (voiceId: TtsVoiceId) => void;
  }) => (
    <section aria-label="Talking avatar panel">
      <output data-testid="avatar-speed">{speed}</output>
      <label>
        Avatar voice
        <select value={voiceId} onChange={(event) => onVoiceChange(event.target.value as TtsVoiceId)}>
          <option value="en-PH-RosaNeural">Rosa</option>
          <option value="en-PH-JamesNeural">James</option>
          <option value="fil-PH-BlessicaNeural">Blessica</option>
          <option value="fil-PH-AngeloNeural">Angelo</option>
          <option value="en-US-ChristopherNeural">Christopher</option>
        </select>
      </label>
    </section>
  ),
}));

import ComposePage from "./page";

const fetchMock = vi.fn();
const createObjectURLMock = vi.fn(() => "blob:narration");
const revokeObjectURLMock = vi.fn();
let workspace: {
  ttsProvider: TtsProviderId;
  ttsConfigured: boolean;
  assemblyAiVoiceIds: string[];
};
let workspaceRequest: Promise<Response> | null;
let queuedWorkspaceRequests: Promise<Response>[] = [];

function jsonResponse(payload: unknown, ok = true) {
  return { ok, json: async () => payload } as Response;
}

function audioResponse() {
  return new Response(new Uint8Array([1, 2, 3]), {
    status: 200,
    headers: { "content-type": "audio/mpeg" },
  });
}

function timedAudioResponse() {
  const form = new FormData();
  form.append("audio", new Blob(["speech"], { type: "audio/mpeg" }));
  form.append(
    "metadata",
    JSON.stringify({
      wordBoundaries: [
        { text: "Hello", offsetMs: 0, durationMs: 300 },
        { text: "world", offsetMs: 300, durationMs: 400 },
        { text: "everyone", offsetMs: 700, durationMs: 400 },
        { text: "today", offsetMs: 1100, durationMs: 400 },
      ],
    }),
  );
  return {
    ok: true,
    headers: new Headers({ "Content-Type": "multipart/form-data" }),
    formData: async () => form,
  } as Response;
}

async function generateTimedVoiceOver() {
  fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
    target: { value: "Hello world everyone today" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
  await waitFor(() =>
    expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
  );
  const generate = screen.getByRole("button", { name: "Generate voice-over" });
  await waitFor(() => expect(generate).toBeEnabled());
  fireEvent.click(generate);
  await waitFor(
    () => expect(screen.getByTestId("voice-over-ready")).toHaveTextContent("true"),
    { timeout: GENERATION_TIMEOUT_MS },
  );
}

// The tts mock resolves in a microtask, but on a loaded CI runner the render
// flush can land after waitFor's 1s default — the narration-ready transition
// then reads as a failure even though the component behaved. The generous
// bound only ever matters when something is genuinely broken.
const GENERATION_TIMEOUT_MS = 10_000;

async function attachImage(count = 1) {
  const input = document.querySelector<HTMLInputElement>(
    'input[type="file"][accept="image/jpeg,image/png,image/webp"]',
  );
  expect(input).not.toBeNull();
  Object.defineProperty(input, "files", {
    configurable: true,
    value: Array.from(
      { length: count },
      (_, index) =>
        new File(["image"], `story-${index + 1}.png`, { type: "image/png" }),
    ),
  });
  fireEvent.change(input!);
  await waitFor(() =>
    expect(screen.getByAltText(`Attachment ${count}`)).toBeInTheDocument(),
  );
}

function workspaceResponse() {
  const queued = queuedWorkspaceRequests.shift();
  if (queued) return queued;
  return workspaceRequest
    ? workspaceRequest
    : Promise.resolve(jsonResponse(workspace));
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function openComposer() {
  render(<ComposePage />);
  // The selected story renders straight into the draft card; the draft
  // heading is the marker that a story is loaded.
  await screen.findByRole("heading", { name: "Draft" });
}

beforeEach(() => {
  vi.clearAllMocks();
  overlayProps.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.stubGlobal("AudioContext", undefined);
  workspace = {
    ttsProvider: "azure",
    ttsConfigured: true,
    assemblyAiVoiceIds: [],
  };
  workspaceRequest = null;
  queuedWorkspaceRequests = [];
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/items") {
      return jsonResponse({
        rows: [
          {
            id: 1,
            title: "Test story",
            summary: "A story for voice-over tests",
            link: "https://example.com/story",
            status: "pending",
            draft_id: null,
          },
        ],
      });
    }
    if (url === "/api/workspace") {
      const response = await workspaceResponse();
      workspaceRequest = null;
      return response;
    }
    if (url === "/api/tts") return audioResponse();
    if (url.startsWith("/api/stage/")) {
      return jsonResponse({ url: "https://example.com/story.mp4" });
    }
    if (url === "/api/avatar/syntheses") return jsonResponse([]);
    if (url === "/api/publish") {
      return jsonResponse({ page: { name: "Test Page" } });
    }
    if (url === "/api/schedule") {
      return jsonResponse({ id: 1 });
    }
    throw new Error(`Unexpected request: ${url} ${init?.method ?? "GET"}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("FileReader", class {
    result = "data:image/png;base64,aW1hZ2U=";
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL() {
      queueMicrotask(() => this.onload?.());
    }
  });
  vi.stubGlobal("Image", class {
    naturalWidth = 1;
    naturalHeight = 1;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => this.onload?.());
    }
  });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = createObjectURLMock;
    static revokeObjectURL = revokeObjectURLMock;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ComposePage voice-over settings", () => {
  it("loads the saved provider on mount and refreshes it on window focus", async () => {
    await openComposer();
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));

    await waitFor(() =>
      expect(screen.getByLabelText("Voice-over voice")).toHaveValue(
        "en-PH-RosaNeural",
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("voice-over-provider")).toHaveTextContent("azure");
    expect(screen.getByTestId("voice-over-configured")).toHaveTextContent("true");

    workspace = {
      ttsProvider: "assemblyai",
      ttsConfigured: true,
      assemblyAiVoiceIds: ["cloned-voice-id"],
    };
    fireEvent(window, new Event("focus"));

    await waitFor(() =>
      expect(screen.getByTestId("voice-over-provider")).toHaveTextContent(
        "assemblyai",
      ),
    );
    expect(screen.getByLabelText("Voice-over voice")).toHaveValue("aai-kyla");
    expect(screen.getByTestId("voice-over-speed")).toHaveTextContent("1");
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([url]) => url === "/api/workspace"),
      ).toHaveLength(2),
    );
    expect(fetchMock).toHaveBeenCalledWith("/api/workspace", { cache: "no-store" });
  });

  it("ignores stale responses from overlapping provider refreshes", async () => {
    await openComposer();
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );

    const older = deferredResponse();
    const newer = deferredResponse();
    queuedWorkspaceRequests.push(older.promise, newer.promise);
    fireEvent(window, new Event("focus"));
    fireEvent(window, new Event("focus"));

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([url]) => url === "/api/workspace"),
      ).toHaveLength(3),
    );
    expect(screen.getByTestId("voice-over-refreshing")).toHaveTextContent("true");

    await act(async () => {
      newer.resolve(
        jsonResponse({
          ttsProvider: "assemblyai",
          ttsConfigured: true,
          assemblyAiVoiceIds: ["new-cloned-voice"],
        }),
      );
      await newer.promise;
    });
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-provider")).toHaveTextContent(
        "assemblyai",
      ),
    );
    expect(screen.getByTestId("voice-over-refreshing")).toHaveTextContent("false");
    expect(screen.getByTestId("voice-over-cloned-voices")).toHaveTextContent(
      "new-cloned-voice",
    );
    expect(screen.getByLabelText("Voice-over voice")).toHaveValue("aai-kyla");

    await act(async () => {
      older.resolve(
        jsonResponse({
          ttsProvider: "azure",
          ttsConfigured: true,
          assemblyAiVoiceIds: ["stale-cloned-voice"],
        }),
      );
      await older.promise;
    });
    expect(screen.getByTestId("voice-over-provider")).toHaveTextContent(
      "assemblyai",
    );
    expect(screen.getByTestId("voice-over-cloned-voices")).toHaveTextContent(
      "new-cloned-voice",
    );
    expect(screen.getByLabelText("Voice-over voice")).toHaveValue("aai-kyla");
    expect(screen.getByTestId("voice-over-refreshing")).toHaveTextContent("false");
  });

  it("blocks voice-over generation during the initial settings load", async () => {
    const pending = deferredResponse();
    queuedWorkspaceRequests.push(pending.promise);
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft waiting for saved settings." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await attachImage();

    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("true");
    expect(screen.getByTestId("voice-over-refreshing")).toHaveTextContent("false");
    expect(generate).toBeDisabled();
    fireEvent.click(generate);
    expect(
      fetchMock.mock.calls.some(([url]) => url === "/api/tts"),
    ).toBe(false);

    await act(async () => {
      pending.resolve(jsonResponse(workspace));
      await pending.promise;
    });
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );
    expect(generate).toBeEnabled();
  });

  it("blocks voice-over generation while settings are refreshing", async () => {
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft that should wait for fresh settings." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );
    await attachImage();
    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    await waitFor(() => expect(generate).toBeEnabled());

    const pending = deferredResponse();
    queuedWorkspaceRequests.push(pending.promise);
    fireEvent(window, new Event("focus"));

    await waitFor(() =>
      expect(screen.getByTestId("voice-over-refreshing")).toHaveTextContent("true"),
    );
    expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false");
    expect(generate).toBeDisabled();
    expect(screen.getByLabelText("Voice-over voice")).toBeDisabled();
    fireEvent.click(generate);
    expect(
      fetchMock.mock.calls.some(([url]) => url === "/api/tts"),
    ).toBe(false);

    await act(async () => {
      pending.resolve(jsonResponse(workspace));
      await pending.promise;
    });
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-refreshing")).toHaveTextContent("false"),
    );
    expect(generate).toBeEnabled();
  });

  it("passes a provider load failure to the voice-over panel", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/items") {
        return jsonResponse({
          rows: [
            {
              id: 1,
              title: "Test story",
              summary: "A story for voice-over tests",
              link: "https://example.com/story",
              status: "pending",
              draft_id: null,
            },
          ],
        });
      }
      if (url === "/api/workspace") return jsonResponse({}, false);
      throw new Error(`Unexpected request: ${url}`);
    });
    await openComposer();
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));

    await waitFor(() =>
      expect(screen.getByTestId("voice-over-load-error")).toHaveTextContent(
        "Could not load the saved voice-over provider. Reopen Settings and try again.",
      ),
    );
    expect(screen.getByTestId("voice-over-configured")).toHaveTextContent("false");
    expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false");
  });

  it("keeps ready narration available while refreshing provider settings", async () => {
    await openComposer();
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );

    let resolveWorkspace!: (response: Response) => void;
    workspaceRequest = new Promise<Response>((resolve) => {
      resolveWorkspace = resolve;
    });
    fireEvent(window, new Event("focus"));

    expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false");
    expect(screen.getByTestId("voice-over-refreshing")).toHaveTextContent("true");
    expect(screen.getByTestId("voice-over-ready")).toHaveTextContent("false");
    expect(screen.getByRole("combobox", { name: "Voice-over voice" })).toBeDisabled();

    resolveWorkspace(jsonResponse(workspace));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([url]) => url === "/api/workspace"),
      ).toHaveLength(2),
    );
  });

  it("keeps voice-over and avatar voice selections independent", async () => {
    await openComposer();
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Voice-over voice")).toHaveValue(
        "en-PH-RosaNeural",
      ),
    );
    fireEvent.change(screen.getByLabelText("Voice-over voice"), {
      target: { value: "en-US-ChristopherNeural" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Talking avatar" }));
    expect(await screen.findByLabelText("Avatar voice")).toHaveValue(
      "en-PH-RosaNeural",
    );
    fireEvent.change(screen.getByLabelText("Avatar voice"), {
      target: { value: "en-PH-JamesNeural" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    expect(screen.getByLabelText("Voice-over voice")).toHaveValue(
      "en-US-ChristopherNeural",
    );
    fireEvent.click(screen.getByRole("button", { name: "Talking avatar" }));
    expect(screen.getByLabelText("Avatar voice")).toHaveValue("en-PH-JamesNeural");
  });

  it("generates AssemblyAI narration with the saved provider settings", async () => {
    workspace = {
      ttsProvider: "assemblyai",
      ttsConfigured: true,
      assemblyAiVoiceIds: ["cloned-voice-id"],
    };
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Read this **English** draft." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );
    fireEvent.change(screen.getByLabelText("Voice-over voice"), {
      target: { value: "cloned-voice-id" },
    });

    await attachImage();

    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);

    await waitFor(
      () =>
        expect(screen.getByTestId("voice-over-text")).toHaveTextContent(
          "Read this English draft.",
        ),
      { timeout: GENERATION_TIMEOUT_MS },
    );
    const request = fetchMock.mock.calls.find(([url]) => url === "/api/tts");
    expect(request).toBeDefined();
    expect(request![1]).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    expect(JSON.parse(String(request![1]?.body))).toEqual({
      text: "Read this English draft.",
      voiceId: "cloned-voice-id",
      speed: 1,
      language: "en",
      includeWordBoundaries: false,
    });
    expect(screen.getByTestId("voice-over-ready")).toHaveTextContent("true");
    expect(screen.getByTestId("voice-over-speed")).toHaveTextContent("1");

    workspace = {
      ttsProvider: "assemblyai",
      ttsConfigured: true,
      assemblyAiVoiceIds: [],
    };
    fireEvent(window, new Event("focus"));
    await waitFor(() =>
      expect(screen.getByLabelText("Voice-over voice")).toHaveValue("aai-kyla"),
    );
    expect(screen.getByTestId("voice-over-ready")).toHaveTextContent("false");

    workspace = {
      ttsProvider: "azure",
      ttsConfigured: true,
      assemblyAiVoiceIds: ["cloned-voice-id"],
    };
    fireEvent(window, new Event("focus"));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-provider")).toHaveTextContent("azure"),
    );
    expect(screen.getByTestId("voice-over-ready")).toHaveTextContent("false");
    expect(screen.getByLabelText("Voice-over voice")).toHaveValue(
      "en-PH-RosaNeural",
    );
    expect(
      screen.queryByRole("option", { name: "Cloned · cloned-voice-id" }),
    ).toBeNull();
  });

  it("marks narration stale and blocks publishing after the saved provider changes", async () => {
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft with ready narration." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );

    await attachImage();
    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    await waitFor(
      () =>
        expect(screen.getByTestId("voice-over-ready")).toHaveTextContent(
          "true",
        ),
      { timeout: GENERATION_TIMEOUT_MS },
    );
    expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();

    workspace = {
      ttsProvider: "assemblyai",
      ttsConfigured: true,
      assemblyAiVoiceIds: ["cloned-voice-id"],
    };
    fireEvent(window, new Event("focus"));

    await waitFor(() =>
      expect(screen.getByTestId("voice-over-provider")).toHaveTextContent(
        "assemblyai",
      ),
    );
    expect(screen.getByTestId("voice-over-ready")).toHaveTextContent("false");
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Schedule" })).toBeDisabled();
    expect(
      screen.getByText("Regenerate the voice-over for the updated draft or settings"),
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(([url]) => url === "/api/publish"),
    ).toBe(false);
  });

  it("does not interrupt narration baking when provider settings refresh", async () => {
    workspace = {
      ttsProvider: "assemblyai",
      ttsConfigured: true,
      assemblyAiVoiceIds: ["cloned-voice-id"],
    };
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft with ready narration." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );

    await attachImage();
    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    await waitFor(
      () =>
        expect(screen.getByTestId("voice-over-ready")).toHaveTextContent(
          "true",
        ),
      { timeout: GENERATION_TIMEOUT_MS },
    );

    let resolveWorkspace!: (response: Response) => void;
    workspaceRequest = new Promise<Response>((resolve) => {
      resolveWorkspace = resolve;
    });
    fireEvent(window, new Event("focus"));
    expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false");
    expect(screen.getByTestId("voice-over-refreshing")).toHaveTextContent("true");
    expect(screen.getByRole("button", { name: "Generate voice-over" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    resolveWorkspace(jsonResponse(workspace));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => url === "/api/publish"),
      ).toBe(true),
    );
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(revokeObjectURLMock).not.toHaveBeenCalledWith("blob:narration");
  });
});

describe("ComposePage read-original link", () => {
  it("links the loaded story's article from the draft header", async () => {
    await openComposer();
    const link = screen.getByRole("link", { name: /Read original/ });
    expect(link).toHaveAttribute("href", "https://example.com/story");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
  });
});

describe("ComposePage draft language", () => {
  it("syncs the language toggle to a saved Tagalog draft so regenerating keeps Tagalog", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/items") {
        return jsonResponse({
          rows: [
            {
              id: 1,
              title: "Test story",
              summary: "A story for voice-over tests",
              link: "https://example.com/story",
              status: "drafted",
              draft_id: 501,
            },
          ],
        });
      }
      if (url === "/api/drafts/501") {
        return jsonResponse({
          id: 501,
          news_item_id: 1,
          text: "Aalukin ng pamahalaan ang mga residente sa lalawigan para sa bagong programa. Sinabi ng opisyal na hindi pa ito kumpleto.",
          model: "google/gemma-4-31b-it:free",
          input_tokens: 120,
          output_tokens: 40,
          estimated_cost: 0,
          status: "drafted",
          correlation_id: "c-501",
          error_message: null,
          created_at: "2026-11-29T00:00:00Z",
        });
      }
      if (url === "/api/draft") {
        return jsonResponse({
          text: "Binago ng pamahalaan ang programa.",
          inputTokens: 130,
          outputTokens: 45,
          estimatedCost: 0,
        });
      }
      if (url === "/api/workspace") {
        const response = await workspaceResponse();
        workspaceRequest = null;
        return response;
      }
      if (url === "/api/tts") return audioResponse();
      if (url === "/api/avatar/syntheses") return jsonResponse([]);
      throw new Error(`Unexpected request: ${url} ${init?.method ?? "GET"}`);
    });

    await openComposer();
    const draftBox = screen.getByRole("textbox", { name: "Draft" });
    await waitFor(() =>
      expect((draftBox as HTMLTextAreaElement).value).toContain(
        "Aalukin ng pamahalaan",
      ),
    );

    // The toggle follows the draft's language, not the page default.
    expect(screen.getByRole("button", { name: "Tagalog" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === "/api/draft");
      expect(call).toBeDefined();
      expect(JSON.parse(String(call![1]?.body))).toMatchObject({
        newsItemId: 1,
        language: "tl",
      });
    });
  });
});

describe("ComposePage slideshow animation preset", () => {
  it("publishes multiple photos with the selected carousel preset", async () => {
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the carousel." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );

    // The picker is gated to several photos plus an active narration mode.
    expect(
      screen.queryByRole("region", { name: "Slideshow animation" }),
    ).toBeNull();
    await attachImage(2);
    expect(
      screen.getByRole("region", { name: "Slideshow animation" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Carousel" }));

    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    await waitFor(
      () =>
        expect(screen.getByTestId("voice-over-ready")).toHaveTextContent(
          "true",
        ),
      { timeout: GENERATION_TIMEOUT_MS },
    );

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(bakeAndFinalizeNarratedSlideshow).toHaveBeenCalled(),
    );
    expect(bakeAndFinalizeNarratedSlideshow).toHaveBeenCalledWith(
      expect.objectContaining({ presetId: "carousel" }),
    );
  });

  it("bakes a looping slideshow when the photos can't carry the narration", async () => {
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the loop." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );

    await attachImage(2);
    fireEvent.click(screen.getByRole("button", { name: "Carousel" }));
    const loopSwitch = screen.getByRole("switch", { name: "Loop the photos" });
    expect(loopSwitch).toHaveAttribute("aria-checked", "false");
    fireEvent.click(loopSwitch);
    expect(loopSwitch).toHaveAttribute("aria-checked", "true");

    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    await waitFor(
      () =>
        expect(screen.getByTestId("voice-over-ready")).toHaveTextContent(
          "true",
        ),
      { timeout: GENERATION_TIMEOUT_MS },
    );

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(bakeAndFinalizeNarratedSlideshow).toHaveBeenCalled(),
    );
    expect(bakeAndFinalizeNarratedSlideshow).toHaveBeenCalledWith(
      expect.objectContaining({ presetId: "carousel", loopPhotos: true }),
    );
  });

  it("previews and bakes timed video subtitles with the selected Reels style", async () => {
    vi.mocked(bakeAndFinalizeVideo).mockResolvedValue(
      new File(["baked"], "narrated-video.mp4", { type: "video/mp4" }),
    );
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/items") {
        return jsonResponse({
          rows: [{ id: 1, title: "Test story", status: "pending", draft_id: null }],
        });
      }
      if (url === "/api/workspace") return jsonResponse(workspace);
      if (url === "/api/tts") return timedAudioResponse();
      if (url.startsWith("/api/stage/")) {
        return jsonResponse({ url: "https://example.com/story.mp4" });
      }
      if (url === "/api/publish") return jsonResponse({ page: { name: "Test Page" } });
      throw new Error(`Unexpected request: ${url}`);
    });

    await openComposer();
    fireEvent.click(screen.getByRole("button", { name: "Attach video" }));
    await generateTimedVoiceOver();
    fireEvent.change(screen.getByRole("combobox", { name: /Subtitle animation/ }), {
      target: { value: "wave" },
    });

    await waitFor(() => {
      const last = overlayProps.at(-1)!;
      expect(last.captionStyleId).toBe("wave");
      expect((last.audioRef as { current: unknown }).current).toBeInstanceOf(
        HTMLAudioElement,
      );
      expect(last.captionCues).toHaveLength(2);
    });
    expect(screen.getByLabelText("Narration preview audio")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(bakeAndFinalizeVideo).toHaveBeenCalled());
    expect(bakeAndFinalizeVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        narration: expect.any(Blob),
        captionStyleId: "wave",
        captionCues: [
          expect.objectContaining({ startMs: 0, endMs: 1100 }),
          expect.objectContaining({ startMs: 1100, endMs: 1500 }),
        ],
      }),
    );
  });

  it("keeps narration playing across re-renders and pauses the video when the panel player starts", async () => {
    await openComposer();
    fireEvent.click(screen.getByRole("button", { name: "Attach video" }));
    await generateTimedVoiceOver();

    const audio = (await screen.findByLabelText(
      "Narration preview audio",
    )) as HTMLAudioElement;
    const video = document.querySelector("video")!;
    // Own instance mocks: the prototype-level `play`/`pause` spies are already
    // registered in beforeEach, so an instance `spyOn` only re-registers those
    // and per-element call counts collapse into one shared mock.
    const audioPlay = vi.fn(() => Promise.resolve());
    const audioPause = vi.fn();
    const videoPause = vi.fn();
    Object.defineProperty(audio, "play", {
      configurable: true,
      value: audioPlay,
    });
    Object.defineProperty(audio, "pause", {
      configurable: true,
      value: audioPause,
    });
    Object.defineProperty(video, "pause", {
      configurable: true,
      value: videoPause,
    });

    // Start video playback: the sync effect seeks and plays the hidden audio.
    fireEvent.play(video);
    await waitFor(() => expect(audioPlay).toHaveBeenCalled());
    const playsAfterStart = audioPlay.mock.calls.length;

    // A compose re-render (e.g. the caption style change) must not toggle the
    // narration ref null→element: that churn pauses audio mid-playback while
    // the video keeps going and the captions freeze.
    fireEvent.change(screen.getByRole("combobox", { name: /Subtitle animation/ }), {
      target: { value: "typewriter" },
    });
    await waitFor(() =>
      expect(overlayProps.at(-1)!.captionStyleId).toBe("typewriter"),
    );
    expect(audioPause).not.toHaveBeenCalled();
    expect(audioPlay.mock.calls.length).toBe(playsAfterStart);

    // The visible VoiceOverPanel player plays the same narration URL: starting
    // it pauses the hidden audio AND the paired video, so captions stop too.
    fireEvent.play(screen.getByTestId("voice-over-preview"));
    await waitFor(() => expect(videoPause).toHaveBeenCalled());
    expect(audioPlay.mock.calls.length).toBe(playsAfterStart);
  });

  it("keeps narration playing when the original-volume slider moves mid-playback", async () => {
    await openComposer();
    fireEvent.click(screen.getByRole("button", { name: "Attach video" }));
    await generateTimedVoiceOver();

    const audio = (await screen.findByLabelText(
      "Narration preview audio",
    )) as HTMLAudioElement;
    const video = document.querySelector("video")!;
    const audioPlay = vi.fn(() => Promise.resolve());
    const audioPause = vi.fn();
    Object.defineProperty(audio, "play", {
      configurable: true,
      value: audioPlay,
    });
    Object.defineProperty(audio, "pause", {
      configurable: true,
      value: audioPause,
    });

    fireEvent.play(video);
    await waitFor(() => expect(audioPlay).toHaveBeenCalled());
    expect(video.volume).toBeCloseTo(0.25);

    // Moving the slider updates the video's volume but must not tear down the
    // narration listeners: the old cleanup paused the audio mid-playback while
    // the video kept playing, freezing the captions at the slider's frame.
    fireEvent.click(
      screen.getByRole("button", { name: "Raise original volume" }),
    );
    await waitFor(() => expect(video.volume).toBeCloseTo(0.75));
    expect(audioPause).not.toHaveBeenCalled();

    // The listeners are still attached: pausing the video pauses narration.
    fireEvent.pause(video);
    expect(audioPause).toHaveBeenCalledTimes(1);
  });

  it("omits disabled subtitles from the narrated photo bake", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/items") {
        return jsonResponse({
          rows: [{ id: 1, title: "Test story", status: "pending", draft_id: null }],
        });
      }
      if (url === "/api/workspace") return jsonResponse(workspace);
      if (url === "/api/tts") return timedAudioResponse();
      if (url === "/api/publish") return jsonResponse({ page: { name: "Test Page" } });
      throw new Error(`Unexpected request: ${url}`);
    });
    await openComposer();
    await attachImage(2);
    await generateTimedVoiceOver();
    fireEvent.change(screen.getByRole("combobox", { name: /Subtitle animation/ }), {
      target: { value: "typewriter" },
    });
    fireEvent.click(screen.getByRole("switch", { name: /Animated subtitles/ }));

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(bakeAndFinalizeNarratedSlideshow).toHaveBeenCalled(),
    );
    expect(bakeAndFinalizeNarratedSlideshow).toHaveBeenCalledWith(
      expect.objectContaining({ captionCues: [], captionStyleId: "typewriter" }),
    );
    expect(screen.queryByRole("combobox", { name: /Subtitle animation/ })).toBeNull();
  });

  it("swaps the photo grid for the live slideshow once narration is ready", async () => {
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the preview." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );

    await attachImage(2);
    // Still photos publish as-is until narration exists, so the rail keeps the
    // photo grid — the canvas preview only stands in for the baked video.
    expect(screen.queryByLabelText("Slideshow video preview")).toBeNull();

    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    await waitFor(
      () =>
        expect(screen.getByTestId("voice-over-ready")).toHaveTextContent(
          "true",
        ),
      { timeout: GENERATION_TIMEOUT_MS },
    );

    expect(
      await screen.findByLabelText("Slideshow video preview"),
    ).toBeInTheDocument();
  });
});
