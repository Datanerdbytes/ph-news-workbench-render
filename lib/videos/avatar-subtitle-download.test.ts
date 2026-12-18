// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { NarrationCaptionCue } from "@/lib/narration-captions";
import { drawCaptionedAvatarFrame } from "./avatar-subtitle-download";

const { drawNarrationCaptionsMock } = vi.hoisted(() => ({
  drawNarrationCaptionsMock: vi.fn(),
}));

vi.mock("@/lib/narration-captions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/narration-captions")>()),
  drawNarrationCaptions: drawNarrationCaptionsMock,
}));

const CUES: NarrationCaptionCue[] = [
  {
    startMs: 0,
    endMs: 2_000,
    words: [
      { text: "Hello", offsetMs: 0, durationMs: 400 },
      { text: "world", offsetMs: 500, durationMs: 400 },
    ],
  },
];

describe("drawCaptionedAvatarFrame", () => {
  it("clears to transparent (never paints a background) then draws avatar + captions", () => {
    const calls: string[] = [];
    const ctx = {
      filter: "none",
      globalCompositeOperation: "source-over",
      clearRect: vi.fn(() => calls.push("clearRect")),
      drawImage: vi.fn(() =>
        calls.push(
          `drawImage[filter=${ctx.filter},gco=${ctx.globalCompositeOperation}]`,
        ),
      ),
      fillRect: vi.fn(() => calls.push("fillRect")),
    } as unknown as CanvasRenderingContext2D;
    const video = { readyState: 4 } as HTMLVideoElement;

    drawCaptionedAvatarFrame(ctx, video, CUES, 600, 1920, 1080, "bounce");

    // Sharp pass first, then the blurred edge-bleed pass behind it
    // (destination-over), with drawing state restored for the captions.
    expect(calls).toEqual([
      "clearRect",
      "drawImage[filter=none,gco=source-over]",
      "drawImage[filter=blur(4px),gco=destination-over]",
    ]);
    expect(ctx.filter).toBe("none");
    expect(ctx.globalCompositeOperation).toBe("source-over");
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 1920, 1080);
    expect(ctx.drawImage).toHaveBeenCalledWith(video, 0, 0, 1920, 1080);
    expect(drawNarrationCaptionsMock).toHaveBeenCalledWith(ctx, CUES, 600, {
      width: 1920,
      height: 1080,
      fontSize: Math.round(1920 * 0.035),
      styleId: "bounce",
    });
  });

  it("skips the avatar draws before the video can present a frame, but still clears", () => {
    const ctx = {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    const video = { readyState: 0 } as HTMLVideoElement;

    drawCaptionedAvatarFrame(ctx, video, CUES, 0, 320, 240, "fade");

    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 320, 240);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });
});
