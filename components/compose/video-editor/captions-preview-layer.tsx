"use client";

import { useEffect, useRef } from "react";
import {
  DEFAULT_CAPTION_FONT_SCALE,
  captionFontSize,
  drawNarrationCaptions,
  type NarrationCaptionCue,
  type NarrationCaptionStyleId,
} from "@/lib/narration-captions";

/**
 * Animated subtitle canvas for the editor preview. Reuses the same
 * drawNarrationCaptions renderer and the bake's captionFontSize helper so the
 * on-screen word timing, highlighting, wrapping, and scale match the
 * published output. Time comes from the editor's shared playhead (seconds);
 * the renderer expects milliseconds.
 */
export function CaptionsPreviewLayer({
  cues,
  time,
  styleId,
  fontScale = DEFAULT_CAPTION_FONT_SCALE,
}: {
  cues: NarrationCaptionCue[];
  time: number;
  styleId: NarrationCaptionStyleId;
  fontScale?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // The latest props are read inside the rAF loop via a ref so changing the
  // playhead doesn't restart the effect on every frame. The ref is written in
  // an effect, never during render (react-hooks/refs).
  const latestRef = useRef({ cues, time, styleId, fontScale });
  useEffect(() => {
    latestRef.current = { cues, time, styleId, fontScale };
  }, [cues, time, styleId, fontScale]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const parent = canvas?.parentElement;
    if (!canvas || !parent || !cues.length) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let lastKey = "";
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const {
        cues: currentCues,
        time: currentTime,
        styleId: currentStyle,
        fontScale: currentFontScale,
      } = latestRef.current;
      const width = parent.clientWidth;
      const height = parent.clientHeight;
      if (!width || !height) return;
      const key = `${width}|${height}|${currentTime.toFixed(3)}|${currentStyle}|${currentFontScale}`;
      if (key === lastKey) return;
      lastKey = key;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.max(2, Math.round(width * dpr));
      const ph = Math.max(2, Math.round(height * dpr));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      drawNarrationCaptions(ctx, currentCues, currentTime * 1000, {
        width,
        height,
        fontSize: captionFontSize(width, currentFontScale),
        styleId: currentStyle,
      });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [cues.length]);

  if (!cues.length) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none absolute inset-0 h-full w-full"
      data-testid="editor-caption-layer"
    />
  );
}
