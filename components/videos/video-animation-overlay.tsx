'use client';

import { useEffect, useRef, type RefObject } from 'react';
import {
  DEFAULT_CAPTION_FONT_SCALE,
  captionFontSize,
  drawNarrationCaptions,
  type NarrationCaptionCue,
  type NarrationCaptionStyleId,
} from '@/lib/narration-captions';
import {
  attachmentsFromSlots,
  planVideoEffects,
  plannedVideoFrames,
  videoEffectRenderer,
  type PresetSlot,
  type PresetValues,
} from '@/lib/videos/presets';

/**
 * Letterboxed content area of `videoWidth × videoHeight` footage inside a
 * `boxWidth × boxHeight` element that centers it with object-contain.
 */
export function contentBox(
  videoWidth: number,
  videoHeight: number,
  boxWidth: number,
  boxHeight: number
) {
  const scale = Math.min(boxWidth / videoWidth, boxHeight / videoHeight);
  const w = videoWidth * scale;
  const h = videoHeight * scale;
  return { x: (boxWidth - w) / 2, y: (boxHeight - h) / 2, w, h };
}

/**
 * Snapshot of everything a painted frame depends on. An unchanged key means
 * the canvas already shows this frame, so an idle preview skips the repaint;
 * duration and intrinsic size are included so late-arriving metadata still
 * repaints a paused video.
 */
export function frameKey(
  video: Pick<
    HTMLVideoElement,
    | 'currentTime'
    | 'clientWidth'
    | 'clientHeight'
    | 'videoWidth'
    | 'videoHeight'
    | 'duration'
    | 'paused'
  >
): string {
  const duration =
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  return [
    video.currentTime,
    video.clientWidth,
    video.clientHeight,
    video.videoWidth,
    video.videoHeight,
    duration,
    video.paused ? 1 : 0,
  ].join('|');
}

/**
 * Live preview of the attached animation presets: a transparent canvas drawn
 * over the video's playhead so the composer shows the same overlays the bake
 * renders on post. Camera presets (scale) zoom the video element itself.
 *
 * Must be placed inside the media box that contains the video element, which
 * the canvas overlays.
 */
export function VideoAnimationOverlay({
  videoRef,
  slots,
  loops,
  values,
  audioRef,
  captionCues = [],
  captionStyleId = 'bounce',
  captionFontScale = DEFAULT_CAPTION_FONT_SCALE,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  slots: Record<PresetSlot, string | null>;
  loops: Record<PresetSlot, boolean>;
  values: Record<string, PresetValues>;
  /** Generated voice-over; its clock drives the word-by-word animation. */
  audioRef?: RefObject<HTMLAudioElement | null>;
  captionCues?: NarrationCaptionCue[];
  captionStyleId?: NarrationCaptionStyleId;
  captionFontScale?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hasCaptions = captionCues.length > 0;
  const active =
    attachmentsFromSlots(slots, loops).length > 0 || captionCues.length > 0;

  useEffect(() => {
    if (!active) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const attachments = attachmentsFromSlots(slots, loops);
    let raf = 0;
    let lastKey = '';
    const tick = () => {
      raf = requestAnimationFrame(tick);
      // Idle previews (paused, hidden tab) redraw once and then stay quiet;
      // seeking or late metadata changes the key and repaints the frame.
      if (document.hidden) return;
      const key = `${frameKey(video)}|${audioRef?.current?.currentTime ?? 0}`;
      if (!video.clientWidth || !video.clientHeight) return;
      if (key === lastKey) return;
      lastKey = key;
      const duration =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const cw = video.clientWidth;
      const ch = video.clientHeight;
      const box = contentBox(
        video.videoWidth || 16,
        video.videoHeight || 9,
        cw,
        ch
      );
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.max(2, Math.round(box.w * dpr));
      const ph = Math.max(2, Math.round(box.h * dpr));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      canvas.style.width = `${box.w}px`;
      canvas.style.height = `${box.h}px`;
      canvas.style.left = `${box.x}px`;
      canvas.style.top = `${box.y}px`;

      const effects = planVideoEffects(attachments, duration, values);
      const frames = plannedVideoFrames(effects, video.currentTime);
      let zoom = 1;
      for (const { effect, local } of frames) {
        if (effect.preset.scale) zoom *= effect.preset.scale(local);
      }
      video.style.transform = zoom === 1 ? '' : `scale(${zoom})`;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, box.w, box.h);
      for (const { effect, local } of frames) {
        const render = videoEffectRenderer(effect);
        if (!render) continue;
        ctx.save();
        render(ctx, local, effect.preset.duration, effect.values, {
          w: box.w,
          h: box.h,
        });
        ctx.restore();
      }
      if (hasCaptions) {
        const narrationTime = audioRef?.current?.currentTime ?? 0;
        ctx.save();
        drawNarrationCaptions(ctx, captionCues, narrationTime * 1000, {
          width: box.w,
          height: box.h,
          fontSize: captionFontSize(box.w, captionFontScale),
          styleId: captionStyleId,
        });
        ctx.restore();
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      video.style.transform = '';
    };
  }, [active, slots, loops, values, videoRef, audioRef, hasCaptions, captionCues, captionStyleId, captionFontScale]);

  if (!active) return null;
  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="pointer-events-none absolute"
    />
  );
}
