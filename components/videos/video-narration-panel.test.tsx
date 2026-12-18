// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TtsNarrationController } from "@/components/tts/use-tts-narration";
import { VideoNarrationPanel } from "./video-narration-panel";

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

describe("VideoNarrationPanel subtitles", () => {
  it("offers the same toggle and animation styles as Reels", () => {
    const onSubtitlesEnabledChange = vi.fn();
    const onCaptionStyleIdChange = vi.fn();
    render(
      <VideoNarrationPanel
        narration={controller()}
        subtitlesEnabled
        onSubtitlesEnabledChange={onSubtitlesEnabledChange}
        captionStyleId="bounce"
        onCaptionStyleIdChange={onCaptionStyleIdChange}
        disabled={false}
      />,
    );

    const toggle = screen.getByRole("switch", { name: /Animated subtitles/ });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(onSubtitlesEnabledChange).toHaveBeenCalledWith(false);
    const picker = screen.getByRole("combobox", { name: /Subtitle animation/ });
    expect(picker).toHaveTextContent("Bounce");
    expect(picker).toHaveTextContent("Karaoke fade");
    expect(picker).toHaveTextContent("Wave");
    expect(picker).toHaveTextContent("Typewriter");
    fireEvent.change(picker, { target: { value: "wave" } });
    expect(onCaptionStyleIdChange).toHaveBeenCalledWith("wave");
  });

  it("hides the style picker when subtitles are off", () => {
    render(
      <VideoNarrationPanel
        narration={controller()}
        subtitlesEnabled={false}
        disabled={false}
      />,
    );
    expect(
      screen.queryByRole("combobox", { name: /Subtitle animation/ }),
    ).not.toBeInTheDocument();
  });

  it("hides exact-word subtitle controls for AssemblyAI", () => {
    render(
      <VideoNarrationPanel
        narration={controller({ provider: "assemblyai" })}
        disabled={false}
      />,
    );
    expect(
      screen.queryByRole("switch", { name: /Animated subtitles/ }),
    ).not.toBeInTheDocument();
  });

  it("renders and updates the subtitle size slider when enabled and wired", () => {
    const onCaptionFontScaleChange = vi.fn();
    render(
      <VideoNarrationPanel
        narration={controller()}
        subtitlesEnabled
        captionStyleId="bounce"
        captionFontScale={1.25}
        onCaptionFontScaleChange={onCaptionFontScaleChange}
        disabled={false}
      />,
    );

    const slider = screen.getByRole("slider", { name: /Subtitle size/ });
    expect(slider).toHaveValue("1.25");
    expect(screen.getByText("125%")).toBeInTheDocument();
    fireEvent.change(slider, { target: { value: "1.6" } });
    expect(onCaptionFontScaleChange).toHaveBeenCalledWith(1.6);
  });
});
