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
});
