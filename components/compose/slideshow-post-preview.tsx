"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_CAPTION_FONT_SCALE,
  captionFontSize,
  drawNarrationCaptions,
  type NarrationCaptionCue,
  type NarrationCaptionStyleId,
} from "@/lib/narration-captions";
import {
  drawSlideshowFrame,
  SLIDESHOW_LOOP_SECONDS,
} from "@/lib/videos/slideshow-presets";
import {
  aspectPreset,
  fitFrameBox,
  type VideoFrame,
} from "@/lib/videos/frame";
import {
  drawNarrationWaveform,
  WAVEFORM_BAR_COUNT,
} from "@/lib/videos/waveform";
import { pauseOtherAudio } from "@/lib/media-playback";

export { useNarrationPeaks } from "@/components/tts/use-narration-peaks";

/** Largest preview backing size; the chosen frame's ratio fits inside it. */
const BOX_FIT = { w: 640, h: 360 };

/** Seconds each photo gets in the looping preview, mirroring the picker. */
const PREVIEW_WINDOW_SECONDS = 2.4;

function subscribeReducedMotion(callback: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function reducedMotionSnapshot() {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

const serverReducedMotion = () => false;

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
  narrationUrl = null,
  narrationDuration = 0,
  avatarUrl = null,
  avatarDuration = 0,
  frame,
  captionCues = [],
  captionStyleId = "bounce",
  captionFontScale = DEFAULT_CAPTION_FONT_SCALE,
}: {
  images: string[];
  presetId: string;
  /** Real narration peaks, or null to show the flat placeholder bars. */
  peaks: number[] | null;
  showWaveform: boolean;
  /** Repeat the photos instead of stretching them across the narration. */
  loopPhotos: boolean;
  narrationUrl?: string | null;
  narrationDuration?: number;
  /**
   * Avatar media route URL. In avatar mode there is no narration blob: the
   * avatar element's own audio drives the preview timeline (and carries the
   * speech the captions must sync against) exactly like narration does.
   */
  avatarUrl?: string | null;
  avatarDuration?: number;
  /** Output frame (aspect preset); the canvas paints at the preset's design size. */
  frame?: VideoFrame;
  captionCues?: NarrationCaptionCue[];
  captionStyleId?: NarrationCaptionStyleId;
  captionFontScale?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Offscreen design canvas reused across paints: with narration the paint
  // effect re-runs on every playhead tick, so allocating a 1920×1080 canvas
  // per frame would churn ~8MB of backing store 60 times a second.
  const designCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLMediaElement | null>(null);
  const setMediaRef = useCallback(
    (element: HTMLAudioElement | HTMLVideoElement | null) => {
      audioRef.current = element;
    },
    [],
  );
  const hasNarration = Boolean(narrationUrl);
  const hasAvatar = Boolean(avatarUrl);
  const hasTimelineAudio = hasNarration || hasAvatar;
  const audioSrc = narrationUrl ?? avatarUrl;
  const preset = aspectPreset(frame?.presetId);
  const designSize = { w: preset.width, h: preset.height };
  const fittedBox = fitFrameBox(
    { width: BOX_FIT.w, height: BOX_FIT.h },
    preset.width / preset.height,
  );
  const boxSize = {
    w: fittedBox.width > 0 ? Math.round(fittedBox.width) : BOX_FIT.w,
    h: fittedBox.height > 0 ? Math.round(fittedBox.height) : BOX_FIT.h,
  };
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  // The audio element's own metadata duration, not VoiceOverPanel's estimate:
  // before it lands, the prop may be 0 and previewDuration falls back to the
  // photo-loop duration, which would stop the playhead while narration plays.
  const [audioDuration, setAudioDuration] = useState(0);
  const playheadRef = useRef(playhead);
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    reducedMotionSnapshot,
    serverReducedMotion,
  );
  // Everything a painted frame depends on. The rAF loop reads it on every
  // tick, so preset/toggle/peaks edits apply without restarting the loop.
  const live = useRef({
    presetId,
    peaks,
    showWaveform,
    loopPhotos,
    captionCues,
    captionStyleId,
    captionFontScale,
    photos: [] as HTMLImageElement[],
  });
  // Bumped when a photo batch finishes loading so the static (reduced-motion)
  // frame repaints with the photos instead of the empty backdrop.
  const [photosReady, setPhotosReady] = useState(0);
  // Photo sources as a content key: a parent passing a fresh array literal on
  // every render must not blank the preview by reloading its photos.
  const imagesRef = useRef(images);
  const sourceKey = images.join("\u0000");

  const previewDuration =
    hasTimelineAudio &&
    (audioDuration > 0 || narrationDuration > 0 || avatarDuration > 0)
      ? Math.max(audioDuration, narrationDuration, avatarDuration)
      : durationFor(images.length, loopPhotos);
  // Until either metadata source lands, don't let Play start a rAF loop that
  // would clamp to the short photo-loop fallback duration.
  const durationKnown =
    !hasTimelineAudio ||
    audioDuration > 0 ||
    narrationDuration > 0 ||
    avatarDuration > 0;

  useLayoutEffect(() => {
    playheadRef.current = playhead;
  }, [playhead]);

  useEffect(() => {
    imagesRef.current = images;
    live.current = {
      ...live.current,
      presetId,
      peaks,
      showWaveform,
      loopPhotos,
      captionCues,
      captionStyleId,
      captionFontScale,
    };
  });

  useEffect(() => {
    const audio = audioRef.current;
    audio?.pause();
    if (audio) audio.currentTime = 0;
    playheadRef.current = 0;
    setPlayhead(0);
    setPlaying(false);
    setAudioDuration(0);
  }, [audioSrc]);

  useEffect(() => {
    if (hasTimelineAudio && !reducedMotion) return;
    audioRef.current?.pause();
    setPlaying(false);
  }, [hasTimelineAudio, reducedMotion]);

  useEffect(() => {
    if (hasTimelineAudio && !playing) audioRef.current?.pause();
  }, [hasTimelineAudio, playing]);

  useEffect(() => () => audioRef.current?.pause(), []);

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
    let design = designCanvasRef.current;
    if (!design) {
      design = document.createElement("canvas");
      designCanvasRef.current = design;
    }
    if (design.width !== designSize.w || design.height !== designSize.h) {
      design.width = designSize.w;
      design.height = designSize.h;
    }
    const designContext = design.getContext("2d");
    if (!designContext) return;

    const paint = (elapsed: number) => {
      const state = live.current;
      const photos = state.photos;
      const count = photos.length || imagesRef.current.length;
      const duration =
        hasTimelineAudio &&
        (audioDuration > 0 || narrationDuration > 0 || avatarDuration > 0)
          ? Math.max(audioDuration, narrationDuration, avatarDuration)
          : durationFor(count, state.loopPhotos);
      const barPeaks =
        state.peaks ?? new Array(WAVEFORM_BAR_COUNT).fill(0.5);
      const { w, h } = designSize;
      designContext.clearRect(0, 0, w, h);
      if (photos.length) {
        drawSlideshowFrame(
          designContext,
          photos,
          elapsed,
          duration,
          designSize,
          state.presetId,
          { loop: state.loopPhotos }
        );
      } else {
        designContext.fillStyle = "#0b111b";
        designContext.fillRect(0, 0, w, h);
      }
      if (state.showWaveform) {
        drawNarrationWaveform(designContext, {
          box: designSize,
          peaks: barPeaks,
          elapsed,
          duration: photos.length ? duration : 1,
        });
      }
      if (state.captionCues.length) {
        designContext.save();
        drawNarrationCaptions(designContext, state.captionCues, elapsed * 1000, {
          width: w,
          height: h,
          fontSize: captionFontSize(w, state.captionFontScale),
          styleId: state.captionStyleId,
        });
        designContext.restore();
      }
      context.clearRect(0, 0, boxSize.w, boxSize.h);
      context.drawImage(design, 0, 0, boxSize.w, boxSize.h);
    };

    // Narration/avatar audio is a user-driven timeline, not a detached
    // decorative loop: its element clock drives the photos and the
    // exact-word captions together.
    if (hasTimelineAudio) {
      paint(playhead);
      return;
    }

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
    // In the animated (non-narration) loop the style props are read through
    // `live` each tick, so edits apply without restarting the loop. The
    // narration branch only paints when this effect re-runs, though: while
    // paused there is no tick, so the style props must also be dependencies
    // or caption-style/waveform edits never show on a paused canvas.
  }, [
    sourceKey,
    photosReady,
    playhead,
    hasTimelineAudio,
    narrationDuration,
    avatarDuration,
    frame?.presetId,
    audioDuration,
    reducedMotion,
    presetId,
    peaks,
    showWaveform,
    loopPhotos,
    captionCues,
    captionStyleId,
    captionFontScale,
  ]);

  useEffect(() => {
    if (!hasTimelineAudio || !playing || reducedMotion) return;
    let frame = 0;
    const tick = () => {
      const time = audioRef.current?.currentTime ?? playheadRef.current;
      setPlayhead(Math.min(previewDuration, time));
      if (time < previewDuration) frame = requestAnimationFrame(tick);
      else setPlaying(false);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [hasTimelineAudio, playing, reducedMotion, previewDuration]);

  function playPreview() {
    if (reducedMotion || !hasTimelineAudio) return;
    if (!durationKnown) return;
    const nextTime = playhead >= previewDuration - 0.02 ? 0 : playhead;
    const audio = audioRef.current;
    if (!audio) return;
    playheadRef.current = nextTime;
    setPlayhead(nextTime);
    audio.currentTime = Math.min(nextTime, audio.duration || previewDuration);
    setPlaying(true);
    void audio.play().catch(() => setPlaying(false));
  }

  function seekPreview(value: number) {
    if (!durationKnown) return;
    const nextTime = Math.max(0, Math.min(previewDuration, value));
    const audio = audioRef.current;
    if (audio) {
      audio.currentTime = Math.min(nextTime, audio.duration || previewDuration);
      if (nextTime >= previewDuration) {
        audio.pause();
        setPlaying(false);
      }
    }
    playheadRef.current = nextTime;
    setPlayhead(nextTime);
  }

  return (
    <div>
      <canvas
        ref={canvasRef}
        width={boxSize.w}
        height={boxSize.h}
        aria-label="Slideshow video preview"
        role="img"
        className="block h-auto w-full"
      />
      {hasTimelineAudio ? (
        <>
          <div className="mt-2 flex items-center gap-2 text-neutral-600">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={playing ? () => setPlaying(false) : playPreview}
              disabled={reducedMotion || (!playing && !durationKnown)}
              className="min-h-11"
            >
              {playing ? (
                <Pause className="mr-1.5 size-3.5" aria-hidden />
              ) : (
                <Play className="mr-1.5 size-3.5" aria-hidden />
              )}
              {playing ? "Pause" : "Play"}
            </Button>
            <input
              type="range"
              min={0}
              max={previewDuration}
              step={0.1}
              value={playhead}
              onChange={(event) => seekPreview(Number(event.target.value))}
              disabled={reducedMotion || !durationKnown}
              aria-label="Slideshow preview position"
              className="h-2 min-w-0 flex-1 cursor-pointer accent-primary disabled:opacity-50"
            />
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {playhead.toFixed(1)} / {previewDuration.toFixed(1)}s
            </span>
          </div>
          {hasNarration ? (
            <audio
              ref={setMediaRef}
              src={narrationUrl ?? undefined}
              preload="metadata"
              className="sr-only"
              aria-label="Narration preview audio"
              onLoadedMetadata={(event) => {
                if (Number.isFinite(event.currentTarget.duration)) {
                  setAudioDuration(event.currentTarget.duration);
                }
              }}
              onPlay={() => {
                // VoiceOverPanel and the hidden video-preview <audio> share this
                // narration URL: pause them so only one element speaks at once.
                pauseOtherAudio(audioRef.current!);
              }}
              onEnded={() => setPlaying(false)}
              onPause={() => setPlaying(false)}
            />
          ) : (
            <video
              ref={setMediaRef}
              src={avatarUrl ?? undefined}
              playsInline
              preload="metadata"
              className="sr-only"
              aria-label="Avatar preview audio"
              onLoadedMetadata={(event) => {
                if (Number.isFinite(event.currentTarget.duration)) {
                  setAudioDuration(event.currentTarget.duration);
                }
              }}
              onPlay={() => {
                pauseOtherAudio(audioRef.current!);
              }}
              onEnded={() => setPlaying(false)}
              onPause={() => setPlaying(false)}
            />
          )}
          {reducedMotion ? (
            <p className="mt-1 text-[11px] text-muted-foreground">
              Reduced motion is on, so the slideshow preview stays static.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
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
