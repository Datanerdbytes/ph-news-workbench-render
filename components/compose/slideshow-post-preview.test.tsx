// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SlideshowCanvasFrame } from "./slideshow-post-preview";
import { drawNarrationCaptions } from "@/lib/narration-captions";

const { drawSlideshowFrame, drawNarrationWaveform } = vi.hoisted(() => ({
  drawSlideshowFrame: vi.fn(),
  drawNarrationWaveform: vi.fn(),
}));

vi.mock("@/lib/narration-captions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/narration-captions")>()),
  drawNarrationCaptions: vi.fn(),
}));

vi.mock("@/lib/videos/slideshow-presets", () => ({
  drawSlideshowFrame,
  SLIDESHOW_WIDTH: 1920,
  SLIDESHOW_HEIGHT: 1080,
  SLIDESHOW_LOOP_SECONDS: 3,
}));
vi.mock("@/lib/videos/waveform", () => ({
  drawNarrationWaveform,
  computeNarrationPeaks: vi.fn(),
  WAVEFORM_BAR_COUNT: 34,
}));

class FakeImage {
  static loaded = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_value: string) {
    queueMicrotask(() => {
      FakeImage.loaded += 1;
      this.onload?.();
    });
  }
}

let frames: { id: number; callback: FrameRequestCallback }[];
let nextFrameId: number;

function pushFrame() {
  const next = frames.shift();
  next?.callback(performance.now());
}

/** Let the fake images' onload microtasks settle so photos are loaded. */
async function photosLoaded() {
  await vi.waitFor(() => expect(FakeImage.loaded).toBeGreaterThan(0));
}

beforeEach(() => {
  vi.clearAllMocks();
  frames = [];
  nextFrameId = 0;
  FakeImage.loaded = 0;
  vi.stubGlobal("Image", FakeImage);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = ++nextFrameId;
    frames.push({ id, callback });
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames = frames.filter((frame) => frame.id !== id);
  });
  vi.spyOn(performance, "now").mockReturnValue(0);
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  );
  // jsdom canvases have no 2D context; give both the visible canvas and the
  // offscreen design canvas a stub so the effect gets past its guards.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    fillStyle: "",
    save: vi.fn(),
    restore: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SlideshowCanvasFrame", () => {
  it("plays the selected slideshow preset on a loop with the attached photos", async () => {
    render(
      <SlideshowCanvasFrame
        images={["photo-1", "photo-2"]}
        presetId="carousel"
        peaks={null}
        showWaveform={false}
        loopPhotos={false}
      />
    );
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    await photosLoaded();
    pushFrame();

    expect(drawSlideshowFrame).toHaveBeenCalledTimes(1);
    const [context, photos, , duration, box, presetId] =
      drawSlideshowFrame.mock.calls[0];
    expect(context).toBeTypeOf("object");
    expect(photos).toHaveLength(2);
    // Two photos at 2.4s each, on the bake's design canvas.
    expect(duration).toBe(4.8);
    expect(box).toEqual({ w: 1920, h: 1080 });
    expect(presetId).toBe("carousel");
    // No waveform until the toggle is on.
    expect(drawNarrationWaveform).not.toHaveBeenCalled();
  });

  it("rides the waveform pill only when the toggle is on", async () => {
    const { rerender } = render(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={[0.2, 0.8]}
        showWaveform
        loopPhotos={false}
      />
    );
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    pushFrame();
    expect(drawNarrationWaveform).toHaveBeenCalledTimes(1);
    expect(drawNarrationWaveform.mock.calls[0][1].peaks).toEqual([0.2, 0.8]);

    // Flipping the toggle off applies on the next tick without a remount.
    rerender(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={[0.2, 0.8]}
        showWaveform={false}
        loopPhotos={false}
      />
    );
    drawNarrationWaveform.mockClear();
    pushFrame();
    expect(drawNarrationWaveform).not.toHaveBeenCalled();
  });

  it("applies a preset change without restarting the loop", async () => {
    const { rerender } = render(
      <SlideshowCanvasFrame
        images={["photo-1", "photo-2"]}
        presetId="straight"
        peaks={null}
        showWaveform={false}
        loopPhotos={false}
      />
    );
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    await photosLoaded();
    rerender(
      <SlideshowCanvasFrame
        images={["photo-1", "photo-2"]}
        presetId="carousel"
        peaks={null}
        showWaveform={false}
        loopPhotos={false}
      />
    );
    pushFrame();
    expect(drawSlideshowFrame.mock.calls[0][5]).toBe("carousel");
    expect(frames).toHaveLength(1);
  });

  it("repeats the photos on the bake's dwell when looping is on", async () => {
    render(
      <SlideshowCanvasFrame
        images={["photo-1", "photo-2"]}
        presetId="carousel"
        peaks={null}
        showWaveform={false}
        loopPhotos
      />
    );
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    await photosLoaded();
    pushFrame();

    const [, , , duration, , , options] = drawSlideshowFrame.mock.calls[0];
    // Two photos at the bake's 3s dwell, rather than stretched across a
    // narration length the rail doesn't know.
    expect(duration).toBe(6);
    expect(options).toEqual({ loop: true });

    // Past one full pass the loop keeps painting instead of freezing.
    drawSlideshowFrame.mockClear();
    vi.mocked(performance.now).mockReturnValue(7_500);
    pushFrame();
    expect(drawSlideshowFrame).toHaveBeenCalledTimes(1);
    expect(drawSlideshowFrame.mock.calls[0][2]).toBe(7.5);
  });

  it("draws the chosen caption animation from the narration playhead", async () => {
    render(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={null}
        showWaveform={false}
        loopPhotos={false}
        narrationUrl="blob:narration"
        narrationDuration={4}
        captionCues={[
          {
            words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
            startMs: 0,
            endMs: 500,
          },
        ]}
        captionStyleId="wave"
      />,
    );
    await photosLoaded();
    const audio = screen.getByLabelText(
      "Narration preview audio",
    ) as HTMLAudioElement;
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    audio.currentTime = 1.25;
    await act(async () => pushFrame());

    expect(drawNarrationCaptions).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.any(Array),
      1250,
      { width: 1920, height: 1080, fontSize: 67, styleId: "wave" },
    );
    expect(drawSlideshowFrame).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.any(Array),
      1.25,
      4,
      expect.anything(),
      "straight",
      { loop: false },
    );
  });

  it("sizes the canvas to the chosen frame aspect", async () => {
    const { container } = render(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={null}
        showWaveform={false}
        loopPhotos={false}
        frame={{ presetId: "9:16", fit: "fit" }}
      />,
    );
    await photosLoaded();
    const canvas = container.querySelector("canvas")!;
    expect(canvas.height).toBeGreaterThan(canvas.width);
  });

  it("plays the avatar audio and drives captions from its playhead", async () => {
    render(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={null}
        showWaveform={false}
        loopPhotos={false}
        avatarUrl="/api/avatar/syntheses/job-1/video"
        avatarDuration={4}
        captionCues={[
          {
            words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
            startMs: 0,
            endMs: 500,
          },
        ]}
        captionStyleId="wave"
      />,
    );
    await photosLoaded();
    const avatar = screen.getByLabelText(
      "Avatar preview audio",
    ) as HTMLVideoElement;
    expect(avatar.tagName).toBe("VIDEO");
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
    avatar.currentTime = 1.25;
    await act(async () => pushFrame());

    expect(drawNarrationCaptions).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.any(Array),
      1250,
      { width: 1920, height: 1080, fontSize: 67, styleId: "wave" },
    );
    expect(drawSlideshowFrame).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.any(Array),
      1.25,
      4,
      expect.anything(),
      "straight",
      { loop: false },
    );
  });

  it("scales caption font size in the slideshow preview", async () => {
    render(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={null}
        showWaveform={false}
        loopPhotos={false}
        narrationUrl="blob:narration"
        narrationDuration={4}
        captionFontScale={2}
        captionCues={[
          {
            words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
            startMs: 0,
            endMs: 500,
          },
        ]}
        captionStyleId="wave"
      />,
    );
    await photosLoaded();
    const audio = screen.getByLabelText(
      "Narration preview audio",
    ) as HTMLAudioElement;
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    audio.currentTime = 1.25;
    await act(async () => pushFrame());

    expect(drawNarrationCaptions).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.any(Array),
      1250,
      { width: 1920, height: 1080, fontSize: 134, styleId: "wave" },
    );
  });

  it("repaints a paused narration canvas when caption style or waveform changes", async () => {
    const { rerender } = render(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={[0.2, 0.8]}
        showWaveform={false}
        loopPhotos={false}
        narrationUrl="blob:narration"
        narrationDuration={4}
        captionCues={[
          {
            words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
            startMs: 0,
            endMs: 500,
          },
        ]}
        captionStyleId="bounce"
      />,
    );
    await photosLoaded();
    vi.mocked(drawNarrationCaptions).mockClear();
    vi.mocked(drawNarrationWaveform).mockClear();

    // Change the caption style while paused: no rAF tick runs, so the paint
    // effect must re-run from the changed props themselves.
    rerender(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={[0.2, 0.8]}
        showWaveform={false}
        loopPhotos={false}
        narrationUrl="blob:narration"
        narrationDuration={4}
        captionCues={[
          {
            words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
            startMs: 0,
            endMs: 500,
          },
        ]}
        captionStyleId="wave"
      />,
    );
    await vi.waitFor(() =>
      expect(drawNarrationCaptions).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.any(Array),
        0,
        expect.objectContaining({ styleId: "wave" }),
      ),
    );

    // Toggling the waveform on while paused repaints too.
    vi.mocked(drawNarrationWaveform).mockClear();
    rerender(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={[0.2, 0.8]}
        showWaveform
        loopPhotos={false}
        narrationUrl="blob:narration"
        narrationDuration={4}
        captionCues={[]}
        captionStyleId="wave"
      />,
    );
    await vi.waitFor(() =>
      expect(drawNarrationWaveform).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ peaks: [0.2, 0.8] }),
      ),
    );
  });

  it("disables Play until the narration duration is known, then uses audio metadata", async () => {
    // VoiceOverPanel hasn't reported a duration yet (prop is 0): the playhead
    // must not fall back to the 4s photo-loop duration and stop mid-narration.
    render(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={null}
        showWaveform={false}
        loopPhotos={false}
        narrationUrl="blob:narration"
        narrationDuration={0}
      />,
    );
    await photosLoaded();
    const play = screen.getByRole("button", { name: "Play" });
    expect(play).toBeDisabled();

    const audio = screen.getByLabelText(
      "Narration preview audio",
    ) as HTMLAudioElement;
    Object.defineProperty(audio, "duration", { configurable: true, value: 12 });
    fireEvent.loadedMetadata(audio);

    expect(play).toBeEnabled();
    expect(screen.getByText(/\/ 12\.0s/)).toBeInTheDocument();
  });

  it("pauses the other narration players when the slideshow audio starts", async () => {
    const { container } = render(
      <>
        {/* Stands in for VoiceOverPanel's visible player on the same URL. */}
        <audio src="blob:narration" aria-label="Voice-over preview" />
        <SlideshowCanvasFrame
          images={["photo-1"]}
          presetId="straight"
          peaks={null}
          showWaveform={false}
          loopPhotos={false}
          narrationUrl="blob:narration"
          narrationDuration={4}
        />
      </>,
    );
    await photosLoaded();
    const [panelAudio, slideshowAudio] = Array.from(
      container.querySelectorAll("audio"),
    );
    // Own instance mocks: spying on a prototype-only `pause` just re-registers
    // the shared prototype spy (calls would be attributed to both elements).
    const panelPause = vi.fn();
    const slideshowPause = vi.fn();
    Object.defineProperty(panelAudio, "pause", {
      configurable: true,
      value: panelPause,
    });
    Object.defineProperty(slideshowAudio, "pause", {
      configurable: true,
      value: slideshowPause,
    });

    fireEvent.play(slideshowAudio);
    // The other player is paused; the playing element itself is skipped.
    expect(panelPause).toHaveBeenCalledTimes(1);
    expect(slideshowPause).not.toHaveBeenCalled();

    fireEvent.pause(slideshowAudio);
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("reuses the offscreen design canvas across narration playback frames", async () => {
    // Spy before render: the design canvas is first allocated by the initial
    // paint effect, and spying later would miss that allocation. Count only
    // the effect's own allocations — React also createElement's the visible
    // host <canvas> during the render commit.
    const createElement = vi.spyOn(document, "createElement");
    render(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="straight"
        peaks={null}
        showWaveform={false}
        loopPhotos={false}
        narrationUrl="blob:narration"
        narrationDuration={4}
      />,
    );
    await photosLoaded();
    const audio = screen.getByLabelText(
      "Narration preview audio",
    ) as HTMLAudioElement;
    fireEvent.click(screen.getByRole("button", { name: "Play" }));

    // Each tick moves the playhead and re-runs the paint effect; the 1920×1080
    // design canvas must be allocated once, not once per frame.
    for (let tick = 1; tick <= 5; tick += 1) {
      audio.currentTime = tick * 0.1;
      await act(async () => pushFrame());
    }

    // Exactly two canvases: React's host <canvas> created during the render
    // commit, plus the paint effect's offscreen design canvas allocated once
    // on the first paint and reused for every subsequent frame. Before the
    // fix each playhead tick allocated a fresh 1920×1080 design canvas.
    const canvases = createElement.mock.calls.filter(
      ([tag]) => tag === "canvas",
    );
    expect(canvases).toHaveLength(2);
  });

  it("renders one static frame under prefers-reduced-motion", async () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    render(
      <SlideshowCanvasFrame
        images={["photo-1"]}
        presetId="carousel"
        peaks={null}
        showWaveform={false}
        loopPhotos={false}
      />
    );
    await photosLoaded();
    // Reduced motion paints the first frame after the photos land, then stops.
    await vi.waitFor(() => expect(drawSlideshowFrame).toHaveBeenCalled());
    expect(frames).toHaveLength(0);
  });
});
