import { describe, expect, it } from "vitest";
import { normalizeTtsWordBoundaries } from "./boundaries";

describe("normalizeTtsWordBoundaries", () => {
  it("sorts valid timings and drops blank words", () => {
    expect(
      normalizeTtsWordBoundaries([
        { text: "second", offsetMs: 500, durationMs: 200 },
        { text: " ", offsetMs: 250, durationMs: 100 },
        { text: "first", offsetMs: 0, durationMs: 250 },
      ]),
    ).toEqual([
      { text: "first", offsetMs: 0, durationMs: 250 },
      { text: "second", offsetMs: 500, durationMs: 200 },
    ]);
  });

  it("rejects empty or invalid timing data", () => {
    expect(() => normalizeTtsWordBoundaries([])).toThrow(/no word timings/);
    expect(() =>
      normalizeTtsWordBoundaries([
        { text: "bad", offsetMs: -1, durationMs: 100 },
      ]),
    ).toThrow(/invalid word timings/);
  });
});
