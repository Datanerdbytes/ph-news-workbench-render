// @vitest-environment jsdom
import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { toastMock, stageUploadMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
  stageUploadMock: vi.fn(),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children?: ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/app-frame", () => ({
  AppFrame: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/confirm-button", () => ({
  ConfirmIconButton: ({
    onConfirm,
    idleLabel,
    icon,
  }: {
    onConfirm: () => void;
    idleLabel: string;
    icon: ReactNode;
  }) => (
    <button type="button" aria-label={idleLabel} onClick={onConfirm}>
      {icon}
    </button>
  ),
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/stage-client", () => ({
  stageUpload: stageUploadMock,
}));

import DownloadsPage from "./page";

const VIDEO_ID = "dQw4w9WgXcQ";
const SOURCE_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;

function videoJob(overrides: Record<string, unknown> = {}) {
  return {
    id: "video-1",
    kind: "video",
    platform: "YouTube",
    quality: "best",
    status: "done",
    progress: 100,
    statusMessage: "",
    fileName: "news clip.mp4",
    saveLocation: "Cloud library",
    source: "cloud",
    error: null,
    createdAt: 100,
    ...overrides,
  };
}

function transcriptSummary(overrides: Record<string, unknown> = {}) {
  return {
    id: "transcript-1",
    kind: "transcript",
    videoId: VIDEO_ID,
    title: "A captioned news video",
    language: "en",
    status: "done",
    durationSeconds: 125,
    segmentCount: 2,
    errorCode: null,
    error: null,
    mayHaveChargedCredit: true,
    createdAt: 200,
    ...overrides,
  };
}

function voiceoverSummary(overrides: Record<string, unknown> = {}) {
  return {
    id: "voiceover-1",
    kind: "voiceover",
    title: "Hello from the newsroom",
    provider: "azure",
    voiceId: "en-PH-RosaNeural",
    language: "en",
    durationSeconds: 4.2,
    status: "done",
    fileName: "voiceover.mp3",
    error: null,
    createdAt: 300,
    ...overrides,
  };
}

function transcriptDetail(overrides: Record<string, unknown> = {}) {
  return {
    ...transcriptSummary(),
    sourceUrl: SOURCE_URL,
    lengthText: "2:05",
    segments: [
      { text: "Hello from the newsroom", start: 0, duration: 1.5 },
      { text: "Unang balita", start: 2.25, duration: 1 },
    ],
    plainText: "Hello from the newsroom\nUnang balita\n",
    providerCacheStatus: null,
    ...overrides,
  };
}

function jsonResponse(payload: unknown, ok = true, status = ok ? 200 : 400) {
  return { ok, status, json: async () => payload } as Response;
}

const fetchMock = vi.fn();
let history: unknown[];
let currentTranscriptDetail: Record<string, unknown>;
let postTranscriptResponse: () => Response | Promise<Response>;
let activeTranscriptPolls: number;

beforeEach(() => {
  vi.clearAllMocks();
  history = [videoJob()];
  currentTranscriptDetail = transcriptDetail();
  postTranscriptResponse = () => jsonResponse({ transcript: transcriptDetail() });
  activeTranscriptPolls = 0;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined), readText: vi.fn() },
  });
  stageUploadMock.mockResolvedValue({
    url: "https://blob.example.com/voiceovers/staged-voiceover.mp3",
    pathname: "voiceovers/staged-voiceover.mp3",
    contentType: "audio/mpeg",
  });
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/workspace") {
      return jsonResponse({
        youtubeTranscriptsEnabled: true,
        transcriptApiKeyConfigured: true,
        ttsProvider: "azure",
        ttsConfigured: true,
        assemblyAiVoiceIds: [],
        elevenLabsVoiceIds: [],
      });
    }
    if (url === "/api/tts" && init?.method === "POST") {
      return {
        ok: true,
        headers: new Headers({
          "Content-Type": "audio/mpeg",
          "X-TTS-Provider": "azure",
          "X-TTS-Voice": "en-PH-RosaNeural",
        }),
        blob: async () => new Blob(["mp3 speech"], { type: "audio/mpeg" }),
      } as Response;
    }
    if (url === "/api/downloads" && (!init?.method || init.method === "GET")) {
      return jsonResponse({ jobs: history });
    }
    if (url === "/api/downloads" && init?.method === "POST") {
      return jsonResponse({ job: videoJob({ id: "video-2", status: "queued", fileName: null }) }, true, 202);
    }
    if (url === "/api/voiceovers" && init?.method === "POST") {
      const payload = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResponse(
        {
          voiceover: voiceoverSummary({
            title: payload.title,
            durationSeconds: payload.durationSeconds,
          }),
        },
        true,
        201,
      );
    }
    if (url === "/api/voiceovers/voiceover-1" && init?.method === "DELETE") {
      history = history.filter((item) => (item as { id: string }).id !== "voiceover-1");
      return jsonResponse({ deleted: true });
    }
    if (url === "/api/youtube-transcripts" && init?.method === "POST") {
      return postTranscriptResponse();
    }
    if (url === "/api/youtube-transcripts/transcript-active" && (!init?.method || init.method === "GET")) {
      activeTranscriptPolls += 1;
      return jsonResponse({
        transcript: transcriptDetail({
          id: "transcript-active",
          videoId: "abcdefghijk",
          sourceUrl: "https://www.youtube.com/watch?v=abcdefghijk",
          title: "Background transcript",
          status: activeTranscriptPolls === 1 ? "fetching" : "done",
          segments: [],
          plainText: "",
          segmentCount: 0,
        }),
      });
    }
    if (url === "/api/youtube-transcripts/transcript-selected" && (!init?.method || init.method === "GET")) {
      return jsonResponse({
        transcript: transcriptDetail({
          id: "transcript-selected",
          title: "Selected transcript",
        }),
      });
    }
    if (url === "/api/youtube-transcripts/transcript-1" && (!init?.method || init.method === "GET")) {
      return jsonResponse({ transcript: currentTranscriptDetail });
    }
    if (url === "/api/youtube-transcripts/transcript-1" && init?.method === "DELETE") {
      history = history.filter((item) => (item as { id: string }).id !== "transcript-1");
      return jsonResponse({ deleted: true });
    }
    if (url === "/api/downloads/video-1" && init?.method === "DELETE") {
      return jsonResponse({ deleted: true });
    }
    if (url === "/api/downloads/video-1/cancel" && init?.method === "POST") {
      history = history.map((item) =>
        (item as { id: string }).id === "video-1"
          ? videoJob({ status: "cancelled", progress: null, statusMessage: "Download cancelled.", fileName: null, saveLocation: null })
          : item,
      );
      return jsonResponse({ job: history[0] });
    }
    if (url === "/api/downloads/video-1" && (!init?.method || init.method === "GET")) {
      return jsonResponse({ job: history[0] });
    }
    throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voiceover");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderDownloads() {
  const view = render(<DownloadsPage />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "Downloads" })).toBeVisible());
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/downloads", { cache: "no-store" }));
  return view;
}

describe("Downloads page", () => {
  it("keeps a finished download's log visible in the dark preview card", async () => {
    // Regression for QUA-46: the log must remain visible after the job ends
    // (previously the panel was torn down the instant the download finished).
    history = [
      videoJob({
        id: "video-done",
        status: "done",
        logs: ["JOB STARTED: 1 URL(s)", "downloading: file.f398.mp4 100%", "Done: news clip.mp4"],
      }),
    ];
    await renderDownloads();

    // The stored log lines render inside a log region (the dark preview card).
    const log = await screen.findByRole("log");
    expect(log).toHaveTextContent("downloading: file.f398.mp4 100%");
    expect(log).toHaveTextContent("Done: news clip.mp4");
  });

  it("clears a preview failure when the same record is re-selected", async () => {
    history = [videoJob()];
    await renderDownloads();

    // The video element failing to load marks this record's preview broken…
    const video = document.querySelector("video");
    expect(video).not.toBeNull();
    fireEvent.error(video!);
    expect(screen.getByText("Preview unavailable")).toBeInTheDocument();

    // …and re-selecting the same record must retry, not pin the error.
    fireEvent.click(
      screen.getByRole("button", { name: "Preview news clip.mp4 in the side panel" }),
    );
    expect(screen.queryByText("Preview unavailable")).not.toBeInTheDocument();
  });

  it("keeps the existing video download flow inside its tab", async () => {
    await renderDownloads();

    expect(screen.getByRole("tab", { name: "Video downloads" })).toHaveAttribute("aria-selected", "true");
    fireEvent.change(screen.getByLabelText("Video link"), {
      target: { value: SOURCE_URL },
    });
    fireEvent.change(screen.getByLabelText("Video quality"), { target: { value: "720" } });
    fireEvent.click(screen.getByRole("button", { name: /Download video/ }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/downloads",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ url: SOURCE_URL, quality: "720" }),
        }),
      ),
    );
    expect(toastMock.info).toHaveBeenCalledWith(
      "YouTube download queued",
      expect.any(Object),
    );
  });

  it("cancels an active download and keeps the cancelled record in recent activity", async () => {
    history = [videoJob({ status: "downloading", progress: 42, statusMessage: "Downloading video…", fileName: null, saveLocation: null })];
    await renderDownloads();

    const stop = await screen.findByRole("button", { name: "Stop download" });
    fireEvent.click(stop);

    expect(screen.getByRole("button", { name: "Stopping download…" })).toBeDisabled();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/downloads/video-1/cancel", { method: "POST" }),
    );
    await waitFor(() => expect(screen.getByText("Cancelled")).toBeVisible());
    expect(screen.queryByRole("button", { name: "Stop download" })).toBeNull();
    expect(screen.getByRole("button", { name: /Download video/ })).toBeEnabled();
    expect(toastMock.success).toHaveBeenCalledWith("Download cancelled");
    expect(screen.queryByText("Video download failed")).toBeNull();
  });

  it("does not show the completed download percentage during finalization", async () => {
    history = [
      videoJob({
        status: "finalizing",
        progress: 100,
        statusMessage: "Converting to H.264 for Safari…",
        fileName: null,
        saveLocation: null,
      }),
    ];
    await renderDownloads();

    expect(screen.getAllByText("Finishing")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Download video" })).toBeDisabled();
    expect(screen.queryByText("100%")).toBeNull();
    expect(
      screen.getByRole("progressbar", { name: "Video download progress" }),
    ).not.toHaveAttribute("aria-valuenow");
  });

  it("reports a failed cancellation without losing the active job", async () => {
    history = [videoJob({ status: "downloading", fileName: null, saveLocation: null })];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/downloads/video-1/cancel") {
        return jsonResponse({ error: "The downloader is unavailable." }, false, 503);
      }
      if (String(input) === "/api/downloads" && !init?.method) return jsonResponse({ jobs: history });
      if (String(input) === "/api/workspace") return jsonResponse({});
      return jsonResponse({ job: history[0] });
    });
    await renderDownloads();

    fireEvent.click(await screen.findByRole("button", { name: "Stop download" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The downloader is unavailable."));
    expect(screen.getByRole("button", { name: "Stop download" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Download video" })).toBeDisabled();
  });

  it("supports roving keyboard navigation between source tabs", async () => {
    await renderDownloads();
    const videoTab = screen.getByRole("tab", { name: "Video downloads" });
    const transcriptTab = screen.getByRole("tab", { name: "YouTube Transcript" });

    videoTab.focus();
    fireEvent.keyDown(videoTab, { key: "ArrowRight" });

    expect(transcriptTab).toHaveAttribute("aria-selected", "true");
    expect(transcriptTab).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "YouTube Transcript" })).toBeVisible();
    expect(screen.getByText("Auto-detected")).toBeVisible();
    expect(screen.getByText("TXT · SRT · WebVTT")).toBeVisible();

    const voiceoverTab = screen.getByRole("tab", { name: "Voiceover" });
    fireEvent.keyDown(transcriptTab, { key: "ArrowRight" });
    expect(voiceoverTab).toHaveAttribute("aria-selected", "true");
    expect(voiceoverTab).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "Voiceover" })).toBeVisible();

    fireEvent.keyDown(voiceoverTab, { key: "ArrowRight" });
    expect(videoTab).toHaveAttribute("aria-selected", "true");
    expect(videoTab).toHaveFocus();
  });

  it("reuses the Reels voiceover flow and previews the generated audio in the card", async () => {
    await renderDownloads();
    fireEvent.click(screen.getByRole("tab", { name: "Voiceover" }));

    expect(screen.getByRole("tabpanel", { name: "Voiceover" })).toBeVisible();
    expect(screen.queryByRole("switch", { name: /Voice-over/ })).toBeNull();
    expect(screen.queryByLabelText("Original video volume")).toBeNull();
    expect(screen.queryByRole("switch", { name: /Animated subtitles/ })).toBeNull();
    await waitFor(() => expect(screen.getByLabelText("Voice")).toBeEnabled());
    expect(screen.getByLabelText("Voice")).toHaveValue("en-PH-RosaNeural");
    expect(screen.getByText("Provider:").parentElement).toHaveTextContent("Azure Speech");

    fireEvent.change(screen.getByLabelText("Voiceover script"), {
      target: { value: "Hello from the **newsroom**" },
    });
    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);

    expect(await screen.findByLabelText("Voice-over preview")).toHaveAttribute(
      "src",
      "blob:voiceover",
    );
    const request = fetchMock.mock.calls.find(([url]) => url === "/api/tts");
    expect(JSON.parse(String(request?.[1]?.body))).toEqual({
      text: "Hello from the newsroom",
      voiceId: "en-PH-RosaNeural",
      speed: 1,
      language: "en",
      includeWordBoundaries: false,
    });
    const readyHeading = screen.getByRole("heading", {
      name: "Your voiceover is ready",
    });
    const previewCard = readyHeading.closest("aside");
    expect(previewCard).not.toBeNull();
    const cardPreview = within(previewCard as HTMLElement).getByLabelText(
      "Voiceover card preview",
    );
    expect(cardPreview).toHaveAttribute("src", "blob:voiceover");
    expect(cardPreview).toHaveAttribute("controls");
    expect(cardPreview).toHaveAttribute("preload", "metadata");
    expect(cardPreview).toHaveClass("h-11", "w-full");
    expect(
      within(previewCard as HTMLElement).queryByRole("link", {
        name: "Download MP3",
      }),
    ).toBeNull();
    expect(URL.createObjectURL).toHaveBeenCalledWith(
      expect.objectContaining({ type: "audio/mpeg" }),
    );

    // Saving stages the MP3, records it, toasts, and refreshes Recent activity.
    fireEvent.click(
      within(previewCard as HTMLElement).getByRole("button", {
        name: "Save to library",
      }),
    );
    await waitFor(() => expect(stageUploadMock).toHaveBeenCalled());
    expect(stageUploadMock).toHaveBeenCalledWith(
      expect.stringMatching(/^voiceovers\/\d+-voiceover\.mp3$/),
      expect.objectContaining({ type: "audio/mpeg" }),
      { contentType: "audio/mpeg" },
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/voiceovers",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const saveRequest = fetchMock.mock.calls.find(
      ([url, init]) => url === "/api/voiceovers" && init?.method === "POST",
    );
    expect(JSON.parse(String(saveRequest?.[1]?.body))).toEqual(
      expect.objectContaining({
        title: "Hello from the newsroom",
        scriptText: "Hello from the newsroom",
        provider: "azure",
        voiceId: "en-PH-RosaNeural",
        language: "en",
        speed: 1,
        blobUrl: "https://blob.example.com/voiceovers/staged-voiceover.mp3",
        fileName: "voiceover.mp3",
        fileSize: new Blob(["mp3 speech"]).size,
      }),
    );
    expect(toastMock.success).toHaveBeenCalledWith(
      "Voiceover saved to your library",
      expect.anything(),
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/downloads", { cache: "no-store" }),
    );
    expect(
      within(previewCard as HTMLElement).getByRole("button", {
        name: "Save to library",
      }),
    ).toBeEnabled();

    fireEvent.click(screen.getByRole("tab", { name: "YouTube Transcript" }));
    expect(screen.getByLabelText("YouTube video link")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Video downloads" }));
    expect(screen.getByLabelText("Video link")).toBeVisible();
  });

  it("shows an error toast when saving the voiceover fails", async () => {
    await renderDownloads();
    fireEvent.click(screen.getByRole("tab", { name: "Voiceover" }));
    fireEvent.change(screen.getByLabelText("Voiceover script"), {
      target: { value: "Hello from the newsroom" },
    });
    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    await screen.findByLabelText("Voice-over preview");

    stageUploadMock.mockRejectedValue(new Error("The upload failed."));
    fireEvent.click(screen.getByRole("button", { name: "Save to library" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Could not save the voiceover",
        expect.objectContaining({ description: "The upload failed." }),
      ),
    );
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/voiceovers")).toBe(false);
  });

  it("saves only one library entry when Save to library is double-clicked", async () => {
    await renderDownloads();
    fireEvent.click(screen.getByRole("tab", { name: "Voiceover" }));
    fireEvent.change(screen.getByLabelText("Voiceover script"), {
      target: { value: "Hello from the newsroom" },
    });
    const generate = screen.getByRole("button", { name: "Generate voice-over" });
    await waitFor(() => expect(generate).toBeEnabled());
    fireEvent.click(generate);
    await screen.findByLabelText("Voice-over preview");

    // A slow upload leaves a wide window between the two clicks: `saving`
    // state alone cannot guard it synchronously.
    let release!: (value: {
      url: string;
      pathname: string;
      contentType: string;
    }) => void;
    stageUploadMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const save = screen.getByRole("button", { name: "Save to library" });
    fireEvent.click(save);
    // React 19 flushes discrete-event state updates synchronously, so the
    // button must be disabled before the second click can reach the handler.
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(stageUploadMock).toHaveBeenCalledTimes(1);

    // The second click must be a no-op: one upload, one library row.
    release({
      url: "https://blob.example.com/voiceovers/staged-voiceover.mp3",
      pathname: "voiceovers/staged-voiceover.mp3",
      contentType: "audio/mpeg",
    });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/voiceovers",
        expect.objectContaining({ method: "POST" }),
      ),
    );
    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) => url === "/api/voiceovers" && init?.method === "POST",
    );
    expect(postCalls).toHaveLength(1);
  });

  it("lists a saved voiceover in recent activity with a Download MP3 link beside delete", async () => {
    history = [voiceoverSummary()];
    await renderDownloads();

    const row = screen
      .getByRole("link", { name: "Download MP3 Hello from the newsroom" })
      .closest("li");
    expect(row).not.toBeNull();

    const downloadLink = within(row as HTMLElement).getByRole("link", {
      name: "Download MP3 Hello from the newsroom",
    });
    expect(downloadLink).toHaveAttribute(
      "href",
      "/api/voiceovers/voiceover-1/file",
    );
    expect(downloadLink).toHaveAttribute("download", "voiceover.mp3");
    expect(downloadLink).toHaveAttribute("type", "audio/mpeg");

    expect(within(row as HTMLElement).getByText("Saved")).toBeVisible();
    expect(row as HTMLElement).toHaveTextContent("azure · en-PH-RosaNeural · 4.2s");

    const deleteButton = within(row as HTMLElement).getByRole("button", {
      name: "Delete voiceover Hello from the newsroom",
    });
    // The download link sits immediately before the trash icon.
    expect(downloadLink.nextElementSibling).toBe(deleteButton);

    fireEvent.click(deleteButton);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/voiceovers/voiceover-1", {
        method: "DELETE",
      }),
    );
    expect(toastMock.success).toHaveBeenCalledWith("Voiceover deleted");
    // The only record is gone, so the recent-activity empty state shows.
    await waitFor(() =>
      expect(
        screen.queryByRole("link", { name: "Download MP3 Hello from the newsroom" }),
      ).toBeNull(),
    );
    expect(
      screen.getByText("Your downloads and transcripts will show up here"),
    ).toBeVisible();
  });

  it("routes voiceover deletion errors to an error toast", async () => {
    history = [voiceoverSummary()];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/workspace") return jsonResponse({});
      if (url === "/api/downloads" && (!init?.method || init.method === "GET")) {
        return jsonResponse({ jobs: history });
      }
      if (url === "/api/voiceovers/voiceover-1" && init?.method === "DELETE") {
        return jsonResponse({ error: "Voiceover not found." }, false, 404);
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    });
    await renderDownloads();

    fireEvent.click(
      screen.getByRole("button", { name: "Delete voiceover Hello from the newsroom" }),
    );
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Could not delete voiceover",
        expect.objectContaining({ description: "Voiceover not found." }),
      ),
    );
    expect(screen.getByText("Hello from the newsroom")).toBeVisible();
  });

  it("validates transcript URLs and shows busy and error states", async () => {
    await renderDownloads();
    fireEvent.click(screen.getByRole("tab", { name: "YouTube Transcript" }));
    const input = screen.getByLabelText("YouTube video link");

    fireEvent.change(input, { target: { value: "https://example.com/video" } });
    fireEvent.click(screen.getByRole("button", { name: "Get transcript" }));
    expect(toastMock.error).toHaveBeenCalledWith("Enter a valid YouTube video URL.");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

    let resolvePost!: (response: Response) => void;
    postTranscriptResponse = () =>
      new Promise<Response>((resolve) => {
        resolvePost = resolve;
      });
    fireEvent.change(input, { target: { value: SOURCE_URL } });
    fireEvent.click(screen.getByRole("button", { name: "Get transcript" }));
    expect(screen.getByRole("button", { name: "Extracting transcript…" })).toHaveAttribute(
      "aria-busy",
      "true",
    );

    resolvePost(
      jsonResponse(
        { error: "The TranscriptAPI account is out of credits.", code: "insufficient_credits" },
        false,
        402,
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The TranscriptAPI account is out of credits.",
      ),
    );
  });

  it("shows timestamped preview, copies clean text, and offers three downloads", async () => {
    history = [transcriptSummary()];
    await renderDownloads();
    fireEvent.click(screen.getByRole("tab", { name: "YouTube Transcript" }));

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "A captioned news video" })).toBeVisible(),
    );
    expect(screen.getByText("00:00:00")).toBeVisible();
    expect(screen.getByText("00:00:02")).toBeVisible();
    expect(screen.getByText("Unang balita")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        "Hello from the newsroom\nUnang balita\n",
      ),
    );
    expect(screen.getByRole("link", { name: "TXT" })).toHaveAttribute(
      "href",
      "/api/youtube-transcripts/transcript-1/file?format=txt",
    );
    expect(screen.getByRole("link", { name: "SRT" })).toHaveAttribute(
      "href",
      "/api/youtube-transcripts/transcript-1/file?format=srt",
    );
    expect(screen.getByRole("link", { name: "VTT" })).toHaveAttribute(
      "href",
      "/api/youtube-transcripts/transcript-1/file?format=vtt",
    );
  });

  it("does not replace a selected transcript when a background extraction finishes", async () => {
    history = [
      transcriptSummary({
        id: "transcript-active",
        videoId: "abcdefghijk",
        title: "Background transcript",
        status: "fetching",
        createdAt: 300,
      }),
      transcriptSummary({
        id: "transcript-selected",
        title: "Selected transcript",
        status: "done",
        createdAt: 200,
      }),
    ];
    await renderDownloads();
    fireEvent.click(screen.getByRole("tab", { name: "YouTube Transcript" }));

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Selected transcript" })).toBeVisible(),
    );
    await waitFor(() => expect(activeTranscriptPolls).toBeGreaterThanOrEqual(2), {
      timeout: 3000,
    });

    expect(screen.getByRole("heading", { name: "Selected transcript" })).toBeVisible();
    expect(
      screen
        .getByRole("button", { name: "Preview transcript Background transcript" })
        .closest("li"),
    ).not.toHaveAttribute("aria-current", "true");
  });

  it("selects mixed history, retries failed transcripts, and deletes saved records", async () => {
    history = [videoJob(), transcriptSummary({ status: "failed", errorCode: "provider_error", error: "Try again.", mayHaveChargedCredit: true })];
    currentTranscriptDetail = transcriptDetail({
      status: "failed",
      errorCode: "provider_error",
      error: "Try again.",
      mayHaveChargedCredit: true,
      segments: [],
      plainText: "",
      segmentCount: 0,
    });
    await renderDownloads();

    fireEvent.click(
      screen.getByRole("button", { name: "Preview transcript A captioned news video" }),
    );
    expect(screen.getByRole("tab", { name: "YouTube Transcript" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await waitFor(() =>
      expect(screen.getByText("Transcript extraction failed")).toBeVisible(),
    );
    expect(screen.getByText(/may have used 1 provider credit/)).toBeVisible();

    postTranscriptResponse = () => jsonResponse({ transcript: transcriptDetail() });
    fireEvent.click(screen.getByRole("button", { name: "Retry extraction" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "A captioned news video" })).toBeVisible(),
    );

    fireEvent.click(
      screen.getByRole("button", { name: `Delete transcript ${VIDEO_ID}` }),
    );
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/youtube-transcripts/transcript-1", {
        method: "DELETE",
      }),
    );
    expect(within(screen.getByRole("list")).queryByText("A captioned news video")).toBeNull();
  });
});
