import { describe, expect, it } from "vitest";
import {
  buildNarrationCaptionCues,
  drawNarrationCaptions,
  getActiveNarrationCaption,
} from "./narration-captions";

const boundaries = [
  { text: "Hello", offsetMs: 0, durationMs: 250 },
  { text: "world", offsetMs: 250, durationMs: 300 },
  { text: "again", offsetMs: 600, durationMs: 200 },
  { text: "end", offsetMs: 850, durationMs: 200 },
];

describe("narration captions", () => {
  it("groups words into timed cues using the next cue onset", () => {
    const cues = buildNarrationCaptionCues(boundaries, { maxWordsPerLine: 2 });

    expect(cues).toMatchObject([
      {
        words: [{ text: "Hello" }, { text: "world" }],
        startMs: 0,
        endMs: 600,
      },
      {
        words: [{ text: "again" }, { text: "end" }],
        startMs: 600,
        endMs: 1050,
      },
    ]);
  });

  it("defaults to three words and twenty-four characters per line", () => {
    const cues = buildNarrationCaptionCues([
      { text: "This", offsetMs: 0, durationMs: 200 },
      { text: "is", offsetMs: 200, durationMs: 200 },
      { text: "a", offsetMs: 400, durationMs: 200 },
      { text: "longer", offsetMs: 600, durationMs: 200 },
      { text: "narration", offsetMs: 800, durationMs: 200 },
      { text: "sentence", offsetMs: 1000, durationMs: 200 },
    ]);

    expect(cues.map((cue) => cue.words.map((word) => word.text))).toEqual([
      ["This", "is", "a"],
      ["longer", "narration"],
      ["sentence"],
    ]);
  });

  it("finds the active cue and word from exact timings", () => {
    const cues = buildNarrationCaptionCues(boundaries, { maxWordsPerLine: 2 });

    expect(getActiveNarrationCaption(cues, 300)).toMatchObject({
      cue: { startMs: 0 },
      activeIndex: 1,
    });
    expect(getActiveNarrationCaption(cues, 700)).toMatchObject({
      cue: { startMs: 600 },
      activeIndex: 0,
    });
    expect(getActiveNarrationCaption(cues, 1200)).toBeNull();
  });

  it("draws white words with a yellow bouncing active word", () => {
    const fills: string[] = [];
    const scales: number[] = [];
    const translates: Array<[number, number]> = [];
    const ctx = {
      font: "",
      textAlign: "",
      textBaseline: "",
      lineJoin: "",
      lineWidth: 0,
      strokeStyle: "",
      fillStyle: "",
      save() {},
      restore() {},
      translate(x: number, y: number) {
        translates.push([x, y]);
      },
      scale(_x: number, y: number) {
        scales.push(y);
      },
      measureText(text: string) {
        return { width: text.length * 10 };
      },
      strokeText() {},
      fillText(this: { fillStyle: string }) {
        fills.push(this.fillStyle);
      },
    } as unknown as CanvasRenderingContext2D;
    const cues = buildNarrationCaptionCues(boundaries, { maxWordsPerLine: 2 });

    drawNarrationCaptions(ctx, cues, 300, { width: 1080, height: 1920 });

    expect(fills).toEqual(["#ffffff", "#ffe447"]);
    expect(scales.some((scale) => scale > 1)).toBe(true);
    expect(translates.every(([, y]) => y === 1306)).toBe(true);
  });

  it("shrinks long words so they never clip the canvas edges", () => {
    const scales: number[] = [];
    let font = "";
    const ctx = {
      get font() {
        return font;
      },
      set font(value: string) {
        font = value;
      },
      textAlign: "",
      textBaseline: "",
      lineJoin: "",
      lineWidth: 0,
      strokeStyle: "",
      fillStyle: "",
      save() {},
      restore() {},
      translate() {},
      scale(_x: number, y: number) {
        scales.push(y);
      },
      // 10px per character — the 120-char word measures 1200px, wider than
      // the 972px safe area of a 1080px canvas at the default font size.
      measureText(text: string) {
        return { width: text.length * 10 };
      },
      strokeText() {},
      fillText() {},
    } as unknown as CanvasRenderingContext2D;
    const word = "a".repeat(120);
    const cues = buildNarrationCaptionCues([
      { text: word, offsetMs: 0, durationMs: 400 },
    ]);

    drawNarrationCaptions(ctx, cues, 200, { width: 1080, height: 1920 });

    const defaultSize = Math.round(1080 * 0.07);
    const reportedSize = Number(font.match(/^700 (\d+)px/)?.[1]);
    expect(reportedSize).toBeLessThan(defaultSize);
    // Peak scale stays inside the canvas: the word's rendered extent
    // (1200px * scale / 2 from center) never reaches the edges.
    for (const scale of scales) {
      expect(600 * scale).toBeLessThanOrEqual(1080 / 2);
    }
    // The word still bounces above its fitted size.
    expect(scales.some((scale) => scale > 972 / 1200)).toBe(true);
  });
});
