import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { bakeReelAnimation, composeFrame } from "./bake";
import { drawReelEffect } from "./effects";
import {
  breaking,
  endcard,
  headline,
  planEffects,
  type ReelAttachment,
} from "@/lib/reels/presets";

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

/**
 * bakeReelAnimation drives the browser's video + canvas + MediaRecorder
 * pipeline, so the node-env tests stub those globals and assert the contract
 * that protects real posts: native-resolution recording, no silent muting,
 * and clean failure before any recorder starts.
 */

type FakeCtx = {
  scale: Mock;
  translate: Mock;
  clearRect: Mock;
  drawImage: Mock;
  save: Mock;
  restore: Mock;
  fillRect: Mock;
  beginPath: Mock;
  roundRect: Mock;
  rect: Mock;
  arc: Mock;
  clip: Mock;
  fill: Mock;
  stroke: Mock;
  fillText: Mock;
  measureText: Mock;
  createLinearGradient: Mock;
  createRadialGradient: Mock;
  textBaseline: string;
  textAlign: string;
  font: string;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  shadowColor: string;
  shadowBlur: number;
  globalAlpha: number;
};

function makeCtx(): FakeCtx {
  return {
    scale: vi.fn(),
    translate: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    roundRect: vi.fn(),
    rect: vi.fn(),
    arc: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 42 })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    textBaseline: "alphabetic",
    textAlign: "start",
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    shadowColor: "",
    shadowBlur: 0,
    globalAlpha: 1,
  };
}

type FakeVideo = {
  src: string;
  playsInline: boolean;
  preload: string;
  muted: boolean;
  currentTime: number;
  duration: number;
  videoWidth: number;
  videoHeight: number;
  play: Mock;
  pause: Mock;
  onended: ((event: Event) => void) | null;
  onerror: (() => void) | null;
};

let video: FakeVideo;
let canvas: {
  width: number;
  height: number;
  getContext: Mock;
  captureStream: Mock;
};
let ctx: FakeCtx;
let closes: number[];
let audioTime = 0;
let narrationStart: Mock;
let narrationStop: Mock;
let recorder: {
  state: string;
  start: Mock;
  stop: Mock;
  ondataavailable: ((event: { data: BlobPart }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
};
let captureStreamMock: Mock;

/**
 * Loaded-metadata resolves lazily the way a sniffed local blob does; `play`
 * may end the bake itself by firing `onended` once the loop has attached it.
 * `mimeSupport` narrows MediaRecorder.isTypeSupported: 'all' (default) lets
 * the MP4-first candidates win, 'webm-only' exercises the fallback container.
 */
function installBrowserStubs(
  play: (video: FakeVideo) => Promise<void>,
  mimeSupport: "all" | "webm-only" | "mp4-only" = "all",
  narrationDuration = 0,
) {
  video = {
    src: "",
    playsInline: false,
    preload: "",
    muted: false,
    currentTime: 0,
    duration: 5,
    videoWidth: 720,
    videoHeight: 1280,
    play: vi.fn(() => play(video)),
    pause: vi.fn(),
    onended: null,
    onerror: null,
  };
  let queued = 0;
  Object.defineProperty(video, "onloadedmetadata", {
    set(cb: (() => void) | null) {
      if (queued++ === 0) queueMicrotask(() => cb?.());
    },
  });

  ctx = makeCtx();
  captureStreamMock = vi.fn(() => ({ getTracks: () => [], addTrack: vi.fn() }));
  canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => ctx),
    captureStream: captureStreamMock,
  };

  let createdVideo = false;
  let createdCanvas = false;
  vi.stubGlobal("document", {
    createElement: (tag: string) => {
      if (!createdVideo && tag === "video") {
        createdVideo = true;
        return video;
      }
      if (!createdCanvas && tag === "canvas") {
        createdCanvas = true;
        return canvas;
      }
      return {};
    },
  });

  recorder = {
    state: "inactive",
    start: vi.fn(() => {
      recorder.state = "recording";
    }),
    stop: vi.fn(() => {
      recorder.state = "inactive";
      queueMicrotask(() => {
        recorder.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])]) });
        recorder.onstop?.();
      });
    }),
    ondataavailable: null,
    onstop: null,
    onerror: null,
  };
  class MediaRecorderStub {
    static isTypeSupported(mime: string) {
      if (mimeSupport === "webm-only") return mime.includes("webm");
      if (mimeSupport === "mp4-only") return mime.includes("mp4");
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
        return audioTime;
      }
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {
        closes.push(1);
      });
      destination = {};
      createMediaElementSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
      createMediaStreamDestination() {
        return { stream: { getAudioTracks: () => [] }, connect: vi.fn() };
      }
      createGain() {
        return { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
      }
      decodeAudioData = vi.fn(async () => ({ duration: narrationDuration }));
      createBufferSource() {
        narrationStart = vi.fn();
        narrationStop = vi.fn();
        return {
          connect: vi.fn(),
          start: narrationStart,
          stop: narrationStop,
          disconnect: vi.fn(),
        };
      }
    }
  );

  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
}

beforeEach(() => {
  closes = [];
  audioTime = 0;
  narrationStart = vi.fn();
  narrationStop = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("bakeReelAnimation", () => {
  it("rejects unknown presets before touching the DOM", async () => {
    installBrowserStubs(() => Promise.resolve());
    await expect(
      bakeReelAnimation({
        videoUrl: "blob:x",
        attachments: [{ presetId: "nonexistent", slot: "start", loop: false }],
        values: {},
      })
    ).rejects.toThrow("Unknown animation preset.");
  });

  it("rejects a slot the preset does not suit", async () => {
    installBrowserStubs(() => Promise.resolve());
    await expect(
      bakeReelAnimation({
        videoUrl: "blob:x",
        attachments: [{ presetId: "endcard", slot: "start", loop: false }],
        values: {},
      })
    ).rejects.toThrow("Unknown animation preset.");
  });

  it("refuses browsers without MediaRecorder support", async () => {
    installBrowserStubs(() => Promise.resolve());
    vi.unstubAllGlobals();
    await expect(
      bakeReelAnimation({
        videoUrl: "blob:x",
        attachments: [{ presetId: "headline", slot: "start", loop: false }],
        values: {},
      })
    ).rejects.toThrow("This browser cannot record the animation.");
  });

  it("fails loudly when playback is blocked — never bakes a muted, silent reel", async () => {
    installBrowserStubs(async () => {
      throw new DOMException("NotAllowedError", "NotAllowedError");
    });

    await expect(
      bakeReelAnimation({
        videoUrl: "blob:x",
        attachments: [{ presetId: "headline", slot: "start", loop: false }],
        values: {},
      })
    ).rejects.toThrow(/Playback was blocked/);

    expect(recorder.start).not.toHaveBeenCalled();
    expect(closes.length).toBe(1);
    expect(video.muted).toBe(false);
    expect(captureStreamMock).toHaveBeenCalledWith(30);
  });

  it("fails clearly when the tab becomes hidden during rendering", async () => {
    installBrowserStubs(() => Promise.resolve());
    const visibility: { handler: (() => void) | null } = { handler: null };
    const fakeDocument = document as unknown as {
      hidden: boolean;
      addEventListener: (type: string, callback: () => void) => void;
      removeEventListener: (type: string, callback: () => void) => void;
    };
    fakeDocument.hidden = false;
    fakeDocument.addEventListener = vi.fn((type, callback) => {
      if (type === "visibilitychange") visibility.handler = callback;
    });
    fakeDocument.removeEventListener = vi.fn();

    const bake = bakeReelAnimation({
      videoUrl: "blob:x",
      attachments: [{ presetId: "headline", slot: "start", loop: false }],
      values: {},
    });
    await vi.waitFor(() => expect(recorder.start).toHaveBeenCalled());
    fakeDocument.hidden = true;
    visibility.handler?.();

    await expect(bake).rejects.toThrow(/Keep this tab visible/);
    expect(fakeDocument.removeEventListener).toHaveBeenCalledWith(
      "visibilitychange",
      visibility.handler,
    );
  });

  it("records the composited reel at the reel's native 1080×1920, as MP4", async () => {
    installBrowserStubs((element) => {
      setTimeout(() => element.onended?.(new Event("ended")), 0);
      return Promise.resolve();
    });

    const blob = await bakeReelAnimation({
      videoUrl: "blob:x",
      attachments: [{ presetId: "headline", slot: "start", loop: false }],
      values: { headline: { text: "Big news today" } },
    });

    // MP4/H.264 recording wins when the browser supports it: the bake then
    // publishes without a transcode step (which Vercel cannot perform).
    expect(blob.type).toBe("video/mp4");
    expect(blob.size).toBeGreaterThan(0);
    expect(canvas.width).toBe(1080);
    expect(canvas.height).toBe(1920);
    expect(ctx.scale).toHaveBeenCalledWith(1, 1);
    expect(captureStreamMock).toHaveBeenCalledWith(30);
    expect(recorder.start).toHaveBeenCalledWith(250);
    expect(video.src).toBe("");
  });

  it("falls back to WebM when the browser cannot record MP4", async () => {
    installBrowserStubs(
      (element) => {
        setTimeout(() => element.onended?.(new Event("ended")), 0);
        return Promise.resolve();
      },
      "webm-only"
    );

    const blob = await bakeReelAnimation({
      videoUrl: "blob:x",
      attachments: [{ presetId: "headline", slot: "start", loop: false }],
      values: {},
    });

    expect(blob.type).toBe("video/webm");
    expect(blob.size).toBeGreaterThan(0);
  });

  it("never seeks while recording — a seek per frame chopped the captured audio", async () => {
    installBrowserStubs(() => Promise.resolve());

    // Drive a few render ticks with a playhead that advances naturally, and
    // record every assignment to the media element's playhead.
    let ticks = 0;
    let playhead = 0;
    const writes: number[] = [];
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => playhead,
      set: (value: number) => {
        writes.push(value);
        playhead = value;
      },
    });
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      if (ticks++ < 6) {
        playhead += 1;
        cb();
      }
      return ticks;
    });
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 1000));

    const blob = await bakeReelAnimation({
      videoUrl: "blob:x",
      attachments: [{ presetId: "headline", slot: "start", loop: false }],
      values: {},
    });

    expect(blob.size).toBeGreaterThan(0);
    // Only the initial rewind before playback may touch currentTime.
    expect(writes).toEqual([0]);
  });

  it("preserves frame timing across sub-33ms callbacks", async () => {
    installBrowserStubs((element) => {
      setTimeout(() => element.onended?.(new Event("ended")), 0);
      return Promise.resolve();
    });

    let playhead = 0;
    let ticks = 0;
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => playhead,
      set: () => {},
    });
    // Each callback arrives just over one frame interval apart, so no remainder is lost.
    const intervals = [34, 34, 34];
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      if (ticks < intervals.length) {
        clock += intervals[ticks];
        playhead += intervals[ticks] / 1000;
        ticks++;
        cb(clock);
      }
      return ticks;
    });

    const blob = await bakeReelAnimation({
      videoUrl: "blob:x",
      attachments: [{ presetId: "headline", slot: "start", loop: false }],
      values: {},
    });

    expect(blob.size).toBeGreaterThan(0);
    expect(ctx.clearRect).toHaveBeenCalledTimes(3);
  });

  it("bakes every attached slot effect into one recording", async () => {
    installBrowserStubs((element) => {
      setTimeout(() => element.onended?.(new Event("ended")), 0);
      return Promise.resolve();
    });

    const blob = await bakeReelAnimation({
      videoUrl: "blob:x",
      attachments: [
        { presetId: "headline", slot: "start", loop: false },
        { presetId: "endcard", slot: "end", loop: false },
      ],
      values: {},
    });

    // One composited recording at native resolution covering both effects.
    expect(blob.type).toBe("video/mp4");
    expect(blob.size).toBeGreaterThan(0);
    expect(canvas.width).toBe(1080);
    expect(recorder.start).toHaveBeenCalledWith(250);
    expect(recorder.stop).toHaveBeenCalled();
    expect(video.src).toBe("");
  });

  it("records narration without requiring an animation attachment", async () => {
    installBrowserStubs(
      (element) => {
        setTimeout(() => {
          audioTime = 3;
          element.onended?.(new Event("ended"));
        }, 0);
        return Promise.resolve();
      },
      "all",
      3,
    );

    const blob = await bakeReelAnimation({
      videoUrl: "blob:x",
      attachments: [],
      values: {},
      narration: new Blob(["speech"], { type: "audio/mpeg" }),
      originalAudioVolume: 0.25,
    });

    expect(blob.type).toBe("video/mp4");
    expect(narrationStart).toHaveBeenCalledTimes(1);
    expect(narrationStop).toHaveBeenCalledTimes(1);
    expect(recorder.start).toHaveBeenCalledWith(250);
  });

  it("records an effect-only reel without animation attachments", async () => {
    installBrowserStubs((element) => {
      setTimeout(() => element.onended?.(new Event("ended")), 0);
      return Promise.resolve();
    });

    const blob = await bakeReelAnimation({
      videoUrl: "blob:x",
      attachments: [],
      values: {},
      effectId: "midnight-ink",
    });

    expect(blob.size).toBeGreaterThan(0);
    expect(recorder.start).toHaveBeenCalledWith(250);
  });

  it("records a muted reel without animation attachments", async () => {
    installBrowserStubs((element) => {
      setTimeout(() => element.onended?.(new Event("ended")), 0);
      return Promise.resolve();
    });

    const blob = await bakeReelAnimation({
      videoUrl: "blob:x",
      attachments: [],
      values: {},
      originalAudioVolume: 0,
    });

    expect(blob.size).toBeGreaterThan(0);
    expect(recorder.start).toHaveBeenCalledWith(250);
  });

  it("rejects an unknown ambient effect before recording", async () => {
    installBrowserStubs(() => Promise.resolve());
    await expect(
      bakeReelAnimation({
        videoUrl: "blob:x",
        attachments: [],
        values: {},
        effectId: "ghost",
      }),
    ).rejects.toThrow("Unknown reel effect.");
    expect(recorder.start).not.toHaveBeenCalled();
  });

  it("holds the final frame until longer narration finishes", async () => {
    installBrowserStubs(
      (element) => {
        element.currentTime = element.duration;
        setTimeout(() => element.onended?.(new Event("ended")), 0);
        return Promise.resolve();
      },
      "all",
      7,
    );
    let ticks = 0;
    vi.spyOn(performance, "now").mockImplementation(() => audioTime * 1000);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      if (ticks < 3) {
        audioTime = ++ticks * 3;
        callback(audioTime * 1000);
      }
      return ticks;
    });
    const progress = vi.fn();

    const blob = await bakeReelAnimation({
      videoUrl: "blob:x",
      attachments: [],
      values: {},
      narration: new Blob(["speech"], { type: "audio/mpeg" }),
      onProgress: progress,
    });

    expect(blob.size).toBeGreaterThan(0);
    expect(ticks).toBe(3);
    expect(ctx.clearRect).toHaveBeenCalledTimes(3);
    expect(progress.mock.calls.at(-1)?.[0]).toBe(1);
  });

  it("rejects renders outside the Reels duration envelope before recording", async () => {
    installBrowserStubs(() => Promise.resolve());
    video.duration = 45 * 60 + 1;

    await expect(
      bakeReelAnimation({
        videoUrl: "blob:x",
        attachments: [{ presetId: "headline", slot: "start", loop: false }],
        values: {},
      }),
    ).rejects.toThrow(/45 minutes/);
    expect(recorder.start).not.toHaveBeenCalled();
  });
});

describe("composeFrame", () => {
  const ctx = makeCtx() as unknown as CanvasRenderingContext2D;

  it("draws narration captions last using the audio clock", () => {
    drawNarrationCaptionsMock.mockClear();
    const captionCues = [
      {
        words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
        startMs: 0,
        endMs: 500,
      },
    ];

    composeFrame(
      ctx,
      [],
      2,
      vi.fn(),
      undefined,
      2,
      captionCues,
      1.25,
    );

    expect(drawNarrationCaptionsMock).toHaveBeenCalledWith(
      ctx,
      captionCues,
      1250,
      { width: 1080, height: 1920 },
    );
  });

  it("forwards the caption style to the caption renderer", () => {
    drawNarrationCaptionsMock.mockClear();
    const captionCues = [
      {
        words: [{ text: "Hello", offsetMs: 0, durationMs: 500 }],
        startMs: 0,
        endMs: 500,
      },
    ];

    composeFrame(
      ctx,
      [],
      2,
      vi.fn(),
      undefined,
      2,
      captionCues,
      1.25,
      "typewriter",
    );

    expect(drawNarrationCaptionsMock).toHaveBeenCalledWith(
      ctx,
      captionCues,
      1250,
      { width: 1080, height: 1920, styleId: "typewriter" },
    );
  });

  function effects(attachments: ReelAttachment[], duration = 30) {
    return planEffects(attachments, duration, {});
  }

  it("draws the ambient effect after footage and before slot overlays", () => {
    const drawFootage = vi.fn();
    const headlineSpy = vi.spyOn(headline, "draw");
    const effectMock = drawReelEffect as unknown as Mock;
    effectMock.mockClear();
    composeFrame(
      ctx,
      effects([{ presetId: "headline", slot: "start", loop: false }]),
      1,
      drawFootage,
      "midnight-ink",
      7,
    );

    expect(effectMock).toHaveBeenCalledWith(ctx, "midnight-ink", 7);
    expect(drawFootage.mock.invocationCallOrder[0]).toBeLessThan(
      effectMock.mock.invocationCallOrder[0],
    );
    expect(effectMock.mock.invocationCallOrder[0]).toBeLessThan(
      headlineSpy.mock.invocationCallOrder[0],
    );
    headlineSpy.mockRestore();
  });

  it("draws the footage once, with the active camera zoom applied", () => {
    const drawFootage = vi.fn();
    composeFrame(
      ctx,
      effects([{ presetId: "punchzoom", slot: "start", loop: false }]),
      2.3, // punchzoom's start slot begins at 2s; local 0.3s is peak zoom.
      drawFootage
    );
    expect(drawFootage).toHaveBeenCalledWith(1.16);
  });

  it("multiplies the zoom of every simultaneously active camera effect", () => {
    const drawFootage = vi.fn();
    composeFrame(
      ctx,
      effects([
        { presetId: "punchzoom", slot: "start", loop: false },
        { presetId: "punchzoom", slot: "start", loop: true },
      ]),
      2.3,
      drawFootage
    );
    expect(drawFootage).toHaveBeenCalledWith(1.16 * 1.16);
  });

  it("draws each active overlay in attachment order with its own local time", () => {
    const headlineSpy = vi.spyOn(headline, "draw");
    const endcardSpy = vi.spyOn(endcard, "draw");
    const drawFootage = vi.fn();
    composeFrame(
      ctx,
      effects([
        { presetId: "endcard", slot: "end", loop: false },
        { presetId: "headline", slot: "start", loop: false },
      ]),
      1 // headline active (local 1s); endcard waits for the reel's end.
        ,
      drawFootage
    );
    expect(drawFootage).toHaveBeenCalledWith(1);
    expect(headlineSpy).toHaveBeenCalledWith(ctx, 1, headline.duration, {});
    expect(endcardSpy).not.toHaveBeenCalled();
    headlineSpy.mockRestore();
    endcardSpy.mockRestore();
  });

  it("replays a looped effect every duration, one pass at a time", () => {
    const headlineSpy = vi.spyOn(headline, "draw");
    const drawFootage = vi.fn();
    const looping = effects([{ presetId: "headline", slot: "start", loop: true }]);
    composeFrame(ctx, looping, 1, drawFootage);
    expect(headlineSpy).toHaveBeenCalledTimes(1);
    // headline.duration 3.4: the next pass starts at 3.4 with local 0 while
    // the previous one has finished — passes never draw over each other.
    composeFrame(ctx, looping, 3.4, drawFootage);
    expect(headlineSpy).toHaveBeenCalledTimes(2);
    expect(headlineSpy).toHaveBeenLastCalledWith(ctx, 0, headline.duration, {});
    headlineSpy.mockRestore();
  });

  it("streams a looped banner instead of restarting it", () => {
    const streamSpy = vi.spyOn(breaking, "stream");
    const drawSpy = vi.spyOn(breaking, "draw");
    const drawFootage = vi.fn();
    const looping = effects([{ presetId: "breaking", slot: "start", loop: true }]);
    composeFrame(ctx, looping, breaking.duration + 2.5, drawFootage);
    expect(streamSpy).toHaveBeenCalledWith(
      ctx,
      breaking.duration + 2.5,
      breaking.duration,
      {}
    );
    expect(drawSpy).not.toHaveBeenCalled();
    streamSpy.mockRestore();
    drawSpy.mockRestore();
  });

  it("stops a looped animation once the end card opens", () => {
    const headlineSpy = vi.spyOn(headline, "draw");
    const endcardSpy = vi.spyOn(endcard, "draw");
    const drawFootage = vi.fn();
    const planned = effects([
      { presetId: "headline", slot: "start", loop: true },
      { presetId: "endcard", slot: "end", loop: false },
    ]);
    const endcardStart = 30 - endcard.duration - 0.2;
    composeFrame(ctx, planned, endcardStart + 1, drawFootage);
    expect(headlineSpy).not.toHaveBeenCalled();
    expect(endcardSpy).toHaveBeenCalledTimes(1);
    headlineSpy.mockRestore();
    endcardSpy.mockRestore();
  });

  it("keeps the footage zoom at 1 when no camera effect is active", () => {
    const drawFootage = vi.fn();
    composeFrame(
      ctx,
      effects([{ presetId: "headline", slot: "start", loop: false }]),
      20,
      drawFootage
    );
    expect(drawFootage).toHaveBeenCalledWith(1);
  });
});
