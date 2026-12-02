import { describe, expect, it } from "vitest";
import { estimateSpeechSeconds, normalizeSpeechText } from "./text";

describe("normalizeSpeechText", () => {
  it("removes Markdown and speaks link labels instead of URLs", () => {
    expect(
      normalizeSpeechText(
        "**Read** [the report](https://example.com/report) and visit https://example.com/news.",
      ),
    ).toBe("Read the report and visit");
  });

  it("collapses whitespace and trims the narration", () => {
    expect(normalizeSpeechText("  First   line.\n  Second   line.  ")).toBe(
      "First line.\nSecond line.",
    );
  });

  it("keeps paragraph breaks for the broadcast pauses", () => {
    expect(normalizeSpeechText("  First line.\n\n  Second   line.  ")).toBe(
      "First line.\n\nSecond line.",
    );
  });
});

describe("estimateSpeechSeconds", () => {
  it("estimates about 2.5 spoken words per second at 1x speed", () => {
    // 25 words -> 10 seconds
    const text = Array.from({ length: 25 }, (_, i) => `word${i}`).join(" ");
    expect(estimateSpeechSeconds(text)).toBe(10);
  });

  it("scales down with a faster speaking speed", () => {
    const text = Array.from({ length: 25 }, (_, i) => `word${i}`).join(" ");
    expect(estimateSpeechSeconds(text, 1.25)).toBe(8);
  });

  it("rounds up and returns zero for empty text", () => {
    expect(estimateSpeechSeconds("one two three")).toBe(2);
    expect(estimateSpeechSeconds("   ")).toBe(0);
  });
});
