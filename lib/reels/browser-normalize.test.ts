// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ffmpegState = vi.hoisted(() => ({
  instances: [] as Array<{
    handlers: Record<string, Array<(e: unknown) => void>>;
    lastArgs?: string[];
    execHistory: string[][];
    terminated?: boolean;
  }>,
  execCode: 0,
  execCodes: [] as number[],
  output: new Uint8Array([1, 2, 3]),
  loadCalls: [] as Array<{ coreURL?: string; wasmURL?: string }>,
  loaderHangs: false,
}));

vi.mock("./ffmpeg-loader", () => ({
  loadFfmpegLibs: () =>
    ffmpegState.loaderHangs
      ? new Promise(() => {})
      : Promise.resolve({
      FFmpeg: class {
        handlers: Record<string, Array<(e: unknown) => void>> = {};
        lastArgs?: string[];
        execHistory: string[][] = [];
        terminated?: boolean;
        constructor() {
          ffmpegState.instances.push(this);
        }
        on(event: string, cb: (e: unknown) => void) {
          (this.handlers[event] ??= []).push(cb);
        }
        off() {}
        load(config: { coreURL?: string; wasmURL?: string }) {
          ffmpegState.loadCalls.push(config);
          return Promise.resolve(true);
        }
        exec(args: string[]) {
          this.lastArgs = args;
          this.execHistory.push(args);
          return Promise.resolve(
            ffmpegState.execCodes.length
              ? ffmpegState.execCodes.shift()!
              : ffmpegState.execCode
          );
        }
        writeFile() {
          return Promise.resolve(true);
        }
        readFile() {
          return Promise.resolve(ffmpegState.output);
        }
        terminate() {
          this.terminated = true;
        }
      },
      toBlobURL: (url: string) => Promise.resolve(`blob:${url}`),
      fetchFile: () => Promise.resolve(new Uint8Array([9, 9, 9])),
    }),
}));

import {
  buildAudioStripArgs,
  buildBakeRemuxArgs,
  buildBrowserTranscodeArgs,
  buildTrimArgs,
  canBrowserPlay,
  finalizeBakedVideo,
  normalizeVideo,
  stripAudioInBrowser,
  trimVideoInBrowser,
} from "./browser-normalize";

/**
 * Minimal XHR stand-in for normalizeVideo's upload: tests drive the upload
 * progress callbacks and the terminal event by hand.
 */
class FakeXHR {
  static instances: FakeXHR[] = [];
  static reset() {
    FakeXHR.instances = [];
  }
  status = 0;
  response: Blob = new Blob([]);
  responseType = "";
  headers: Record<string, string> = {};
  sent: FormData | null = null;
  upload: {
    onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null;
    onload: (() => void) | null;
  } = { onprogress: null, onload: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open() {}
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(form: FormData) {
    this.sent = form;
    FakeXHR.instances.push(this);
  }
  respond(status: number, body: Blob) {
    this.status = status;
    this.response = body;
    this.onload?.();
  }
}

function stubVideo(playable: boolean) {
  const fake = {
    muted: false,
    src: "",
    onloadeddata: null as null | (() => void),
    onerror: null as null | (() => void),
    load() {
      queueMicrotask(() => {
        if (playable) fake.onloadeddata?.();
        else fake.onerror?.();
      });
    },
    removeAttribute() {},
  };
  const original = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) =>
    tag === "video" ? fake : original(tag)) as typeof document.createElement);
  return fake;
}

beforeEach(() => {
  ffmpegState.instances.length = 0;
  ffmpegState.loadCalls.length = 0;
  ffmpegState.execCode = 0;
  ffmpegState.execCodes.length = 0;
  ffmpegState.output = new Uint8Array([1, 2, 3]);
  URL.createObjectURL = vi.fn(() => "blob:mock");
  URL.revokeObjectURL = vi.fn();
  FakeXHR.reset();
  vi.stubGlobal("XMLHttpRequest", FakeXHR);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("buildBrowserTranscodeArgs", () => {
  it("targets H.264/AAC 1080x1920 faststart like the server transcode", () => {
    const args = buildBrowserTranscodeArgs("input.mov", "output.mp4");
    expect(args).toContain("libx264");
    expect(args).toContain("yuv420p");
    expect(args).toContain("+faststart");
    expect(args).toContain("scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920");
    expect(
      buildBrowserTranscodeArgs("input.mov", "output.mp4", {
        aspectRatio: "9:16",
      }),
    ).toEqual(args);
    expect(args[0]).toBe("-i");
    expect(args[1]).toBe("input.mov");
    expect(args[args.length - 1]).toBe("output.mp4");
  });

  it("cover-crops transcodes to 1920x1080 when requested", () => {
    const args = buildBrowserTranscodeArgs("input.webm", "output.mp4", {
      aspectRatio: "16:9",
    });
    expect(args).toContain(
      "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080",
    );
    expect(args).not.toContain(
      "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
    );
  });

  it("cover-crops to an explicit output size when requested", () => {
    const args = buildBrowserTranscodeArgs("input.webm", "output.mp4", {
      outputSize: { width: 1080, height: 1080, fit: "fill" },
    });
    expect(args).toContain(
      "scale=1080:1080:force_original_aspect_ratio=increase,crop=1080:1080",
    );
  });

  it("letterboxes to an explicit output size when fit is requested", () => {
    const args = buildBrowserTranscodeArgs("input.webm", "output.mp4", {
      outputSize: { width: 1080, height: 1920, fit: "fit" },
    });
    expect(args).toContain(
      "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2",
    );
  });

  it("preserves the recorded aspect ratio when requested", () => {
    const args = buildBrowserTranscodeArgs("input.webm", "output.mp4", {
      preserveAspect: true,
    });
    expect(args).toContain("scale=trunc(iw/2)*2:trunc(ih/2)*2");
    expect(args).not.toContain(
      "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
    );
  });

  it("writes the Facebook-safe audio/video spec", () => {
    const args = buildBrowserTranscodeArgs("input.mov", "output.mp4");
    expect(args[args.indexOf("-fps_mode") + 1]).toBe("cfr");
    expect(args[args.indexOf("-ar") + 1]).toBe("48000");
    expect(args[args.indexOf("-ac") + 1]).toBe("2");
    expect(args[args.indexOf("-af") + 1]).toBe("aresample=async=1:first_pts=0");
  });

  it("can omit audio entirely for muted transcodes", () => {
    const args = buildBrowserTranscodeArgs("input.mov", "output.mp4", {
      muteAudio: true,
    });
    expect(args).toContain("-an");
    expect(args).not.toContain("aac");
    expect(args).not.toContain("-af");
    expect(args).not.toContain("-ar");
  });
});

describe("buildBakeRemuxArgs", () => {
  it("copies the bake losslessly into a progressive faststart MP4", () => {
    const args = buildBakeRemuxArgs("input.mp4", "output.mp4");
    expect(args).toEqual(["-i", "input.mp4", "-c", "copy", "-movflags", "+faststart", "output.mp4"]);
    expect(args).not.toContain("libx264");
  });
});

describe("buildAudioStripArgs", () => {
  it("copies only the video stream into a faststart MP4", () => {
    const args = buildAudioStripArgs("input.mov", "output.mp4");
    expect(args).toEqual([
      "-i",
      "input.mov",
      "-map",
      "0:v:0",
      "-c:v",
      "copy",
      "-an",
      "-movflags",
      "+faststart",
      "output.mp4",
    ]);
    expect(args).not.toContain("libx264");
  });
});

describe("buildTrimArgs", () => {
  it("stream-copies the [start, end) window into a faststart MP4", () => {
    const args = buildTrimArgs("input.mp4", "output.mp4", {
      startSec: 1.5,
      endSec: 7.25,
    });
    expect(args).toEqual([
      "-ss",
      "1.5",
      "-to",
      "7.25",
      "-i",
      "input.mp4",
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      "output.mp4",
    ]);
    expect(args).not.toContain("libx264");
  });

  it("stringifies integer and fractional seconds with String()", () => {
    const args = buildTrimArgs("in.mp4", "out.mp4", { startSec: 0, endSec: 12 });
    expect(args[1]).toBe("0");
    expect(args[3]).toBe("12");
    expect(buildTrimArgs("in.mp4", "out.mp4", { startSec: 0.1, endSec: 2.75 })[1]).toBe("0.1");
  });

  it("places the seek before -i (input seeking) and the output name last", () => {
    const args = buildTrimArgs("input.mp4", "output.mp4", { startSec: 3, endSec: 9 });
    expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
    expect(args.indexOf("-to")).toBeLessThan(args.indexOf("-i"));
    expect(args[args.length - 1]).toBe("output.mp4");
  });
});

describe("trimVideoInBrowser", () => {
  it("trims via a lossless stream copy first", async () => {
    const out = await trimVideoInBrowser(
      new Blob(["video"], { type: "video/mp4" }),
      "clip.mp4",
      { startSec: 2, endSec: 6 },
    );
    expect(out.name).toBe("clip.mp4");
    expect(out.type).toBe("video/mp4");
    const instance = ffmpegState.instances[0];
    expect(instance.execHistory).toHaveLength(1);
    expect(instance.lastArgs).toEqual([
      "-ss",
      "2",
      "-to",
      "6",
      "-i",
      "input.mp4",
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      "output.mp4",
    ]);
    expect(instance.lastArgs).not.toContain("libx264");
    expect(instance.terminated).toBe(true);
  });

  it("re-encodes the same window when the stream copy fails", async () => {
    ffmpegState.execCodes = [1, 0];
    const out = await trimVideoInBrowser(
      new Blob(["video"], { type: "video/quicktime" }),
      "take.mov",
      { startSec: 1.5, endSec: 5.5 },
    );
    expect(out.type).toBe("video/mp4");
    expect(out.name).toBe("take.mp4");
    expect(ffmpegState.instances).toHaveLength(1);
    const instance = ffmpegState.instances[0];
    expect(instance.execHistory).toHaveLength(2);
    const [copyArgs, fallbackArgs] = instance.execHistory;
    // The fallback keeps the trim window and re-encodes it.
    expect(copyArgs).toEqual([
      "-ss",
      "1.5",
      "-to",
      "5.5",
      "-i",
      "input.mov",
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      "output.mp4",
    ]);
    // The fallback re-seeks the same window, then re-encodes via
    // buildBrowserTranscodeArgs — which supplies the single "-i" itself, so
    // the trim window stays an input seek ahead of that one input.
    expect(fallbackArgs).toEqual([
      "-y",
      "-ss",
      "1.5",
      "-to",
      "5.5",
      ...buildBrowserTranscodeArgs("input.mov", "output.mp4", {
        preserveAspect: true,
      }),
    ]);
    expect(fallbackArgs.filter((arg) => arg === "-i")).toHaveLength(1);
    expect(fallbackArgs.indexOf("-ss")).toBeLessThan(fallbackArgs.indexOf("-i"));
    expect(fallbackArgs).toContain("libx264");
    expect(fallbackArgs).toContain("scale=trunc(iw/2)*2:trunc(ih/2)*2");
    expect(instance.terminated).toBe(true);
  });

  it("propagates trim failures when both passes fail", async () => {
    ffmpegState.execCode = 1;
    await expect(
      trimVideoInBrowser(new Blob(["video"]), "clip.mp4", { startSec: 0, endSec: 3 }),
    ).rejects.toThrow("The browser video converter failed.");
    ffmpegState.execCode = 0;
  });

  it("reports ffmpeg progress as a plain 0-1 ratio", async () => {
    const onProgress = vi.fn();
    await trimVideoInBrowser(
      new Blob(["video"], { type: "video/mp4" }),
      "clip.mp4",
      { startSec: 0, endSec: 3 },
      onProgress,
    );
    const instance = ffmpegState.instances[0];
    instance.handlers.progress[0]({ progress: 0.25 });
    instance.handlers.progress[0]({ progress: 5 });
    expect(onProgress).toHaveBeenNthCalledWith(1, 0.25);
    expect(onProgress).toHaveBeenNthCalledWith(2, 1);
  });
});

describe("stripAudioInBrowser", () => {
  it("returns a muted MP4 without re-encoding the video", async () => {
    const out = await stripAudioInBrowser(
      new Blob(["video"], { type: "video/mp4" }),
      "clip.mp4",
    );
    expect(out.name).toBe("clip.mp4");
    expect(out.type).toBe("video/mp4");
    expect(ffmpegState.instances[0].lastArgs).toContain("-an");
    expect(ffmpegState.instances[0].lastArgs).toContain("copy");
    expect(ffmpegState.instances[0].lastArgs).not.toContain("libx264");
    expect(ffmpegState.instances[0].terminated).toBe(true);
  });

  it("falls back to a muted H.264 transcode when stream copy fails", async () => {
    ffmpegState.execCodes = [1, 0];
    const out = await stripAudioInBrowser(
      new Blob(["video"], { type: "video/quicktime" }),
      "clip.mov",
    );

    expect(out.type).toBe("video/mp4");
    expect(ffmpegState.instances).toHaveLength(1);
    const instance = ffmpegState.instances[0];
    expect(instance.lastArgs).toContain("libx264");
    expect(instance.lastArgs).toContain("-an");
    expect(instance.lastArgs).not.toContain("aac");
    expect(instance.lastArgs).toContain(
      "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
    );
    expect(instance.terminated).toBe(true);
  });

  it("can preserve Compose footage dimensions during the fallback transcode", async () => {
    ffmpegState.execCodes = [1, 0];
    await stripAudioInBrowser(
      new Blob(["video"], { type: "video/mp4" }),
      "landscape.mp4",
      undefined,
      { preserveAspect: true },
    );

    const args = ffmpegState.instances[0].lastArgs;
    expect(args).toContain("scale=trunc(iw/2)*2:trunc(ih/2)*2");
    expect(args).not.toContain("scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920");
    expect(args).toContain("-an");
  });

  it("propagates stripping failures", async () => {
    ffmpegState.execCode = 1;
    await expect(
      stripAudioInBrowser(new Blob(["video"]), "clip.mp4"),
    ).rejects.toThrow("The browser video converter failed.");
  });
});

describe("finalizeBakedVideo", () => {
  it("remuxes 16:9 MP4 bakes losslessly — no re-encode", async () => {
    const out = await finalizeBakedVideo(
      new Blob(["fmp4"], { type: "video/mp4" }),
      undefined,
      { aspectRatio: "16:9" },
    );
    expect(out.name).toBe("baked-reel.mp4");
    expect(out.type).toBe("video/mp4");
    const instance = ffmpegState.instances[0];
    expect(instance.lastArgs).toContain("-c");
    expect(instance.lastArgs).toContain("copy");
    expect(instance.lastArgs).not.toContain("libx264");
    expect(instance.terminated).toBe(true);
  });

  it("transcodes WebM bakes to H.264", async () => {
    const out = await finalizeBakedVideo(new Blob(["webm"], { type: "video/webm" }));
    expect(out.name).toBe("baked-reel.mp4");
    expect(out.type).toBe("video/mp4");
    const instance = ffmpegState.instances[0];
    expect(instance.lastArgs).toContain("libx264");
    expect(instance.lastArgs).toContain(
      "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
    );
    expect(instance.terminated).toBe(true);
  });

  it("transcodes 16:9 WebM bakes with the landscape crop", async () => {
    await finalizeBakedVideo(
      new Blob(["webm"], { type: "video/webm" }),
      undefined,
      { aspectRatio: "16:9", name: "narrated-video.mp4" },
    );
    expect(ffmpegState.instances[0].lastArgs).toContain(
      "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080",
    );
  });

  it("keeps narrated WebM dimensions and uses the requested file name", async () => {
    const out = await finalizeBakedVideo(
      new Blob(["webm"], { type: "video/webm" }),
      undefined,
      { preserveAspect: true, name: "narrated-photos.mp4" },
    );
    expect(out.name).toBe("narrated-photos.mp4");
    expect(ffmpegState.instances[0].lastArgs).toContain(
      "scale=trunc(iw/2)*2:trunc(ih/2)*2",
    );
  });

  it("treats an untagged bake as WebM and transcodes it", async () => {
    await finalizeBakedVideo(new Blob(["x"], { type: "" }));
    const instance = ffmpegState.instances[0];
    expect(instance.lastArgs).toContain("libx264");
  });

  it("propagates converter failures so the composer can warn", async () => {
    ffmpegState.execCode = 1;
    await expect(
      finalizeBakedVideo(new Blob(["fmp4"], { type: "video/mp4" }))
    ).rejects.toThrow("The browser video converter failed.");
    ffmpegState.execCode = 0;
  });

  it("rejects when the converter libraries hang — the composer must not wait forever", async () => {
    ffmpegState.loaderHangs = true;
    vi.useFakeTimers();
    try {
      const pending = finalizeBakedVideo(new Blob(["fmp4"], { type: "video/mp4" }));
      const assertion = expect(pending).rejects.toThrow(
        "Loading the video converter libraries timed out."
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await assertion;
    } finally {
      vi.useRealTimers();
      ffmpegState.loaderHangs = false;
    }
  });
});

describe("canBrowserPlay", () => {
  it("resolves true when the first frame loads", async () => {
    stubVideo(true);
    await expect(canBrowserPlay(new Blob(["x"]))).resolves.toBe(true);
  });

  it("resolves false when the element errors (Safari + AV1)", async () => {
    stubVideo(false);
    await expect(canBrowserPlay(new Blob(["x"]))).resolves.toBe(false);
  });
});

describe("normalizeVideo", () => {
  it("uses the server result when prepare succeeds", async () => {
    const pending = normalizeVideo(new Blob(["raw"]), "clip.mov");
    const xhr = FakeXHR.instances.at(-1)!;
    xhr.respond(200, new Blob(["normalized"], { type: "video/mp4" }));
    const out = await pending;
    expect(out.normalized).toBe(true);
    expect(out.error).toBeUndefined();
    expect(out.file.name).toBe("clip.mp4");
    expect(out.file.type).toBe("video/mp4");
    expect(xhr.sent).toBeInstanceOf(FormData);
    expect(xhr.headers["x-reel-normalize-job"]).toMatch(/^[a-zA-Z0-9-]{8,64}$/);
    expect(ffmpegState.instances).toHaveLength(0);
  });

  it("surfaces non-503 failures (duration validation) without transcoding", async () => {
    const pending = normalizeVideo(new Blob(["raw"]), "clip.mp4");
    const xhr = FakeXHR.instances.at(-1)!;
    xhr.respond(400, new Blob([JSON.stringify({ error: "too short" })], { type: "application/json" }));
    const out = await pending;
    expect(out.normalized).toBe(false);
    expect(out.error).toBe("too short");
    expect(out.file.name).toBe("clip.mp4");
    expect(ffmpegState.instances).toHaveLength(0);
  });

  it("keeps a playable original silently when the server returns 503", async () => {
    stubVideo(true);
    const pending = normalizeVideo(new Blob(["raw"]), "clip.mp4");
    FakeXHR.instances.at(-1)!.respond(503, new Blob(["{}"]));
    const out = await pending;
    expect(out.normalized).toBe(false);
    expect(out.error).toBeUndefined();
    expect(out.file.name).toBe("clip.mp4");
    expect(ffmpegState.instances).toHaveLength(0);
  });

  it("transcodes in-browser when 503 and the browser cannot play it", async () => {
    stubVideo(false);
    const onProgress = vi.fn();
    const pending = normalizeVideo(new Blob(["raw"]), "clip.mov", onProgress);
    FakeXHR.instances.at(-1)!.respond(503, new Blob(["{}"]));
    const out = await pending;
    expect(out.normalized).toBe(true);
    expect(out.file.name).toBe("clip.mp4");
    expect(out.file.type).toBe("video/mp4");
    expect(ffmpegState.instances).toHaveLength(1);
    const instance = ffmpegState.instances[0];
    expect(instance.lastArgs).toContain("libx264");
    expect(instance.lastArgs).toContain(
      "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
    );
    expect(instance.terminated).toBe(true);
    expect(ffmpegState.loadCalls[0].coreURL).toContain("/dist/esm/ffmpeg-core.js");
    instance.handlers.progress[0]({ progress: 0.5 });
    instance.handlers.progress[0]({ progress: 5 });
    expect(onProgress).toHaveBeenNthCalledWith(1, { phase: "transcoding", pct: 0.5 });
    expect(onProgress).toHaveBeenNthCalledWith(2, { phase: "transcoding", pct: 1 });
  });

  it("falls back to the original with an error when the transcode fails", async () => {
    stubVideo(false);
    ffmpegState.execCode = 1;
    const pending = normalizeVideo(new Blob(["raw"]), "clip.mov");
    FakeXHR.instances.at(-1)!.respond(503, new Blob(["{}"]));
    const out = await pending;
    expect(out.normalized).toBe(false);
    expect(out.error).toBe("The browser video converter failed.");
    expect(out.file.name).toBe("clip.mov");
    expect(ffmpegState.instances[0].terminated).toBe(true);
  });

  it("reports upload progress, then polls the prepare progress endpoint", async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(new Response(JSON.stringify({ phase: "transcoding", pct: 0.42 }), { status: 200 }))
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    try {
      const onProgress = vi.fn();
      const pending = normalizeVideo(new Blob(["raw"]), "clip.mov", onProgress);
      const xhr = FakeXHR.instances.at(-1)!;
      xhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
      xhr.upload.onload?.();
      // The poller fires with the job id it sent in the header.
      await vi.advanceTimersByTimeAsync(0);
      expect(onProgress).toHaveBeenCalledWith({ phase: "uploading", pct: 0.5 });
      expect(onProgress).toHaveBeenCalledWith({ phase: "uploading", pct: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const url = fetchMock.mock.calls[0][0] as string;
      expect(url).toContain("/api/reels/prepare/progress?job=");
      const job = new URL(url, "http://localhost").searchParams.get("job");
      expect(job).toBeTruthy();
      expect(xhr.headers["x-reel-normalize-job"]).toBe(job);
      expect(onProgress).toHaveBeenCalledWith({ phase: "transcoding", pct: 0.42 });

      xhr.respond(200, new Blob(["normalized"], { type: "video/mp4" }));
      const out = await pending;
      expect(out.normalized).toBe(true);
      // The poller stops once the POST settles.
      await vi.advanceTimersByTimeAsync(2000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      // Re-stub XHR for afterEach restore symmetry.
      vi.stubGlobal("XMLHttpRequest", FakeXHR);
    }
  });
});
