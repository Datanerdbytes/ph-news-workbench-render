"use client";

import { useEffect, useRef, useState } from "react";
import {
  drawSlideshowFrame,
  SLIDESHOW_HEIGHT,
  SLIDESHOW_LOOP_SECONDS,
  SLIDESHOW_WIDTH,
} from "@/lib/videos/slideshow-presets";
import {
  computeNarrationPeaks,
  drawNarrationWaveform,
  WAVEFORM_BAR_COUNT,
} from "@/lib/videos/waveform";

/** Backing-store size; the element scales it to the preview column. */
const BOX = { w: 640, h: 360 };
const DESIGN = { w: SLIDESHOW_WIDTH, h: SLIDESHOW_HEIGHT };

/** Seconds each photo gets in the looping preview, mirroring the picker. */
const PREVIEW_WINDOW_SECONDS = 2.4;

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new window.Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("preview image failed"));
    image.src = source;
  });
}

/**
 * The media box of the compose Facebook preview when the photos will publish
 * as a narrated slideshow video. It paints the same `drawSlideshowFrame` and
 * waveform the bake renders — on the design-space canvas, then scaled down —
 * so the mock post shows the selected slideshow animation instead of a still
 * photo grid.
 */
export function SlideshowCanvasFrame({
  images,
  presetId,
  peaks,
  showWaveform,
  loopPhotos,
}: {
  images: string[];
  presetId: string;
  /** Real narration peaks, or null to show the flat placeholder bars. */
  peaks: number[] | null;
  showWaveform: boolean;
  /** Repeat the photos instead of stretching them across the narration. */
  loopPhotos: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Everything a painted frame depends on. The rAF loop reads it on every
  // tick, so preset/toggle/peaks edits apply without restarting the loop.
  const live = useRef({
    presetId,
    peaks,
    showWaveform,
    loopPhotos,
    photos: [] as HTMLImageElement[],
  });
  // Bumped when a photo batch finishes loading so the static (reduced-motion)
  // frame repaints with the photos instead of the empty backdrop.
  const [photosReady, setPhotosReady] = useState(0);
  // Photo sources as a content key: a parent passing a fresh array literal on
  // every render must not blank the preview by reloading its photos.
  const imagesRef = useRef(images);
  const sourceKey = images.join("\u0000");

  useEffect(() => {
    imagesRef.current = images;
    live.current = { ...live.current, presetId, peaks, showWaveform, loopPhotos };
  });

  useEffect(() => {
    let cancelled = false;
    live.current = { ...live.current, photos: [] };
    void Promise.all(imagesRef.current.map(loadImage)).then(
      (elements) => {
        if (cancelled) return;
        live.current = { ...live.current, photos: elements };
        setPhotosReady((count) => count + 1);
      },
      () => {
        if (!cancelled) live.current = { ...live.current, photos: [] };
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sourceKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const design = document.createElement("canvas");
    design.width = DESIGN.w;
    design.height = DESIGN.h;
    const designContext = design.getContext("2d");
    if (!designContext) return;

    const reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const paint = (elapsed: number) => {
      const state = live.current;
      const photos = state.photos;
      const count = photos.length || imagesRef.current.length;
      const duration = durationFor(count, state.loopPhotos);
      const barPeaks =
        state.peaks ?? new Array(WAVEFORM_BAR_COUNT).fill(0.5);
      const { w, h } = DESIGN;
      designContext.clearRect(0, 0, w, h);
      if (photos.length) {
        drawSlideshowFrame(
          designContext,
          photos,
          elapsed,
          duration,
          DESIGN,
          state.presetId,
          { loop: state.loopPhotos }
        );
      } else {
        designContext.fillStyle = "#0b111b";
        designContext.fillRect(0, 0, w, h);
      }
      if (state.showWaveform) {
        drawNarrationWaveform(designContext, {
          box: DESIGN,
          peaks: barPeaks,
          elapsed,
          duration: photos.length ? duration : 1,
        });
      }
      context.clearRect(0, 0, BOX.w, BOX.h);
      context.drawImage(design, 0, 0, BOX.w, BOX.h);
    };

    if (reducedMotion) {
      paint(
        durationFor(
          Math.max(1, imagesRef.current.length),
          live.current.loopPhotos
        ) * 0.35
      );
      return;
    }

    let frame = 0;
    const startedAt = performance.now();
    const tick = () => {
      paint((performance.now() - startedAt) / 1000);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // `presetId`, `peaks` and the toggle are read through `live`, so those
    // edits apply without restarting the loop. The loop restarts when the
    // photos change or land, so elapsed time starts from a real first frame.
  }, [sourceKey, photosReady]);

  return (
    <canvas
      ref={canvasRef}
      width={BOX.w}
      height={BOX.h}
      aria-label="Slideshow video preview"
      role="img"
      className="block aspect-video h-auto w-full"
    />
  );
}

/**
 * Preview loop length. Fit mode shows one pass at the picker's dwell; loop
 * mode runs a full pass at the bake's dwell and then repeats for as long as
 * the rail is on screen.
 */
function durationFor(count: number, loop: boolean): number {
  if (loop) return Math.max(1, count) * SLIDESHOW_LOOP_SECONDS;
  return Math.max(4, count * PREVIEW_WINDOW_SECONDS);
}

/**
 * Decodes the narration once per blob so the preview pill rides the real TTS
 * peaks, like the bake. Falls back to flat bars until (or unless) it lands.
 */
export function useNarrationPeaks(blob: Blob | null): number[] | null {
  // Keyed by blob so a new narration falls back to placeholder bars on the
  // same render it arrives, with no stale peaks flashing through.
  const [decoded, setDecoded] = useState<{
    blob: Blob;
    peaks: number[];
  } | null>(null);

  useEffect(() => {
    if (!blob) return;
    let cancelled = false;
    let context: AudioContext | undefined;
    const decode = async () => {
      try {
        context = new AudioContext();
        const buffer = await context.decodeAudioData(
          await blob.arrayBuffer()
        );
        if (!cancelled) {
          setDecoded({
            blob,
            peaks: computeNarrationPeaks(buffer, WAVEFORM_BAR_COUNT),
          });
        }
      } catch {
        // Undecodable narration keeps the placeholder bars.
      } finally {
        await context?.close().catch(() => {});
      }
    };
    void decode();
    return () => {
      cancelled = true;
    };
  }, [blob]);

  return decoded && decoded.blob === blob ? decoded.peaks : null;
}
