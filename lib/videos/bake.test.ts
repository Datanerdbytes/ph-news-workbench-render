// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bakeAndFinalizeVideo,
  bakeVideoAnimation,
  bakeCaptionTimeSeconds,
  composeVideoFrame,
  drawPlacedImage,
  outputSize,
  widescreenSize,
  bakeOutputSize,
} from "./bake";
import { getVideoPreset, type PlannedVideoEffect } from "./presets";
import type { ImageClip } from "./edits";

const { finalizeBakedVideoMock, drawNarrationCaptionsMock } = vi.hoisted(() => ({
  finalizeBakedVideoMock: vi.fn(),
  drawNarrationCaptionsMock: vi.fn(),
}));
vi.mock("@/lib/narration-captions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/narration-captions")>()),
  drawNarrationCaptions: drawNarrationCaptionsMock,
}));

// The finalizer runs a real ffmpeg transcode; the bake only owns the options
// it hands over, so the transcode itself is stubbed here.
vi.mock("@/lib/reels/browser-normalize", () => ({
  finalizeBakedVideo: finalizeBakedVideoMock,
}));

function stubCtx() {
  const calls: string[] = [];
  const ctx = {
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

const BOX = { w: 1920, h: 1080 };

describe("outputSize", () => {
  it("keeps landscape sources at their own size", () => {
    expect(outputSize(1920, 1080)).toEqual({ w: 1920, h: 1080 });
  });

  it("keeps portrait sources portrait", () => {
    expect(outputSize(1080, 1920)).toEqual({ w: 1080, h: 1920 });
  });

  it("caps the longest side and preserves the aspect ratio", () => {
    expect(outputSize(3840, 2160)).toEqual({ w: 1920, h: 1080 });
    expect(outputSize(2160, 3840)).toEqual({ w: 1080, h: 1920 });
    expect(outputSize(2560, 1080, 1280)).toEqual({ w: 1280, h: 540 });
  });

  it("honors an explicit frame preset regardless of source aspect", () => {
    // A landscape source baked into the 9:16 preset must output 1080x1920.
    expect(bakeOutputSize({ presetId: "9:16" }, 1920, 1080)).toEqual({ w: 1080, h: 1920 });
    expect(bakeOutputSize({ presetId: "1:1" }, 1920, 1080)).toEqual({ w: 1080, h: 1080 });
    expect(bakeOutputSize({ presetId: "4:5" }, 1920, 1080)).toEqual({ w: 1080, h: 1350 });
    // 16:9 stays 1920x1080 whatever the source is.
    expect(bakeOutputSize({ presetId: "16:9" }, 1080, 1920)).toEqual({ w: 1920, h: 1080 });
  });

  it("caps explicit presets at maxSide", () => {
    expect(bakeOutputSize({ presetId: "9:16" }, 1920, 1080, 720)).toEqual({ w: 406, h: 720 });
  });

  it("rounds to even dimensions — encoders reject odd sizes", () => {
    const { w, h } = outputSize(1281, 721);
    expect(w % 2).toBe(0);
    expect(h % 2).toBe(0);
    expect({ w, h }).toEqual({ w: 1282, h: 722 });
  });

  it("falls back to 1080p when the source reports no size", () => {
    expect(outputSize(0, 0)).toEqual({ w: 1920, h: 1080 });
    expect(outputSize(Number.NaN, Number.NaN)).toEqual({ w: 1920, h: 1080 });
  });
});

describe("widescreenSize", () => {
  it("uses a 1920x1080 canvas for 16:9 bakes", () => {
    expect(widescreenSize()).toEqual({ w: 1920, h: 1080 });
  });

  it("uses 1280x720 when maxSide is 1280", () => {
    expect(widescreenSize(1280)).toEqual({ w: 1280, h: 720 });
  });
});

describe("composeVideoFrame", () => {
  const draws: string[] = [];

  function effect(
    presetId: string,
    slot: "start" | "middle" | "end",
    loop: boolean,
    start: number
  ): PlannedVideoEffect {
    const preset = getVideoPreset(presetId)!;
    return {
      preset: {
        ...preset,
        draw: (ctx, t) => {
          (ctx as unknown as { t: number }).t = t;
          draws.push(`${presetId}:${slot}:${t.toFixed(2)}`);
        },
        stream: preset.stream
          ? (ctx, t) => {
              (ctx as unknown as { t: number }).t = t;
              draws.push(`${presetId}:stream:${t.toFixed(2)}`);
            }
          : undefined,
      },
      slot,
      loop,
      start,
      values: {},
    };
  }

  it("draws footage first, then each overlay in attachment order", () => {
    draws.length = 0;
    const { ctx, calls } = stubCtx();
    const opener = effect("cinema-title", "start", false, 14);
    const mid = effect("stat-ring", "middle", false, 14);
    composeVideoFrame(ctx, [opener, mid], 14.5, (zoom) => {
      expect(zoom).toBe(1);
      calls.push("footage");
    }, BOX);
    expect(calls[0]).toBe("footage");
    expect(calls.filter((call) => call === "save")).toHaveLength(2);
    expect(draws).toEqual(["cinema-title:start:0.50", "stat-ring:middle:0.50"]);
  });

  it("multiplies camera zoom from every active scale preset", () => {
    draws.length = 0;
    const { ctx } = stubCtx();
    const camera = effect("camera-push", "middle", false, 0);
    const camera2 = effect("camera-push", "start", false, 0);
    const zooms: number[] = [];
    composeVideoFrame(ctx, [camera, camera2], 5.2, (zoom) => zooms.push(zoom), BOX);
    expect(zooms).toHaveLength(1);
    expect(zooms[0]).toBeGreaterThan(1);
  });

  it("streams a looped ticker through one unbounded local time", () => {
    draws.length = 0;
    const { ctx } = stubCtx();
    const ticker = effect("news-ticker", "start", true, 0);
    composeVideoFrame(ctx, [ticker], 11.5, () => {}, BOX);
    expect(draws).toEqual(["news-ticker:stream:11.50"]);
  });

  it("draws nothing extra when no effect is on screen", () => {
    draws.length = 0;
    const { ctx, calls } = stubCtx();
    composeVideoFrame(
      ctx,
      [effect("cinema-title", "start", false, 0)],
      9,
      () => calls.push("footage"),
      BOX
    );
    expect(calls).toEqual(["footage"]);
    expect(draws).toEqual([]);
  });
  it("draws narration captions after the overlays using the audio clock", () => {
    drawNarrationCaptionsMock.mockClear();
    const { ctx } = stubCtx();
    const captionCues = [
      {
        words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
        startMs: 0,
        endMs: 500,
      },
    ];
    composeVideoFrame(ctx, [], 2, vi.fn(), BOX, captionCues, 1.25, "wave");
    expect(drawNarrationCaptionsMock).toHaveBeenCalledWith(ctx, captionCues, 1250, {
      width: 1920,
      height: 1080,
      fontSize: 67,
      styleId: "wave",
    });
  });

  it("scales narration caption font size when a scale is supplied", () => {
    drawNarrationCaptionsMock.mockClear();
    const { ctx } = stubCtx();
    const captionCues = [
      {
        words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
        startMs: 0,
        endMs: 500,
      },
    ];
    composeVideoFrame(ctx, [], 2, vi.fn(), BOX, captionCues, 1.25, "wave", 1.5);
    expect(drawNarrationCaptionsMock).toHaveBeenCalledWith(ctx, captionCues, 1250, {
      width: 1920,
      height: 1080,
      fontSize: Math.round(1920 * 0.035 * 1.5),
      styleId: "wave",
    });
  });
});

describe("drawPlacedImage", () => {
  function stubImageCtx() {
    const drawImage = vi.fn();
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      drawImage,
    } as unknown as CanvasRenderingContext2D;
    return { ctx, drawImage };
  }

  const imageClip = (patch: Partial<ImageClip> = {}): ImageClip => ({
    id: "img1",
    file: new File(["x"], "still.jpg", { type: "image/jpeg" }),
    previewUrl: "blob:still",
    startSec: 0,
    durationSec: 5,
    role: "overlay",
    ...patch,
  });

  it("cover-crops an overlay image into its placement rect", () => {
    const { ctx, drawImage } = stubImageCtx();
    const img = { naturalWidth: 100, naturalHeight: 100 } as HTMLImageElement;
    drawPlacedImage(
      ctx,
      img,
      imageClip({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 }),
      { w: 200, h: 100 },
    );
    expect(ctx.rect).toHaveBeenCalledWith(50, 25, 100, 50);
    expect(drawImage).toHaveBeenCalledWith(img, 50, 0, 100, 100);
  });

  it("covers the full frame when no placement is set (background images)", () => {
    const { ctx, drawImage } = stubImageCtx();
    const img = { naturalWidth: 100, naturalHeight: 100 } as HTMLImageElement;
    drawPlacedImage(ctx, img, imageClip({ role: "background" }), { w: 200, h: 100 });
    expect(drawImage).toHaveBeenCalledWith(img, 0, -50, 200, 200);
  });
});

describe("bakeVideoAnimation playback lifecycle", () => {
  const attachments = [
    { presetId: "cinema-title", slot: "start" as const, loop: false },
  ];

  let hidden = false;
  let video: Record<string, unknown> & {
    pause: ReturnType<typeof vi.fn>;
    play: ReturnType<typeof vi.fn>;
    onended: (() => void) | null;
  };
  let avatar: ReturnType<typeof makeVideo>;
  let frames: FrameRequestCallback[];
  let recorders: FakeRecorder[];
  let canvases: HTMLCanvasElement[];
  let drawImageCalls: unknown[][];
  let gains: Array<{
    gain: {
      value: number;
      cancelScheduledValues: ReturnType<typeof vi.fn>;
      setValueAtTime: ReturnType<typeof vi.fn>;
      linearRampToValueAtTime: ReturnType<typeof vi.fn>;
    };
    connect: () => void;
    disconnect: () => void;
  }>;
  let mediaSources: unknown[];
  let narrationSources: Array<{
    buffer: unknown;
    connect: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }>;
  let audioClock: { currentTime: number };
  let audioDuration = 2;
  let avatarDuration = 2;
  let gainEvents: string[];
  let originalCreateElement: typeof document.createElement;
  let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
  let originalCaptureStream: unknown;
  let originalRecorder: unknown;
  let originalAudioContext: unknown;
  let originalRaf: typeof requestAnimationFrame;
  let originalCaf: typeof cancelAnimationFrame;

  class FakeRecorder {
    static isTypeSupported = () => true;
    state = "inactive";
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      recorders.push(this);
    }
    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["video"]) });
      this.onstop?.();
    }
  }

  class FakeAudioContext {
    state = "running";
    get currentTime() {
      return audioClock.currentTime;
    }
    destination = {};
    createMediaElementSource(element: unknown) {
      mediaSources.push(element);
      return { connect: () => {}, disconnect: () => {} };
    }
    decodeAudioData() {
      return Promise.resolve({ duration: audioDuration });
    }
    createBufferSource() {
      const source = {
        buffer: null as unknown,
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        disconnect: vi.fn(),
      };
      narrationSources.push(source);
      return source;
    }
    createMediaStreamDestination() {
      return { stream: { getAudioTracks: () => [{ stop: () => {} }] } };
    }
    createGain() {
      const gain = {
        gain: {
          value: 0,
          cancelScheduledValues: vi.fn(),
          setValueAtTime: vi.fn(() => {
            gainEvents.push("duck");
          }),
          linearRampToValueAtTime: vi.fn(),
        },
        connect: () => {},
        disconnect: () => {},
      };
      gains.push(gain);
      return gain;
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }

  function fakeCtx() {
    const store = new Map<PropertyKey, unknown>();
    const gradient = { addColorStop: () => {} };
    return new Proxy(store, {
      get(target, prop) {
        if (prop === "drawImage") {
          return (...args: unknown[]) => drawImageCalls.push(args);
        }
        if (prop === "measureText") return () => ({ width: 10 });
        if (prop === "createLinearGradient") return () => gradient;
        if (prop === "createRadialGradient") return () => gradient;
        if (!target.has(prop)) return () => undefined;
        return target.get(prop);
      },
      set(target, prop, value) {
        target.set(prop, value);
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
  }

  function makeVideo(duration = 1) {
    let src = "";
    let metadataFired = false;
    let dataFired = false;
    const element = {
      src: "",
      currentTime: 0,
      duration,
      ended: false,
      videoWidth: 1920,
      videoHeight: 1080,
      readyState: 2,
      onloadedmetadata: null as (() => void) | null,
      onloadeddata: null as (() => void) | null,
      onended: null as (() => void) | null,
      onerror: null as (() => void) | null,
      play: vi.fn(() => Promise.resolve()),
      pause: vi.fn(),
      load: vi.fn(),
      removeAttribute: vi.fn((name: string) => {
        if (name === "src") src = "";
      }),
    };
    Object.defineProperty(element, "src", {
      get: () => src,
      set: (value: string) => {
        src = value;
        if (value && !metadataFired) {
          metadataFired = true;
          queueMicrotask(() => element.onloadedmetadata?.());
        }
        if (value && !dataFired) {
          dataFired = true;
          queueMicrotask(() => element.onloadeddata?.());
        }
      },
    });
    return element;
  }

  beforeEach(() => {
    hidden = false;
    frames = [];
    recorders = [];
    canvases = [];
    drawImageCalls = [];
    gains = [];
    mediaSources = [];
    narrationSources = [];
    audioClock = { currentTime: 0 };
    finalizeBakedVideoMock.mockReset();
    finalizeBakedVideoMock.mockResolvedValue(
      new File(["mp4"], "baked.mp4", { type: "video/mp4" }),
    );
    audioDuration = 2;
    avatarDuration = 2;
    gainEvents = [];
    video = makeVideo();
    avatar = makeVideo(avatarDuration);
    let createdVideos = 0;

    originalCreateElement = document.createElement;
    vi.spyOn(document, "createElement").mockImplementation(((
      tag: string,
      options?: ElementCreationOptions
    ) => {
      if (tag === "video") {
        const element = createdVideos++ === 0 ? video : avatar;
        return element as unknown as HTMLElement;
      }
      const element = originalCreateElement.call(document, tag, options);
      if (tag === "canvas") canvases.push(element as HTMLCanvasElement);
      return element;
    }) as typeof document.createElement);

    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    });

    originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => fakeCtx()) as never;

    originalCaptureStream = (
      HTMLCanvasElement.prototype as unknown as {
        captureStream?: unknown;
      }
    ).captureStream;
    (
      HTMLCanvasElement.prototype as unknown as {
        captureStream: () => MediaStream;
      }
    ).captureStream = () => ({
      getTracks: () => [{ stop: () => {} }],
      addTrack: () => {},
    }) as unknown as MediaStream;

    originalRecorder = globalThis.MediaRecorder;
    globalThis.MediaRecorder = FakeRecorder as unknown as typeof MediaRecorder;
    originalAudioContext = globalThis.AudioContext;
    globalThis.AudioContext =
      FakeAudioContext as unknown as typeof AudioContext;

    originalRaf = globalThis.requestAnimationFrame;
    originalCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (document as unknown as { hidden?: boolean }).hidden;
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    (
      HTMLCanvasElement.prototype as unknown as {
        captureStream?: unknown;
      }
    ).captureStream = originalCaptureStream;
    globalThis.MediaRecorder = originalRecorder as typeof MediaRecorder;
    globalThis.AudioContext = originalAudioContext as typeof AudioContext;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCaf;
  });

  it("cover-crops portrait footage onto a 16:9 canvas", async () => {
    video.videoWidth = 1080;
    video.videoHeight = 1920;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments,
      values: {},
      aspectRatio: "16:9",
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(canvases).toHaveLength(1);
    expect({ width: canvases[0].width, height: canvases[0].height }).toEqual({
      width: 1920,
      height: 1080,
    });

    now = 34;
    frames.shift()?.(34);
    expect(drawImageCalls).toHaveLength(1);
    const [source, x, y, width, height] = drawImageCalls[0];
    expect(source).toBe(video);
    expect(x).toBe(0);
    expect(y).toBeCloseTo(-1166.6666667);
    expect(width).toBe(1920);
    expect(height).toBeCloseTo(3413.3333333);

    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("rejects a bake that starts while the tab is already hidden", async () => {
    hidden = true;
    await expect(
      bakeVideoAnimation({ videoUrl: "blob:test", attachments, values: {} })
    ).rejects.toThrow("The tab was hidden, so the animation bake was stopped.");
    expect(video.pause).toHaveBeenCalled();
    // The guard runs before playback handlers are attached.
    expect(video.onended).toBeNull();
  });

  it("rejects when the tab hides while the take is recording", async () => {
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments,
      values: {},
    });
    await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0));
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await expect(bake).rejects.toThrow(
      "The tab was hidden, so the animation bake was stopped."
    );
    expect(video.pause).toHaveBeenCalled();
  });

  it("ends the take as soon as the recorder fails", async () => {
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments,
      values: {},
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    // Playback is still running; the recorder fails mid-clip.
    expect(frames).toHaveLength(1);
    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
    expect(video.pause).toHaveBeenCalled();
  });
  it("layers the avatar over footage and restores original audio after it ends", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      aspectRatio: "16:9",
      avatarUrl: "blob:avatar",
      avatarPlacement: { x: 0.1, y: 0.2, width: 0.5 },
      originalAudioVolume: 0.25,
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(mediaSources).toEqual([video, avatar]);
    expect(video.play).toHaveBeenCalledTimes(1);
    expect(avatar.play).toHaveBeenCalledTimes(1);
    expect(gains[0].gain.value).toBe(0.25);
    expect(gains[0].gain.setValueAtTime).toHaveBeenCalledWith(0.25, 0);
    // The restore follows the avatar's ended event, not a fixed deadline.
    expect(gains[0].gain.linearRampToValueAtTime).not.toHaveBeenCalled();

    video.currentTime = 0.5;
    avatar.currentTime = 0.5;
    now = 40;
    frames.shift()?.(40);
    expect(drawImageCalls).toHaveLength(2);
    expect(drawImageCalls[0][0]).toBe(video);
    expect(drawImageCalls[1]).toEqual([avatar, 192, 216, 960, 540]);

    video.currentTime = 1;
    avatar.currentTime = 2;
    now = 2_100;
    frames.shift()?.(2_100);
    avatar.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);
    expect(gains[0].gain.linearRampToValueAtTime).toHaveBeenCalledWith(1, 0.2);
    expect(avatar.pause).toHaveBeenCalled();
    expect(avatar.src).toBe("");
  });

  it("draws the avatar only inside its clip windows at the source offset", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    video.duration = 4;
    (avatar as unknown as { paused: boolean }).paused = true;
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      aspectRatio: "16:9",
      avatarUrl: "blob:avatar",
      avatarPlacement: { x: 0.1, y: 0.2, width: 0.5 },
      originalAudioVolume: 0.25,
      timeline: {
        aRoll: { trim: null },
        bRoll: [],
        texts: [],
        avatarClips: [
          { id: "a1", sourceStartSec: 1, timelineStartSec: 1, durationSec: 1 },
        ],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));

    // t=0.5: before the clip window — avatar neither plays nor draws.
    video.currentTime = 0.5;
    now = 40;
    frames.shift()?.(40);
    expect(drawImageCalls.some((c) => c[0] === avatar)).toBe(false);
    expect(avatar.play).not.toHaveBeenCalled();
    drawImageCalls.length = 0;

    // t=1.5: inside the window — first frame seeks to source 1.5 (play is
    // deferred until the seek settles, not fired into it), next frame plays.
    video.currentTime = 1.5;
    avatar.currentTime = 0;
    now = 80;
    frames.shift()?.(80);
    expect(avatar.currentTime).toBeCloseTo(1.5);
    expect(avatar.play).not.toHaveBeenCalled();
    now = 120;
    frames.shift()?.(120);
    expect(avatar.play).toHaveBeenCalled();
    expect(drawImageCalls).toContainEqual([avatar, 192, 216, 960, 540]);
    (avatar as unknown as { paused: boolean }).paused = false;
    drawImageCalls.length = 0;

    // t=2: window ended — avatar paused and not drawn.
    video.currentTime = 2;
    now = 160;
    frames.shift()?.(160);
    expect(avatar.pause).toHaveBeenCalled();
    expect(drawImageCalls.some((c) => c[0] === avatar)).toBe(false);

    video.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("silences only the muted avatar clip portion, then restores it", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    video.duration = 4;
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      aspectRatio: "16:9",
      avatarUrl: "blob:avatar",
      avatarPlacement: { x: 0.1, y: 0.2, width: 0.5 },
      originalAudioVolume: 0.25,
      timeline: {
        aRoll: { trim: null },
        bRoll: [],
        texts: [],
        avatarClips: [
          { id: "a1", muted: true, sourceStartSec: 0, timelineStartSec: 0, durationSec: 2 },
        ],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    // gains: [video, video-monitor, avatar, avatar-monitor]
    const avatarGain = gains[2].gain;

    video.currentTime = 0.5;
    now = 40;
    frames.shift()?.(40);
    expect(avatarGain.linearRampToValueAtTime).toHaveBeenCalledWith(0, 0.05);

    video.currentTime = 2.5;
    now = 80;
    frames.shift()?.(80);
    expect(avatarGain.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, 0.05);

    video.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("silences only the muted A-roll segment portion", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    video.duration = 4;
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      aspectRatio: "16:9",
      timeline: {
        aRoll: {
          trim: null,
          segments: [
            { id: "s1", startSec: 0, endSec: 1, muted: true },
            { id: "s2", startSec: 1, endSec: 4 },
          ],
        },
        bRoll: [],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    const originalGain = gains[0].gain;

    video.currentTime = 0.5;
    now = 40;
    frames.shift()?.(40);
    expect(originalGain.linearRampToValueAtTime).toHaveBeenCalledWith(0, 0.05);

    video.currentTime = 1.5;
    now = 80;
    frames.shift()?.(80);
    expect(originalGain.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, 0.05);

    video.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("renders an avatar clip placed entirely after the A-roll ends", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    video.duration = 2;
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      aspectRatio: "16:9",
      avatarUrl: "blob:avatar",
      avatarPlacement: { x: 0.1, y: 0.2, width: 0.5 },
      originalAudioVolume: 0.25,
      timeline: {
        aRoll: { trim: null },
        bRoll: [],
        texts: [],
        avatarClips: [
          { id: "tail", sourceStartSec: 0, timelineStartSec: 3, durationSec: 1 },
        ],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));

    // A-roll is over (2s); the wall clock carries the tail to 3.5s, inside
    // the avatar clip window [3,4) at source offset 0.5.
    video.currentTime = 2;
    avatar.currentTime = 0;
    now = 3_500;
    frames.shift()?.(3_500);
    expect(avatar.currentTime).toBeCloseTo(0.5);
    expect(drawImageCalls).toContainEqual([avatar, 192, 216, 960, 540]);

    now = 4_000;
    frames.shift()?.(4_000);
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("starts the recorder before either element plays and ducks with the avatar", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const playOrder: string[] = [];
    video.play = vi.fn(() => {
      playOrder.push(`video:${recorders[0]?.state ?? "no-recorder"}`);
      return Promise.resolve();
    });
    avatar.play = vi.fn(() => {
      playOrder.push(`avatar:${recorders[0]?.state ?? "no-recorder"}`);
      return Promise.resolve();
    });

    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      avatarUrl: "blob:avatar",
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    await vi.waitFor(() => expect(playOrder).toHaveLength(2));

    // The recorder is already running when each element is asked to play, so
    // no part of the opening narration falls outside the recording.
    expect(playOrder).toEqual(["video:recording", "avatar:recording"]);

    // The ducking schedule is anchored to the avatar's play, before the first
    // frame is composited.
    const firstFrame = frames[0];
    frames[0] = (time: number) => {
      gainEvents.push("frame");
      firstFrame(time);
    };
    now = 40;
    frames.shift()?.(40);
    expect(gainEvents.indexOf("duck")).toBeLessThan(gainEvents.indexOf("frame"));

    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("draws frames while playback is still starting", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let resolveVideo!: () => void;
    video.play = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveVideo = resolve;
        }),
    );

    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      avatarUrl: "blob:avatar",
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    // The render loop is already running even though video.play() has not
    // settled, so the avatar's opening cannot advance uncaptured.
    expect(frames.length).toBeGreaterThan(0);
    now = 40;
    frames.shift()?.(40);
    expect(drawImageCalls.length).toBeGreaterThanOrEqual(1);

    resolveVideo();
    await Promise.resolve();
    await Promise.resolve();
    now = 2_100;
    frames.shift()?.(2_100);
    avatar.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("ducks only once the avatar reports it is playing", async () => {
    let resolveAvatar!: () => void;
    avatar.play = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAvatar = resolve;
        }),
    );

    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      avatarUrl: "blob:avatar",
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    await Promise.resolve();
    await Promise.resolve();
    // video.play() resolved, but the avatar has not started, so the footage
    // must not be ducked yet.
    expect(gainEvents).not.toContain("duck");

    resolveAvatar();
    await vi.waitFor(() => expect(gainEvents).toContain("duck"));

    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("recognizes an avatar that ended before its listener was installed", async () => {
    avatar.ended = true;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let resolveVideo!: () => void;
    video.play = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveVideo = resolve;
        }),
    );

    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      avatarUrl: "blob:avatar",
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    resolveVideo();
    await Promise.resolve();
    await Promise.resolve();

    // The avatar already finished, so the take must complete with the
    // footage/audio timeline instead of waiting for an ended event that
    // will never fire again.
    now = 2_100;
    frames.shift()?.(2_100);
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("accepts a mute-only bake with originalAudioVolume 0", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      originalAudioVolume: 0,
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));

    video.currentTime = 1;
    now = 2_100;
    frames.shift()?.(2_100);
    video.onended?.();

    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("requires generated narration for animated subtitles", async () => {
    await expect(
      bakeVideoAnimation({
        videoUrl: "blob:test",
        attachments: [],
        values: {},
        captionCues: [
          {
            words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
            startMs: 0,
            endMs: 500,
          },
        ],
      }),
    ).rejects.toThrow("Generate a voice-over before adding animated subtitles.");
    expect(recorders).toHaveLength(0);
  });

  it("preserves the source aspect when finalizing an avatar composite", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeAndFinalizeVideo({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      avatarUrl: "blob:avatar",
    });
    await vi.waitFor(() => expect(frames).toHaveLength(1));

    video.currentTime = 1;
    avatar.currentTime = 2;
    now = 2_100;
    frames.shift()?.(2_100);
    avatar.onended?.();

    await expect(bake).resolves.toBeInstanceOf(File);
    expect(finalizeBakedVideoMock).toHaveBeenCalledWith(
      expect.any(Blob),
      undefined,
      expect.objectContaining({
        preserveAspect: true,
        aspectRatio: undefined,
        name: "avatar-composite.mp4",
      }),
    );
  });

  it("leaves an explicit 16:9 avatar bake cropped as requested", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeAndFinalizeVideo({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      avatarUrl: "blob:avatar",
      aspectRatio: "16:9",
    });
    await vi.waitFor(() => expect(frames).toHaveLength(1));

    video.currentTime = 1;
    avatar.currentTime = 2;
    now = 2_100;
    frames.shift()?.(2_100);
    avatar.onended?.();

    await expect(bake).resolves.toBeInstanceOf(File);
    expect(finalizeBakedVideoMock).toHaveBeenCalledWith(
      expect.any(Blob),
      undefined,
      expect.objectContaining({
        preserveAspect: false,
        aspectRatio: "16:9",
      }),
    );
  });

  it("removes the overlay after a shorter avatar ends", async () => {
    avatar.duration = 0.5;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      avatarUrl: "blob:avatar",
    });
    await vi.waitFor(() => expect(frames).toHaveLength(1));

    video.currentTime = 0.1;
    avatar.currentTime = 0.5;
    now = 40;
    frames.shift()?.(40);
    expect(drawImageCalls.map((call) => call[0])).toEqual([video, avatar]);

    avatar.onended?.();
    video.currentTime = 0.2;
    now = 80;
    frames.shift()?.(80);
    expect(drawImageCalls.map((call) => call[0])).toEqual([video, avatar, video]);
    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("rejects a stalled avatar without waiting for the full clip", async () => {
    avatar.duration = 20;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      avatarUrl: "blob:avatar",
    });
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    video.currentTime = 1;
    now = 16_000;
    frames.shift()?.(16_000);
    await expect(bake).rejects.toThrow("The avatar stopped playing during the bake.");
    expect(avatar.pause).toHaveBeenCalled();
  });

  it("waits for the avatar ended event when the audio timeline expires", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      avatarUrl: "blob:avatar",
    });
    await vi.waitFor(() => expect(frames).toHaveLength(1));

    video.currentTime = 1;
    avatar.currentTime = 0.5;
    now = 2_100;
    frames.shift()?.(2_100);

    expect(recorders[0].state).toBe("recording");
    expect(frames).toHaveLength(1);
    avatar.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("waits for a shorter avatar to end after the footage finishes", async () => {
    avatar.duration = 0.5;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      avatarUrl: "blob:avatar",
    });
    await vi.waitFor(() => expect(frames).toHaveLength(1));

    video.currentTime = 1;
    avatar.currentTime = 0.5;
    now = 1_100;
    frames.shift()?.(1_100);

    expect(recorders[0].state).toBe("recording");
    avatar.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("rejects avatar composites beyond the ten-minute cap before recording", async () => {
    avatar.duration = 601;
    await expect(
      bakeVideoAnimation({
        videoUrl: "blob:test",
        attachments: [],
        values: {},
        avatarUrl: "blob:avatar",
      }),
    ).rejects.toThrow("Avatar composite videos are limited to 10 minutes.");
    expect(recorders).toHaveLength(0);
  });

  it("keeps caption timing on the narration clock through playback stalls", async () => {
    drawNarrationCaptionsMock.mockClear();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    audioClock.currentTime = 10;
    const captionCues = [
      {
        words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
        startMs: 0,
        endMs: 500,
      },
    ];
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      narration: new Blob(["speech"], { type: "audio/mpeg" }),
      captionCues,
      captionStyleId: "wave",
    });
    await vi.waitFor(() => expect(narrationSources[0]?.start).toHaveBeenCalled());

    // The wall clock and video playhead advance while decoding stalls the
    // narration clock. Captions must follow the spoken audio, not the wall.
    now = 1_000;
    video.currentTime = 0.8;
    audioClock.currentTime = 10.25;
    frames.shift()?.(1_000);

    expect(drawNarrationCaptionsMock).toHaveBeenLastCalledWith(
      expect.anything(),
      captionCues,
      250,
      expect.objectContaining({ styleId: "wave" }),
    );
    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("forwards captionFontScale into drawNarrationCaptions during bake", async () => {
    drawNarrationCaptionsMock.mockClear();
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    audioClock.currentTime = 10;
    const captionCues = [
      {
        words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
        startMs: 0,
        endMs: 500,
      },
    ];
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      narration: new Blob(["speech"], { type: "audio/mpeg" }),
      captionCues,
      captionStyleId: "wave",
      captionFontScale: 1.5,
    });
    await vi.waitFor(() => expect(narrationSources[0]?.start).toHaveBeenCalled());

    try {
      now = 1_000;
      audioClock.currentTime = 10.25;
      frames.shift()?.(1_000);

      expect(drawNarrationCaptionsMock).toHaveBeenLastCalledWith(
        expect.anything(),
        captionCues,
        250,
        expect.objectContaining({
          fontSize: Math.round(1920 * 0.035 * 1.5),
          styleId: "wave",
        }),
      );
    } finally {
      recorders[0]?.onerror?.();
      await expect(bake).rejects.toThrow("Recording failed.");
    }
  });

  it("mixes narration over lowered original audio without requiring animations", async () => {
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      narration: new Blob(["speech"], { type: "audio/mpeg" }),
      originalAudioVolume: 0.25,
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(gains[0].gain.value).toBe(0.25);
    expect(narrationSources).toHaveLength(1);
    expect(narrationSources[0].start).toHaveBeenCalledTimes(1);
    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("mixes narration over muted original audio", async () => {
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      narration: new Blob(["speech"], { type: "audio/mpeg" }),
      originalAudioVolume: 0,
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(gains[0].gain.value).toBe(0);
    expect(narrationSources).toHaveLength(1);
    expect(narrationSources[0].start).toHaveBeenCalledTimes(1);
    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("silences original audio when the A-roll clip itself is muted", async () => {
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      narration: new Blob(["speech"], { type: "audio/mpeg" }),
      originalAudioVolume: 0.25,
      timeline: {
        aRoll: { trim: null, muted: true },
        bRoll: [],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(gains[0].gain.value).toBe(0);
    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("rejects narration longer than the ten-minute render cap", async () => {
    audioDuration = 601;
    await expect(
      bakeVideoAnimation({
        videoUrl: "blob:test",
        attachments,
        values: {},
        narration: new Blob(["speech"], { type: "audio/mpeg" }),
      }),
    ).rejects.toThrow("Narrated videos are limited to 10 minutes.");
    expect(recorders).toHaveLength(0);
  });

  it("keeps recording the footage after a shorter voice-over finishes", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    // 5-second clip, 2-second voice-over: the bake must not stop at 2s.
    video.duration = 5;
    audioClock.currentTime = 10;
    const bake = bakeVideoAnimation({
      videoUrl: "blob:test",
      attachments: [],
      values: {},
      narration: new Blob(["speech"], { type: "audio/mpeg" }),
    });
    await vi.waitFor(() => expect(narrationSources[0]?.start).toHaveBeenCalled());

    // The narration clock runs past the 2s voice-over while the footage is
    // still mid-clip. Finishing here would publish a 2s video of a 5s clip.
    audioClock.currentTime = 12.5;
    video.currentTime = 2.5;
    now = 2_500;
    frames.shift()?.(2_500);
    // Flush microtasks so any early finish() resolves the render promise and
    // the recorder stops — the assertion below must observe that stop.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(recorders[0].state).toBe("recording");

    // The clip plays out to its end; only then may the bake finish.
    video.currentTime = 5;
    now = 5_100;
    frames.shift()?.(5_100);
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });
});

describe("bakeVideoAnimation validation", () => {
  it("rejects attachments that resolve to nothing drawable", async () => {
    await expect(
      bakeVideoAnimation({ videoUrl: "blob:test", attachments: [], values: {} })
    ).rejects.toThrow("Unknown animation preset.");
  });

  it("rejects browsers without canvas/MediaRecorder support", async () => {
    await expect(
      bakeVideoAnimation({
        videoUrl: "blob:test",
        attachments: [{ presetId: "cinema-title", slot: "start", loop: false }],
        values: {},
      })
    ).rejects.toThrow("This browser cannot record the animation.");
  });
});

describe("bakeVideoAnimation multi-source timeline", () => {
  let hidden = false;
  let frames: FrameRequestCallback[];
  let recorders: FakeRecorder[];
  let drawImageCalls: unknown[][];
  let fillTextCalls: Array<[string, number, number]>;
  let mediaSources: unknown[];
  let audioClock: { currentTime: number };
  let originalCreateElement: typeof document.createElement;
  let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
  let originalCaptureStream: unknown;
  let originalRecorder: unknown;
  let originalAudioContext: unknown;
  let originalRaf: typeof requestAnimationFrame;
  let originalCaf: typeof cancelAnimationFrame;

  // A-roll, plus a queue of b-roll elements handed out in creation order.
  let aRoll: ReturnType<typeof makeVideo>;
  let bRollElements: Array<ReturnType<typeof makeVideo>>;
  let createdVideos: ReturnType<typeof makeVideo>[];
  let createdCanvases: HTMLCanvasElement[];

  class FakeRecorder {
    static isTypeSupported = () => true;
    state = "inactive";
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      recorders.push(this);
    }
    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable?.({ data: new Blob(["video"]) });
      this.onstop?.();
    }
  }

  class FakeAudioContext {
    state = "running";
    get currentTime() {
      return audioClock.currentTime;
    }
    destination = {};
    createMediaElementSource(element: unknown) {
      mediaSources.push(element);
      return { connect: () => {}, disconnect: () => {} };
    }
    decodeAudioData() {
      return Promise.resolve({ duration: 2 });
    }
    createBufferSource() {
      return {
        buffer: null,
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        disconnect: vi.fn(),
      };
    }
    createMediaStreamDestination() {
      return { stream: { getAudioTracks: () => [{ stop: () => {} }] } };
    }
    createGain() {
      return {
        gain: {
          value: 1,
          cancelScheduledValues: vi.fn(),
          setValueAtTime: vi.fn(),
          linearRampToValueAtTime: vi.fn(),
        },
        connect: () => {},
        disconnect: () => {},
      };
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
  }

  function fakeCtx() {
    const store = new Map<PropertyKey, unknown>();
    const gradient = { addColorStop: () => {} };
    return new Proxy(store, {
      get(target, prop) {
        if (prop === "drawImage") {
          return (...args: unknown[]) => drawImageCalls.push(args);
        }
        if (prop === "fillText") {
          return (text: string, x: number, y: number) => {
            fillTextCalls.push([text, x, y]);
          };
        }
        if (prop === "strokeText") {
          return () => {};
        }
        if (prop === "measureText") return () => ({ width: 10 });
        if (prop === "createLinearGradient") return () => gradient;
        if (prop === "createRadialGradient") return () => gradient;
        if (!target.has(prop)) return () => undefined;
        return target.get(prop);
      },
      set(target, prop, value) {
        target.set(prop, value);
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
  }

  function makeVideo(duration = 1) {
    let src = "";
    let metadataFired = false;
    let dataFired = false;
    const element = {
      src: "",
      currentTime: 0,
      duration,
      ended: false,
      paused: true,
      muted: false,
      videoWidth: 1920,
      videoHeight: 1080,
      readyState: 2,
      onloadedmetadata: null as (() => void) | null,
      onloadeddata: null as (() => void) | null,
      onended: null as (() => void) | null,
      onerror: null as (() => void) | null,
      play: vi.fn(() => {
        element.paused = false;
        return Promise.resolve();
      }),
      pause: vi.fn(() => {
        element.paused = true;
      }),
      load: vi.fn(),
      setAttribute: vi.fn(),
      removeAttribute: vi.fn((name: string) => {
        if (name === "src") src = "";
      }),
    };
    Object.defineProperty(element, "src", {
      get: () => src,
      set: (value: string) => {
        src = value;
        if (value && !metadataFired) {
          metadataFired = true;
          queueMicrotask(() => element.onloadedmetadata?.());
        }
        if (value && !dataFired) {
          dataFired = true;
          queueMicrotask(() => element.onloadeddata?.());
        }
      },
    });
    return element;
  }

  let createdObjectUrls: string[];
  let revokedObjectUrls: string[];
  let originalCreateObjectUrl: typeof URL.createObjectURL;
  let originalRevokeObjectUrl: typeof URL.revokeObjectURL;

  beforeEach(() => {
    hidden = false;
    frames = [];
    recorders = [];
    drawImageCalls = [];
    fillTextCalls = [];
    mediaSources = [];
    audioClock = { currentTime: 0 };
    aRoll = makeVideo(2);
    bRollElements = [];
    createdVideos = [];
    createdCanvases = [];
    createdObjectUrls = [];
    revokedObjectUrls = [];

    originalCreateObjectUrl = URL.createObjectURL;
    originalRevokeObjectUrl = URL.revokeObjectURL;
    let objectUrlCounter = 0;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      expect(blob).toBeInstanceOf(Blob);
      const url = `blob:owned-${(objectUrlCounter += 1)}`;
      createdObjectUrls.push(url);
      return url;
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedObjectUrls.push(url);
    }) as typeof URL.revokeObjectURL;

    originalCreateElement = document.createElement;
    vi.spyOn(document, "createElement").mockImplementation(((
      tag: string,
      options?: ElementCreationOptions
    ) => {
      if (tag === "video") {
        // First video is the A-roll; subsequent ones are b-roll clips in
        // timeline.bRoll order (no avatar in this suite).
        const el = createdVideos.length === 0 ? aRoll : makeVideo(2);
        createdVideos.push(el);
        if (createdVideos.length > 1) bRollElements.push(el);
        return el as unknown as HTMLElement;
      }
      if (tag === "canvas") {
        const canvas = originalCreateElement.call(document, tag, options) as HTMLCanvasElement;
        createdCanvases.push(canvas);
        return canvas;
      }
      return originalCreateElement.call(document, tag, options);
    }) as typeof document.createElement);

    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    });

    originalGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => fakeCtx()) as never;

    originalCaptureStream = (
      HTMLCanvasElement.prototype as unknown as {
        captureStream?: unknown;
      }
    ).captureStream;
    (
      HTMLCanvasElement.prototype as unknown as {
        captureStream: () => MediaStream;
      }
    ).captureStream = () => ({
      getTracks: () => [{ stop: () => {} }],
      addTrack: () => {},
    }) as unknown as MediaStream;

    originalRecorder = globalThis.MediaRecorder;
    globalThis.MediaRecorder = FakeRecorder as unknown as typeof MediaRecorder;
    originalAudioContext = globalThis.AudioContext;
    globalThis.AudioContext =
      FakeAudioContext as unknown as typeof AudioContext;

    originalRaf = globalThis.requestAnimationFrame;
    originalCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (document as unknown as { hidden?: boolean }).hidden;
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    (
      HTMLCanvasElement.prototype as unknown as {
        captureStream?: unknown;
      }
    ).captureStream = originalCaptureStream;
    globalThis.MediaRecorder = originalRecorder as typeof MediaRecorder;
    globalThis.AudioContext = originalAudioContext as typeof AudioContext;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCaf;
    URL.createObjectURL = originalCreateObjectUrl;
    URL.revokeObjectURL = originalRevokeObjectUrl;
  });

  // Drive ticks by setting video.currentTime and performance.now() together,
  // mirroring the existing avatar tests.

  it("draws a file-backed avatar clip (cross-lane B-roll piece) only in its window", async () => {
    aRoll.duration = 4;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const file = new File(["piece"], "piece.mp4", { type: "video/mp4" });
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [],
      values: {},
      timeline: {
        aRoll: { trim: null },
        bRoll: [],
        texts: [],
        avatarClips: [
          {
            id: "f1",
            file,
            previewUrl: "blob:piece",
            sourceStartSec: 0.25,
            timelineStartSec: 1,
            durationSec: 1,
            x: 0.5,
            y: 0.5,
            width: 1,
            height: 1,
          },
        ],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(bRollElements).toHaveLength(1);
    const pieceEl = bRollElements[0];

    // t=0.5: before the window — piece neither plays nor draws.
    aRoll.currentTime = 0.5;
    now = 40;
    frames.shift()?.(40);
    expect(pieceEl.play).not.toHaveBeenCalled();
    expect(drawImageCalls.some((c) => c[0] === pieceEl)).toBe(false);
    drawImageCalls.length = 0;

    // t=1.5: inside the window — first frame seeks to source 0.75, the
    // next frame plays once settled; drawn either way.
    aRoll.currentTime = 1.5;
    now = 80;
    frames.shift()?.(80);
    expect(pieceEl.currentTime).toBeCloseTo(0.75);
    expect(pieceEl.play).not.toHaveBeenCalled();
    now = 120;
    frames.shift()?.(120);
    expect(pieceEl.play).toHaveBeenCalled();
    expect(drawImageCalls).toContainEqual([pieceEl, 0, 0, 1920, 1080]);
    drawImageCalls.length = 0;

    // t=2: window ended — paused and not drawn.
    aRoll.currentTime = 2;
    now = 160;
    frames.shift()?.(160);
    expect(pieceEl.pause).toHaveBeenCalled();
    expect(drawImageCalls.some((c) => c[0] === pieceEl)).toBe(false);

    aRoll.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("back-compat: no timeline behaves as before — one <video>, no b-roll, no trim seek", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [
        { presetId: "cinema-title", slot: "start", loop: false },
      ],
      values: {},
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(createdVideos).toHaveLength(1);
    expect(aRoll.currentTime).toBe(0);
    expect(bRollElements).toHaveLength(0);

    aRoll.currentTime = 2;
    now = 2_100;
    frames.shift()?.(2_100);
    aRoll.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("trim: seeks A-roll to trim.startSec and reports timeline-relative times", async () => {
    aRoll.duration = 4;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const progressSamples: number[] = [];
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [
        { presetId: "cinema-title", slot: "start", loop: false },
      ],
      values: {},
      timeline: {
        aRoll: { trim: { startSec: 1, endSec: 2.5 } },
        bRoll: [],
        texts: [],
      },
      onProgress: (f) => progressSamples.push(f),
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(aRoll.currentTime).toBe(1);
    expect(createdVideos).toHaveLength(1);

    // Advance the element's source playhead to just past trim.start; effects
    // see trimmed time (sourceTime - trim.startSec).
    aRoll.currentTime = 1.5;
    now = 40;
    frames.shift()?.(40);
    expect(progressSamples.length).toBeGreaterThan(0);
    // timelineSourceDuration is 1.5, timelineTime is 0.5 → fraction ~0.33
    expect(progressSamples[0]).toBeGreaterThan(0);
    expect(progressSamples[0]).toBeLessThan(1);

    // Push past trim.endSec; take must finish without waiting for element end.
    aRoll.currentTime = 2.5;
    now = 2_600;
    frames.shift()?.(2_600);
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("b-roll: active clip is drawn inside its window, A-roll outside", async () => {
    aRoll.duration = 4;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const fakeFile = new File(["x"], "b.mp4", { type: "video/mp4" });
    const clip = {
      id: "b1",
      file: fakeFile,
      previewUrl: "blob:b1",
      sourceStartSec: 0.5,
      timelineStartSec: 1,
      durationSec: 1.5,
    };
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [
        { presetId: "cinema-title", slot: "start", loop: false },
      ],
      values: {},
      timeline: {
        aRoll: { trim: null },
        bRoll: [clip],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(createdVideos).toHaveLength(2);
    const bEl = bRollElements[0];
    // Unmuted by default: the clip's audio enters the mix.
    expect(bEl.muted).toBe(false);

    // t=0.5 → outside b-roll window: A-roll drawn.
    aRoll.currentTime = 0.5;
    now = 40;
    frames.shift()?.(40);
    expect(drawImageCalls.at(-1)?.[0]).toBe(aRoll);

    // t=1.5 → inside b-roll window: first frame seeks, next plays.
    aRoll.currentTime = 1.5;
    now = 1_600;
    frames.shift()?.(1_600);
    expect(drawImageCalls.at(-1)?.[0]).toBe(bEl);
    expect(bEl.play).not.toHaveBeenCalled();
    now = 1_700;
    frames.shift()?.(1_700);
    expect(bEl.play).toHaveBeenCalled();

    // t=3 → past the b-roll window: back to A-roll; b-roll paused + rewound.
    aRoll.currentTime = 3;
    now = 3_100;
    frames.shift()?.(3_100);
    expect(drawImageCalls.at(-1)?.[0]).toBe(aRoll);
    expect(bEl.pause).toHaveBeenCalled();
    expect(bEl.currentTime).toBe(clip.sourceStartSec);

    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("allows a plain video export with an explicit output frame", async () => {
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [],
      values: {},
      frame: { presetId: "9:16", fit: "fit" },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    aRoll.currentTime = 2;
    aRoll.ended = true;
    frames.shift()?.(40);
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("frame: sizes the canvas to the preset and letterboxes with fit", async () => {
    // Landscape source into a 9:16 frame with fit must letterbox: the footage
    // is height-constrained, leaving empty space above/below.
    aRoll.videoWidth = 1920;
    aRoll.videoHeight = 1080;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [{ presetId: "cinema-title", slot: "start", loop: false }],
      values: {},
      frame: { presetId: "9:16", fit: "fit" },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    const canvas = createdCanvases[0];
    expect(canvas.width).toBe(1080);
    expect(canvas.height).toBe(1920);

    aRoll.currentTime = 0.5;
    now = 40;
    frames.shift()?.(40);
    const last = drawImageCalls.at(-1)!;
    // drawImage(video, dx, dy, dw, dh): contain → dw=1080, dh=607.5, centered.
    expect(last[3]).toBeCloseTo(1080, 1);
    expect(last[4]).toBeCloseTo(607.5, 1);
    expect(last[1]).toBeCloseTo(0, 1);
    // dy = (1920 - 607.5) / 2 = 656.25
    expect(last[2]).toBeCloseTo(656.25, 1);
    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("frame: renders A-roll in a custom placement without stretching it", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [],
      values: {},
      frame: { presetId: "9:16", fit: "fit" },
      timeline: {
        aRoll: { trim: null, x: 0.5, y: 0.5, width: 1, height: 1 },
        bRoll: [],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    aRoll.currentTime = 0.5;
    now = 40;
    frames.shift()?.(40);
    const last = drawImageCalls.at(-1)!;
    expect(last[3]).toBeCloseTo(1080, 1);
    expect(last[4]).toBeCloseTo(607.5, 1);
    expect(last[1]).toBeCloseTo(0, 1);
    expect(last[2]).toBeCloseTo(656.25, 1);
    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("frame: fill crops the footage to cover the frame", async () => {
    aRoll.videoWidth = 1920;
    aRoll.videoHeight = 1080;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [{ presetId: "cinema-title", slot: "start", loop: false }],
      values: {},
      frame: { presetId: "9:16", fit: "fill" },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    aRoll.currentTime = 0.5;
    now = 40;
    frames.shift()?.(40);
    const last = drawImageCalls.at(-1)!;
    // cover → dh=1920, dw=1920*(1920/1080)=3413.33, dx negative (cropped).
    expect(last[4]).toBeCloseTo(1920, 1);
    expect(last[3]).toBeCloseTo(3413.33, 1);
    expect(last[2]).toBeCloseTo(0, 1);
    expect(last[1]).toBeLessThan(0);
    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("segments: seeks the A-roll across a cut to the next segment's source", async () => {
    aRoll.duration = 8;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [{ presetId: "cinema-title", slot: "start", loop: false }],
      values: {},
      timeline: {
        // Keep source 0..2 and 4..6; drop 2..4. Timeline length = 4s.
        aRoll: {
          trim: null,
          segments: [
            { id: "a", startSec: 0, endSec: 2 },
            { id: "b", startSec: 4, endSec: 6 },
          ],
        },
        bRoll: [],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    // Opens at the first segment's source start.
    expect(aRoll.currentTime).toBe(0);

    // Mid first segment: no boundary jump yet.
    aRoll.currentTime = 1;
    now = 1_000;
    frames.shift()?.(1_000);

    // Source clock reaches the end of segment a (2): the bake must seek the
    // element to segment b's source start (4), skipping the removed region.
    aRoll.currentTime = 2;
    now = 2_000;
    frames.shift()?.(2_000);
    expect(aRoll.currentTime).toBe(4);

    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("segments: timeline duration is the sum of kept segments, and finishes at the last segment end", async () => {
    aRoll.duration = 8;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const progressSamples: number[] = [];
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [{ presetId: "cinema-title", slot: "start", loop: false }],
      values: {},
      timeline: {
        aRoll: {
          trim: null,
          segments: [
            { id: "a", startSec: 0, endSec: 2 },
            { id: "b", startSec: 4, endSec: 6 },
          ],
        },
        bRoll: [],
        texts: [],
      },
      onProgress: (f) => progressSamples.push(f),
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));

    // Mid second segment (source 5 → timeline 3 of 4 → ~0.75).
    aRoll.currentTime = 5;
    now = 3_000;
    frames.shift()?.(3_000);
    expect(progressSamples.length).toBeGreaterThan(0);
    expect(progressSamples.at(-1)!).toBeGreaterThan(0.5);
    expect(progressSamples.at(-1)!).toBeLessThanOrEqual(1);

    // Reaching the final segment's source end finishes the take.
    aRoll.currentTime = 6;
    now = 4_000;
    frames.shift()?.(4_000);
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("b-roll: connects to the audio mix unless muted", async () => {
    aRoll.duration = 2;
    vi.spyOn(performance, "now").mockImplementation(() => 0);
    const fakeFile = new File(["x"], "b.mp4", { type: "video/mp4" });
    const clip = {
      id: "b1",
      file: fakeFile,
      previewUrl: "blob:b1",
      sourceStartSec: 0,
      timelineStartSec: 0,
      durationSec: 1,
    };
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [
        { presetId: "cinema-title", slot: "start", loop: false },
      ],
      values: {},
      timeline: {
        aRoll: { trim: null },
        bRoll: [clip],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    // createMediaElementSource runs for the A-roll and the unmuted B-roll.
    expect(mediaSources).toEqual([aRoll, bRollElements[0]]);

    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("b-roll: a muted clip stays out of the audio mix", async () => {
    aRoll.duration = 2;
    vi.spyOn(performance, "now").mockImplementation(() => 0);
    const fakeFile = new File(["x"], "b.mp4", { type: "video/mp4" });
    const clip = {
      id: "b1",
      file: fakeFile,
      previewUrl: "blob:b1",
      sourceStartSec: 0,
      timelineStartSec: 0,
      durationSec: 1,
      muted: true,
    };
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [
        { presetId: "cinema-title", slot: "start", loop: false },
      ],
      values: {},
      timeline: {
        aRoll: { trim: null },
        bRoll: [clip],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(bRollElements[0].muted).toBe(true);
    expect(mediaSources).toEqual([aRoll]);

    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("text: overlays drawn only inside their window", async () => {
    aRoll.duration = 3;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [
        { presetId: "cinema-title", slot: "start", loop: false },
      ],
      values: {},
      timeline: {
        aRoll: { trim: null },
        bRoll: [],
        texts: [
          {
            id: "t1",
            text: "Hello",
            startSec: 0.5,
            endSec: 1.5,
            x: 0.5,
            y: 0.8,
            fontScale: 0.06,
            color: "#fff",
          },
        ],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));

    // t=0.2 → before the window.
    aRoll.currentTime = 0.2;
    now = 40;
    frames.shift()?.(40);
    expect(fillTextCalls).toHaveLength(0);

    // t=0.8 → inside the window: text drawn centered at (0.5*w, 0.8*h).
    aRoll.currentTime = 0.8;
    now = 900;
    frames.shift()?.(900);
    expect(fillTextCalls.at(-1)).toEqual(["Hello", 960, 864]);

    // t=2 → after the window: no new fillText.
    const countBefore = fillTextCalls.length;
    aRoll.currentTime = 2;
    now = 2_100;
    frames.shift()?.(2_100);
    expect(fillTextCalls.length).toBe(countBefore);

    recorders[0].onerror?.();
    await expect(bake).rejects.toThrow("Recording failed.");
  });

  it("trim + b-roll: b-roll window is in trimmed timeline coordinates", async () => {
    aRoll.duration = 5;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const fakeFile = new File(["x"], "b.mp4", { type: "video/mp4" });
    const clip = {
      id: "b1",
      file: fakeFile,
      previewUrl: "blob:b1",
      sourceStartSec: 0,
      // Trim is [2, 4]. Timeline starts at source-2, so timelineStartSec=0.5
      // means the b-roll shows at source-time 2.5..3.5.
      timelineStartSec: 0.5,
      durationSec: 1,
    };
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [
        { presetId: "cinema-title", slot: "start", loop: false },
      ],
      values: {},
      timeline: {
        aRoll: { trim: { startSec: 2, endSec: 4 } },
        bRoll: [clip],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    expect(aRoll.currentTime).toBe(2);
    const bEl = bRollElements[0];

    // Source playhead 2.25 → timeline t = 0.25 → b-roll NOT active.
    aRoll.currentTime = 2.25;
    now = 40;
    frames.shift()?.(40);
    expect(drawImageCalls.at(-1)?.[0]).toBe(aRoll);

    // Source playhead 3 → timeline t = 1 → b-roll active (window is 0.5..1.5).
    aRoll.currentTime = 3;
    now = 1_100;
    frames.shift()?.(1_100);
    expect(drawImageCalls.at(-1)?.[0]).toBe(bEl);

    // Source playhead past trim.endSec → finishes without waiting for ended.
    aRoll.currentTime = 4;
    now = 2_200;
    frames.shift()?.(2_200);
    await expect(bake).resolves.toBeInstanceOf(Blob);
  });

  it("keeps rendering B-roll and text tails after the A-roll trim ends", async () => {
    aRoll.duration = 10;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const clip = {
      id: "tail-b-roll",
      file: new File(["x"], "tail.mp4", { type: "video/mp4" }),
      previewUrl: "blob:tail",
      sourceStartSec: 0,
      timelineStartSec: 0.5,
      durationSec: 2,
    };
    const progressSamples: number[] = [];
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [],
      values: {},
      timeline: {
        aRoll: { trim: { startSec: 2, endSec: 3 } },
        bRoll: [clip],
        texts: [
          {
            id: "tail-text",
            text: "Still here",
            startSec: 1,
            endSec: 3,
            x: 0.5,
            y: 0.8,
            fontScale: 0.06,
            color: "#fff",
          },
        ],
      },
      onProgress: (fraction) => progressSamples.push(fraction),
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    await Promise.resolve();
    await Promise.resolve();

    // The trim ends at timeline t=1. The recorder must remain active, and
    // the frozen A-roll playhead must not keep the tail's clock stuck at 1.
    aRoll.currentTime = 3;
    now = 1_500;
    frames.shift()?.(1_500);
    expect(recorders[0].state).toBe("recording");
    expect(drawImageCalls.at(-1)?.[0]).toBe(bRollElements[0]);
    expect(fillTextCalls.at(-1)?.[0]).toBe("Still here");

    now = 2_100;
    frames.shift()?.(2_100);
    expect(recorders[0].state).toBe("recording");
    expect(drawImageCalls.at(-1)?.[0]).toBe(bRollElements[0]);
    expect(fillTextCalls.at(-1)?.[0]).toBe("Still here");

    now = 3_100;
    frames.shift()?.(3_100);
    await expect(bake).resolves.toBeInstanceOf(Blob);
    expect(progressSamples.at(-1)).toBe(1);
  });

  it("b-roll elements are released in the finally block", async () => {
    aRoll.duration = 2;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const fakeFile = new File(["x"], "b.mp4", { type: "video/mp4" });
    const clip = {
      id: "b1",
      file: fakeFile,
      previewUrl: "blob:b1",
      sourceStartSec: 0,
      timelineStartSec: 0,
      durationSec: 1,
    };
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [
        { presetId: "cinema-title", slot: "start", loop: false },
      ],
      values: {},
      timeline: {
        aRoll: { trim: null },
        bRoll: [clip],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    aRoll.currentTime = 2;
    now = 2_100;
    frames.shift()?.(2_100);
    aRoll.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);

    const bEl = bRollElements[0];
    expect(bEl.removeAttribute).toHaveBeenCalledWith("src");
    expect(bEl.load).toHaveBeenCalled();
  });

  it("b-roll loads from clip.file via a bake-owned URL and revokes only that URL", async () => {
    aRoll.duration = 2;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const fakeFile = new File(["x"], "b.mp4", { type: "video/mp4" });
    const clip = {
      id: "b1",
      file: fakeFile,
      // Simulates the editor-owned URL, already revoked by the controls.
      previewUrl: "blob:editor-owned-revoked",
      sourceStartSec: 0,
      timelineStartSec: 0,
      durationSec: 1,
    };
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [
        { presetId: "cinema-title", slot: "start", loop: false },
      ],
      values: {},
      timeline: {
        aRoll: { trim: null },
        bRoll: [clip],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    // The bake created its own object URL from clip.file — not from
    // previewUrl — and pointed the b-roll element at it.
    expect(createdObjectUrls).toEqual(["blob:owned-1"]);
    expect(URL.createObjectURL).toHaveBeenCalledWith(fakeFile);
    expect(bRollElements[0].src).toBe("blob:owned-1");

    aRoll.currentTime = 2;
    now = 2_100;
    frames.shift()?.(2_100);
    aRoll.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);

    // Exactly the bake-owned URL is revoked on cleanup; the editor's
    // previewUrl is never touched.
    expect(revokedObjectUrls).toEqual(["blob:owned-1"]);
    expect(revokedObjectUrls).not.toContain(clip.previewUrl);
  });

  it("succeeds when the editor-owned previewUrl is already revoked", async () => {
    aRoll.duration = 2;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const fakeFile = new File(["x"], "b.mp4", { type: "video/mp4" });
    const clip = {
      id: "b1",
      file: fakeFile,
      previewUrl: "blob:dead-and-revoked",
      sourceStartSec: 0,
      timelineStartSec: 0,
      durationSec: 1,
    };
    const bake = bakeVideoAnimation({
      videoUrl: "blob:a-roll",
      attachments: [
        { presetId: "cinema-title", slot: "start", loop: false },
      ],
      values: {},
      timeline: {
        aRoll: { trim: null },
        bRoll: [clip],
        texts: [],
      },
    });
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    // The element got the bake-owned URL, not the dead editor URL, so the
    // load succeeded even though previewUrl points at nothing.
    expect(bRollElements[0].src).toBe(createdObjectUrls[0]);
    expect(createdObjectUrls).toHaveLength(1);
    expect(bRollElements[0].src).not.toBe(clip.previewUrl);

    aRoll.currentTime = 2;
    now = 2_100;
    frames.shift()?.(2_100);
    aRoll.onended?.();
    await expect(bake).resolves.toBeInstanceOf(Blob);
    expect(revokedObjectUrls).toEqual(createdObjectUrls);
  });
});

describe("bakeCaptionTimeSeconds", () => {
  it("uses the avatar playhead for avatar-driven captions", () => {
    expect(
      bakeCaptionTimeSeconds({
        hasNarration: false,
        avatarPlayhead: 12.5,
        timelineTime: 15,
      }),
    ).toBe(12.5);
  });

  it("keeps the timeline clock for narration-driven captions", () => {
    expect(
      bakeCaptionTimeSeconds({
        hasNarration: true,
        avatarPlayhead: 12.5,
        timelineTime: 15,
      }),
    ).toBe(15);
  });

  it("falls back to the timeline clock when there is no avatar", () => {
    expect(
      bakeCaptionTimeSeconds({
        hasNarration: false,
        avatarPlayhead: null,
        timelineTime: 15,
      }),
    ).toBe(15);
  });
});
