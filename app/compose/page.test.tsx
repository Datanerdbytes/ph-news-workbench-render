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
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { TtsProviderId } from "@/lib/tts/providers";
import type { TtsVoiceId } from "@/lib/tts/voices";
import { bakeAndFinalizeVideo } from "@/lib/videos/bake";
import { bakeAndFinalizeNarratedSlideshow } from "@/lib/videos/slideshow";
import { stripAudioInBrowser } from "@/lib/reels/browser-normalize";
import { stageUpload } from "@/lib/stage-client";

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
  FilePicker: ({
    id,
    onPick,
  }: {
    id: string;
    onPick: (file: File | null) => void;
  }) => (
    <input
      id={id}
      type="file"
      accept="video/mp4,video/quicktime"
      onChange={(event) => onPick(event.target.files?.[0] ?? null)}
    />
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
  AvatarOverlayEditor: ({
    onDownload,
    disabled,
  }: {
    onDownload: () => Promise<void>;
    disabled: boolean;
  }) => (
    <>
      <output data-testid="avatar-editor-locked">{String(disabled)}</output>
      <button type="button" onClick={() => void onDownload()} disabled={disabled}>
        Download avatar overlay
      </button>
    </>
  ),
}));
vi.mock("@/components/videos/video-animation-picker", () => ({
  VideoAnimationPicker: ({
    onSelect,
  }: {
    onSelect: (slot: "start" | "middle" | "end", presetId: string | null) => void;
  }) => (
    <button type="button" onClick={() => onSelect("start", "cinema-title")}>
      Add test animation
    </button>
  ),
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
vi.mock("@/lib/videos/bake", () => ({ bakeAndFinalizeVideo: vi.fn(), pickMimeType: vi.fn(() => 'video/mp4') }));
vi.mock("@/components/compose/video-editor/video-editor", () => ({
  default: ({
    open,
    onChange,
    timeline,
    frame,
    onFrameChange,
    onExport,
    onPublishYouTube,
    onPublishFacebook,
  }: {
    open: boolean;
    onChange: (next: import("@/lib/videos/edits").EditorTimeline) => void;
    timeline: import("@/lib/videos/edits").EditorTimeline;
    frame?: import("@/lib/videos/frame").VideoFrame;
    onFrameChange?: (next: import("@/lib/videos/frame").VideoFrame) => void;
    onExport?: () => void;
    onPublishYouTube?: () => void;
    onPublishFacebook?: () => void;
  }) =>
    open ? (
      <>
        {onPublishFacebook ? (
          <button type="button" onClick={onPublishFacebook}>
            Publish to Facebook
          </button>
        ) : null}
        {onPublishYouTube ? (
          <button type="button" onClick={onPublishYouTube}>
            Publish to YouTube
          </button>
        ) : null}
        <button
          type="button"
          onClick={() =>
            onChange({
              ...timeline,
              bRoll: [
                {
                  id: "b-test",
                  file: new File(["x"], "b.mp4", { type: "video/mp4" }),
                  previewUrl: "blob:b-test",
                  sourceStartSec: 0,
                  timelineStartSec: 0,
                  durationSec: 1,
                },
              ],
            })
          }
        >
          Add test B-roll
        </button>
        <button
          type="button"
          onClick={() =>
            onChange({
              ...timeline,
              // Split-only edit: no trim, no B-roll, just two A-roll segments.
              aRoll: {
                trim: null,
                segments: [
                  { id: "a", startSec: 0, endSec: 2 },
                  { id: "b", startSec: 4, endSec: 6 },
                ],
              },
            })
          }
        >
          Add test segments
        </button>
        <button
          type="button"
          onClick={() =>
            onFrameChange?.({ ...(frame ?? { presetId: "16:9", fit: "fit" }), presetId: "9:16" })
          }
        >
          Choose portrait frame
        </button>
        <button
          type="button"
          onClick={() => onExport?.()}
        >
          Export MP4
        </button>
      </>
    ) : null,
}));
vi.mock("@/lib/reels/browser-normalize", () => ({
  stripAudioInBrowser: vi.fn().mockResolvedValue(
    new File(["muted video"], "story.mp4", { type: "video/mp4" }),
  ),
}));
vi.mock("@/lib/videos/slideshow", () => ({
  bakeAndFinalizeNarratedSlideshow: vi.fn().mockResolvedValue(
    new File(["video"], "narration.mp4", { type: "video/mp4" }),
  ),
}));
vi.mock("@/lib/videos/avatar-video", () => ({
  flattenTransparentAvatar: vi.fn(),
}));
const { downloadMock } = vi.hoisted(() => ({ downloadMock: vi.fn() }));
vi.mock("@/lib/videos/download", () => ({ downloadVideoFile: downloadMock }));
const { videoDraftRestoreMock, savedDraftMock, applySavedDraftMock } = vi.hoisted(() => ({
  videoDraftRestoreMock: vi.fn(),
  savedDraftMock: vi.fn(() => null as unknown),
  applySavedDraftMock: vi.fn(),
}));
vi.mock("@/lib/videos/use-video-project-draft", () => ({
  useVideoProjectDraft: (options: {
    onRestore: (draft: unknown) => void;
    canRestore: () => boolean;
  }) => {
    // Capture the wiring so tests can drive a restore offer.
    videoDraftRestoreMock(options);
    return {
      saveNow: vi.fn(),
      clearDraft: vi.fn(),
      restoreSettled: true,
      savedDraft: savedDraftMock(),
      applySavedDraft: applySavedDraftMock,
    };
  },
}));
const { youtubeConnMock, instagramConnMock } = vi.hoisted(() => ({
  youtubeConnMock: vi.fn(),
  instagramConnMock: vi.fn(),
}));
vi.mock("@/components/youtube-connection", () => ({
  useYouTubeConnection: () => youtubeConnMock(),
}));
vi.mock("@/components/instagram-connection", () => ({
  useInstagramConnection: () => instagramConnMock(),
}));
vi.mock("@/lib/stage-client", () => ({
  stageUpload: vi.fn().mockResolvedValue({ url: "https://example.com/narration.mp4" }),
}));
vi.mock("@/lib/blob-cleanup", () => ({ deleteStagedBlob: vi.fn() }));
const { toastMock } = vi.hoisted(() => ({
  toastMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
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
    job,
    voiceId,
    speed,
    onVoiceChange,
    onGenerate,
  }: {
    job: { id: string } | null;
    voiceId: TtsVoiceId;
    speed: number;
    onVoiceChange: (voiceId: TtsVoiceId) => void;
    onGenerate: () => void;
  }) => (
    <section aria-label="Talking avatar panel">
      <output data-testid="avatar-job-id">{job?.id ?? ""}</output>
      <output data-testid="avatar-speed">{speed}</output>
      <button type="button" onClick={onGenerate}>
        Generate avatar
      </button>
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
let synthesesList: unknown[] = [];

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

function readyAvatarResponse() {
  return jsonResponse({
    id: "avatar-1",
    avatarId: "meg-formal",
    voiceId: "en-PH-RosaNeural",
    speed: 1,
    text: "A draft for the overlay download.",
    status: "completed",
    statusMessage: "",
    progress: 1,
    videoUrl: "https://example.com/avatar.mp4",
    outputFormat: "mp4",
    hasAlpha: false,
    durationSeconds: 1,
    error: null,
    publishState: "ready",
    createdAt: "2026-12-12T00:00:00.000Z",
    updatedAt: "2026-12-12T00:00:00.000Z",
  });
}

async function prepareAvatarDownload() {
  await openComposer();
  fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
    target: { value: "A draft for the overlay download." },
  });
  await attachImage();
  fireEvent.click(screen.getByRole("button", { name: "Talking avatar" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Talking avatar" })).toHaveAttribute(
      "aria-pressed",
      "true",
    ),
  );
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          url === "/api/avatar/syntheses" &&
          (init as RequestInit | undefined)?.method !== "POST",
      ).length,
    ).toBeGreaterThan(0),
  );
  fireEvent.click(screen.getByRole("button", { name: "Generate avatar" }));
  await waitFor(
    () =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            url === "/api/avatar/syntheses" &&
            (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true),
    { timeout: GENERATION_TIMEOUT_MS },
  );
  // The overlay editor lives in the collapsed-by-default Avatar section.
  fireEvent.click(screen.getByRole("button", { name: /Avatar overlay/ }));
  return screen.findByRole("button", { name: "Download avatar overlay" });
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
  // The story-load effect clears media right after that first paint. Let it
  // land so a clip attached by the test cannot be cleared underneath.
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  youtubeConnMock.mockReturnValue({
    loading: false,
    connecting: false,
    refreshing: false,
    configured: true,
    connected: false,
    unreachable: false,
    account: null,
    connect: vi.fn(),
    refresh: vi.fn(),
  });
  instagramConnMock.mockReturnValue({
    loading: false,
    connecting: false,
    configured: true,
    connected: false,
    unreachable: false,
    ig: null,
    scopes: [],
    pageId: null,
    reason: null,
    detail: null,
    connect: vi.fn(),
    refresh: vi.fn(),
  });
  overlayProps.length = 0;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.stubGlobal("AudioContext", undefined);
  vi.mocked(stripAudioInBrowser).mockResolvedValue(
    new File(["muted video"], "story.mp4", { type: "video/mp4" }),
  );
  vi.mocked(stageUpload).mockResolvedValue({
    url: "https://example.com/narration.mp4",
    pathname: "compose/narration.mp4",
    contentType: "video/mp4",
  });
  workspace = {
    ttsProvider: "azure",
    ttsConfigured: true,
    assemblyAiVoiceIds: [],
  };
  workspaceRequest = null;
  queuedWorkspaceRequests = [];
  synthesesList = [];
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
    if (url === "/api/avatar/syntheses" && init?.method === "POST") {
      return readyAvatarResponse();
    }
    if (url === "/api/avatar/syntheses") return jsonResponse(synthesesList);
    if (url === "/api/publish") {
      return jsonResponse({ page: { name: "Test Page" } });
    }
    if (url === "/api/schedule") {
      return jsonResponse({ id: 1 });
    }
    if (url === "/api/youtube/videos" && init?.method === "POST") {
      return jsonResponse({
        id: "yt1",
        permalink: "https://youtu.be/yt1",
        account: { id: "UC1", name: "Neural-Verse" },
      });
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

async function attachVideo() {
  const file = new File(["video"], "story.mp4", { type: "video/mp4" });
  // The story-load effect clears attachments once the selected story
  // settles. If a loaded worker lets this query run before that effect
  // flushes, the clip is reset; attach again now that the composer is quiet.
  let attached = false;
  for (let attempt = 0; attempt < 2 && !attached; attempt += 1) {
    const input = document.querySelector<HTMLInputElement>("#compose-video");
    expect(input).not.toBeNull();
    fireEvent.change(input!, { target: { files: [file] } });
    attached = await screen
      .findByRole("switch", { name: "Mute audio" }, { timeout: 5_000 })
      .then(
        () => true,
        () => false,
      );
  }
  expect(attached).toBe(true);
  await waitFor(
    () => expect(screen.getByText("Video ready")).toBeInTheDocument(),
    { timeout: 5_000 },
  );
  return file;
}

describe("ComposePage mute audio", () => {
  // Staging these clips is synchronous work, but a starved CI worker can
  // stretch a render past the 5s default. Nothing here waits on the clock.
  beforeAll(() => vi.setConfig({ testTimeout: 20_000 }));
  afterAll(() => vi.resetConfig());

  it("restores a pasted script after refresh without saving a draft", async () => {
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "My pasted script survives refresh." },
    });
    // Debounced autosave lands in localStorage under the story's key.
    await waitFor(() =>
      expect(window.localStorage.getItem("ph-draft-text:1")).toContain(
        "My pasted script survives refresh.",
      ),
    );

    cleanup();
    await openComposer();

    await waitFor(() =>
      expect(
        (screen.getByRole("textbox", { name: "Draft" }) as HTMLTextAreaElement).value,
      ).toBe("My pasted script survives refresh."),
    );
  });

  it("publishes the composed video to YouTube from the editor", async () => {
    youtubeConnMock.mockReturnValue({
      loading: false,
      connecting: false,
      refreshing: false,
      configured: true,
      connected: true,
      unreachable: false,
      account: { id: "UC1", name: "Neural-Verse" },
      connect: vi.fn(),
      refresh: vi.fn(),
    });
    await openComposer();
    await attachVideo();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A script line for YouTube." },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);

    // The publish action lives in the Video Editor (where the final edited
    // video is previewed), so open it first — stubbing the preview
    // duration the editor's open gate needs, as the other editor tests do.
    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Publish to YouTube" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/youtube/videos",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = fetchMock.mock.calls.find(
      ([url]) => String(url) === "/api/youtube/videos",
    )!;
    const body = JSON.parse(String((call[1] as RequestInit).body)) as Record<
      string,
      unknown
    >;
    expect(body).toMatchObject({
      privacyStatus: "private",
      madeForKids: false,
      description: "A script line for YouTube.",
    });
    expect(typeof body.title).toBe("string");
    expect((body.title as string).length).toBeGreaterThan(0);
    expect(typeof body.videoUrl).toBe("string");
  });

  it("collapses the avatar overlay section by default", async () => {
    await openComposer();
    fireEvent.click(screen.getByRole("button", { name: "Talking avatar" }));

    const toggle = screen.getByRole("button", { name: /Avatar overlay/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText(/Generate the avatar video in Script/)).not.toBeVisible();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText(/Generate the avatar video in Script/),
    ).toBeVisible();
  });

  it("collapses the script section on toggle", async () => {
    await openComposer();
    const toggle = screen.getByRole("button", { name: /Script & narration/ });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(toggle);
    expect(screen.queryByRole("textbox", { name: "Draft" })).toBeNull();
  });

  it("publishes to YouTube after a draft restore without re-attaching", async () => {
    synthesesList = [
      {
        id: "avatar-1",
        avatarId: "meg-formal",
        voiceId: "en-PH-RosaNeural",
        speed: 1,
        text: "Restore and publish.",
        status: "completed",
        statusMessage: "",
        progress: 1,
        videoUrl: "https://example.com/avatar.mp4",
        outputFormat: "mp4",
        hasAlpha: true,
        durationSeconds: 5,
        error: null,
        publishState: "ready",
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
    ];
    youtubeConnMock.mockReturnValue({
      loading: false,
      connecting: false,
      refreshing: false,
      configured: true,
      connected: true,
      unreachable: false,
      account: { id: "UC1", name: "Neural-Verse" },
      scopes: ["https://www.googleapis.com/auth/youtube.upload"],
      hasRefresh: true,
      tokenExpiresAt: null,
      connectedAt: null,
      connect: vi.fn(),
      refresh: vi.fn(),
    });
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Restore and publish." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Talking avatar" }));
    // Wait until the ready job has landed and avatarReady is true.
    await waitFor(() =>
      expect(
        screen.getByTestId("avatar-job-id").textContent,
      ).toBe("avatar-1"),
    );

    // Restore a draft carrying a video file — no attach in this session,
    // so the staged videoUrl state starts null (the refresh case).
    const call = videoDraftRestoreMock.mock.calls.at(-1)![0] as {
      onRestore: (draft: unknown) => void;
    };
    act(() => {
      call.onRestore({
        version: 1,
        videoFile: new File(["v"], "restored.mp4", { type: "video/mp4" }),
        timeline: {
          aRoll: { trim: null, segments: undefined },
          bRoll: [],
          texts: [],
        },
        savedAt: Date.now(),
      });
    });
    vi.mocked(bakeAndFinalizeVideo).mockResolvedValue(
      new File(["v"], "avatar.mp4", { type: "video/mp4" }),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);

    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    // The restore re-stages the video, which briefly disables Edit video.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video/ })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Publish to YouTube" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/youtube/videos",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it("publishes the composed video to Facebook from the editor", async () => {
    await openComposer();
    await attachVideo();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A script line for Facebook." },
    });

    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video/ })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Publish to Facebook" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/publish",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = fetchMock.mock.calls.find(
      ([url]) => String(url) === "/api/publish",
    )!;
    const body = JSON.parse(String((call[1] as RequestInit).body)) as Record<
      string,
      unknown
    >;
    expect(body.message).toBe("A script line for Facebook.");
    expect(typeof body.videoUrl).toBe("string");
    expect(body.format).toBe("video");
  });

  it("publishes a portrait-frame video to Facebook as a Reel", async () => {
    await openComposer();
    await attachVideo();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A script line for a Reel." },
    });

    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video/ })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Choose portrait frame" }));
    fireEvent.click(await screen.findByRole("button", { name: "Publish to Facebook" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/publish",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const call = fetchMock.mock.calls.find(
      ([url]) => String(url) === "/api/publish",
    )!;
    const body = JSON.parse(String((call[1] as RequestInit).body)) as Record<
      string,
      unknown
    >;
    expect(body.format).toBe("reel");
    expect(body.message).toBe("A script line for a Reel.");
    expect(typeof body.videoUrl).toBe("string");
  });

  async function publishDraft() {
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the muted video." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(stripAudioInBrowser).toHaveBeenCalled());
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(true),
    );
  }

  function draftAndPublish() {
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the muted video." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
  }

  it("fails closed when B-roll edits exist but the preview is unavailable (no-preview early path)", async () => {
    await openComposer();
    await attachVideo();
    // jsdom never loads video metadata; stub a finite duration so the editor
    // (gated on aRollDuration > 0) opens.
    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    // Open the editor and inject a B-roll clip via the mocked VideoEditor.
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add test B-roll" }));
    // The edited label confirms the timeline now carries B-roll edits.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video \(edited\)/ })).toBeInTheDocument(),
    );
    // Kill the preview so the no-preview early path is taken on publish.
    fireEvent.error(document.querySelector("video")!);

    draftAndPublish();

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Publish failed",
        expect.objectContaining({
          description: expect.stringContaining("video preview is unavailable"),
        }),
      ),
    );
    // Must never post the original unedited video.
    expect(bakeAndFinalizeVideo).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(false);
  });

  it("restores a saved video project when the composer is empty", async () => {
    await openComposer();
    // Drive the captured restore callback with a draft.
    const call = videoDraftRestoreMock.mock.calls.at(-1)![0] as {
      onRestore: (draft: {
        version: number;
        videoFile: File;
        timeline: { aRoll: unknown; bRoll: unknown[]; texts: unknown[] };
        savedAt: number;
      }) => void;
    };
    const file = new File(["restored"], "restored.mp4", { type: "video/mp4" });
    act(() => {
      call.onRestore({
        version: 1,
        videoFile: file,
        timeline: {
          aRoll: { trim: null, segments: undefined },
          bRoll: [{
            id: "b-restored", file: new File(["b"], "b.mp4", { type: "video/mp4" }),
            sourceStartSec: 0, timelineStartSec: 0, durationSec: 1,
          }],
          texts: [
            {
              id: "t-restored",
              text: "Restored caption",
              startSec: 0,
              endSec: 2,
              x: 0.5,
              y: 0.5,
              fontScale: 0.05,
              color: "#ffffff",
            },
          ],
        },
        savedAt: Date.now(),
      });
    });
    // The restored video attaches and the restored edits mark it edited.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video \(edited\)/ })).toBeInTheDocument(),
    );
    const restoredTimeline = videoDraftRestoreMock.mock.calls.at(-1)![0].timeline;
    expect(restoredTimeline.bRoll[0].previewUrl).toMatch(/^blob:/);
    expect(toastMock.info).toHaveBeenCalledWith(
      "Restored your video edits",
      expect.objectContaining({ description: expect.stringContaining("Recovered") }),
    );
  });

  it("restores the avatar session from a saved draft (mode, voice, speed)", async () => {
    await openComposer();
    const call = videoDraftRestoreMock.mock.calls.at(-1)![0] as {
      onRestore: (draft: unknown) => void;
    };
    const file = new File(["restored"], "restored.mp4", { type: "video/mp4" });
    act(() => {
      call.onRestore({
        version: 1,
        videoFile: file,
        timeline: {
          aRoll: { trim: null, segments: undefined },
          bRoll: [],
          texts: [
            {
              id: "t-restored",
              text: "Restored caption",
              startSec: 0,
              endSec: 2,
              x: 0.5,
              y: 0.5,
              fontScale: 0.05,
              color: "#ffffff",
            },
          ],
        },
        avatarSession: {
          avatarId: "meg-formal",
          voiceId: "en-PH-JamesNeural",
          speed: 1.5,
          transparent: true,
        },
        savedAt: Date.now(),
      });
    });
    // Avatar mode is back on (the mocked panel only renders in that mode),
    // carrying the saved speed/voice instead of the defaults.
    const panel = await screen.findByLabelText("Talking avatar panel");
    expect(panel.querySelector('[data-testid="avatar-speed"]')?.textContent).toBe("1.5");
    expect(
      (panel.querySelector("select") as HTMLSelectElement | null)?.value,
    ).toBe("en-PH-JamesNeural");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video \(edited\)/ })).toBeInTheDocument(),
    );
  });

  it("resurrects the avatar from a legacy draft without a saved session", async () => {
    synthesesList = [
      {
        id: "avatar-1",
        avatarId: "meg-formal",
        voiceId: "en-PH-JamesNeural",
        speed: 1.5,
        text: "Restore my avatar please.",
        status: "completed",
        statusMessage: "",
        progress: 1,
        videoUrl: "https://example.com/avatar.mp4",
        outputFormat: "mp4",
        hasAlpha: true,
        durationSeconds: 5,
        error: null,
        publishState: "ready",
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
    ];
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Restore my avatar please." },
    });
    const call = videoDraftRestoreMock.mock.calls.at(-1)![0] as {
      onRestore: (draft: unknown) => void;
    };
    const file = new File(["restored"], "restored.mp4", { type: "video/mp4" });
    act(() => {
      call.onRestore({
        version: 1,
        videoFile: file,
        timeline: {
          aRoll: { trim: null, segments: undefined },
          bRoll: [],
          texts: [],
        },
        savedAt: Date.now(),
      });
    });

    // No avatarSession in this draft: the ready server job whose script
    // matches the composer text is re-applied (mode + selections).
    const panel = await screen.findByLabelText("Talking avatar panel");
    expect(panel.querySelector('[data-testid="avatar-speed"]')?.textContent).toBe("1.5");
    expect(
      (panel.querySelector("select") as HTMLSelectElement | null)?.value,
    ).toBe("en-PH-JamesNeural");
  });

  it("syncs avatar selections from the ready job when Avatar mode is chosen", async () => {
    synthesesList = [
      {
        id: "avatar-1",
        avatarId: "meg-formal",
        voiceId: "en-PH-JamesNeural",
        speed: 1.5,
        text: "Sync selections on switch.",
        status: "completed",
        statusMessage: "",
        progress: 1,
        videoUrl: "https://example.com/avatar.mp4",
        outputFormat: "mp4",
        hasAlpha: true,
        durationSeconds: 5,
        error: null,
        publishState: "ready",
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
    ];
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Sync selections on switch." },
    });

    fireEvent.click(screen.getByRole("button", { name: "Talking avatar" }));

    const panel = await screen.findByLabelText("Talking avatar panel");
    await waitFor(() =>
      expect(panel.querySelector('[data-testid="avatar-speed"]')?.textContent).toBe("1.5"),
    );
    expect(
      (panel.querySelector("select") as HTMLSelectElement | null)?.value,
    ).toBe("en-PH-JamesNeural");
  });

  it("resurrects a published avatar job when Avatar mode is chosen", async () => {
    synthesesList = [
      {
        id: "avatar-published",
        avatarId: "meg-formal",
        voiceId: "en-PH-JamesNeural",
        speed: 1.5,
        text: "Reuse my published avatar.",
        status: "completed",
        statusMessage: "",
        progress: 1,
        videoUrl: "https://example.com/avatar.mp4",
        outputFormat: "mp4",
        hasAlpha: true,
        durationSeconds: 5,
        error: null,
        publishState: "published",
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
    ];
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Reuse my published avatar." },
    });

    fireEvent.click(screen.getByRole("button", { name: "Talking avatar" }));

    const panel = await screen.findByLabelText("Talking avatar panel");
    await waitFor(() =>
      expect(panel.querySelector('[data-testid="avatar-speed"]')?.textContent).toBe("1.5"),
    );
  });

  it("resurrects a published avatar for a legacy draft when the script matches", async () => {
    synthesesList = [
      {
        id: "avatar-published",
        avatarId: "meg-formal",
        voiceId: "en-PH-JamesNeural",
        speed: 1.5,
        text: "Legacy published avatar.",
        status: "completed",
        statusMessage: "",
        progress: 1,
        videoUrl: "https://example.com/avatar.mp4",
        outputFormat: "mp4",
        hasAlpha: true,
        durationSeconds: 5,
        error: null,
        publishState: "published",
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
    ];
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Legacy published avatar." },
    });
    const call = videoDraftRestoreMock.mock.calls.at(-1)![0] as {
      onRestore: (draft: unknown) => void;
    };
    act(() => {
      call.onRestore({
        version: 1,
        videoFile: new File(["restored"], "restored.mp4", { type: "video/mp4" }),
        timeline: {
          aRoll: { trim: null, segments: undefined },
          bRoll: [],
          texts: [],
        },
        savedAt: Date.now(),
      });
    });

    const panel = await screen.findByLabelText("Talking avatar panel");
    await waitFor(() =>
      expect(panel.querySelector('[data-testid="avatar-speed"]')?.textContent).toBe("1.5"),
    );
  });

  it("resurrects a published avatar when the script text arrives after the draft", async () => {
    synthesesList = [
      {
        id: "avatar-published",
        avatarId: "meg-formal",
        voiceId: "en-PH-JamesNeural",
        speed: 1.5,
        text: "Text arrives late.",
        status: "completed",
        statusMessage: "",
        progress: 1,
        videoUrl: "https://example.com/avatar.mp4",
        outputFormat: "mp4",
        hasAlpha: true,
        durationSeconds: 5,
        error: null,
        publishState: "published",
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
    ];
    await openComposer();
    // Restore FIRST (draft text still the story's default), then set the
    // composer text to the job's script — the refresh must be retried
    // once the text lands, or the published job is missed forever.
    const call = videoDraftRestoreMock.mock.calls.at(-1)![0] as {
      onRestore: (draft: unknown) => void;
    };
    act(() => {
      call.onRestore({
        version: 1,
        videoFile: new File(["restored"], "restored.mp4", { type: "video/mp4" }),
        timeline: {
          aRoll: { trim: null, segments: undefined },
          bRoll: [],
          texts: [],
        },
        savedAt: Date.now(),
      });
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Text arrives late." },
    });

    const panel = await screen.findByLabelText(
      "Talking avatar panel",
      {},
      { timeout: 3000 },
    );
    await waitFor(() =>
      expect(panel.querySelector('[data-testid="avatar-speed"]')?.textContent).toBe("1.5"),
    );
  });

  it("fetches the avatar job when the script text lands after a session restore", async () => {
    synthesesList = [
      {
        id: "avatar-published",
        avatarId: "meg-formal",
        voiceId: "en-PH-JamesNeural",
        speed: 1.5,
        text: "Session job arrives late.",
        status: "completed",
        statusMessage: "",
        progress: 1,
        videoUrl: "https://example.com/avatar.mp4",
        outputFormat: "mp4",
        hasAlpha: true,
        durationSeconds: 5,
        error: null,
        publishState: "published",
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
    ];
    await openComposer();
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "" },
    });
    const call = videoDraftRestoreMock.mock.calls.at(-1)![0] as {
      onRestore: (draft: unknown) => void;
    };
    act(() => {
      call.onRestore({
        version: 1,
        videoFile: new File(["restored"], "restored.mp4", { type: "video/mp4" }),
        timeline: {
          aRoll: { trim: null, segments: undefined },
          bRoll: [],
          texts: [],
        },
        avatarSession: {
          avatarId: "meg-formal",
          voiceId: "en-PH-JamesNeural",
          speed: 1.5,
          transparent: true,
        },
        savedAt: Date.now(),
      });
    });
    // Let the restore-time fetch fully settle with empty draft text (in a
    // real browser the API round-trip makes this ordering deterministic:
    // the first fetch evaluates the text match against ""), then land the
    // script text. The job fetch must be retried or the published job is
    // missed and the editor never gets its avatar layer.
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url) === "/api/avatar/syntheses" && init?.method !== "POST",
        ),
      ).toBe(true),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Session job arrives late." },
    });

    const panel = await screen.findByLabelText(
      "Talking avatar panel",
      {},
      { timeout: 3000 },
    );
    await waitFor(
      () =>
        expect(panel.querySelector('[data-testid="avatar-job-id"]')?.textContent).toBe(
          "avatar-published",
        ),
      { timeout: 3000 },
    );
  });

  it("offers to resume a saved video edit that was not auto-restored", async () => {
    const savedFile = new File(["saved"], "saved.mp4", { type: "video/mp4" });
    savedDraftMock.mockReturnValue({
      version: 1,
      videoFile: savedFile,
      timeline: { aRoll: { trim: null }, bRoll: [], texts: [] },
      savedAt: Date.now(),
    });
    applySavedDraftMock.mockClear();
    try {
      await openComposer();
      fireEvent.click(
        await screen.findByRole("button", { name: "Resume saved edit" }),
      );
      expect(applySavedDraftMock).toHaveBeenCalledTimes(1);
    } finally {
      savedDraftMock.mockReturnValue(null);
      applySavedDraftMock.mockClear();
    }
  });

  it("resumes saved edits when the same video is attached again", async () => {
    const withModified = (file: File) => {
      Object.defineProperty(file, "lastModified", {
        value: 1700000000000,
        configurable: true,
      });
      return file;
    };
    savedDraftMock.mockReturnValue({
      version: 1,
      videoFile: withModified(new File(["video"], "story.mp4", { type: "video/mp4" })),
      timeline: {
        aRoll: { trim: null, segments: undefined },
        bRoll: [],
        texts: [
          {
            id: "t-saved",
            text: "Saved caption",
            startSec: 0,
            endSec: 2,
            x: 0.5,
            y: 0.5,
            fontScale: 0.05,
            color: "#ffffff",
          },
        ],
      },
      savedAt: Date.now(),
    });
    try {
      await openComposer();
      const input = document.querySelector<HTMLInputElement>("#compose-video");
      expect(input).not.toBeNull();
      fireEvent.change(input!, {
        target: {
          files: [withModified(new File(["video"], "story.mp4", { type: "video/mp4" }))],
        },
      });
      await screen.findByRole("switch", { name: "Mute audio" });
      const previewVideo = document.querySelector("video")!;
      Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
      fireEvent.loadedMetadata(previewVideo);
      // The saved timeline comes back instead of a reset: the clip reads edited.
      await waitFor(() =>
        expect(screen.getByRole("button", { name: /Edit video \(edited\)/ })).toBeInTheDocument(),
      );
    } finally {
      savedDraftMock.mockReturnValue(null);
    }
  });

  it("asks for confirmation before removing a video that has edits", async () => {
    await openComposer();
    await attachVideo();
    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add test segments" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video \(edited\)/ })).toBeInTheDocument(),
    );
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);

    fireEvent.click(screen.getByRole("button", { name: "Remove video" }));

    expect(confirmSpy).toHaveBeenCalledWith(expect.stringMatching(/discard your video edits/i));
    // Declining keeps the video and its edits.
    expect(document.querySelector("video")).not.toBeNull();
    expect(screen.getByRole("button", { name: /Edit video \(edited\)/ })).toBeInTheDocument();
    confirmSpy.mockRestore();
  });

  it("does not prompt when removing a video with no edits", async () => {
    await openComposer();
    await attachVideo();
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Remove video" }));
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("removes the video when the user confirms discarding edits", async () => {
    await openComposer();
    await attachVideo();
    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add test segments" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video \(edited\)/ })).toBeInTheDocument(),
    );
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove video" }));
    await waitFor(() => expect(document.querySelector("video")).toBeNull());
    expect(screen.queryByRole("button", { name: /Edit video/ })).toBeNull();
    confirmSpy.mockRestore();
  });

  it("exports the edited video from the editor without staging or publishing", async () => {
    await openComposer();
    await attachVideo();
    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add test segments" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video \(edited\)/ })).toBeInTheDocument(),
    );
    vi.mocked(bakeAndFinalizeVideo).mockResolvedValue(
      new File(["edited export"], "edited-video.mp4", { type: "video/mp4" }),
    );

    // Reopen the editor (the previous click closed it in this mock? No — the
    // mock renders buttons while open; the editor is still open) and export.
    const stageCallsBeforeExport = vi.mocked(stageUpload).mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: /Export MP4/i }));

    await waitFor(() => expect(downloadMock).toHaveBeenCalled());
    const downloaded = downloadMock.mock.calls.at(-1)![0] as File;
    expect(downloaded.name).toBe("edited-video.mp4");
    // Export itself never stages a blob or publishes a post.
    expect(vi.mocked(stageUpload).mock.calls.length).toBe(stageCallsBeforeExport);
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(false);
  });

  it("passes the chosen editor frame to the export bake", async () => {
    await openComposer();
    await attachVideo();
    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    // Pick the portrait preset, then make an edit so the bake path is taken.
    fireEvent.click(await screen.findByRole("button", { name: "Choose portrait frame" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add test segments" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video \(edited\)/ })).toBeInTheDocument(),
    );
    vi.mocked(bakeAndFinalizeVideo).mockResolvedValue(
      new File(["portrait edit"], "portrait.mp4", { type: "video/mp4" }),
    );

    draftAndPublish();

    await waitFor(() => expect(bakeAndFinalizeVideo).toHaveBeenCalled());
    // The export bake must receive the 9:16 frame, not a hard-coded 16:9.
    expect(bakeAndFinalizeVideo).toHaveBeenCalledWith(
      expect.objectContaining({ frame: expect.objectContaining({ presetId: "9:16" }) }),
    );
  });

  it("treats a split-only edit as edited and fails closed without a preview", async () => {
    await openComposer();
    await attachVideo();
    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    // Inject a split-only edit (segments, no trim, no B-roll).
    fireEvent.click(await screen.findByRole("button", { name: "Add test segments" }));
    // The edited label must reflect a segments-only change.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Edit video \(edited\)/ })).toBeInTheDocument(),
    );
    // Kill the preview so the no-preview early path is taken on publish.
    fireEvent.error(document.querySelector("video")!);

    draftAndPublish();

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Publish failed",
        expect.objectContaining({
          description: expect.stringContaining("video preview is unavailable"),
        }),
      ),
    );
    // Must never post the original unedited video.
    expect(bakeAndFinalizeVideo).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(false);
  });

  it("fails closed when a muted animation loses its preview URL", async () => {
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.click(screen.getByRole("button", { name: "Add test animation" }));
    fireEvent.error(document.querySelector("video")!);

    draftAndPublish();

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Publish failed",
        expect.objectContaining({
          description: expect.stringContaining("muted video preview is unavailable"),
        }),
      ),
    );
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    expect(stripAudioInBrowser).not.toHaveBeenCalled();
    expect(bakeAndFinalizeVideo).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(false);
  });

  it("fails closed when a muted narration loses its video preview", async () => {
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the narrated muted video." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Generate voice-over" }));
    await waitFor(
      () => expect(screen.getByTestId("voice-over-ready")).toHaveTextContent("true"),
      { timeout: GENERATION_TIMEOUT_MS },
    );
    fireEvent.error(document.querySelector("video")!);

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Publish failed",
        expect.objectContaining({
          description: expect.stringContaining("muted video preview is unavailable"),
        }),
      ),
    );
    expect(bakeAndFinalizeVideo).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(false);
  });

  it("fails closed when a muted avatar composite loses its video preview", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/items") {
        return jsonResponse({
          rows: [{ id: 1, title: "Test story", status: "pending", draft_id: null }],
        });
      }
      if (url === "/api/workspace") return jsonResponse(workspace);
      if (url === "/api/avatar/syntheses") {
        return jsonResponse([
          {
            id: "avatar-1",
            avatarId: "meg-formal",
            voiceId: "en-PH-RosaNeural",
            speed: 1,
            text: "A draft for the muted avatar composite.",
            status: "completed",
            statusMessage: "",
            progress: 1,
            videoUrl: "https://example.com/avatar.mp4",
            outputFormat: "mp4",
            hasAlpha: false,
            durationSeconds: 5,
            error: null,
            publishState: "ready",
            createdAt: "2026-12-11T10:00:00.000Z",
            updatedAt: "2026-12-11T10:01:00.000Z",
          },
        ]);
      }
      if (url === "/api/publish") return jsonResponse({ page: { name: "Test Page" } });
      throw new Error(`Unexpected request: ${url}`);
    });
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the muted avatar composite." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Talking avatar" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled(),
    );
    fireEvent.error(document.querySelector("video")!);

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Publish failed",
        expect.objectContaining({
          description: expect.stringContaining("muted video preview is unavailable"),
        }),
      ),
    );
    expect(bakeAndFinalizeVideo).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(false);
  });

  it("surfaces a staged-upload failure without posting the audible original", async () => {
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.click(screen.getByRole("button", { name: "Add test animation" }));
    vi.mocked(bakeAndFinalizeVideo).mockResolvedValue(
      new File(["muted animation"], "animated.mp4", { type: "video/mp4" }),
    );
    vi.mocked(stageUpload).mockRejectedValueOnce(new Error("Blob storage is down."));

    draftAndPublish();

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Publish failed",
        expect.objectContaining({
          description: expect.stringContaining("uploading it failed"),
        }),
      ),
    );
    expect(toastMock.warning).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(false);
  });

  it("labels a mute-only publish as muting audio", async () => {
    vi.mocked(stripAudioInBrowser).mockImplementation(() => new Promise(() => {}));
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the muted video." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    expect(
      await screen.findByRole("button", { name: /Muting audio/ }),
    ).toBeInTheDocument();
  });

  it("allows a third mute conversion only after a cancelled conversion finishes", async () => {
    const pending: Array<() => void> = [];
    vi.mocked(stripAudioInBrowser).mockImplementation(() =>
      new Promise<File>((resolve) => {
        pending.push(() => resolve(new File(["muted"], "story.mp4", { type: "video/mp4" })));
      }),
    );
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the scheduled muted video." },
    });

    async function startAndCancelSchedule(expectedCalls: number) {
      fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
      fireEvent.change(screen.getByLabelText("Publish date and time"), {
        target: { value: "2027-01-15T09:00" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Confirm schedule" }));
      await waitFor(() =>
        expect(stripAudioInBrowser).toHaveBeenCalledTimes(expectedCalls),
      );
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Schedule" })).toBeEnabled(),
      );
    }

    await startAndCancelSchedule(1);
    await startAndCancelSchedule(2);
    fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
    fireEvent.change(screen.getByLabelText("Publish date and time"), {
      target: { value: "2027-01-15T09:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm schedule" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Scheduling failed",
        expect.objectContaining({
          description: "The previous media render is still finishing — try again in a moment.",
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Schedule" })).toBeEnabled(),
    );
    expect(stripAudioInBrowser).toHaveBeenCalledTimes(2);
    expect(pending).toHaveLength(2);

    // Letting a conversion finish is asynchronous: the in-flight counter drops
    // in a microtask after the mock resolves, so flush it before retrying.
    await act(async () => {
      pending.shift()!();
    });
    await startAndCancelSchedule(3);
    expect(stripAudioInBrowser).toHaveBeenCalledTimes(3);
    pending.forEach((resolve) => resolve());
  });

  it("does not let draining audio strips block a recorder bake", async () => {
    vi.mocked(stripAudioInBrowser).mockImplementation(() => new Promise(() => {}));
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the scheduled muted video." },
    });

    async function startAndCancelSchedule(expectedCalls: number) {
      fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
      fireEvent.change(screen.getByLabelText("Publish date and time"), {
        target: { value: "2027-01-15T09:00" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Confirm schedule" }));
      await waitFor(() =>
        expect(stripAudioInBrowser).toHaveBeenCalledTimes(expectedCalls),
      );
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Schedule" })).toBeEnabled(),
      );
    }

    await startAndCancelSchedule(1);
    await startAndCancelSchedule(2);

    // Two strips are still draining, but they use their own budget: a
    // recorder bake must not be refused with "render busy".
    fireEvent.click(screen.getByRole("button", { name: "Add test animation" }));
    vi.mocked(bakeAndFinalizeVideo).mockResolvedValue(
      new File(["muted animation"], "animated.mp4", { type: "video/mp4" }),
    );

    draftAndPublish();

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(true),
    );
    expect(bakeAndFinalizeVideo).toHaveBeenCalledWith(
      expect.objectContaining({ originalAudioVolume: 0 }),
    );
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("renders oversized muted footage with animations instead of stripping it", async () => {
    await openComposer();
    const input = document.querySelector<HTMLInputElement>("#compose-video")!;
    const file = new File(["video"], "large.mp4", { type: "video/mp4" });
    Object.defineProperty(file, "size", { value: 257 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText("Video ready")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.click(screen.getByRole("button", { name: "Add test animation" }));
    vi.mocked(bakeAndFinalizeVideo).mockResolvedValue(
      new File(["muted animation"], "animated.mp4", { type: "video/mp4" }),
    );

    draftAndPublish();

    await waitFor(() => expect(bakeAndFinalizeVideo).toHaveBeenCalled());
    expect(bakeAndFinalizeVideo).toHaveBeenCalledWith(
      expect.objectContaining({ originalAudioVolume: 0 }),
    );
    expect(stripAudioInBrowser).not.toHaveBeenCalled();
    // The animation bake handles the mute, so the strip-size warning is stale.
    expect(
      screen.queryByText(/requires a clip up to 256 MB/),
    ).not.toBeInTheDocument();
  });

  it("warns about the strip size limit only when stripping is the plan", async () => {
    await openComposer();
    const input = document.querySelector<HTMLInputElement>("#compose-video")!;
    const file = new File(["video"], "large.mp4", { type: "video/mp4" });
    Object.defineProperty(file, "size", { value: 257 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText("Video ready")).toBeInTheDocument());

    // Nothing to warn about until muting a plain clip would need a strip.
    expect(
      screen.queryByText(/requires a clip up to 256 MB/),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    expect(screen.getByText(/requires a clip up to 256 MB/)).toBeInTheDocument();
  });

  it("strips the attached audio before publishing and mutes the preview", async () => {
    await openComposer();
    const file = await attachVideo();
    expect(document.querySelector("video")).not.toHaveAttribute("muted");

    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    expect(document.querySelector("video")).toHaveProperty("muted", true);
    await publishDraft();

    expect(stripAudioInBrowser).toHaveBeenCalledWith(
      file,
      file.name,
      expect.any(Function),
      { preserveAspect: true },
    );
    expect(stageUpload).toHaveBeenLastCalledWith(
      expect.stringContaining("story.mp4"),
      expect.objectContaining({ type: "video/mp4" }),
      { contentType: "video/mp4" },
    );
    const request = fetchMock.mock.calls.find(([url]) => url === "/api/publish");
    expect(JSON.parse(String(request![1]?.body))).toMatchObject({
      videoUrl: "https://example.com/narration.mp4",
    });
    expect(bakeAndFinalizeVideo).not.toHaveBeenCalled();
  });

  it("preserves avatar speech while muting the attached footage", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/items") {
        return jsonResponse({
          rows: [{ id: 1, title: "Test story", status: "pending", draft_id: null }],
        });
      }
      if (url === "/api/workspace") return jsonResponse(workspace);
      if (url === "/api/avatar/syntheses") {
        return jsonResponse([{
          id: "avatar-1",
          avatarId: "meg-formal",
          voiceId: "en-PH-RosaNeural",
          speed: 1,
          text: "A draft for the muted avatar composite.",
          status: "completed",
          statusMessage: "",
          progress: 1,
          videoUrl: "https://example.com/avatar.mp4",
          outputFormat: "mp4",
          hasAlpha: false,
          durationSeconds: 5,
          error: null,
          publishState: "ready",
          createdAt: "2026-12-11T10:00:00.000Z",
          updatedAt: "2026-12-11T10:01:00.000Z",
        }]);
      }
      if (url === "/api/publish") return jsonResponse({ page: { name: "Test Page" } });
      throw new Error(`Unexpected request: ${url} ${init?.method ?? "GET"}`);
    });
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the muted avatar composite." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Talking avatar" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled(),
    );
    vi.mocked(bakeAndFinalizeVideo).mockResolvedValue(
      new File(["avatar composite"], "composite.mp4", { type: "video/mp4" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(bakeAndFinalizeVideo).toHaveBeenCalled());

    expect(bakeAndFinalizeVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        avatarUrl: "/api/avatar/syntheses/avatar-1/video",
        originalAudioVolume: 0,
      }),
    );
    expect(stripAudioInBrowser).not.toHaveBeenCalled();
  });

  it("includes the avatar, placement, captions, and audio settings in editor export", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/items") return jsonResponse({ rows: [{ id: 1, title: "Test story", status: "pending", draft_id: null }] });
      if (url === "/api/workspace") return jsonResponse(workspace);
      if (url === "/api/avatar/syntheses") return jsonResponse([{
        id: "avatar-1", avatarId: "meg-formal", voiceId: "en-PH-RosaNeural", speed: 1,
        text: "Export the avatar composite.", status: "completed", statusMessage: "", progress: 1,
        videoUrl: "https://example.com/avatar.mp4", outputFormat: "mp4", hasAlpha: false,
        durationSeconds: 5, error: null, publishState: "ready",
        createdAt: "2026-12-11T10:00:00.000Z", updatedAt: "2026-12-11T10:01:00.000Z",
      }]);
      throw new Error(`Unexpected request: ${url} ${init?.method ?? "GET"}`);
    });
    await openComposer();
    await attachVideo();
    const previewVideo = document.querySelector("video")!;
    Object.defineProperty(previewVideo, "duration", { value: 10, configurable: true });
    fireEvent.loadedMetadata(previewVideo);
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Export the avatar composite." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Talking avatar" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /Edit video/ }));
    vi.mocked(bakeAndFinalizeVideo).mockResolvedValue(new File(["avatar"], "avatar.mp4", { type: "video/mp4" }));
    fireEvent.click(await screen.findByRole("button", { name: "Export MP4" }));
    await waitFor(() => expect(bakeAndFinalizeVideo).toHaveBeenCalled());
    expect(bakeAndFinalizeVideo).toHaveBeenCalledWith(expect.objectContaining({
      avatarUrl: "/api/avatar/syntheses/avatar-1/video",
      avatarPlacement: expect.objectContaining({ width: expect.any(Number) }),
      originalAudioVolume: expect.any(Number),
    }));
  });

  it("preserves narration speech while muting the attached footage", async () => {
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the narrated muted video." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Voice-over" }));
    await waitFor(() =>
      expect(screen.getByTestId("voice-over-loading")).toHaveTextContent("false"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Generate voice-over" }));
    await waitFor(
      () => expect(screen.getByTestId("voice-over-ready")).toHaveTextContent("true"),
      { timeout: GENERATION_TIMEOUT_MS },
    );
    vi.mocked(bakeAndFinalizeVideo).mockResolvedValue(
      new File(["narrated video"], "narrated.mp4", { type: "video/mp4" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(bakeAndFinalizeVideo).toHaveBeenCalled());

    expect(bakeAndFinalizeVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        narration: expect.anything(),
        originalAudioVolume: 0,
      }),
    );
    // The narration comes from the fetched audio, whose Blob realm differs
    // between Node versions under jsdom — assert its shape, not its class.
    const bakeOptions = vi.mocked(bakeAndFinalizeVideo).mock.calls[0][0];
    expect(bakeOptions?.narration?.type).toBe("audio/mpeg");
    expect(stripAudioInBrowser).not.toHaveBeenCalled();
  });

  it("keeps mute enabled when scheduling instead of publishing", async () => {
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "A draft for the scheduled muted video." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
    fireEvent.change(screen.getByLabelText("Publish date and time"), {
      target: { value: "2027-01-15T09:00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm schedule" }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/schedule")).toBe(true),
    );
    expect(stripAudioInBrowser).toHaveBeenCalled();
    const request = fetchMock.mock.calls.find(([url]) => url === "/api/schedule");
    expect(JSON.parse(String(request![1]?.body))).toMatchObject({
      videoUrl: "https://example.com/narration.mp4",
    });
  });

  it("does not publish the audible original if audio stripping fails", async () => {
    vi.mocked(stripAudioInBrowser).mockRejectedValueOnce(new Error("Conversion failed."));
    await openComposer();
    await attachVideo();
    fireEvent.click(screen.getByRole("switch", { name: "Mute audio" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Do not publish this audible clip." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Publish failed",
        expect.objectContaining({ description: "Conversion failed." }),
      ),
    );
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(false);
    // A failed conversion must release the render state so the user can retry.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled(),
    );
    expect(screen.queryByText(/Muting audio/)).not.toBeInTheDocument();
  });
});

describe("ComposePage video staging races", () => {
  it("keeps the newer clip's staged URL when a slower upload resolves late", async () => {
    await openComposer();
    // Clip A uploads slowly; clip B is attached while A is still pending and
    // its upload resolves immediately. A resolving last must NOT overwrite
    // B's staged URL — that would publish the footage the user replaced.
    let resolveFirst!: (value: {
      url: string;
      pathname: string;
      contentType: string;
    }) => void;
    let uploadCalls = 0;
    vi.mocked(stageUpload).mockImplementation((pathname) => {
      uploadCalls += 1;
      if (uploadCalls === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({
        url: "https://example.com/clip-b.mp4",
        pathname: String(pathname),
        contentType: "video/mp4",
      });
    });

    // Attach clip A (upload hangs). Retry once if the story-load effect
    // clears the attachment before the composer settles.
    let attached = false;
    for (let attempt = 0; attempt < 2 && !attached; attempt += 1) {
      const retryInput = document.querySelector<HTMLInputElement>("#compose-video");
      expect(retryInput).not.toBeNull();
      fireEvent.change(retryInput!, {
        target: { files: [new File(["clip a"], "clip-a.mp4", { type: "video/mp4" })] },
      });
      attached = await screen
        .findByRole("switch", { name: "Mute audio" }, { timeout: 5_000 })
        .then(
          () => true,
          () => false,
        );
    }
    expect(attached).toBe(true);
    await waitFor(() => expect(stageUpload).toHaveBeenCalledTimes(1));

    // Remove A: the FilePicker remounts, and clip B can be attached while
    // A's upload is still in flight.
    fireEvent.click(screen.getByRole("button", { name: "Remove video" }));
    await waitFor(() =>
      expect(document.querySelector("#compose-video")).not.toBeNull(),
    );

    const input = document.querySelector<HTMLInputElement>("#compose-video")!;
    fireEvent.change(input, {
      target: { files: [new File(["clip b"], "clip-b.mp4", { type: "video/mp4" })] },
    });
    await waitFor(() => expect(stageUpload).toHaveBeenCalledTimes(2));
    // Wait for B's upload to resolve and the status to show Video ready.
    await waitFor(() =>
      expect(screen.getByText("Video ready")).toBeInTheDocument(),
    );

    // A's slow upload finally lands AFTER B was staged. With no sequence
    // guard it overwrites videoUrl with the REMOVED clip's URL.
    resolveFirst({
      url: "https://example.com/clip-a.mp4",
      pathname: "compose/clip-a.mp4",
      contentType: "video/mp4",
    });
    await Promise.resolve();
    await Promise.resolve();

    // Draft and publish: the request must carry the clip the user attached
    // last, never the removed one whose upload straggled home.
    fireEvent.change(screen.getByRole("textbox", { name: "Draft" }), {
      target: { value: "Publishing the newer clip." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => url === "/api/publish")).toBe(true),
    );
    const request = fetchMock.mock.calls.find(([url]) => url === "/api/publish");
    expect(JSON.parse(String(request![1]?.body))).toMatchObject({
      videoUrl: "https://example.com/clip-b.mp4",
    });
  });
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

describe("ComposePage avatar overlay downloads", () => {
  it("locks publishing and duplicate clicks until its shared render slot is released", async () => {
    let finishRender!: (file: File) => void;
    vi.mocked(bakeAndFinalizeNarratedSlideshow).mockReturnValue(
      new Promise<File>((resolve) => {
        finishRender = resolve;
      }),
    );
    const download = await prepareAvatarDownload();

    fireEvent.click(download);
    await waitFor(() =>
      expect(bakeAndFinalizeNarratedSlideshow).toHaveBeenCalledTimes(1),
    );
    fireEvent.click(download);
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
    expect(bakeAndFinalizeNarratedSlideshow).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Schedule" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove attachment 1" })).toBeDisabled();
    expect(
      fetchMock.mock.calls.some(([url]) => url === "/api/publish"),
    ).toBe(false);

    await act(async () => {
      finishRender(new File(["video"], "overlay.mp4", { type: "video/mp4" }));
      await Promise.resolve();
    });
    expect(downloadMock).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled(),
    );
    expect(screen.getByRole("button", { name: "Schedule" })).toBeEnabled();
  });

  it("discards a download that finishes after the attachment is removed", async () => {
    vi.mocked(bakeAndFinalizeNarratedSlideshow).mockImplementation(
      async ({ onProgress }) => {
        fireEvent.click(
          screen.getByRole("button", { name: "Remove attachment 1" }),
        );
        onProgress?.(0.5);
        return new File(["video"], "stale.mp4", { type: "video/mp4" });
      },
    );
    const download = await prepareAvatarDownload();
    fireEvent.click(download);

    await waitFor(() =>
      expect(bakeAndFinalizeNarratedSlideshow).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByRole("button", { name: "Download avatar overlay" })).toBeNull();
    expect(downloadMock).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("keeps locked attachment removal from changing the active download", async () => {
    let finishRender!: (file: File) => void;
    vi.mocked(bakeAndFinalizeNarratedSlideshow).mockReturnValue(
      new Promise<File>((resolve) => {
        finishRender = resolve;
      }),
    );
    const download = await prepareAvatarDownload();
    fireEvent.click(download);
    await waitFor(() =>
      expect(bakeAndFinalizeNarratedSlideshow).toHaveBeenCalledTimes(1),
    );

    const remove = screen.getByRole("button", { name: "Remove attachment 1" });
    expect(remove).toBeDisabled();
    fireEvent.click(remove);
    expect(screen.getByTestId("avatar-editor-locked")).toHaveTextContent("true");
    expect(screen.getByAltText("Attachment 1")).toBeInTheDocument();

    await act(async () => {
      finishRender(new File(["video"], "overlay.mp4", { type: "video/mp4" }));
      await Promise.resolve();
    });
    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(toastMock.error).not.toHaveBeenCalled();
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
    await attachVideo();
    await generateTimedVoiceOver();
    fireEvent.change(screen.getByRole("combobox", { name: /Subtitle animation/ }), {
      target: { value: "wave" },
    });
    fireEvent.change(screen.getByRole("slider", { name: /Subtitle size/ }), {
      target: { value: "1.5" },
    });

    await waitFor(() => {
      const last = overlayProps.at(-1)!;
      expect(last.captionStyleId).toBe("wave");
      expect(last.captionFontScale).toBe(1.5);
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
        captionFontScale: 1.5,
        captionCues: [
          expect.objectContaining({ startMs: 0, endMs: 1100 }),
          expect.objectContaining({ startMs: 1100, endMs: 1500 }),
        ],
      }),
    );
  });

  it("keeps narration playing across re-renders and pauses the video when the panel player starts", async () => {
    await openComposer();
    await attachVideo();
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
    await attachVideo();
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
