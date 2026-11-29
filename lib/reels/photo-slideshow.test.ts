import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  bakeReelPhotoSlideshow,
  drawReelPhotoFrame,
  planReelPhotoTiming,
} from "./photo-slideshow";
import { drawReelEffect } from "./effects";

const { drawNarrationCaptionsMock } = vi.hoisted(() => ({
  drawNarrationCaptionsMock: vi.fn(),
}));

vi.mock("@/lib/narration-captions", () => ({
  drawNarrationCaptions: drawNarrationCaptionsMock,
}));

vi.mock("./effects", () => ({
  drawReelEffect: vi.fn(),
  getReelEffect: vi.fn((effectId: string | null | undefined) =>
    effectId === "midnight-ink" ? { id: "midnight-ink" } : null,
  ),
}));

let clock = 0;
let closes: number[];
let narrationStart: Mock;
let decodeAudioData: Mock;
let recorder: {
  state: string;
  start: Mock;
  stop: Mock;
  ondataavailable: ((event: { data: BlobPart }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
};
let canvas: {
  width: number;
  height: number;
  getContext: Mock;
  captureStream: Mock;
};
let context: {
  clearRect: Mock;
  fillRect: Mock;
  drawImage: Mock;
  save: Mock;
  restore: Mock;
  translate: Mock;
  scale: Mock;
  rotate: Mock;
  createRadialGradient: Mock;
};

function installBrowserStubs(narrationDuration: number | Promise<number> = 0) {
  clock = 0;
  closes = [];
  narrationStart = vi.fn();
  decodeAudioData = vi.fn();
  class FakeImage {
    naturalWidth = 1920;
    naturalHeight = 1080;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => this.onload?.());
    }
  }
  vi.stubGlobal("window", { Image: FakeImage });

  context = {
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  };
  canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
    captureStream: vi.fn(() => ({
      getTracks: () => [],
      addTrack: vi.fn(),
    })),
  };
  vi.stubGlobal("document", {
    hidden: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    createElement: (tag: string) => (tag === "canvas" ? canvas : {}),
  });

  recorder = {
    state: "inactive",
    start: vi.fn(() => {
      recorder.state = "recording";
    }),
    stop: vi.fn(() => {
      recorder.state = "inactive";
      queueMicrotask(() => {
        recorder.ondataavailable?.({ data: new Blob(["bytes"]) });
        recorder.onstop?.();
      });
    }),
    ondataavailable: null,
    onstop: null,
    onerror: null,
  };
  class MediaRecorderStub {
    static isTypeSupported() {
      return true;
    }
    constructor() {
      return recorder as unknown as MediaRecorderStub;
    }
  }
  vi.stubGlobal("MediaRecorder", MediaRecorderStub);
  vi.stubGlobal("HTMLCanvasElement", class {});
  vi.stubGlobal(
    "AudioContext",
    class AudioContextStub {
      state = "running";
      get currentTime() {
        return clock;
      }
      destination = {};
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {
        closes.push(1);
      });
      createMediaStreamDestination() {
        return { stream: { getAudioTracks: () => [] } };
      }
      decodeAudioData = vi.fn(async () => ({
        duration: await narrationDuration,
      }));
      constructor() {
        decodeAudioData = this.decodeAudioData;
      }
      createBufferSource() {
        return {
          connect: vi.fn(),
          start: narrationStart,
          stop: vi.fn(),
          disconnect: vi.fn(),
        };
      }
    },
  );
  vi.spyOn(performance, "now").mockImplementation(() => clock * 1000);
  let frames = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    if (frames++ < 20) {
      clock += 1;
      callback(clock * 1000);
    }
    return frames;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
}

beforeEach(() => {
  // Installed per test so narration duration can vary.
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("planReelPhotoTiming", () => {
  it("uses three seconds per silent photo with a three-second minimum", () => {
    expect(planReelPhotoTiming(1)).toEqual({ duration: 3, secondsPerPhoto: 3 });
    expect(planReelPhotoTiming(2)).toEqual({ duration: 6, secondsPerPhoto: 3 });
    expect(planReelPhotoTiming(10)).toEqual({ duration: 30, secondsPerPhoto: 3 });
  });

  it("stretches ready narration across photos and pads short speech", () => {
    expect(planReelPhotoTiming(2, 8)).toEqual({ duration: 8, secondsPerPhoto: 4 });
    expect(planReelPhotoTiming(2, 1)).toEqual({ duration: 3, secondsPerPhoto: 1.5 });
  });

  it("rejects empty and overlong timelines", () => {
    expect(() => planReelPhotoTiming(0)).toThrow(/at least one photo/);
    expect(() => planReelPhotoTiming(1, 45 * 60 + 1)).toThrow(/45 minutes/);
  });
});

describe("drawReelPhotoFrame", () => {
  it("draws captions after the photo and animation layers", () => {
    installBrowserStubs();
    drawNarrationCaptionsMock.mockClear();
    const image = {
      naturalWidth: 1080,
      naturalHeight: 1920,
    } as HTMLImageElement;
    const captionCues = [
      {
        words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
        startMs: 0,
        endMs: 500,
      },
    ];

    drawReelPhotoFrame(context as unknown as CanvasRenderingContext2D, {
      images: [image],
      time: 1.25,
      duration: 3,
      presetId: "straight",
      loopPhotos: false,
      attachments: [],
      values: {},
      captionCues,
    });

    expect(drawNarrationCaptionsMock).toHaveBeenCalledWith(
      context,
      captionCues,
      1250,
      { width: 1080, height: 1920 },
    );
  });
  it("draws Midnight Ink after photos and before animation overlays", () => {
    installBrowserStubs();
    const image = {
      naturalWidth: 1080,
      naturalHeight: 1920,
    } as HTMLImageElement;
    const effectMock = drawReelEffect as unknown as Mock;
    effectMock.mockClear();
    drawReelPhotoFrame(context as unknown as CanvasRenderingContext2D, {
      images: [image],
      time: 2,
      duration: 3,
      presetId: "straight",
      loopPhotos: false,
      attachments: [],
      values: {},
      effectId: "midnight-ink",
    });

    expect(effectMock).toHaveBeenCalledWith(context, "midnight-ink", 2);
    expect(context.drawImage.mock.invocationCallOrder[0]).toBeLessThan(
      effectMock.mock.invocationCallOrder[0],
    );
  });

  it("cover-crops photos into the vertical design space", () => {
    installBrowserStubs();
    const image = {
      naturalWidth: 1920,
      naturalHeight: 1080,
    } as HTMLImageElement;
    drawReelPhotoFrame(context as unknown as CanvasRenderingContext2D, {
      images: [image],
      time: 0,
      duration: 3,
      presetId: "straight",
      loopPhotos: false,
      attachments: [],
      values: {},
    });

    expect(context.clearRect).toHaveBeenCalledWith(0, 0, 1080, 1920);
    expect(context.drawImage).toHaveBeenCalledTimes(1);
    const [, x, y, width, height] = context.drawImage.mock.calls[0];
    expect(x).toBeCloseTo(-1166.6666666666667);
    expect(y).toBe(0);
    expect(width).toBeCloseTo(3413.3333333333335);
    expect(height).toBe(1920);
  });
});

describe("bakeReelPhotoSlideshow", () => {
  it("records a silent vertical slideshow at native dimensions", async () => {
    installBrowserStubs();
    const progress = vi.fn();
    const blob = await bakeReelPhotoSlideshow({
      images: ["blob:one", "blob:two"],
      attachments: [],
      values: {},
      presetId: "straight",
      loopPhotos: false,
      onProgress: progress,
    });

    expect(blob.type).toBe("video/mp4");
    expect(canvas.width).toBe(1080);
    expect(canvas.height).toBe(1920);
    expect(canvas.captureStream).toHaveBeenCalledWith(30);
    expect(recorder.start).toHaveBeenCalledWith(250);
    expect(narrationStart).not.toHaveBeenCalled();
    expect(progress.mock.calls.at(-1)?.[0]).toBe(1);
    expect(closes).toHaveLength(1);
  });

  it("records Midnight Ink into a photo slideshow", async () => {
    installBrowserStubs();
    const blob = await bakeReelPhotoSlideshow({
      images: ["blob:one"],
      attachments: [],
      values: {},
      presetId: "straight",
      loopPhotos: false,
      effectId: "midnight-ink",
    });

    expect(blob.size).toBeGreaterThan(0);
    expect(drawReelEffect).toHaveBeenCalledWith(
      context,
      "midnight-ink",
      expect.any(Number),
    );
  });

  it("rejects an unknown ambient effect before recording", async () => {
    installBrowserStubs();
    await expect(
      bakeReelPhotoSlideshow({
        images: ["blob:one"],
        attachments: [],
        values: {},
        presetId: "straight",
        loopPhotos: false,
        effectId: "ghost",
      }),
    ).rejects.toThrow("Unknown reel effect.");
    expect(recorder.start).not.toHaveBeenCalled();
  });

  it("mixes narration into a photo-only reel", async () => {
    installBrowserStubs(4);
    const blob = await bakeReelPhotoSlideshow({
      images: ["blob:one"],
      narration: new Blob(["speech"], { type: "audio/mpeg" }),
      attachments: [],
      values: {},
      presetId: "carousel",
      loopPhotos: false,
      showWaveform: false,
    });

    expect(blob.size).toBeGreaterThan(0);
    expect(narrationStart).toHaveBeenCalledTimes(1);
  });

  it("rejects overlong narration before recording", async () => {
    installBrowserStubs(45 * 60 + 1);
    await expect(
      bakeReelPhotoSlideshow({
        images: ["blob:one"],
        narration: new Blob(["speech"], { type: "audio/mpeg" }),
        attachments: [],
        values: {},
        presetId: "straight",
        loopPhotos: false,
      }),
    ).rejects.toThrow(/45 minutes/);
    expect(recorder.start).not.toHaveBeenCalled();
    expect(closes).toHaveLength(1);
  });

  it("honors an abort that arrives while narration is decoding", async () => {
    let finishDecode!: (duration: number) => void;
    const decoding = new Promise<number>((resolve) => {
      finishDecode = resolve;
    });
    installBrowserStubs(decoding);
    const controller = new AbortController();
    const bake = bakeReelPhotoSlideshow({
      images: ["blob:one"],
      narration: new Blob(["speech"], { type: "audio/mpeg" }),
      attachments: [],
      values: {},
      presetId: "straight",
      loopPhotos: false,
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(canvas.getContext).toHaveBeenCalled());
    await vi.waitFor(() => expect(decodeAudioData).toHaveBeenCalled());

    controller.abort();
    finishDecode(4);

    await expect(bake).rejects.toMatchObject({ name: "AbortError" });
    expect(recorder.start).not.toHaveBeenCalled();
    expect(closes).toHaveLength(1);
  });

  it("honors an already-aborted render signal", async () => {
    installBrowserStubs();
    const controller = new AbortController();
    controller.abort();
    await expect(
      bakeReelPhotoSlideshow({
        images: ["blob:one"],
        attachments: [],
        values: {},
        presetId: "straight",
        loopPhotos: false,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(recorder.start).not.toHaveBeenCalled();
  });
});
