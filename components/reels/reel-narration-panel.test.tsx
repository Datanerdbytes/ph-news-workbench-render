// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TtsNarrationController } from "@/components/tts/use-tts-narration";
import { ReelNarrationPanel } from "./reel-narration-panel";

function controller(
  overrides: Partial<TtsNarrationController> = {},
): TtsNarrationController {
  return {
    enabled: true,
    setEnabled: vi.fn(),
    text: "Spoken intro",
    setText: vi.fn(),
    normalizedText: "Spoken intro",
    textTooLong: false,
    language: "en",
    setLanguage: vi.fn(),
    provider: "azure",
    providerConfigured: true,
    providerLoading: false,
    providerRefreshing: false,
    settingsLoaded: true,
    settingsError: "",
    clonedVoiceIds: [],
    elevenLabsVoiceIds: [],
    voiceId: "en-PH-RosaNeural",
    setVoiceId: vi.fn(),
    speed: 1,
    setSpeed: vi.fn(),
    effectiveSpeed: 1,
    originalVolume: 0.25,
    setOriginalVolume: vi.fn(),
    audio: null,
    generating: false,
    error: "",
    stale: false,
    ready: false,
    hasMedia: true,
    browserSupported: true,
    validationError: "",
    unavailableReason: "Generate the voice-over before publishing",
    canGenerate: true,
    generate: vi.fn(),
    cancel: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
    setDuration: vi.fn(),
    ...overrides,
  };
}

afterEach(cleanup);

describe("ReelNarrationPanel", () => {
  it("copies the caption once and shows the normalized character count", () => {
    const narration = controller({
      text: "**Hello** world",
      normalizedText: "Hello world",
    });
    render(
      <ReelNarrationPanel
        caption="The full caption with #hashtags"
        narration={narration}
        disabled={false}
      />,
    );

    expect(screen.getByLabelText("Narration script")).toHaveValue(
      "**Hello** world",
    );
    expect(screen.getByText("11 / 5,000")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use caption" }));
    expect(narration.setText).toHaveBeenCalledWith(
      "The full caption with #hashtags",
    );
  });

  it("reuses the same controls for standalone voiceover export", () => {
    render(
      <ReelNarrationPanel
        caption="A reel-only caption"
        narration={controller({ enabled: false, hasMedia: false })}
        standalone
        disabled={false}
      />,
    );

    expect(screen.queryByRole("switch", { name: /Voice-over/ })).toBeNull();
    expect(screen.getByLabelText("Voiceover script")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Use caption" })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Animated subtitles/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Generate voice-over" })).toBeEnabled();
  });

  it("wires language changes and voice generation", () => {
    const narration = controller();
    render(
      <ReelNarrationPanel caption="" narration={narration} disabled={false} />,
    );

    fireEvent.change(screen.getByLabelText("Language"), {
      target: { value: "tl" },
    });
    expect(narration.setLanguage).toHaveBeenCalledWith("tl");
    fireEvent.click(screen.getByRole("button", { name: "Generate voice-over" }));
    expect(narration.generate).toHaveBeenCalledTimes(1);
  });

  it("shows overlong scripts as an error and blocks generation", () => {
    const narration = controller({
      text: "x".repeat(5001),
      normalizedText: "x".repeat(5001),
      textTooLong: true,
      canGenerate: false,
      validationError: "Narration is limited to 5000 characters.",
    });
    render(
      <ReelNarrationPanel caption="" narration={narration} disabled={false} />,
    );

    expect(
      screen.getByRole("button", { name: "Generate voice-over" }),
    ).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Narration is limited to 5000 characters.",
    );
  });

  it("offers cancellation while generation is running", () => {
    const narration = controller({ generating: true });
    render(
      <ReelNarrationPanel caption="" narration={narration} disabled={false} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(narration.cancel).toHaveBeenCalledTimes(1);
  });

  it("hides the original-volume slider when source audio is muted", () => {
    render(
      <ReelNarrationPanel
        caption=""
        narration={controller()}
        originalAudioMuted
        disabled={false}
      />,
    );
    expect(
      screen.queryByRole("slider", { name: /Original video volume/ }),
    ).not.toBeInTheDocument();
  });

  it("exposes an Azure subtitle toggle", () => {
    const onSubtitlesEnabledChange = vi.fn();
    render(
      <ReelNarrationPanel
        caption=""
        narration={controller()}
        subtitlesEnabled={false}
        onSubtitlesEnabledChange={onSubtitlesEnabledChange}
        disabled={false}
      />,
    );

    const toggle = screen.getByRole("switch", { name: /Animated subtitles/ });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(onSubtitlesEnabledChange).toHaveBeenCalledWith(true);
  });

  it("hides exact subtitle controls for AssemblyAI", () => {
    render(
      <ReelNarrationPanel
        caption=""
        narration={controller({ provider: "assemblyai" })}
        disabled={false}
      />,
    );

    expect(
      screen.queryByRole("switch", { name: /Animated subtitles/ }),
    ).not.toBeInTheDocument();
  });

  it("offers the subtitle animation picker while subtitles are on", () => {
    const onCaptionStyleIdChange = vi.fn();
    render(
      <ReelNarrationPanel
        caption=""
        narration={controller()}
        subtitlesEnabled
        captionStyleId="bounce"
        onCaptionStyleIdChange={onCaptionStyleIdChange}
        disabled={false}
      />,
    );

    const picker = screen.getByRole("combobox", {
      name: /Subtitle animation/,
    });
    fireEvent.change(picker, { target: { value: "typewriter" } });
    expect(onCaptionStyleIdChange).toHaveBeenCalledWith("typewriter");
  });

  it("hides the subtitle animation picker while subtitles are off", () => {
    render(
      <ReelNarrationPanel
        caption=""
        narration={controller()}
        subtitlesEnabled={false}
        disabled={false}
      />,
    );

    expect(
      screen.queryByRole("combobox", { name: /Subtitle animation/ }),
    ).not.toBeInTheDocument();
  });

  it("uses photo-specific copy, hides source volume, and exposes waveform controls", () => {
    const onShowWaveformChange = vi.fn();
    render(
      <ReelNarrationPanel
        caption=""
        narration={controller({ hasMedia: false })}
        mediaKind="photos"
        showWaveform
        onShowWaveformChange={onShowWaveformChange}
        disabled={false}
      />,
    );

    expect(screen.getByText(/Narrate this photo slideshow/)).toBeInTheDocument();
    expect(screen.getByText(/Add at least one photo/)).toBeInTheDocument();
    expect(
      screen.queryByRole("slider", { name: /Original video volume/ }),
    ).not.toBeInTheDocument();
    const waveform = screen.getByRole("switch", { name: /Show waveform on photos/ });
    expect(waveform).toHaveAttribute("aria-checked", "true");
    fireEvent.click(waveform);
    expect(onShowWaveformChange).toHaveBeenCalledWith(false);
  });
});
