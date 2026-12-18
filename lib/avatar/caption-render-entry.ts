import { drawCaptionedAvatarFrame } from "../videos/avatar-subtitle-download";
import type {
  NarrationCaptionCue,
  NarrationCaptionStyleId,
} from "@/lib/narration-captions";

// Bundled by esbuild (see caption-worker.ts) and loaded into the headless
// Chromium page that renders caption frames server-side. Exposing the
// exact draw function the previews use keeps server renders in parity.
// The batch loop lives here (not in the worker's page.evaluate callback)
// because tsx-wrapped callbacks serialize with a `__name` helper that
// does not exist in the page context.
type RenderBatchArgs = {
  times: number[];
  cues: NarrationCaptionCue[];
  styleId: string;
  fontScale: number;
  width: number;
  height: number;
};

async function renderFrames(batch: RenderBatchArgs): Promise<string[]> {
  const draw = drawCaptionedAvatarFrame;
  const video = document.getElementById("v") as HTMLVideoElement;
  const canvas = document.getElementById("c") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Caption render canvas is unavailable.");
  const out: string[] = [];
  for (const t of batch.times) {
    video.currentTime = t;
    await new Promise<void>((resolve) => {
      const onSeeked = () => {
        video.removeEventListener("seeked", onSeeked);
        resolve();
      };
      video.addEventListener("seeked", onSeeked);
      setTimeout(resolve, 2000);
    });
    draw(
      ctx,
      video,
      batch.cues,
      Math.round(t * 1000),
      batch.width,
      batch.height,
      batch.styleId as NarrationCaptionStyleId,
      batch.fontScale,
    );
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!blob) throw new Error("Frame capture failed.");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    out.push(btoa(binary));
  }
  return out;
}

const win = window as unknown as Record<string, unknown>;
win.__drawCaptionedAvatarFrame = drawCaptionedAvatarFrame;
win.__renderFrames = renderFrames;
