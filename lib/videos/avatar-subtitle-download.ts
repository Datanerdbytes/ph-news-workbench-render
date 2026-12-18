import {
  captionFontSize,
  drawNarrationCaptions,
  type NarrationCaptionCue,
  type NarrationCaptionStyleId,
} from "@/lib/narration-captions";

/**
 * Shared transparent-frame renderer for avatar caption work.
 *
 * The server-side caption worker (lib/avatar/caption-worker.ts) bundles
 * this module with esbuild and runs it in headless Chromium, so the
 * server render uses the exact same canvas drawing (including the edge
 * bleed below) as the previews. The previous in-browser realtime bake
 * (MediaRecorder + ffmpeg.wasm conversion) was removed when rendering
 * moved server-side: it needed the tab open/visible for minutes and only
 * worked in Chromium.
 */

/**
 * Draws one transparent frame: clears (never fills) the canvas, draws the
 * avatar video full-frame so its alpha survives compositing, then draws
 * the active caption cue at the avatar's own playhead.
 *
 * Edge-bleed pass: canvas pixels are premultiplied, but VP9 encoders
 * store straight color — at semi-transparent silhouette edges the
 * unpremultiplication (premultiplied ÷ alpha) amplifies 8-bit
 * quantization into saturated color fringe (measured: edge saturation
 * 15.3 vs the source's 5.3, with garbage RGB like (123,124,43) at alpha
 * 0). Drawing a blurred copy *behind* the sharp frame
 * (`destination-over`) fills the premultiplied color just outside the
 * edge with nearby subject color, so the unpremultiplication recovers
 * sane colors instead of noise. Interiors are untouched
 * (destination-over never covers opaque content); the only cost is a
 * ~4px alpha feather at the very edge.
 */
export function drawCaptionedAvatarFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  captionCues: NarrationCaptionCue[],
  timeMs: number,
  width: number,
  height: number,
  captionStyleId?: NarrationCaptionStyleId,
  captionFontScale?: number,
): void {
  ctx.clearRect(0, 0, width, height);
  if (video.readyState >= 2) {
    ctx.drawImage(video, 0, 0, width, height);
    ctx.globalCompositeOperation = "destination-over";
    ctx.filter = "blur(4px)";
    ctx.drawImage(video, 0, 0, width, height);
    ctx.filter = "none";
    ctx.globalCompositeOperation = "source-over";
  }
  drawNarrationCaptions(ctx, captionCues, timeMs, {
    width,
    height,
    fontSize: captionFontSize(width, captionFontScale),
    styleId: captionStyleId,
  });
}
