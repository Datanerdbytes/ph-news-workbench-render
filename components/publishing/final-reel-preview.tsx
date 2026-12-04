'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Globe2,
  MessageCircle,
  MoreHorizontal,
  Pause,
  Play,
  Share2,
  ThumbsUp,
  TriangleAlert,
} from 'lucide-react';
import { FacebookMark } from '@/components/facebook-mark';
import { Button } from '@/components/ui/button';
import { cn } from 'cn';
import { PageAvatar } from '@/components/publishing/page-selection';
import {
  attachmentsFromSlots,
  effectRenderer,
  planEffects,
  plannedFrames,
  type PresetSlot,
  type PresetValues,
} from '@/lib/reels/presets';
import {
  drawReelPhotoFrame,
  loadReelPhotoImages,
} from '@/lib/reels/photo-slideshow';
import { drawReelEffect } from '@/lib/reels/effects';
import {
  buildNarrationCaptionCues,
  drawNarrationCaptions,
  type NarrationCaptionStyleId,
} from '@/lib/narration-captions';
import type { TtsWordBoundary } from '@/lib/tts/boundaries';

const OVERLAY_W = 810; // 0.75× of the 1080×1920 design space
const OVERLAY_H = 1440;
const PHOTO_PREVIEW_W = 360;
const PHOTO_PREVIEW_H = 640;

function subscribeReducedMotion(callback: () => void) {
  if (typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

function reducedMotionSnapshot() {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

const serverReducedMotion = () => false;

export function FinalReelPreview({
  videoUrl,
  caption,
  pageName = 'Philippine News',
  pagePicture,
  slots,
  loops,
  values,
  narrationUrl = null,
  narrationDuration = 0,
  originalAudioVolume = 1,
  narrationState = 'off',
  muteOriginalAudio = false,
  wordBoundaries,
  subtitlesEnabled = true,
  captionStyleId = 'bounce',
  photoSources = null,
  photoPresetId = 'straight',
  photoLoop = false,
  photoDuration = 0,
  photoWaveform = true,
  narrationPeaks = null,
  effectId = null,
  onVideoDurationChange,
}: {
  videoUrl: string | null;
  caption: string;
  pageName?: string;
  pagePicture?: string | null;
  slots: Record<PresetSlot, string | null>;
  loops: Record<PresetSlot, boolean>;
  values: Record<string, PresetValues>;
  narrationUrl?: string | null;
  narrationDuration?: number;
  originalAudioVolume?: number;
  narrationState?: 'off' | 'generating' | 'ready' | 'stale' | 'error';
  muteOriginalAudio?: boolean;
  wordBoundaries?: TtsWordBoundary[];
  subtitlesEnabled?: boolean;
  captionStyleId?: NarrationCaptionStyleId;
  photoSources?: string[] | null;
  photoPresetId?: string;
  photoLoop?: boolean;
  photoDuration?: number;
  photoWaveform?: boolean;
  narrationPeaks?: number[] | null;
  effectId?: string | null;
  /** Reports the loaded footage length so composers can warn before a
   * narration would overshoot it. */
  onVideoDurationChange?: (seconds: number) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const photoCanvasRef = useRef<HTMLCanvasElement>(null);
  const playheadRef = useRef(0);
  const playbackClockRef = useRef({
    startedAt: 0,
    initialTime: 0,
  });
  const [previewError, setPreviewError] = useState<{
    source: string | null;
    message: string;
  } | null>(null);
  const [videoMetadata, setVideoMetadata] = useState<{
    source: string;
    duration: number;
  } | null>(null);
  const [loadedPhotos, setLoadedPhotos] = useState<{
    key: string;
    images: HTMLImageElement[];
  } | null>(null);
  const [photoError, setPhotoError] = useState<{ key: string; message: string } | null>(null);
  const [playback, setPlayback] = useState({
    key: '',
    time: 0,
    playing: false,
  });
  const photoMode = Boolean(photoSources?.length);
  const hasNarration = narrationState === 'ready' && Boolean(narrationUrl);
  const captionCues = useMemo(
    () =>
      wordBoundaries?.length
        ? buildNarrationCaptionCues(wordBoundaries)
        : [],
    [wordBoundaries],
  );
  const hasCaptionOverlay =
    subtitlesEnabled && hasNarration && captionCues.length > 0;
  const photoSourceKey = photoSources?.join('\u0000') ?? '';
  const slideshowDuration =
    photoDuration > 0
      ? photoDuration
      : Math.max(
          3,
          hasNarration && narrationDuration > 0
            ? narrationDuration
            : (photoSources?.length ?? 0) * 3,
        );
  const videoDuration =
    videoMetadata?.source === videoUrl ? videoMetadata.duration : 0;
  const footageDuration = photoMode ? slideshowDuration : videoDuration;
  const narrationOverhang =
    hasNarration && footageDuration > 0
      ? narrationDuration - footageDuration
      : 0;
  const narrationExceedsFootage = narrationOverhang > 0.5;
  const footageType = photoMode ? 'slideshow' : 'footage';
  const updateVideoDuration = (video: HTMLVideoElement) => {
    if (!videoUrl) return;
    const duration = video.duration;
    if (Number.isFinite(duration) && duration > 0) {
      setVideoMetadata({ source: videoUrl, duration });
      onVideoDurationChange?.(duration);
    }
  };
  const playbackKey = `${photoSourceKey}\u0000${slideshowDuration}\u0000${narrationUrl ?? ''}`;
  const playhead = playback.key === playbackKey ? playback.time : 0;
  const playing = playback.key === playbackKey && playback.playing;
  useLayoutEffect(() => {
    playheadRef.current = playhead;
  }, [playhead]);
  const photoLoading = photoMode && loadedPhotos?.key !== photoSourceKey;
  const visiblePhotoError = photoError?.key === photoSourceKey ? photoError.message : '';
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    reducedMotionSnapshot,
    serverReducedMotion,
  );
  const ready = Boolean(videoUrl) || photoMode;

  // Live animation overlay: a transparent canvas above the video redraws every
  // attached effect at the playhead's local time, so preview matches the baked
  // result. Camera presets (scale) transform the video element itself.
  const hasOverlay =
    Boolean(videoUrl) &&
    (attachmentsFromSlots(slots, loops).length > 0 || Boolean(effectId));
  const coverPreview = hasOverlay || hasNarration;

  useEffect(() => {
    if (!photoMode) return;
    let cancelled = false;
    const sources = photoSourceKey.split('\u0000');
    void loadReelPhotoImages(sources).then(
      (images) => {
        if (!cancelled) setLoadedPhotos({ key: photoSourceKey, images });
      },
      () => {
        if (!cancelled) {
          setPhotoError({
            key: photoSourceKey,
            message: 'One or more photos could not be loaded for the preview.',
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [photoMode, photoSourceKey]);

  useEffect(() => {
    if (!photoMode) return;
    const canvas = photoCanvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    context.setTransform(
      PHOTO_PREVIEW_W / 1080,
      0,
      0,
      PHOTO_PREVIEW_H / 1920,
      0,
      0,
    );
    if (loadedPhotos?.key !== photoSourceKey) {
      context.clearRect(0, 0, 1080, 1920);
      context.fillStyle = '#000000';
      context.fillRect(0, 0, 1080, 1920);
      return;
    }
    drawReelPhotoFrame(context, {
      images: loadedPhotos.images,
      time: playhead,
      duration: slideshowDuration,
      presetId: photoPresetId,
      loopPhotos: photoLoop,
      attachments: attachmentsFromSlots(slots, loops),
      values,
      narrationPeaks: photoWaveform && hasNarration ? narrationPeaks : null,
      narrationDuration,
      effectId,
      captionCues: hasCaptionOverlay ? captionCues : undefined,
      captionStyleId: hasCaptionOverlay ? captionStyleId : undefined,
    });
  }, [
    photoMode,
    loadedPhotos,
    photoSourceKey,
    playhead,
    slideshowDuration,
    photoPresetId,
    photoLoop,
    slots,
    loops,
    values,
    photoWaveform,
    hasNarration,
    narrationPeaks,
    narrationDuration,
    effectId,
    captionCues,
    hasCaptionOverlay,
    captionStyleId,
  ]);

  useEffect(() => {
    if (!photoMode || !playing || reducedMotion) return;
    playbackClockRef.current = {
      startedAt: performance.now(),
      initialTime: playheadRef.current,
    };
    let raf = 0;
    const tick = () => {
      const clock = playbackClockRef.current;
      const elapsed = (performance.now() - clock.startedAt) / 1000;
      const next = Math.min(slideshowDuration, clock.initialTime + elapsed);
      setPlayback({
        key: playbackKey,
        time: next,
        playing: next < slideshowDuration - 0.02,
      });
      if (next < slideshowDuration - 0.02) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [photoMode, playing, reducedMotion, playbackKey, slideshowDuration]);

  useEffect(() => {
    if (photoMode && !playing) audioRef.current?.pause();
  }, [photoMode, playing, playbackKey]);

  useEffect(() => {
    if (!hasOverlay && !hasCaptionOverlay) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const duration =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const effects = planEffects(attachmentsFromSlots(slots, loops), duration, values);
      let zoom = 1;
      const frames = plannedFrames(effects, video.currentTime);
      for (const { effect, local } of frames) {
        if (effect.preset.scale) zoom *= effect.preset.scale(local);
      }
      video.style.transform = zoom === 1 ? '' : `scale(${zoom})`;
      ctx.clearRect(0, 0, OVERLAY_W, OVERLAY_H);
      if (effectId) {
        const ambientTime = Math.max(
          video.currentTime,
          hasNarration ? audioRef.current?.currentTime ?? 0 : 0,
        );
        ctx.save();
        ctx.scale(OVERLAY_W / 1080, OVERLAY_H / 1920);
        drawReelEffect(ctx, effectId, ambientTime);
        ctx.restore();
      }
      for (const { effect, local } of frames) {
        const draw = effectRenderer(effect);
        if (!draw) continue;
        ctx.save();
        ctx.scale(OVERLAY_W / 1080, OVERLAY_H / 1920);
        draw(ctx, local, effect.preset.duration, effect.values);
        ctx.restore();
      }
      if (hasCaptionOverlay) {
        const captionTime = audioRef.current?.currentTime ?? video.currentTime;
        ctx.save();
        ctx.scale(OVERLAY_W / 1080, OVERLAY_H / 1920);
        drawNarrationCaptions(ctx, captionCues, captionTime * 1000, {
          width: 1080,
          height: 1920,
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
  }, [hasOverlay, hasCaptionOverlay, captionCues, slots, loops, values, videoUrl, effectId, hasNarration, captionStyleId]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const requested = Number.isFinite(originalAudioVolume)
      ? Math.max(0, Math.min(1, originalAudioVolume))
      : 1;
    video.volume = muteOriginalAudio ? 0 : hasNarration ? requested : 1;
  }, [hasNarration, originalAudioVolume, videoUrl, muteOriginalAudio]);

  useEffect(() => {
    const video = videoRef.current;
    const audio = audioRef.current;
    if (!hasNarration || !video || !audio || !narrationUrl) return;
    const playNarration = () => {
      setPreviewError(null);
      if (Number.isFinite(audio.duration) && video.currentTime >= audio.duration) {
        return;
      }
      audio.currentTime = video.currentTime;
      void audio.play().catch(() => {
        setPreviewError({
          source: narrationUrl,
          message:
            'Narration preview could not start. Use the voice-over audio player in the composer.',
        });
      });
    };
    const pauseNarration = () => audio.pause();
    const seekNarration = () => {
      const duration = Number.isFinite(audio.duration) ? audio.duration : Infinity;
      audio.currentTime = Math.min(video.currentTime, duration);
    };
    const audioFailed = () =>
      setPreviewError({
        source: narrationUrl,
        message: 'Narration preview could not be loaded.',
      });
    video.addEventListener('play', playNarration);
    video.addEventListener('pause', pauseNarration);
    video.addEventListener('seeked', seekNarration);
    video.addEventListener('ended', seekNarration);
    audio.addEventListener('error', audioFailed);
    return () => {
      video.removeEventListener('play', playNarration);
      video.removeEventListener('pause', pauseNarration);
      video.removeEventListener('seeked', seekNarration);
      video.removeEventListener('ended', seekNarration);
      audio.removeEventListener('error', audioFailed);
      audio.pause();
    };
  }, [hasNarration, narrationUrl, videoUrl]);

  function playPhotoPreview() {
    if (photoLoading || visiblePhotoError || reducedMotion) return;
    const nextTime = playhead >= slideshowDuration - 0.02 ? 0 : playhead;
    setPlayback({ key: playbackKey, time: nextTime, playing: true });
    const audio = audioRef.current;
    if (!hasNarration || !audio || !narrationUrl) return;
    if (Number.isFinite(audio.duration) && nextTime >= audio.duration) return;
    audio.currentTime = nextTime;
    void audio.play().catch(() => {
      setPreviewError({
        source: narrationUrl,
        message:
          'Narration preview could not start. Use the voice-over audio player in the composer.',
      });
    });
  }

  function pausePhotoPreview() {
    setPlayback((current) => ({ ...current, key: playbackKey, playing: false }));
    audioRef.current?.pause();
  }

  function seekPhotoPreview(value: number) {
    const next = Math.max(0, Math.min(slideshowDuration, value));
    const keepPlaying = playing && next < slideshowDuration;
    if (keepPlaying) {
      playbackClockRef.current = {
        startedAt: performance.now(),
        initialTime: next,
      };
    }
    setPlayback({
      key: playbackKey,
      time: next,
      playing: keepPlaying,
    });
    const audio = audioRef.current;
    if (!audio) return;
    const duration = Number.isFinite(audio.duration) ? audio.duration : Infinity;
    audio.currentTime = Math.min(next, duration);
    if (next >= slideshowDuration) audio.pause();
  }

  function stopPreview() {
    if (photoMode) {
      setPlayback({ key: playbackKey, time: 0, playing: false });
    } else {
      videoRef.current?.pause();
    }
    const audio = audioRef.current;
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
  }

  const narrationStatus =
    narrationState === 'ready'
      ? `Narration ready${narrationDuration > 0 ? ` · ${narrationDuration.toFixed(1)}s` : ''}`
      : narrationState === 'generating'
        ? 'Generating narration…'
        : narrationState === 'stale'
          ? 'Narration needs regeneration'
          : narrationState === 'error'
            ? 'Narration unavailable'
            : '';

  const visiblePreviewError =
    previewError?.source === narrationUrl ? previewError.message : '';

  return (
    <section className="relative isolate flex flex-col overflow-hidden rounded-xl bg-ink p-4 text-white shadow-[0_12px_34px_-22px_rgba(16,24,40,.5)]">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-16 -top-20 -z-10 size-[220px] rounded-full bg-[radial-gradient(circle,rgba(154,161,171,.25),transparent_68%)]"
      />
      <div className="flex items-center justify-between gap-3">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1.5 text-[9px] font-semibold uppercase tracking-[0.13em] text-white/65">
          <span
            className={
              ready
                ? 'size-1.5 rounded-full bg-success-bright'
                : 'size-1.5 rounded-full bg-white/70'
            }
          />
          {ready ? 'Ready to post' : 'Awaiting reel'}
        </span>
        <span className="font-mono text-[9px] uppercase text-white/60">
          Facebook
        </span>
      </div>

      <div className="mt-4 min-w-0">
        <div className="overflow-hidden rounded-lg border border-neutral-200 bg-white text-neutral-900 shadow-sm">
          <div className="p-3.5">
            <div className="flex items-start gap-2.5">
              <PageAvatar
                page={{ name: pageName, picture: pagePicture }}
                className="size-10 text-sm"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold leading-tight">{pageName}</p>
                <p className="mt-0.5 flex items-center gap-1 text-[11px] text-neutral-500">
                  Just now <span aria-hidden>·</span>
                  <Globe2 className="size-3" aria-hidden />
                  <span className="sr-only">Public</span>
                </p>
              </div>
              <MoreHorizontal className="mt-0.5 size-5 text-neutral-400" aria-hidden />
            </div>

            <p className="mt-3 line-clamp-3 whitespace-pre-wrap text-[13px] leading-relaxed text-neutral-800">
              {caption.trim() || 'Your reel caption will appear here.'}
            </p>

            <div className="mt-3">
              {photoMode ? (
                <div>
                  <div className="relative mx-auto aspect-[9/16] max-h-[300px] overflow-hidden rounded-sm bg-black">
                    <canvas
                      ref={photoCanvasRef}
                      width={PHOTO_PREVIEW_W}
                      height={PHOTO_PREVIEW_H}
                      role="img"
                      aria-label="Photo slideshow preview"
                      className="h-full w-full"
                    />
                    {photoLoading ? (
                      <div role="status" className="absolute inset-0 grid place-items-center bg-black/60 text-xs text-white">
                        Loading photos…
                      </div>
                    ) : null}
                    {visiblePhotoError ? (
                      <div role="alert" className="absolute inset-0 grid place-items-center bg-black/70 px-4 text-center text-xs text-white">
                        {visiblePhotoError}
                      </div>
                    ) : null}
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={playing ? pausePhotoPreview : playPhotoPreview}
                      disabled={photoLoading || Boolean(visiblePhotoError) || reducedMotion}
                      className="min-h-11 text-neutral-600"
                    >
                      {playing ? (
                        <Pause className="mr-1.5 size-3.5" aria-hidden />
                      ) : (
                        <Play className="mr-1.5 size-3.5" aria-hidden />
                      )}
                      {playing ? 'Pause' : 'Play'}
                    </Button>
                    <input
                      type="range"
                      min={0}
                      max={slideshowDuration}
                      step={0.1}
                      value={playhead}
                      onChange={(event) => seekPhotoPreview(Number(event.target.value))}
                      disabled={photoLoading || Boolean(visiblePhotoError) || reducedMotion}
                      aria-label="Slideshow preview position"
                      className="h-2 min-w-0 flex-1 cursor-pointer accent-primary disabled:opacity-50"
                    />
                    <span className="shrink-0 text-[11px] tabular-nums text-neutral-500">
                      {playhead.toFixed(1)} / {slideshowDuration.toFixed(1)}s
                    </span>
                  </div>
                  {reducedMotion ? (
                    <p className="mt-1 text-[11px] text-neutral-500">
                      Reduced motion is on, so the slideshow preview stays static.
                    </p>
                  ) : null}
                </div>
              ) : videoUrl ? (
                <div className="relative mx-auto aspect-[9/16] max-h-[300px] overflow-hidden rounded-sm bg-black">
                  <video
                    ref={videoRef}
                    src={videoUrl}
                    controls
                    playsInline
                    aria-label="Reel preview"
                    onLoadedMetadata={(event) =>
                      updateVideoDuration(event.currentTarget)
                    }
                    onDurationChange={(event) =>
                      updateVideoDuration(event.currentTarget)
                    }
                    className={cn(
                      'h-full w-full will-change-transform',
                      coverPreview ? 'object-cover' : 'object-contain'
                    )}
                  />
                  {hasOverlay || hasCaptionOverlay ? (
                    <canvas
                      ref={canvasRef}
                      width={OVERLAY_W}
                      height={OVERLAY_H}
                      aria-hidden
                      className="pointer-events-none absolute inset-0 h-full w-full"
                    />
                  ) : null}
                </div>
              ) : (
                <div className="flex aspect-[9/16] max-h-[300px] w-full flex-col items-center justify-center gap-1.5 rounded-sm bg-neutral-100 px-4 text-center text-neutral-400">
                  <Play className="size-5" aria-hidden />
                  <p className="text-[10.5px] font-medium leading-relaxed">
                    The final reel appears here once you attach a video or add photos.
                  </p>
                </div>
              )}
              {hasNarration ? (
                <audio
                  ref={audioRef}
                  src={narrationUrl ?? undefined}
                  preload="metadata"
                  className="sr-only"
                  aria-label="Narration preview audio"
                />
              ) : null}
            </div>

            {narrationExceedsFootage ? (
              <p
                role="status"
                aria-live="polite"
                className="mt-2 flex items-start gap-2 rounded-md border border-warning/25 bg-warning/10 p-2.5 text-[11px] leading-4 text-neutral-700"
              >
                <TriangleAlert
                  className="mt-0.5 size-4 shrink-0 text-warning"
                  aria-hidden
                />
                <span>
                  Voice-over is {Math.ceil(narrationOverhang)} seconds longer
                  than the {footageType}. Add footage or shorten the voice-over
                  to match.
                </span>
              </p>
            ) : null}

            {narrationStatus ? (
              <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-neutral-500">
                <span role="status" aria-live="polite">
                  {narrationStatus}
                </span>
                {hasNarration ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={stopPreview}
                    className="min-h-11 text-neutral-600"
                  >
                    <Pause className="mr-1.5 size-3.5" aria-hidden />
                    Stop preview
                  </Button>
                ) : null}
              </div>
            ) : null}
            {visiblePreviewError ? (
              <p role="alert" className="mt-2 text-[11px] leading-4 text-red-600">
                {visiblePreviewError}
              </p>
            ) : null}

            <div className="mt-3 flex items-center justify-between border-t border-neutral-100 pt-2 text-[11px] text-neutral-500">
              <span className="flex items-center gap-1.5">
                <FacebookMark className="size-4" />
                Reel
              </span>
              <span>0 comments · 0 shares</span>
            </div>

            <div className="mt-1 grid grid-cols-3 border-t border-neutral-100 pt-1 text-[12px] font-medium text-neutral-500">
              <span className="flex items-center justify-center gap-1.5 py-1.5">
                <ThumbsUp className="size-4" aria-hidden />
                Like
              </span>
              <span className="flex items-center justify-center gap-1.5 py-1.5">
                <MessageCircle className="size-4" aria-hidden />
                Comment
              </span>
              <span className="flex items-center justify-center gap-1.5 py-1.5">
                <Share2 className="size-4" aria-hidden />
                Share
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
