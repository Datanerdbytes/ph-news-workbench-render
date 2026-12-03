import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildReelTranscodeArgs,
  localRuntimeEnabled,
  parseFfmpegOutTimeSeconds,
} from "./media";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("buildReelTranscodeArgs", () => {
  it("encodes H.264/AAC 1080x1920 faststart", () => {
    const args = buildReelTranscodeArgs("/tmp/in.mov", "/tmp/out.mp4");
    expect(args[args.indexOf("-i") + 1]).toBe("/tmp/in.mov");
    expect(args[args.indexOf("-c:v") + 1]).toBe("libx264");
    expect(args[args.indexOf("-c:a") + 1]).toBe("aac");
    expect(args).toContain("+faststart");
    expect(args).toContain(
      "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920"
    );
    expect(args[args.length - 1]).toBe("/tmp/out.mp4");
  });

  it("writes the Facebook-safe audio/video spec", () => {
    const args = buildReelTranscodeArgs("/tmp/in.mov", "/tmp/out.mp4");
    expect(args[args.indexOf("-fps_mode") + 1]).toBe("cfr");
    expect(args[args.indexOf("-ar") + 1]).toBe("48000");
    expect(args[args.indexOf("-ac") + 1]).toBe("2");
    expect(args[args.indexOf("-af") + 1]).toBe(
      "aresample=async=1:first_pts=0"
    );
    expect(args[args.indexOf("-preset") + 1]).toBe("veryfast");
  });
});

describe("parseFfmpegOutTimeSeconds", () => {
  it("reads out_time from -progress output", () => {
    expect(parseFfmpegOutTimeSeconds("out_time=00:00:05.250000\n")).toBe(5.25);
    expect(parseFfmpegOutTimeSeconds("out_time=01:02:03\n")).toBe(3723);
    expect(
      parseFfmpegOutTimeSeconds("frame=12\nout_time=00:00:01.000000\nprogress=continue\n")
    ).toBe(1);
  });

  it("uses the newest tick when one flush carries several", () => {
    expect(
      parseFfmpegOutTimeSeconds("out_time=00:00:01\nout_time=00:00:02\nout_time=00:00:03\n")
    ).toBe(3);
  });

  it("ignores lines without out_time", () => {
    expect(parseFfmpegOutTimeSeconds("progress=continue\n")).toBeNull();
    expect(parseFfmpegOutTimeSeconds("")).toBeNull();
  });
});

describe("localRuntimeEnabled", () => {
  it("allows local processing in dev runs", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(localRuntimeEnabled()).toBe(true);
  });

  it("requires an explicit opt-in outside development", () => {
    vi.stubEnv("NODE_ENV", "test");
    expect(localRuntimeEnabled()).toBe(false);

    vi.stubEnv("ENABLE_LOCAL_VIDEO_PROCESSING", "1");
    expect(localRuntimeEnabled()).toBe(true);
  });

  it("also honors the legacy HyperFrames opt-in", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("HYPERFRAMES_ENABLE_RENDER", "1");
    expect(localRuntimeEnabled()).toBe(true);
  });
});
