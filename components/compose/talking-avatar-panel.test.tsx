// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicAvatarJob } from "@/lib/avatar/jobs";
import type { PublicAvatarCaptionJob } from "@/lib/avatar/caption-jobs";
import type { AvatarUsageSnapshot } from "@/lib/avatar/usage";
import { TalkingAvatarPanel } from "./talking-avatar-panel";

const {
  previewState,
  previewMock,
  usageMock,
  fetchBlobMock,
  downloadMock,
  enqueueCaptionMock,
  fetchCaptionMock,
  latestCaptionMock,
  cancelCaptionMock,
  triggerCaptionMock,
  boundariesSupportMock,
} = vi.hoisted(() => ({
  previewState: {
    url: "blob:validated-avatar" as string | null,
    error: null as string | null,
    loading: false,
  },
  previewMock: vi.fn(),
  usageMock: vi.fn(),
  fetchBlobMock: vi.fn(),
  downloadMock: vi.fn(),
  enqueueCaptionMock: vi.fn(),
  fetchCaptionMock: vi.fn(),
  latestCaptionMock: vi.fn(),
  cancelCaptionMock: vi.fn(),
  triggerCaptionMock: vi.fn(),
  boundariesSupportMock: vi.fn(() => true),
}));

vi.mock("@/lib/videos/use-avatar-preview", () => ({
  useAvatarPreview: previewMock,
}));

vi.mock("@/lib/videos/avatar-video", () => ({
  fetchValidatedAvatarBlob: fetchBlobMock,
}));

vi.mock("@/lib/videos/download", () => ({
  downloadVideoFile: downloadMock,
}));

vi.mock("@/lib/avatar/caption-client", () => ({
  enqueueAvatarCaptionJob: enqueueCaptionMock,
  fetchAvatarCaptionJob: fetchCaptionMock,
  fetchLatestAvatarCaptionJob: latestCaptionMock,
  cancelAvatarCaptionJob: cancelCaptionMock,
  triggerAvatarCaptionDownload: triggerCaptionMock,
}));

vi.mock("@/lib/tts/providers", () => ({
  providerSupportsWordBoundaries: boundariesSupportMock,
}));

vi.mock("@/lib/avatar/use-avatar-usage", () => ({
  useAvatarUsage: usageMock,
  formatAllowanceReset: (iso: string) => (iso ? "8:00 AM" : ""),
}));

function props(overrides: Record<string, unknown> = {}) {
  return {
    avatarId: "meg-formal" as const,
    onAvatarChange: vi.fn(),
    voiceId: "en-PH-RosaNeural" as const,
    onVoiceChange: vi.fn(),
    speed: 1,
    onSpeedChange: vi.fn(),
    transparent: false,
    onTransparentChange: vi.fn(),
    transparencySupported: true,
    job: null,
    busy: false,
    error: "",
    stale: false,
    hasText: true,
    hasMedia: false,
    disabled: false,
    onGenerate: vi.fn(),
    onCancel: vi.fn(),
    onRemove: vi.fn(),
    subtitlesEnabled: true,
    ...overrides,
  };
}

const readyJob: PublicAvatarJob = {
  id: "avatar-1",
  avatarId: "meg-formal",
  voiceId: "en-PH-RosaNeural",
  speed: 1,
  text: "A ready draft",
  status: "completed",
  statusMessage: "",
  progress: 1,
  videoUrl: "https://storage.example/avatar.mp4",
  outputFormat: "mp4",
  hasAlpha: false,
  durationSeconds: 12.4,
  error: null,
  publishState: "ready",
  createdAt: "2026-11-26T10:00:00.000Z",
  updatedAt: "2026-11-26T10:01:00.000Z",
};

function captionJobState(
  overrides: Partial<PublicAvatarCaptionJob> = {},
): PublicAvatarCaptionJob {
  return {
    id: "cap-1",
    avatarJobId: "avatar-1",
    captionStyleId: "bounce",
    captionFontScale: 1,
    outputFormat: "webm",
    status: "queued",
    statusMessage: "",
    progress: 0,
    fileSize: null,
    durationSeconds: null,
    error: null,
    downloadUrl: null,
    createdAt: "2026-12-15T10:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
    ...overrides,
  };
}

function usageSnapshot(
  overrides: Partial<AvatarUsageSnapshot> = {},
): AvatarUsageSnapshot {
  return {
    day: "2026-12-11",
    dailyJobs: 20,
    jobsUsed: 8,
    jobsRemaining: 12,
    dailySeconds: 3_600,
    secondsUsed: 2_100,
    secondsRemaining: 1_500,
    maxActive: 3,
    activeJobs: 0,
    resetsAt: "2026-12-12T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  previewMock.mockReset().mockReturnValue(previewState);
  previewState.url = "blob:validated-avatar";
  previewState.error = null;
  previewState.loading = false;
  usageMock.mockReset().mockReturnValue({ usage: null, refresh: vi.fn() });
  fetchBlobMock
    .mockReset()
    .mockResolvedValue(new Blob(["webm"], { type: "video/webm" }));
  downloadMock.mockReset();
  enqueueCaptionMock.mockReset().mockResolvedValue(
    captionJobState({ status: "queued", progress: 0, downloadUrl: null }),
  );
  fetchCaptionMock.mockReset().mockResolvedValue(
    captionJobState({
      status: "completed",
      progress: 1,
      downloadUrl: "/api/avatar/captions/cap-1/video",
    }),
  );
  latestCaptionMock.mockReset().mockResolvedValue(null);
  cancelCaptionMock.mockReset().mockResolvedValue(
    captionJobState({ status: "cancelled", downloadUrl: null }),
  );
  triggerCaptionMock.mockReset();
  boundariesSupportMock.mockReset().mockReturnValue(true);
});

afterEach(cleanup);

describe("TalkingAvatarPanel", () => {
  it("explains paid billing and does not require attached media", () => {
    render(<TalkingAvatarPanel {...props()} />);

    expect(screen.getByText(/Paid Azure service/)).toBeTruthy();
    expect(screen.getByText(/not permanently free/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Generate avatar" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("separates full-body and photo avatars and shows only the active selection", () => {
    const { rerender } = render(<TalkingAvatarPanel {...props()} />);

    const fullBodySelect = screen.getByLabelText("Full-body avatar") as HTMLSelectElement;
    const photoSelect = screen.getByLabelText("Photo avatar") as HTMLSelectElement;
    const fullBodyOptions = Array.from(
      fullBodySelect.querySelectorAll('option[value]:not([value=""])'),
    ) as HTMLOptionElement[];
    const photoOptions = Array.from(
      photoSelect.querySelectorAll('option[value]:not([value=""])'),
    ) as HTMLOptionElement[];

    expect(fullBodySelect.value).toBe("meg-formal");
    expect(photoSelect.value).toBe("");
    expect(fullBodyOptions).toHaveLength(21);
    expect(photoOptions).toHaveLength(34);
    expect(fullBodyOptions.every((option) => !option.disabled)).toBe(true);
    expect(
      (within(photoSelect).getByRole("option", { name: "Adrian" }) as HTMLOptionElement)
        .disabled,
    ).toBe(false);
    expect(
      (within(photoSelect).getByRole("option", { name: "Leonie · preview (real-time only)" }) as HTMLOptionElement)
        .disabled,
    ).toBe(true);
    expect(photoSelect.querySelectorAll("option:disabled")).toHaveLength(5);
    expect(
      within(fullBodySelect).getByRole("option", { name: "Rowan" }),
    ).toBeTruthy();
    expect(
      within(fullBodySelect).getByRole("option", {
        name: "Lisa · business-sitting · preview",
      }),
    ).toBeTruthy();
    expect(fullBodySelect.textContent).not.toContain("null");
    expect(photoSelect.textContent).not.toContain("null");
    expect(screen.getByText(/Preview full-body avatars can be generated/)).toBeTruthy();

    rerender(<TalkingAvatarPanel {...props({ avatarId: "anika" })} />);
    expect(fullBodySelect.value).toBe("");
    expect(photoSelect.value).toBe("anika");
  });

  it("wires avatar, voice, and speed controls to their callbacks", () => {
    const panelProps = props();
    render(<TalkingAvatarPanel {...panelProps} />);

    expect(
      screen.getByRole("option", { name: "English (US) · Ava (Female)" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("option", { name: "English (US) · Christopher (Male)" }),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Photo avatar"), {
      target: { value: "anika" },
    });
    fireEvent.change(screen.getByLabelText("Voice"), {
      target: { value: "en-US-ChristopherNeural" },
    });
    fireEvent.change(screen.getByRole("slider", { name: /Speaking speed/ }), {
      target: { value: "1.2" },
    });

    expect(panelProps.onAvatarChange).toHaveBeenCalledWith("anika");
    expect(panelProps.onVoiceChange).toHaveBeenCalledWith(
      "en-US-ChristopherNeural",
    );
    expect(panelProps.onSpeedChange).toHaveBeenCalledWith(1.2);
  });

  it("offers native transparency for full-body and photo avatars", () => {
    const panelProps = props();
    const { rerender } = render(<TalkingAvatarPanel {...panelProps} />);

    fireEvent.click(screen.getByLabelText("Transparent background"));
    expect(panelProps.onTransparentChange).toHaveBeenCalledWith(true);

    for (const avatarId of ["rowan", "harry-business", "anika"] as const) {
      rerender(<TalkingAvatarPanel {...props({ avatarId })} />);
      fireEvent.click(screen.getByLabelText("Transparent background"));
      expect(panelProps.onTransparentChange).toHaveBeenCalledWith(true);
    }

    rerender(<TalkingAvatarPanel {...props({ avatarId: "leonie" })} />);
    expect(screen.queryByLabelText("Transparent background")).toBeNull();
  });

  it("explains when the browser cannot preserve WebM alpha", () => {
    render(
      <TalkingAvatarPanel
        {...props({ transparencySupported: false, transparent: true })}
      />,
    );

    expect(
      (screen.getByLabelText("Transparent background") as HTMLInputElement)
        .disabled,
    ).toBe(false);
    expect(screen.getByText(/cannot preserve WebM alpha/)).toBeTruthy();
  });

  it("shows progress and allows an active job to be canceled", () => {
    const panelProps = props({
      job: {
        ...readyJob,
        status: "running",
        progress: 0.42,
        videoUrl: null,
        statusMessage: "Azure is generating the video.",
      },
    });
    render(<TalkingAvatarPanel {...panelProps} />);

    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
    expect(screen.getByRole("status").textContent).toContain(
      "Azure is generating the video.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel generation" }));
    expect(panelProps.onCancel).toHaveBeenCalledTimes(1);
  });

  it("previews a ready video through its authenticated media route", () => {
    const panelProps = props({ job: readyJob });
    render(<TalkingAvatarPanel {...panelProps} />);

    expect(previewMock).toHaveBeenCalledWith(
      "/api/avatar/syntheses/avatar-1/video",
    );
    expect(screen.getByLabelText("Talking avatar preview").getAttribute("src")).toBe(
      "blob:validated-avatar",
    );
    expect(screen.getByText("12.4 sec")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Avatar video ready.");
    fireEvent.click(screen.getByRole("button", { name: "Regenerate avatar" }));
    // Remove is a two-step confirm: arm, then confirm.
    fireEvent.click(screen.getByRole("button", { name: "Remove avatar video" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Click again to remove this avatar video" }),
    );
    expect(panelProps.onGenerate).toHaveBeenCalledTimes(1);
    expect(panelProps.onRemove).toHaveBeenCalledTimes(1);
  });

  it("surfaces preview validation failures without rendering the remote URL", () => {
    previewState.url = null;
    previewState.error = "The avatar video source is not supported.";
    render(<TalkingAvatarPanel {...props({ job: readyJob })} />);

    expect(screen.getByRole("alert").textContent).toContain(
      "The avatar video source is not supported.",
    );
    expect(screen.queryByLabelText("Talking avatar preview")).toBeNull();
  });

  it("blocks stale output and explains scheduled ownership", () => {
    const { rerender } = render(
      <TalkingAvatarPanel {...props({ job: readyJob, stale: true })} />,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Regenerate before publishing.",
    );

    rerender(
      <TalkingAvatarPanel
        {...props({ job: { ...readyJob, publishState: "scheduled" } })}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("scheduled post");
    expect(
      (screen.getByRole("button", { name: "Regenerate avatar" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Remove avatar video" })).toBeNull();
  });

  it("disables generation without draft text and surfaces provider errors", () => {
    const { rerender } = render(
      <TalkingAvatarPanel {...props({ hasText: false })} />,
    );
    expect(
      (screen.getByRole("button", { name: "Generate avatar" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    rerender(
      <TalkingAvatarPanel {...props({ error: "Daily avatar limit reached." })} />,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Daily avatar limit reached.",
    );
  });

  it("shows how much of today's avatar allowance is left", () => {
    usageMock.mockReturnValue({ usage: usageSnapshot(), refresh: vi.fn() });
    render(<TalkingAvatarPanel {...props()} />);

    const allowance = screen.getByTestId("avatar-allowance").textContent ?? "";
    expect(allowance).toContain("12 of 20");
    expect(allowance).toContain("25:00 of video left");
    expect(allowance).toContain("resets 8:00 AM");
    expect(
      (screen.getByRole("button", { name: "Generate avatar" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("blocks generation when the daily allowance is spent", () => {
    usageMock.mockReturnValue({
      usage: usageSnapshot({ jobsRemaining: 0, jobsUsed: 20, activeJobs: 0 }),
      refresh: vi.fn(),
    });
    render(<TalkingAvatarPanel {...props()} />);

    expect(screen.getByTestId("avatar-allowance").textContent).toContain(
      "0 of 20",
    );
    expect(screen.getByTestId("avatar-allowance").textContent).toContain(
      "daily limit reached",
    );
    expect(
      (screen.getByRole("button", { name: "Generate avatar" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("downloads the original transparent WebM bytes without re-encoding", async () => {
    const alphaJob = {
      ...readyJob,
      videoUrl: "https://storage.example/avatar.webm",
      outputFormat: "webm" as const,
      hasAlpha: true,
    };
    render(<TalkingAvatarPanel {...props({ job: alphaJob })} />);

    const button = screen.getByRole("button", {
      name: "Download avatar (.webm)",
    });
    expect(screen.getByText(/WebM keeps the transparent background/)).toBeTruthy();

    fireEvent.click(button);
    await waitFor(() => expect(downloadMock).toHaveBeenCalledTimes(1));

    expect(fetchBlobMock).toHaveBeenCalledWith(
      "/api/avatar/syntheses/avatar-1/video",
    );
    const file = downloadMock.mock.calls[0][0] as File;
    expect(file.name).toBe("avatar-avatar-1.webm");
    expect(file.type).toBe("video/webm");
  });

  const alphaJob = {
    ...readyJob,
    videoUrl: "https://storage.example/avatar.webm",
    outputFormat: "webm" as const,
    hasAlpha: true,
  };

  it("starts a server render on click and downloads when it completes", async () => {
    render(
      <TalkingAvatarPanel
        {...props({ job: alphaJob, captionStyleId: "wave" })}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    );
    await waitFor(() =>
      expect(triggerCaptionMock).toHaveBeenCalledWith(
        "/api/avatar/captions/cap-1/video",
      ),
    );
    expect(enqueueCaptionMock).toHaveBeenCalledWith("avatar-1", "wave", undefined, "webm");
    expect(fetchCaptionMock).toHaveBeenCalledWith("cap-1");
    // The raw source download stays available alongside the baked one.
    expect(
      screen.getByRole("button", { name: "Download avatar (.webm)" }),
    ).toBeTruthy();
  });

  it("passes the chosen caption font scale to the server render", async () => {
    render(
      <TalkingAvatarPanel
        {...props({
          job: alphaJob,
          captionStyleId: "wave",
          captionFontScale: 1.5,
        })}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    );
    await waitFor(() =>
      expect(enqueueCaptionMock).toHaveBeenCalledWith("avatar-1", "wave", 1.5, "webm"),
    );
  });

  it("re-renders instead of downloading a completed render at another size", async () => {
    latestCaptionMock.mockResolvedValue(
      captionJobState({
        status: "completed",
        progress: 1,
        downloadUrl: "/api/avatar/captions/cap-1/video",
        captionFontScale: 1,
      }),
    );
    render(
      <TalkingAvatarPanel
        {...props({ job: alphaJob, captionFontScale: 1.5 })}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    );
    await waitFor(() =>
      expect(enqueueCaptionMock).toHaveBeenCalledWith(
        "avatar-1",
        "bounce",
        1.5,
        "webm",
      ),
    );
  });

  it("enqueues a ProRes MOV render when the MOV format is selected", async () => {
    render(<TalkingAvatarPanel {...props({ job: alphaJob })} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "MOV ProRes" }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Download avatar with subtitles (.mov)",
      }),
    );
    await waitFor(() =>
      expect(enqueueCaptionMock).toHaveBeenCalledWith(
        "avatar-1",
        "bounce",
        undefined,
        "mov",
      ),
    );
  });

  it("downloads an already-completed render without re-enqueuing", async () => {
    latestCaptionMock.mockResolvedValue(
      captionJobState({
        status: "completed",
        progress: 1,
        downloadUrl: "/api/avatar/captions/cap-1/video",
      }),
    );
    render(<TalkingAvatarPanel {...props({ job: alphaJob })} />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    );
    expect(triggerCaptionMock).toHaveBeenCalledWith(
      "/api/avatar/captions/cap-1/video",
    );
    expect(enqueueCaptionMock).not.toHaveBeenCalled();
  });

  it("shows server render progress on the button", async () => {
    enqueueCaptionMock.mockResolvedValue(
      captionJobState({ status: "running", progress: 0.5 }),
    );
    fetchCaptionMock.mockResolvedValue(
      captionJobState({ status: "running", progress: 0.5 }),
    );
    render(<TalkingAvatarPanel {...props({ job: alphaJob })} />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    );
    expect(
      await screen.findByRole("button", {
        name: /Rendering avatar with subtitles… 50%/,
      }),
    ).toBeTruthy();
  });

  it("surfaces an enqueue failure and re-enables the button", async () => {
    enqueueCaptionMock.mockRejectedValue(
      new Error("Too many caption renders are already in progress."),
    );
    render(<TalkingAvatarPanel {...props({ job: alphaJob })} />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Too many caption renders",
      ),
    );
    expect(triggerCaptionMock).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole("button", {
          name: "Download avatar with subtitles (.webm)",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("surfaces a failed server render's error", async () => {
    enqueueCaptionMock.mockResolvedValue(
      captionJobState({ status: "queued", progress: 0, downloadUrl: null }),
    );
    fetchCaptionMock.mockResolvedValue(
      captionJobState({
        status: "failed",
        progress: null,
        error: "The speech service returned no usable word timings for this voice.",
        downloadUrl: null,
      }),
    );
    render(<TalkingAvatarPanel {...props({ job: alphaJob })} />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "no usable word timings",
      ),
    );
    expect(triggerCaptionMock).not.toHaveBeenCalled();
  });

  it("cancels an in-flight server render on request", async () => {
    enqueueCaptionMock.mockResolvedValue(
      captionJobState({ status: "queued", progress: 0, downloadUrl: null }),
    );
    fetchCaptionMock.mockResolvedValue(
      captionJobState({ status: "running", progress: 0.3 }),
    );
    render(<TalkingAvatarPanel {...props({ job: alphaJob })} />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Cancel render/ }),
    );
    expect(cancelCaptionMock).toHaveBeenCalledWith("cap-1");
    expect(
      await screen.findByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    ).toBeTruthy();
    expect(triggerCaptionMock).not.toHaveBeenCalled();
  });

  it("ignores a double-click while a captioned render is being started", async () => {
    enqueueCaptionMock.mockImplementation(() => new Promise(() => {}));
    render(<TalkingAvatarPanel {...props({ job: alphaJob })} />);
    const button = screen.getByRole("button", {
      name: "Download avatar with subtitles (.webm)",
    });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(enqueueCaptionMock).toHaveBeenCalledTimes(1);
  });

  it("does not download a render that completes after the job changes", async () => {
    let resolveEnqueue!: (job: PublicAvatarCaptionJob) => void;
    enqueueCaptionMock.mockImplementation(
      () =>
        new Promise<PublicAvatarCaptionJob>((resolve) => {
          resolveEnqueue = resolve;
        }),
    );
    const { rerender } = render(
      <TalkingAvatarPanel {...props({ job: alphaJob })} />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    );
    await waitFor(() => expect(enqueueCaptionMock).toHaveBeenCalledTimes(1));

    rerender(
      <TalkingAvatarPanel
        {...props({ job: { ...alphaJob, id: "avatar-2" } })}
      />,
    );
    await act(async () => {
      resolveEnqueue(captionJobState({ status: "queued", downloadUrl: null }));
    });
    expect(triggerCaptionMock).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole("button", {
          name: "Download avatar with subtitles (.webm)",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it("does not download a render that completes after unmount", async () => {
    let resolveEnqueue!: (job: PublicAvatarCaptionJob) => void;
    enqueueCaptionMock.mockImplementation(
      () =>
        new Promise<PublicAvatarCaptionJob>((resolve) => {
          resolveEnqueue = resolve;
        }),
    );
    const { unmount } = render(
      <TalkingAvatarPanel {...props({ job: alphaJob })} />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    );
    await waitFor(() => expect(enqueueCaptionMock).toHaveBeenCalledTimes(1));
    unmount();

    await act(async () => {
      resolveEnqueue(captionJobState({ status: "queued", downloadUrl: null }));
    });
    expect(triggerCaptionMock).not.toHaveBeenCalled();
  });

  it("hides the captioned download for opaque avatars", () => {
    render(<TalkingAvatarPanel {...props({ job: readyJob })} />);
    expect(
      screen.queryByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    ).toBeNull();
  });

  it("hides the captioned download when subtitles are off", () => {
    render(
      <TalkingAvatarPanel
        {...props({ job: alphaJob, subtitlesEnabled: false })}
      />,
    );
    expect(
      screen.queryByRole("button", {
        name: /Download avatar with subtitles/,
      }),
    ).toBeNull();
  });

  it("offers the captioned download in browsers without VP9/alpha preview support (server-rendered)", () => {
    render(
      <TalkingAvatarPanel
        {...props({ job: alphaJob, transparencySupported: false })}
      />,
    );
    expect(
      screen.getByRole("button", {
        name: "Download avatar with subtitles (.webm)",
      }),
    ).toBeTruthy();
  });

  it("explains the missing captioned download when the job voice has no word timing", () => {
    boundariesSupportMock.mockReturnValue(false);
    const hdJob = {
      ...alphaJob,
      voiceId: "en-US-Adam:DragonHDLatestNeural" as const,
    };
    render(
      <TalkingAvatarPanel
        {...props({ job: hdJob, subtitlesEnabled: true })}
      />,
    );
    expect(screen.getByText(/no word timing/)).toBeTruthy();
    expect(screen.getByText(/Pick a voice with word timing/)).toBeTruthy();
  });

  it("does not show the no-timing hint when subtitles are off", () => {
    boundariesSupportMock.mockReturnValue(false);
    const hdJob = {
      ...alphaJob,
      voiceId: "en-US-Adam:DragonHDLatestNeural" as const,
    };
    render(
      <TalkingAvatarPanel
        {...props({ job: hdJob, subtitlesEnabled: false })}
      />,
    );
    expect(screen.queryByText(/no word timing/)).toBeNull();
  });


  it("surfaces an avatar download failure until the job changes", async () => {
    fetchBlobMock.mockRejectedValue(new Error("storage offline"));
    const { rerender } = render(
      <TalkingAvatarPanel {...props({ job: readyJob })} />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Download avatar (.mp4)" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("storage offline"),
    );
    expect(screen.getByRole("button", { name: "Download avatar (.mp4)" })).toBeEnabled();
    expect(downloadMock).not.toHaveBeenCalled();

    rerender(
      <TalkingAvatarPanel
        {...props({ job: { ...readyJob, id: "avatar-2" } })}
      />,
    );
    expect(screen.queryByText("storage offline")).toBeNull();
    expect(screen.getByRole("button", { name: "Download avatar (.mp4)" })).toBeEnabled();
  });

  it("does not save or report an obsolete download after its job changes", async () => {
    let rejectDownload!: (error: Error) => void;
    fetchBlobMock.mockReturnValue(
      new Promise<Blob>((_, reject) => {
        rejectDownload = reject;
      }),
    );
    const { rerender } = render(
      <TalkingAvatarPanel {...props({ job: readyJob })} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Download avatar (.mp4)" }),
    );
    await waitFor(() => expect(fetchBlobMock).toHaveBeenCalledTimes(1));

    rerender(
      <TalkingAvatarPanel
        {...props({ job: { ...readyJob, id: "avatar-2" } })}
      />,
    );
    await act(async () => {
      rejectDownload(new Error("storage offline"));
      await Promise.resolve();
    });

    expect(downloadMock).not.toHaveBeenCalled();
    expect(screen.queryByText("storage offline")).toBeNull();
    expect(screen.getByRole("button", { name: "Download avatar (.mp4)" })).toBeEnabled();
  });

  it("ignores a download that finishes after the panel unmounts", async () => {
    let resolveDownload!: (blob: Blob) => void;
    fetchBlobMock.mockReturnValue(
      new Promise<Blob>((resolve) => {
        resolveDownload = resolve;
      }),
    );
    const { unmount } = render(
      <TalkingAvatarPanel {...props({ job: readyJob })} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Download avatar (.mp4)" }),
    );
    await waitFor(() => expect(fetchBlobMock).toHaveBeenCalledTimes(1));
    unmount();

    await act(async () => {
      resolveDownload(new Blob(["mp4"], { type: "video/mp4" }));
      await Promise.resolve();
    });
    expect(downloadMock).not.toHaveBeenCalled();
  });
});
