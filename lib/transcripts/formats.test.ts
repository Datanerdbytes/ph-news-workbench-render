import { describe, expect, it } from "vitest";
import {
  formatSrt,
  formatTranscriptText,
  formatVtt,
  transcriptFileName,
} from "./formats";
import type { TranscriptSegment } from "./transcriptapi";

const segments: TranscriptSegment[] = [
  { text: "Second & <best>", start: 2.25, duration: 4 },
  { text: "Unang linya", start: 0, duration: 4 },
];

describe("transcript formats", () => {
  it("sorts and emits clean Unicode TXT with a trailing newline", () => {
    expect(formatTranscriptText(segments)).toBe("Unang linya\nSecond & <best>\n");
    expect(formatTranscriptText([])).toBe("");
  });

  it("clamps overlapping SRT cues and carries milliseconds", () => {
    expect(formatSrt(segments)).toBe(
      "1\n00:00:00,000 --> 00:00:02,250\nUnang linya\n\n" +
        "2\n00:00:02,250 --> 00:00:06,250\nSecond & <best>\n",
    );
  });

  it("emits WebVTT with escaped cue text", () => {
    expect(formatVtt(segments)).toBe(
      "WEBVTT\n\n" +
        "00:00:00.000 --> 00:00:02.250\nUnang linya\n\n" +
        "00:00:02.250 --> 00:00:06.250\nSecond &amp; &lt;best&gt;\n",
    );
  });

  it("clamps equal-start cues without moving time backwards", () => {
    expect(
      formatSrt([
        { text: "First", start: 1, duration: 2 },
        { text: "Second", start: 1, duration: 1 },
      ]),
    ).toContain("00:00:01,000 --> 00:00:01,000");
  });

  it("uses a two-second fallback for zero-duration cues", () => {
    expect(formatSrt([{ text: "Hello", start: 1, duration: 0 }])).toContain(
      "00:00:01,000 --> 00:00:03,000",
    );
  });

  it("sanitizes filenames while preserving the video id and extension", () => {
    expect(transcriptFileName("  News: 2026 / Update?!  ", "abcdefghijk", "vtt")).toBe(
      "News 2026 Update-abcdefghijk.vtt",
    );
    expect(transcriptFileName("🔥", "abcdefghijk", "txt")).toBe(
      "youtube-transcript-abcdefghijk.txt",
    );
  });
});
