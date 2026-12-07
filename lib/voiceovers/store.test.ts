import { describe, expect, it } from "vitest";
import { voiceoverTitle } from "./store";

describe("voiceoverTitle", () => {
  it("falls back to 'Voiceover' for empty input", () => {
    expect(voiceoverTitle("")).toBe("Voiceover");
    expect(voiceoverTitle("   ")).toBe("Voiceover");
    expect(voiceoverTitle(null)).toBe("Voiceover");
    expect(voiceoverTitle(undefined)).toBe("Voiceover");
  });

  it("collapses whitespace and newlines", () => {
    expect(voiceoverTitle("Hello   from\n the newsroom")).toBe(
      "Hello from the newsroom",
    );
  });

  it("keeps short titles intact", () => {
    expect(voiceoverTitle("Unang balita")).toBe("Unang balita");
  });

  it("caps long titles at ~60 chars with an ellipsis", () => {
    const long = "word ".repeat(30).trim(); // 149 chars
    const title = voiceoverTitle(long);
    expect(title.length).toBeLessThanOrEqual(61);
    expect(title.endsWith("…")).toBe(true);
    // Trims at a word boundary rather than mid-word.
    expect(title.slice(0, -1).trimEnd().endsWith("word")).toBe(true);
  });
});
