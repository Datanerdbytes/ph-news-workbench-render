// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FinalReelPreview } from "./final-reel-preview";
import { drawReelEffect } from "@/lib/reels/effects";
import { drawNarrationCaptions } from "@/lib/narration-captions";

vi.mock("@/lib/reels/effects", () => ({
  drawReelEffect: vi.fn(),
  getReelEffect: vi.fn(() => null),
}));

vi.mock("@/lib/narration-captions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/narration-captions")>();
  return { ...actual, drawNarrationCaptions: vi.fn() };
});

const baseProps = {
  videoUrl: "blob:reel",
  caption: "A narrated reel",
  slots: { start: null, middle: null, end: null },
  loops: { start: false, middle: false, end: false },
  values: {},
};

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FinalReelPreview narration", () => {
  it("does not autoplay and synchronizes narration with video controls", () => {
    render(
      <FinalReelPreview
        {...baseProps}
        narrationUrl="blob:narration"
        narrationDuration={12.5}
        originalAudioVolume={0.25}
        narrationState="ready"
      />,
    );

    const video = screen.getByLabelText("Reel preview") as HTMLVideoElement;
    const audio = screen.getByLabelText(
      "Narration preview audio",
    ) as HTMLAudioElement;
    expect(video).toHaveClass("object-cover");
    expect(video.volume).toBe(0.25);
    expect(audio).toHaveAttribute("src", "blob:narration");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Narration ready · 12.5s",
    );
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();

    video.currentTime = 2;
    fireEvent.play(video);
    expect(audio.currentTime).toBe(2);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);

    fireEvent.pause(video);
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Stop preview" }));
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(3);
    expect(audio.currentTime).toBe(0);
  });

  it("warns when the voice-over is longer than the footage", () => {
    render(
      <FinalReelPreview
        {...baseProps}
        narrationUrl="blob:narration"
        narrationDuration={15.2}
        narrationState="ready"
      />,
    );

    const video = screen.getByLabelText("Reel preview") as HTMLVideoElement;
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 10,
    });
    fireEvent.loadedMetadata(video);

    expect(
      screen.getByText(
        "Voice-over is 6 seconds longer than the footage. Add footage or shorten the voice-over to match.",
      ),
    ).toBeInTheDocument();

    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 20,
    });
    fireEvent.durationChange(video);
    expect(
      screen.queryByText(/Voice-over is .* longer than the footage/),
    ).not.toBeInTheDocument();
  });

  it("draws an effect-only video overlay using narration time when it runs longer", () => {
    const context = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    const raf: { current: FrameRequestCallback | null } = { current: null };
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      raf.current = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    render(
      <FinalReelPreview
        {...baseProps}
        narrationUrl="blob:narration"
        narrationState="ready"
        effectId="midnight-ink"
      />,
    );
    const video = screen.getByLabelText("Reel preview") as HTMLVideoElement;
    const audio = screen.getByLabelText(
      "Narration preview audio",
    ) as HTMLAudioElement;
    video.currentTime = 2;
    audio.currentTime = 3;
    raf.current?.(0);

    expect(document.querySelector("canvas")).not.toBeNull();
    expect(drawReelEffect).toHaveBeenCalledWith(
      context,
      "midnight-ink",
      3,
    );
  });

  it("draws word captions from the narration playhead", () => {
    const context = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    const raf: { current: FrameRequestCallback | null } = { current: null };
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      raf.current = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    render(
      <FinalReelPreview
        {...baseProps}
        narrationUrl="blob:narration"
        narrationState="ready"
        wordBoundaries={[
          { text: "Hello", offsetMs: 0, durationMs: 500 },
          { text: "world", offsetMs: 500, durationMs: 500 },
        ]}
      />,
    );
    const audio = screen.getByLabelText(
      "Narration preview audio",
    ) as HTMLAudioElement;
    audio.currentTime = 1.25;
    raf.current?.(0);

    expect(document.querySelector("canvas")).not.toBeNull();
    expect(drawNarrationCaptions).toHaveBeenCalledWith(
      context,
      expect.any(Array),
      1250,
      { width: 1080, height: 1920, styleId: "bounce" },
    );
  });

  it("draws word captions with the picked subtitle animation", () => {
    const context = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    const raf: { current: FrameRequestCallback | null } = { current: null };
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      raf.current = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    render(
      <FinalReelPreview
        {...baseProps}
        narrationUrl="blob:narration"
        narrationState="ready"
        captionStyleId="typewriter"
        wordBoundaries={[
          { text: "Hello", offsetMs: 0, durationMs: 500 },
          { text: "world", offsetMs: 500, durationMs: 500 },
        ]}
      />,
    );
    const audio = screen.getByLabelText(
      "Narration preview audio",
    ) as HTMLAudioElement;
    audio.currentTime = 1.25;
    raf.current?.(0);

    expect(drawNarrationCaptions).toHaveBeenCalledWith(
      context,
      expect.any(Array),
      1250,
      { width: 1080, height: 1920, styleId: "typewriter" },
    );
  });

  it("mutes source audio immediately without muting narration", () => {
    const { rerender } = render(
      <FinalReelPreview
        {...baseProps}
        narrationUrl="blob:narration"
        originalAudioVolume={0.25}
        narrationState="ready"
        muteOriginalAudio
      />,
    );
    const video = screen.getByLabelText("Reel preview") as HTMLVideoElement;
    expect(video.volume).toBe(0);
    expect(screen.getByLabelText("Narration preview audio")).toBeInTheDocument();

    rerender(
      <FinalReelPreview
        {...baseProps}
        narrationUrl="blob:narration"
        originalAudioVolume={0.25}
        narrationState="ready"
        muteOriginalAudio={false}
      />,
    );
    expect(video.volume).toBe(0.25);
  });

  it("keeps stale narration out of the preview and restores source volume", () => {
    const { rerender } = render(
      <FinalReelPreview
        {...baseProps}
        narrationUrl="blob:old-narration"
        originalAudioVolume={0.25}
        narrationState="ready"
      />,
    );
    const video = screen.getByLabelText("Reel preview") as HTMLVideoElement;
    expect(video.volume).toBe(0.25);

    rerender(
      <FinalReelPreview
        {...baseProps}
        narrationUrl={null}
        originalAudioVolume={0.25}
        narrationState="stale"
      />,
    );

    expect(
      screen.queryByLabelText("Narration preview audio"),
    ).not.toBeInTheDocument();
    expect(video).toHaveClass("object-contain");
    expect(video.volume).toBe(1);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Narration needs regeneration",
    );
  });

  it("clamps original audio volume and updates it without autoplay", () => {
    const { rerender } = render(
      <FinalReelPreview
        {...baseProps}
        narrationUrl="blob:narration"
        originalAudioVolume={2}
        narrationState="ready"
      />,
    );
    const video = screen.getByLabelText("Reel preview") as HTMLVideoElement;
    expect(video.volume).toBe(1);

    rerender(
      <FinalReelPreview
        {...baseProps}
        narrationUrl="blob:narration"
        originalAudioVolume={-1}
        narrationState="ready"
      />,
    );
    expect(video.volume).toBe(0);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  });

  describe("photo slideshow mode", () => {
    let drawImage: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      vi.stubGlobal(
        "matchMedia",
        vi.fn(() => ({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
      );
      vi.stubGlobal(
        "Image",
        class {
          naturalWidth = 1080;
          naturalHeight = 1920;
          onload: (() => void) | null = null;
          set src(_value: string) {
            queueMicrotask(() => this.onload?.());
          }
        },
      );
      drawImage = vi.fn();
      const context = {
        setTransform: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        drawImage,
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
      };
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        context as unknown as CanvasRenderingContext2D,
      );
      vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
      vi.stubGlobal("cancelAnimationFrame", vi.fn());
    });

    it("loads photos into a vertical canvas without autoplay", async () => {
      render(
        <FinalReelPreview
          {...baseProps}
          videoUrl={null}
          photoSources={["blob:one"]}
          photoDuration={3}
        />,
      );

      expect(screen.getByRole("img", { name: "Photo slideshow preview" })).toBeInTheDocument();
      expect(screen.queryByLabelText("Reel preview")).not.toBeInTheDocument();
      await waitFor(() => expect(drawImage).toHaveBeenCalled());
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
      expect(screen.getByText("0.0 / 3.0s")).toBeInTheDocument();
    });

    it("passes Midnight Ink into the shared photo frame renderer", async () => {
      render(
        <FinalReelPreview
          {...baseProps}
          videoUrl={null}
          photoSources={["blob:one"]}
          photoDuration={3}
          effectId="midnight-ink"
        />,
      );
      await waitFor(() => expect(drawImage).toHaveBeenCalled());
      expect(drawReelEffect).toHaveBeenCalledWith(
        expect.anything(),
        "midnight-ink",
        0,
      );
    });

    it("plays, pauses, and seeks synchronized narration", async () => {
      render(
        <FinalReelPreview
          {...baseProps}
          videoUrl={null}
          photoSources={["blob:one"]}
          photoDuration={3}
          narrationUrl="blob:narration"
          narrationState="ready"
        />,
      );

      await waitFor(() => expect(drawImage).toHaveBeenCalled());
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);

      fireEvent.change(screen.getByRole("slider", { name: "Slideshow preview position" }), {
        target: { value: "1.5" },
      });
      expect(screen.getByText("1.5 / 3.0s")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    });

    it("continues from a new position when seeking during playback", async () => {
      render(
        <FinalReelPreview
          {...baseProps}
          videoUrl={null}
          photoSources={["blob:one"]}
          photoDuration={3}
        />,
      );
      await waitFor(() => expect(drawImage).toHaveBeenCalled());

      let now = 0;
      const callbacks: FrameRequestCallback[] = [];
      vi.spyOn(performance, "now").mockImplementation(() => now);
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
        callbacks.push(callback);
        return callbacks.length;
      });

      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      expect(callbacks).toHaveLength(1);
      now = 500;
      await act(async () => callbacks.shift()?.(500));
      expect(screen.getByText("0.5 / 3.0s")).toBeInTheDocument();

      fireEvent.change(screen.getByRole("slider", { name: "Slideshow preview position" }), {
        target: { value: "1.5" },
      });
      now = 1000;
      await act(async () => callbacks.shift()?.(1000));
      expect(screen.getByText("2.0 / 3.0s")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    });

    it("keeps a static preview when reduced motion is requested", async () => {
      vi.stubGlobal(
        "matchMedia",
        vi.fn(() => ({
          matches: true,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
      );
      render(
        <FinalReelPreview
          {...baseProps}
          videoUrl={null}
          photoSources={["blob:one"]}
          photoDuration={3}
        />,
      );
      await waitFor(() => expect(drawImage).toHaveBeenCalled());
      expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
      expect(screen.getByText(/Reduced motion is on/)).toBeInTheDocument();
    });
  });
});
