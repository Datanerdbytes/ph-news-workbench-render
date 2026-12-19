import { describe, expect, it } from "vitest";
import {
  deriveFacebookVideoFormat,
  facebookReelDurationError,
  parseFacebookVideoFormat,
} from "./facebook-format";

describe("deriveFacebookVideoFormat", () => {
  it("derives reel for a vertical clip inside the Reels window", () => {
    expect(
      deriveFacebookVideoFormat({
        frameWidth: 1080,
        frameHeight: 1920,
        durationSeconds: 45,
      }),
    ).toBe("reel");
  });

  it("derives reel for a square clip at the 90s boundary", () => {
    expect(
      deriveFacebookVideoFormat({
        frameWidth: 1080,
        frameHeight: 1080,
        durationSeconds: 90,
      }),
    ).toBe("reel");
  });

  it("derives reel at the 3s minimum", () => {
    expect(
      deriveFacebookVideoFormat({
        frameWidth: 1080,
        frameHeight: 1920,
        durationSeconds: 3,
      }),
    ).toBe("reel");
  });

  it("keeps a feed video for vertical clips over the Reels window", () => {
    expect(
      deriveFacebookVideoFormat({
        frameWidth: 1080,
        frameHeight: 1920,
        durationSeconds: 91,
      }),
    ).toBe("video");
  });

  it("keeps a feed video for clips shorter than the Reels minimum", () => {
    expect(
      deriveFacebookVideoFormat({
        frameWidth: 1080,
        frameHeight: 1920,
        durationSeconds: 2,
      }),
    ).toBe("video");
  });

  it("keeps a feed video for horizontal clips", () => {
    expect(
      deriveFacebookVideoFormat({
        frameWidth: 1920,
        frameHeight: 1080,
        durationSeconds: 45,
      }),
    ).toBe("video");
  });

  it("keeps a feed video when frame dimensions are unknown", () => {
    expect(deriveFacebookVideoFormat({ durationSeconds: 45 })).toBe("video");
    expect(
      deriveFacebookVideoFormat({ frameWidth: 1080, durationSeconds: 45 }),
    ).toBe("video");
  });

  it("keeps a feed video when duration is unknown or invalid", () => {
    const frame = { frameWidth: 1080, frameHeight: 1920 };
    expect(deriveFacebookVideoFormat(frame)).toBe("video");
    expect(deriveFacebookVideoFormat({ ...frame, durationSeconds: 0 })).toBe(
      "video",
    );
    expect(
      deriveFacebookVideoFormat({ ...frame, durationSeconds: -5 }),
    ).toBe("video");
    expect(
      deriveFacebookVideoFormat({ ...frame, durationSeconds: Number.NaN }),
    ).toBe("video");
    expect(
      deriveFacebookVideoFormat({
        ...frame,
        durationSeconds: Number.POSITIVE_INFINITY,
      }),
    ).toBe("video");
  });

  it("keeps a feed video for invalid frame dimensions", () => {
    expect(
      deriveFacebookVideoFormat({
        frameWidth: 0,
        frameHeight: 1920,
        durationSeconds: 45,
      }),
    ).toBe("video");
    expect(
      deriveFacebookVideoFormat({
        frameWidth: 1080,
        frameHeight: Number.NaN,
        durationSeconds: 45,
      }),
    ).toBe("video");
  });
});

describe("facebookReelDurationError", () => {
  it("accepts durations inside the 3s–90s Reels window", () => {
    expect(facebookReelDurationError(3)).toBeNull();
    expect(facebookReelDurationError(45)).toBeNull();
    expect(facebookReelDurationError(90)).toBeNull();
  });

  it("rejects unreadable durations", () => {
    expect(facebookReelDurationError(null)).toMatch(/could not read/i);
    expect(facebookReelDurationError(undefined)).toMatch(/could not read/i);
    expect(facebookReelDurationError(Number.NaN)).toMatch(/could not read/i);
  });

  it("rejects clips shorter than 3 seconds", () => {
    expect(facebookReelDurationError(2)).toMatch(/3 seconds/);
    expect(facebookReelDurationError(0)).toMatch(/3 seconds/);
  });

  it("rejects clips over the 90-second native Reels cap", () => {
    expect(facebookReelDurationError(91)).toMatch(/90/);
    expect(facebookReelDurationError(600)).toMatch(/90/);
  });
});

describe("parseFacebookVideoFormat", () => {
  it("defaults an absent format to a feed video", () => {
    expect(parseFacebookVideoFormat(undefined)).toBe("video");
  });

  it("accepts reel and video", () => {
    expect(parseFacebookVideoFormat("reel")).toBe("reel");
    expect(parseFacebookVideoFormat("video")).toBe("video");
  });

  it("rejects unrecognized values", () => {
    expect(parseFacebookVideoFormat("short")).toBeNull();
    expect(parseFacebookVideoFormat("REEL")).toBeNull();
    expect(parseFacebookVideoFormat(null)).toBeNull();
    expect(parseFacebookVideoFormat(42)).toBeNull();
    expect(parseFacebookVideoFormat(["reel"])).toBeNull();
  });
});
