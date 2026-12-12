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
