import { describe, expect, it } from "vitest";
import {
  ASPECT_RATIO_PRESETS,
  DEFAULT_FRAME,
  DEFAULT_ASPECT_PRESET_ID,
  aspectPreset,
  aspectPresetRatio,
  fitFrameBox,
  frameObjectFit,
} from "./frame";

describe("social aspect ratio presets", () => {
  it("exposes the four MVP presets with their export dimensions", () => {
    expect(ASPECT_RATIO_PRESETS.map((preset) => preset.id)).toEqual([
      "9:16",
      "1:1",
      "16:9",
      "4:5",
    ]);
    expect(aspectPreset("9:16")).toMatchObject({ width: 1080, height: 1920 });
    expect(aspectPreset("1:1")).toMatchObject({ width: 1080, height: 1080 });
    expect(aspectPreset("16:9")).toMatchObject({ width: 1920, height: 1080 });
    expect(aspectPreset("4:5")).toMatchObject({ width: 1080, height: 1350 });
  });

  it("labels each preset for the UI", () => {
    expect(aspectPreset("9:16").label).toBe("Portrait");
    expect(aspectPreset("1:1").label).toBe("Square");
    expect(aspectPreset("16:9").label).toBe("Landscape");
    expect(aspectPreset("4:5").label).toBe("Portrait feed");
  });

  it("falls back to the default preset for an unknown id", () => {
    // A stale draft may carry a preset this build no longer ships.
    expect(aspectPreset("21:9").id).toBe(DEFAULT_ASPECT_PRESET_ID);
    expect(aspectPreset(undefined).id).toBe(DEFAULT_ASPECT_PRESET_ID);
  });

  it("derives the width over height ratio", () => {
    expect(aspectPresetRatio("9:16")).toBeCloseTo(1080 / 1920, 10);
    expect(aspectPresetRatio("1:1")).toBeCloseTo(1, 10);
    expect(aspectPresetRatio("16:9")).toBeCloseTo(1920 / 1080, 10);
    expect(aspectPresetRatio("4:5")).toBeCloseTo(1080 / 1350, 10);
  });

  it("keeps every preset ratio consistent with its pixel dimensions", () => {
    for (const preset of ASPECT_RATIO_PRESETS) {
      expect(preset.width / preset.height).toBeCloseTo(
        aspectPresetRatio(preset.id),
        10,
      );
    }
  });
});

describe("frame fitting", () => {
  it("starts at landscape 16:9 using fit (no crop)", () => {
    expect(DEFAULT_FRAME).toEqual({ presetId: "16:9", fit: "fit" });
  });

  it("maps fit to contain and fill to cover", () => {
    expect(frameObjectFit("fit")).toBe("contain");
    expect(frameObjectFit("fill")).toBe("cover");
  });

  it("fills the height when the area is wider than the frame ratio", () => {
    // 9:16 inside a wide area: height is the limiting dimension.
    const box = fitFrameBox({ width: 1200, height: 600 }, 9 / 16);
    expect(box.height).toBe(600);
    expect(box.width).toBeCloseTo(337.5, 6);
  });

  it("fills the width when the area is taller than the frame ratio", () => {
    // 16:9 inside a tall area: width is the limiting dimension.
    const box = fitFrameBox({ width: 800, height: 1200 }, 16 / 9);
    expect(box.width).toBe(800);
    expect(box.height).toBeCloseTo(450, 6);
  });

  it("keeps the exact size when the area already matches the ratio", () => {
    expect(fitFrameBox({ width: 1600, height: 900 }, 16 / 9)).toEqual({
      width: 1600,
      height: 900,
    });
  });

  it("never exceeds either available dimension", () => {
    for (const ratio of [9 / 16, 1, 16 / 9, 4 / 5]) {
      for (const area of [
        { width: 1200, height: 600 },
        { width: 600, height: 1200 },
        { width: 640, height: 640 },
      ]) {
        const box = fitFrameBox(area, ratio);
        expect(box.width).toBeLessThanOrEqual(area.width + 1e-9);
        expect(box.height).toBeLessThanOrEqual(area.height + 1e-9);
        expect(box.width / box.height).toBeCloseTo(ratio, 6);
      }
    }
  });

  it("collapses to zero for a zero-sized or unmeasured area", () => {
    expect(fitFrameBox({ width: 0, height: 600 }, 16 / 9)).toEqual({
      width: 0,
      height: 0,
    });
    expect(fitFrameBox({ width: 800, height: 0 }, 16 / 9)).toEqual({
      width: 0,
      height: 0,
    });
  });

  it("collapses to zero for an invalid ratio", () => {
    expect(fitFrameBox({ width: 800, height: 600 }, 0)).toEqual({
      width: 0,
      height: 0,
    });
    expect(fitFrameBox({ width: 800, height: 600 }, Number.NaN)).toEqual({
      width: 0,
      height: 0,
    });
    expect(fitFrameBox({ width: 800, height: 600 }, -1)).toEqual({
      width: 0,
      height: 0,
    });
  });

  it("ignores non-finite available dimensions", () => {
    expect(fitFrameBox({ width: Number.NaN, height: 600 }, 16 / 9)).toEqual({
      width: 0,
      height: 0,
    });
  });
});
