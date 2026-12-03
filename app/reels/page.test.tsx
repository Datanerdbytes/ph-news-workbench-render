// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { ReactNode } from "react";

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/stage-client", () => ({
  stageUpload: vi.fn(),
}));
vi.mock("@/lib/blob-cleanup", () => ({
  deleteStagedBlob: vi.fn(),
}));
vi.mock("@/lib/reels/browser-normalize", () => ({
  normalizeVideo: vi.fn(),
  finalizeBakedVideo: vi.fn(),
  stripAudioInBrowser: vi.fn(),
}));
vi.mock("@/lib/reels/bake", () => ({
  bakeReelAnimation: vi.fn(),
}));
vi.mock("@/lib/reels/photo-slideshow", () => ({
  bakeReelPhotoSlideshow: vi.fn(),
}));
vi.mock("@/lib/reels/photos", () => ({
  prepareReelPhoto: vi.fn(),
  revokeReelPhoto: vi.fn(),
}));
vi.mock("@/components/compose/slideshow-style-picker", () => ({
  SlideshowStylePicker: () => <div>Slideshow style</div>,
}));
vi.mock("@/lib/reels/import-download", () => ({
  fetchDownloadedVideo: vi.fn(),
  parseVideoParam: vi.fn(() => null),
}));
vi.mock("@/components/reels/animation-picker", () => ({
  AnimationPicker: ({
    onSelect,
    effectId,
    onEffectChange,
  }: {
    onSelect: (slot: "start", id: string) => void;
    effectId?: string | null;
    onEffectChange?: (id: string | null) => void;
  }) => (
    <>
      <button type="button" onClick={() => onSelect("start", "headline")}>
        Attach animation
      </button>
      <button
        type="button"
        aria-pressed={effectId === "midnight-ink"}
        onClick={() =>
          onEffectChange?.(effectId === "midnight-ink" ? null : "midnight-ink")
        }
      >
        Midnight Ink
      </button>
    </>
  ),
}));
vi.mock("@/components/publishing/final-reel-preview", () => ({
  FinalReelPreview: () => null,
}));
vi.mock("@/components/assistant-chat", () => ({
  AssistantChat: () => null,
}));
vi.mock("@/components/publishing/publish-page", () => {
  // Mirrors the real bounds helper closely enough for the reschedule prompt:
  // the 10-minute floor padded a further minute, rounded up to the minute.
  const localInput = (date: Date) => {
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  return {
    PublishPage: ({ children }: { children?: ReactNode }) => (
      <div>{children}</div>
    ),
    ComposerCard: ({ children }: { children?: ReactNode }) => (
      <section>{children}</section>
    ),
    ResultList: () => null,
    FieldLabel: ({
      htmlFor,
      children,
    }: {
      htmlFor?: string;
      children?: ReactNode;
    }) => <label htmlFor={htmlFor}>{children}</label>,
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
        aria-label="File"
        onChange={(event) => onPick(event.target.files?.[0] ?? null)}
      />
    ),
    PageSelector: () => null,
    // Interactive stub: the page drives the schedule toggle and the datetime
    // value through these props. Submit-time validation runs through the real
    // resolveScheduledFor in @/lib/publishing/schedule, so it is not mocked
    // away here.
    ScheduleField: ({
      enabled,
      onEnabled,
      value,
      onChange,
      error,
    }: {
      enabled: boolean;
      onEnabled: (value: boolean) => void;
      value: string;
      onChange: (value: string) => void;
      error?: string;
    }) => (
      <>
        <input
          type="checkbox"
          aria-label="Schedule with Facebook"
          checked={enabled}
          onChange={(event) => onEnabled(event.target.checked)}
        />
        {enabled && (
          <input
            type="datetime-local"
            aria-label="Publish date and time"
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        )}
        {error && <p role="alert">{error}</p>}
      </>
    ),
    defaultScheduleValue: () => "2026-11-15T09:00",
    toLocalInput: localInput,
    scheduleBounds: (now: Date = new Date()) => ({
      min: localInput(
        new Date(Math.ceil((now.getTime() + 11 * 60_000) / 60_000) * 60_000)
      ),
      max: localInput(new Date(now.getTime() + 75 * 24 * 60 * 60_000)),
    }),
    useScheduleClock: () => new Date(),
    mediaFileError: vi.fn(() => null),
    inputClass: "",
    textareaClass: "",
    useManagedPages: () => ({
      pages: [{ id: "p1", name: "The Daily Buzz", primary: true }],
      selected: ["p1"],
      selectOne: () => {},
      loading: false,
    }),
  };
});

import { stageUpload } from "@/lib/stage-client";
import { deleteStagedBlob } from "@/lib/blob-cleanup";
import { bakeReelAnimation } from "@/lib/reels/bake";
import { bakeReelPhotoSlideshow } from "@/lib/reels/photo-slideshow";
import { prepareReelPhoto, revokeReelPhoto } from "@/lib/reels/photos";
import {
  finalizeBakedVideo,
  normalizeVideo,
  stripAudioInBrowser,
} from "@/lib/reels/browser-normalize";
import { toast } from "sonner";
import {
  fetchDownloadedVideo,
  parseVideoParam,
} from "@/lib/reels/import-download";
import { mediaFileError } from "@/components/publishing/publish-page";
import ReelsPage from "./page";

const stageUploadMock = stageUpload as unknown as Mock;
const deleteStagedBlobMock = deleteStagedBlob as unknown as Mock;
const bakeMock = bakeReelAnimation as unknown as Mock;
const finalizeMock = finalizeBakedVideo as unknown as Mock;
const normalizeMock = normalizeVideo as unknown as Mock;
const stripAudioMock = stripAudioInBrowser as unknown as Mock;
const photoBakeMock = bakeReelPhotoSlideshow as unknown as Mock;
const preparePhotoMock = prepareReelPhoto as unknown as Mock;
const revokePhotoMock = revokeReelPhoto as unknown as Mock;
const parseVideoParamMock = parseVideoParam as unknown as Mock;
const fetchDownloadedVideoMock = fetchDownloadedVideo as unknown as Mock;
const mediaFileErrorMock = mediaFileError as unknown as Mock;
const fetchMock = vi.fn();

async function flush() {
  await act(async () => {});
}

function stageVideo() {
  const file = new File(["bytes"], "clip.mp4", { type: "video/mp4" });
  Object.defineProperty(file, "size", { value: 1024, configurable: true });
  normalizeMock.mockResolvedValue({ file, normalized: false, error: undefined });
  const input = document.querySelector<HTMLInputElement>("#reel-video")!;
  fireEvent.change(input, { target: { files: [file] } });
  return file;
}

async function stagePhotos(count = 2) {
  fireEvent.click(screen.getByRole("radio", { name: "Photos" }));
  const files = Array.from(
    { length: count },
    (_, index) =>
      new File(["photo"], `photo-${index + 1}.jpg`, { type: "image/jpeg" }),
  );
  fireEvent.change(screen.getByLabelText("Add photos to the reel"), {
    target: { files },
  });
  await waitFor(() =>
    expect(screen.getByAltText("Photo 1")).toBeInTheDocument(),
  );
  if (count > 1) {
    await waitFor(() =>
      expect(screen.getByAltText("Photo 2")).toBeInTheDocument(),
    );
  }
}

function mockPhotoBake() {
  const baked = new Blob(["baked"], { type: "video/mp4" });
  const finalized = new File(["finalized"], "photo-reel.mp4", {
    type: "video/mp4",
  });
  photoBakeMock.mockResolvedValue(baked);
  finalizeMock.mockResolvedValue(finalized);
  return { baked, finalized };
}

async function enableNarration(script = "Spoken intro") {
  fireEvent.click(screen.getByRole("switch", { name: /Voice-over/ }));
  fireEvent.change(screen.getByLabelText("Narration script"), {
    target: { value: script },
  });
  const generate = screen.getByRole("button", { name: "Generate voice-over" });
  await waitFor(() => expect(generate).toBeEnabled());
  fireEvent.click(generate);
  await waitFor(() =>
    expect(screen.getByLabelText("Voice-over preview")).toBeInTheDocument(),
  );
}

function mockNarratedBake() {
  const baked = new Blob(["baked"], { type: "video/mp4" });
  const finalized = new File(["finalized"], "narrated-reel.mp4", {
    type: "video/mp4",
  });
  bakeMock.mockResolvedValue(baked);
  finalizeMock.mockResolvedValue(finalized);
  return { baked, finalized };
}

function reelPost() {
  return fetchMock.mock.calls.find(([url]) => String(url) === "/api/reels");
}

beforeEach(() => {
  vi.clearAllMocks();
  // The composer validates the schedule against the real clock, so pin it:
  // the mocked default ("2026-11-15T09:00") has to land inside the window.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-14T08:00:00"));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("AudioContext", class {});
  vi.stubGlobal("MediaRecorder", class {});
  vi.stubGlobal("HTMLCanvasElement", class {});
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:reel");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === "/api/workspace") {
      return {
        ok: true,
        json: async () => ({
          ttsProvider: "azure",
          ttsConfigured: true,
          assemblyAiVoiceIds: [],
        }),
      };
    }
    if (url === "/api/tts") {
      const payload = JSON.parse(String(init?.body)) as { text: string };
      const words = payload.text.split(/\s+/).filter(Boolean).slice(0, 4);
      const formData = new FormData();
      formData.append(
        "audio",
        new Blob(["speech"], { type: "audio/mpeg" }),
        "narration.mp3",
      );
      formData.append(
        "metadata",
        JSON.stringify({
          wordBoundaries: words.map((text, index) => ({
            text,
            offsetMs: index * 250,
            durationMs: 250,
          })),
        }),
      );
      return {
        ok: true,
        headers: new Headers({
          "Content-Type": "multipart/form-data; boundary=test",
          "X-TTS-Provider": "azure",
          "X-TTS-Voice": "en-PH-RosaNeural",
          "X-TTS-Word-Boundaries": String(words.length),
        }),
        formData: async () => formData,
      };
    }
    return {
      ok: true,
      json: async () => ({
        results: [
          {
            page: { id: "p1", name: "The Daily Buzz" },
            ok: true,
            permalink: "https://facebook.com/reel_1",
          },
        ],
      }),
    };
  });
  stageUploadMock.mockResolvedValue({
    url: "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4",
  });
  stripAudioMock.mockResolvedValue(
    new File(["muted"], "muted.mp4", { type: "video/mp4" }),
  );
  preparePhotoMock.mockImplementation(async (file: File) => ({
    id: file.name,
    file,
    url: `blob:${file.name}`,
    name: file.name,
    width: 1080,
    height: 1920,
  }));
  photoBakeMock.mockResolvedValue(new Blob(["baked"], { type: "video/mp4" }));
  // jsdom has no scrollIntoView, and the composer calls it after a publish.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ReelsPage composer", () => {
  it("posts the reel with the scheduled time", async () => {
    render(<ReelsPage />);
    await flush();

    stageVideo();
    await flush();

    fireEvent.change(screen.getByLabelText("Caption"), {
      target: { value: "The Daily Buzz" },
    });
    fireEvent.click(screen.getByLabelText("Schedule with Facebook"));

    fireEvent.click(screen.getByRole("button", { name: /Schedule reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    const body = JSON.parse(String(reelPost()![1].body));
    expect(body.scheduledFor).toBe(new Date("2026-11-15T09:00").toISOString());
    expect(body.caption).toBe("The Daily Buzz");
    expect(body.videoUrl).toBe(
      "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4"
    );
    expect(toast.success).toHaveBeenCalledWith(
      "Reel scheduled",
      expect.anything()
    );
  });

  it("publishes straight away with no schedule field when scheduling is off", async () => {
    render(<ReelsPage />);
    await flush();

    stageVideo();
    await flush();

    fireEvent.change(screen.getByLabelText("Caption"), {
      target: { value: "The Daily Buzz" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    const body = JSON.parse(String(reelPost()![1].body));
    expect(body.scheduledFor).toBeUndefined();
    expect(toast.success).toHaveBeenCalledWith(
      "Reel published",
      expect.anything()
    );
  });

  it("refuses a schedule inside the 10-minute floor and says which bound it broke", async () => {
    render(<ReelsPage />);
    await flush();

    stageVideo();
    await flush();

    fireEvent.change(screen.getByLabelText("Caption"), {
      target: { value: "The Daily Buzz" },
    });
    fireEvent.click(screen.getByLabelText("Schedule with Facebook"));
    // Chrome's native picker seeds its time column with the current time, so
    // editing the date can leave the time a few minutes out — inside the
    // 10-minute floor. The composer must refuse it before uploading.
    fireEvent.change(screen.getByLabelText("Publish date and time"), {
      target: { value: "2026-11-14T08:05" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Schedule reel/ }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Scheduled time must be at least 10 minutes from now."
    );
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();
  });

  it("asks for a new time when the slot elapses during staging, reusing the staged reel", async () => {
    render(<ReelsPage />);
    await flush();

    stageVideo();
    await flush();

    fireEvent.click(screen.getByLabelText("Schedule with Facebook"));
    fireEvent.change(screen.getByLabelText("Publish date and time"), {
      target: { value: "2026-11-14T08:15" },
    });
    // Staging outlives the 10-minute window: the upload finishes at 08:10,
    // leaving the chosen 08:15 slot five minutes out.
    stageUploadMock.mockImplementation(async () => {
      vi.setSystemTime(new Date("2026-11-14T08:10:00"));
      return {
        url: "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4",
      };
    });

    fireEvent.click(screen.getByRole("button", { name: /Schedule reel/ }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(reelPost()).toBeUndefined();
    expect(stageUploadMock).toHaveBeenCalledTimes(1);

    // The prompt is seeded with the earliest valid slot (08:21), one click away.
    fireEvent.click(screen.getByRole("button", { name: /Schedule at/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    const body = JSON.parse(String(reelPost()![1].body));
    expect(body.scheduledFor).toBe(new Date("2026-11-14T08:21").toISOString());
    // The staged upload is reused — no second bake or upload.
    expect(stageUploadMock).toHaveBeenCalledTimes(1);
  });

  it("asks for a new time when the bake outlives the slot, before staging anything", async () => {
    render(<ReelsPage />);
    await flush();

    stageVideo();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Attach animation" }));

    fireEvent.click(screen.getByLabelText("Schedule with Facebook"));
    fireEvent.change(screen.getByLabelText("Publish date and time"), {
      target: { value: "2026-11-14T08:15" },
    });
    // The real-time bake finishes at 08:10, five minutes short of the slot.
    const finalized = new File(["finalized"], "baked.mp4", {
      type: "video/mp4",
    });
    finalizeMock.mockResolvedValue(finalized);
    bakeMock.mockImplementation(async () => {
      vi.setSystemTime(new Date("2026-11-14T08:10:00"));
      return new File(["baked"], "clip.mp4", { type: "video/mp4" });
    });

    fireEvent.click(screen.getByRole("button", { name: /Schedule reel/ }));

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    // The stale slot is caught before the GB-scale upload, so nothing staged.
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(deleteStagedBlobMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: /Schedule at/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    const body = JSON.parse(String(reelPost()![1].body));
    expect(body.scheduledFor).toBe(new Date("2026-11-14T08:21").toISOString());
    // Confirming the new time is not re-prompted by the post-staging check.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(stageUploadMock).toHaveBeenCalledTimes(1);
    // Staging must upload the finalized bake, not the original clip that a
    // missing finalizer would fall back to.
    expect(stageUploadMock.mock.calls[0][1]).toBe(finalized);
    expect(deleteStagedBlobMock).not.toHaveBeenCalled();
  });

  it("posts nothing and re-enables the composer when the new time is cancelled", async () => {
    render(<ReelsPage />);
    await flush();

    stageVideo();
    await flush();

    fireEvent.click(screen.getByLabelText("Schedule with Facebook"));
    fireEvent.change(screen.getByLabelText("Publish date and time"), {
      target: { value: "2026-11-14T08:15" },
    });
    stageUploadMock.mockImplementation(async () => {
      vi.setSystemTime(new Date("2026-11-14T08:10:00"));
      return {
        url: "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4",
      };
    });

    fireEvent.click(screen.getByRole("button", { name: /Schedule reel/ }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(reelPost()).toBeUndefined();
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Schedule reel/ })).toBeEnabled();
    // The staged reel is removed instead of being orphaned in the store.
    expect(deleteStagedBlobMock).toHaveBeenCalledWith(
      "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4"
    );
  });

  it("releases the staged reel when the server rejects the post before publishing", async () => {
    render(<ReelsPage />);
    await flush();

    stageVideo();
    await flush();

    // A pre-publish 400 means the server never read the staged file: keeping
    // the blob around would orphan it, since the composer forgets its URL.
    // The staged-video check is a real early 400 in the route (an omitted
    // schedule never reaches the too-soon parser), so this mock is reachable.
    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: "The staged video is empty.",
      }),
    }));

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(deleteStagedBlobMock).toHaveBeenCalledWith(
        "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4"
      )
    );
    expect(toast.error).toHaveBeenCalledWith(
      "Reel upload failed",
      expect.objectContaining({
        description: "The staged video is empty.",
      })
    );
  });

  it("releases the staged reel when the connection guard rejects before reading it", async () => {
    render(<ReelsPage />);
    await flush();

    stageVideo();
    await flush();

    // requirePublishingConnection returns before the body is read, and the
    // route's own cleanup only runs inside the publish attempt.
    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        error: "Connect your Facebook Page before posting a reel.",
        code: "not_connected",
      }),
    }));

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(deleteStagedBlobMock).toHaveBeenCalledWith(
        "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4"
      )
    );
  });

  it("releases the staged reel when the composer unmounts with the prompt open", async () => {
    const { unmount } = render(<ReelsPage />);
    await flush();

    stageVideo();
    await flush();

    fireEvent.click(screen.getByLabelText("Schedule with Facebook"));
    fireEvent.change(screen.getByLabelText("Publish date and time"), {
      target: { value: "2026-11-14T08:15" },
    });
    stageUploadMock.mockImplementation(async () => {
      vi.setSystemTime(new Date("2026-11-14T08:10:00"));
      return {
        url: "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4",
      };
    });

    fireEvent.click(screen.getByRole("button", { name: /Schedule reel/ }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    // Navigating away settles the pending prompt as a cancellation, which is
    // what releases the staged upload.
    unmount();
    await flush();

    expect(deleteStagedBlobMock).toHaveBeenCalledWith(
      "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4"
    );
    expect(reelPost()).toBeUndefined();
  });

  it("releases the staged reel when staging finishes after the composer unmounts", async () => {
    let finishStage: (() => void) | null = null;
    stageUploadMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishStage = () => {
            vi.setSystemTime(new Date("2026-11-14T08:10:00"));
            resolve({
              url: "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4",
            });
          };
        })
    );

    const { unmount } = render(<ReelsPage />);
    await flush();

    stageVideo();
    await flush();

    fireEvent.click(screen.getByLabelText("Schedule with Facebook"));
    fireEvent.change(screen.getByLabelText("Publish date and time"), {
      target: { value: "2026-11-14T08:15" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Schedule reel/ }));
    await waitFor(() => expect(stageUploadMock).toHaveBeenCalled());

    // The tab is gone before the upload lands; the slot has lapsed by then.
    unmount();
    await act(async () => finishStage!());
    await flush();

    expect(deleteStagedBlobMock).toHaveBeenCalledWith(
      "https://bucket.public.blob.vercel-storage.com/reels/clip.mp4"
    );
    expect(reelPost()).toBeUndefined();
  });

  it("bakes and publishes a narration-only reel", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    await enableNarration();
    const { baked, finalized } = mockNarratedBake();

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(bakeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [],
        narration: expect.any(Blob),
        originalAudioVolume: 0.25,
        captionCues: [
          {
            words: [
              { text: "Spoken", offsetMs: 0, durationMs: 250 },
              { text: "intro", offsetMs: 250, durationMs: 250 },
            ],
            startMs: 0,
            endMs: 500,
          },
        ],
      }),
    );
    expect(finalizeMock).toHaveBeenCalledWith(
      baked,
      expect.any(Function),
      expect.objectContaining({ name: "narrated-reel.mp4" }),
    );
    expect(stageUploadMock.mock.calls[0][1]).toBe(finalized);
    expect(screen.getByRole("switch", { name: /Voice-over/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("omits caption cues when animated subtitles are disabled", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    await enableNarration();
    fireEvent.click(screen.getByRole("switch", { name: /Animated subtitles/ }));
    mockNarratedBake();

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(bakeMock).toHaveBeenCalledWith(
      expect.objectContaining({ captionCues: [] }),
    );
  });

  it("combines animations and narration in one bake", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Attach animation" }));
    await enableNarration();
    mockNarratedBake();

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(bakeMock).toHaveBeenCalledTimes(1);
    expect(bakeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [expect.objectContaining({ presetId: "headline" })],
        narration: expect.any(Blob),
      }),
    );
  });

  it("blocks publishing while narration is enabled but not ready", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    fireEvent.click(screen.getByRole("switch", { name: /Voice-over/ }));
    fireEvent.change(screen.getByLabelText("Narration script"), {
      target: { value: "Spoken intro" },
    });

    expect(screen.getByRole("button", { name: /Publish reel/ })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Generate the voice-over before publishing",
    );
    expect(stageUploadMock).not.toHaveBeenCalled();
  });

  it("requires regeneration after the narration script changes", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    await enableNarration();

    fireEvent.change(screen.getByLabelText("Narration script"), {
      target: { value: "A different spoken intro" },
    });

    expect(screen.getByRole("button", { name: /Publish reel/ })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Regenerate the voice-over",
    );
  });

  it("never falls back to unnarrated footage when the narration bake fails", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    await enableNarration();
    bakeMock.mockRejectedValue(new Error("Narration recording failed."));

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Reel upload failed",
        expect.objectContaining({ description: "Narration recording failed." }),
      ),
    );
    expect(finalizeMock).not.toHaveBeenCalled();
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();
    expect(screen.getByRole("button", { name: /Publish reel/ })).toBeEnabled();
  });

  it("never falls back to unnarrated footage when finalization fails", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    await enableNarration();
    bakeMock.mockResolvedValue(new Blob(["baked"], { type: "video/mp4" }));
    finalizeMock.mockRejectedValue(new Error("Narration finalization failed."));

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Reel upload failed",
        expect.objectContaining({ description: "Narration finalization failed." }),
      ),
    );
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();
  });

  it("rejects a narrated render over the 1 GB limit before staging", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    await enableNarration();
    const { finalized } = mockNarratedBake();
    Object.defineProperty(finalized, "size", { value: 1024 * 1024 * 1024 + 1 });

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Reel upload failed",
        expect.objectContaining({
          description: "The rendered reel exceeds the 1 GB upload limit.",
        }),
      ),
    );
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();
  });

  it("preserves ready narration when the footage is replaced", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    await enableNarration("Keep this spoken intro");

    stageVideo();
    await flush();

    expect(screen.getByLabelText("Narration script")).toHaveValue(
      "Keep this spoken intro",
    );
    expect(screen.getByLabelText("Voice-over preview")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Publish reel/ })).toBeEnabled();
  });

  it("schedules the same finalized narrated reel through the existing flow", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    await enableNarration();
    const { finalized } = mockNarratedBake();
    fireEvent.click(screen.getByLabelText("Schedule with Facebook"));

    fireEvent.click(screen.getByRole("button", { name: /Schedule reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    const body = JSON.parse(String(reelPost()![1].body));
    expect(body.scheduledFor).toBe(new Date("2026-11-15T09:00").toISOString());
    expect(stageUploadMock.mock.calls[0][1]).toBe(finalized);
    expect(toast.success).toHaveBeenCalledWith(
      "Reel scheduled",
      expect.anything(),
    );
  });

  it("publishes a silent photo slideshow through the existing Reel flow", async () => {
    render(<ReelsPage />);
    await flush();
    await stagePhotos(2);
    const { finalized } = mockPhotoBake();

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(photoBakeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        images: ["blob:photo-1.jpg", "blob:photo-2.jpg"],
        attachments: [],
        narration: undefined,
        presetId: "straight",
        loopPhotos: false,
        showWaveform: true,
      }),
    );
    expect(finalizeMock).toHaveBeenCalledWith(
      expect.any(Blob),
      expect.any(Function),
      expect.objectContaining({ aspectRatio: "9:16", name: "photo-reel.mp4" }),
    );
    expect(stageUploadMock.mock.calls[0][1]).toBe(finalized);
    expect(screen.getByRole("radio", { name: "Video" })).toBeChecked();
    expect(screen.queryByLabelText("Add photos to the reel")).not.toBeInTheDocument();
  });

  it("combines photos, narration, and Reels animations in one bake", async () => {
    render(<ReelsPage />);
    await flush();
    await stagePhotos(2);
    fireEvent.click(screen.getByRole("button", { name: "Attach animation" }));
    await enableNarration();
    mockPhotoBake();

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(photoBakeMock).toHaveBeenCalledTimes(1);
    expect(photoBakeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [expect.objectContaining({ presetId: "headline" })],
        narration: expect.any(Blob),
        captionCues: expect.any(Array),
      }),
    );
    expect(bakeMock).not.toHaveBeenCalled();
  });

  it("never posts an original or partial reel when the photo bake fails", async () => {
    render(<ReelsPage />);
    await flush();
    await stagePhotos(1);
    photoBakeMock.mockRejectedValue(new Error("Photo recording failed."));

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Reel upload failed",
        expect.objectContaining({ description: "Photo recording failed." }),
      ),
    );
    expect(finalizeMock).not.toHaveBeenCalled();
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();
    expect(screen.getByRole("button", { name: /Publish reel/ })).toBeEnabled();
  });

  it("never stages a photo reel when finalization fails", async () => {
    render(<ReelsPage />);
    await flush();
    await stagePhotos(1);
    photoBakeMock.mockResolvedValue(new Blob(["baked"], { type: "video/mp4" }));
    finalizeMock.mockRejectedValue(new Error("Photo finalization failed."));

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Reel upload failed",
        expect.objectContaining({ description: "Photo finalization failed." }),
      ),
    );
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();
  });

  it("schedules a finalized photo slideshow without re-baking", async () => {
    render(<ReelsPage />);
    await flush();
    await stagePhotos(2);
    const { finalized } = mockPhotoBake();
    fireEvent.click(screen.getByLabelText("Schedule with Facebook"));

    fireEvent.click(screen.getByRole("button", { name: /Schedule reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    const body = JSON.parse(String(reelPost()![1].body));
    expect(body.scheduledFor).toBe(new Date("2026-11-15T09:00").toISOString());
    expect(stageUploadMock.mock.calls[0][1]).toBe(finalized);
    expect(photoBakeMock).toHaveBeenCalledTimes(1);
  });

  it("preserves narration while switching source modes and clears inactive photos", async () => {
    render(<ReelsPage />);
    await flush();
    await stagePhotos(2);
    await enableNarration("Keep this spoken intro");

    fireEvent.click(screen.getByRole("radio", { name: "Video" }));
    expect(screen.getByLabelText("Narration script")).toHaveValue(
      "Keep this spoken intro",
    );
    expect(screen.getByLabelText("Voice-over preview")).toBeInTheDocument();
    expect(screen.queryByLabelText("Add photos to the reel")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: "Photos" }));
    expect(screen.queryByAltText("Photo 1")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Voice-over preview")).toBeInTheDocument();
  });

  it("reorders photos without revoking URLs and revokes removed photos", async () => {
    render(<ReelsPage />);
    await flush();
    await stagePhotos(2);

    fireEvent.click(screen.getByRole("button", { name: "Move photo-1.jpg down" }));
    expect(revokePhotoMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove photo-1.jpg" }));
    expect(revokePhotoMock).toHaveBeenCalledWith(
      expect.objectContaining({ url: "blob:photo-1.jpg" }),
    );
    expect(screen.queryByAltText("Photo 2")).not.toBeInTheDocument();
  });

  it("rejects an oversized finalized photo reel before staging", async () => {
    render(<ReelsPage />);
    await flush();
    await stagePhotos(1);
    const { finalized } = mockPhotoBake();
    Object.defineProperty(finalized, "size", { value: 1024 * 1024 * 1024 + 1 });

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Reel upload failed",
        expect.objectContaining({
          description: "The rendered reel exceeds the 1 GB upload limit.",
        }),
      ),
    );
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();
  });

  it("bakes and publishes an effect-only video reel", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Midnight Ink" }));
    const { finalized } = mockNarratedBake();

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(bakeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [],
        effectId: "midnight-ink",
      }),
    );
    expect(stageUploadMock.mock.calls[0][1]).toBe(finalized);
    expect(screen.getByRole("button", { name: "Midnight Ink" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("keeps animations and Midnight Ink in the same video bake", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Attach animation" }));
    fireEvent.click(screen.getByRole("button", { name: "Midnight Ink" }));
    mockNarratedBake();

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(bakeMock).toHaveBeenCalledTimes(1);
    expect(bakeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [expect.objectContaining({ presetId: "headline" })],
        effectId: "midnight-ink",
      }),
    );
  });

  it("passes Midnight Ink through the photo slideshow bake", async () => {
    render(<ReelsPage />);
    await flush();
    await stagePhotos(2);
    fireEvent.click(screen.getByRole("button", { name: "Midnight Ink" }));
    mockPhotoBake();

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(photoBakeMock).toHaveBeenCalledWith(
      expect.objectContaining({ effectId: "midnight-ink" }),
    );
  });

  it("fails closed when the selected effect cannot be rendered", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Midnight Ink" }));
    bakeMock.mockRejectedValueOnce(new Error("Effect rendering failed."));

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Reel upload failed",
        expect.objectContaining({ description: "Effect rendering failed." }),
      ),
    );
    const failureReport = fetchMock.mock.calls.find(
      ([url]) => String(url) === "/api/reels/failure",
    );
    expect(failureReport).toBeDefined();
    expect(JSON.parse(String(failureReport?.[1]?.body))).toEqual({
      stage: "rendering",
      detail: "Rendering failed: Effect rendering failed.",
    });
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();
    expect(screen.getByRole("button", { name: /Publish reel/ })).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Rendering failed: Effect rendering failed.",
    );
    expect(
      screen.getByRole("button", { name: "Retry reel publish" }),
    ).toBeEnabled();

    bakeMock.mockResolvedValueOnce(new Blob(["baked"], { type: "video/mp4" }));
    finalizeMock.mockResolvedValueOnce(
      new File(["final"], "reel.mp4", { type: "video/mp4" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry reel publish" }));

    await waitFor(() => expect(reelPost()).toBeDefined());
    expect(bakeMock).toHaveBeenCalledTimes(2);
  });

  it("records staging failures with upload progress in the activity log", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    stageUploadMock.mockImplementation(
      async (
        _pathname: string,
        _file: File | Blob,
        options: {
          onUploadProgress?: (progress: { percentage: number }) => void;
        },
      ) => {
        options.onUploadProgress?.({ percentage: 31 });
        throw new Error("The upload failed.");
      },
    );

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Reel upload failed",
        expect.objectContaining({ description: "The upload failed." }),
      ),
    );
    const failureReport = fetchMock.mock.calls.find(
      ([url]) => String(url) === "/api/reels/failure",
    );
    expect(failureReport).toBeDefined();
    expect(JSON.parse(String(failureReport?.[1]?.body))).toEqual({
      stage: "staging",
      detail: "Staging failed at 31%: The upload failed.",
    });
  });

  it("strips audio from a raw muted video before staging", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    fireEvent.click(screen.getByRole("switch", { name: "Mute original audio" }));
    const muted = new File(["muted"], "muted.mp4", { type: "video/mp4" });
    stripAudioMock.mockResolvedValue(muted);

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(stripAudioMock).toHaveBeenCalledWith(
      expect.any(File),
      "clip.mp4",
      expect.any(Function),
    );
    expect(bakeMock).not.toHaveBeenCalled();
    expect(stageUploadMock.mock.calls[0][1]).toBe(muted);
  });

  it("mutes original audio in an animation bake", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Attach animation" }));
    fireEvent.click(screen.getByRole("switch", { name: "Mute original audio" }));
    mockNarratedBake();

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(bakeMock).toHaveBeenCalledWith(
      expect.objectContaining({ originalAudioVolume: 0 }),
    );
    expect(stripAudioMock).not.toHaveBeenCalled();
  });

  it("keeps narration audible while muting original audio", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    await enableNarration();
    fireEvent.click(screen.getByRole("switch", { name: "Mute original audio" }));
    mockNarratedBake();

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));
    await waitFor(() => expect(reelPost()).toBeDefined());

    expect(bakeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        narration: expect.any(Blob),
        originalAudioVolume: 0,
      }),
    );
  });

  it("rejects raw browser muting above the safe size limit", async () => {
    render(<ReelsPage />);
    await flush();
    const file = stageVideo();
    Object.defineProperty(file, "size", {
      value: 256 * 1024 * 1024 + 1,
    });
    await flush();
    fireEvent.click(screen.getByRole("switch", { name: "Mute original audio" }));

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Reel upload failed",
        expect.objectContaining({
          description: expect.stringContaining("up to 256 MB"),
        }),
      ),
    );
    expect(stripAudioMock).not.toHaveBeenCalled();
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();
  });

  it("fails closed when raw audio stripping fails", async () => {
    render(<ReelsPage />);
    await flush();
    stageVideo();
    await flush();
    fireEvent.click(screen.getByRole("switch", { name: "Mute original audio" }));
    stripAudioMock.mockRejectedValue(new Error("Audio stripping failed."));

    fireEvent.click(screen.getByRole("button", { name: /Publish reel/ }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Reel upload failed",
        expect.objectContaining({ description: "Audio stripping failed." }),
      ),
    );
    expect(stageUploadMock).not.toHaveBeenCalled();
    expect(reelPost()).toBeUndefined();
    expect(screen.getByRole("button", { name: /Publish reel/ })).toBeEnabled();
  });
});

describe("ReelsPage download handoff", () => {
  // These overrides must not leak into a later describe block: vi.clearAllMocks
  // in the global beforeEach clears call history but keeps implementations.
  afterEach(() => {
    parseVideoParamMock.mockReturnValue(null);
    mediaFileErrorMock.mockReturnValue(null);
    fetchDownloadedVideoMock.mockReset();
  });

  // The Downloads page hands a job over as /reels?video=<jobId>; a plain anchor
  // makes this a fresh page load, so jsdom just needs the query string set.
  function handOffJob(id = "job-1", file = new File(["bytes"], "clip.mp4", { type: "video/mp4" })) {
    window.history.replaceState({}, "", `/reels?video=${id}`);
    parseVideoParamMock.mockReturnValue(id);
    fetchDownloadedVideoMock.mockResolvedValue({
      file,
      fileName: file.name,
      platform: "youtube",
    });
    return file;
  }

  it("loads the handed-off download into the composer", async () => {
    const downloaded = handOffJob();
    normalizeMock.mockResolvedValue({
      file: downloaded,
      normalized: false,
      error: undefined,
    });

    render(<ReelsPage />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Publish reel/ })).toBeEnabled(),
    );
    expect(fetchDownloadedVideoMock).toHaveBeenCalledWith("job-1");
    expect(normalizeMock).toHaveBeenCalledWith(
      downloaded,
      "clip.mp4",
      expect.any(Function),
    );
  });

  it("shows a toast when the download cannot be fetched", async () => {
    handOffJob();
    fetchDownloadedVideoMock.mockRejectedValue(
      new Error("The downloaded video file is not ready yet."),
    );

    render(<ReelsPage />);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Could not open the download",
        expect.objectContaining({
          description: "The downloaded video file is not ready yet.",
        }),
      ),
    );
    expect(screen.getByRole("button", { name: /Publish reel/ })).toBeDisabled();
  });

  it("shows a toast when the download fails composer validation", async () => {
    // mediaFileError is stubbed to accept everything elsewhere in this file;
    // the handoff passes the downloaded file through the real validation first.
    mediaFileErrorMock.mockReturnValue("Choose an MP4 or MOV file.");
    handOffJob(
      "job-1",
      new File(["bytes"], "clip.webm", { type: "video/webm" }),
    );

    render(<ReelsPage />);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Could not open the download",
        expect.objectContaining({
          description: "Choose an MP4 or MOV file.",
        }),
      ),
    );
    expect(normalizeMock).not.toHaveBeenCalled();
  });
});
