import { createAudioMix } from '@/lib/videos/audio-mix';
import {
  drawNarrationCaptions,
  type NarrationCaptionCue,
  type NarrationCaptionStyleId,
} from '@/lib/narration-captions';
import { drawReelEffect, getReelEffect } from './effects';
import { drawSlideshowFrame } from '@/lib/videos/slideshow-presets';
import {
  computeNarrationPeaks,
  drawNarrationWaveform,
} from '@/lib/videos/waveform';
import { pickMimeType } from './bake';
import {
  DEFAULT_REEL_PHOTO_SECONDS,
  MAX_REEL_SECONDS,
  MIN_REEL_SECONDS,
} from './limits';
import {
  effectRenderer,
  planEffects,
  plannedFrames,
  type PresetValues,
  type ReelAttachment,
} from './presets';

const CANVAS_W = 1080;
const CANVAS_H = 1920;
const FPS = 30;

export type ReelPhotoTiming = {
  duration: number;
  secondsPerPhoto: number;
};

export function planReelPhotoTiming(
  photoCount: number,
  narrationDuration = 0,
): ReelPhotoTiming {
  if (!Number.isInteger(photoCount) || photoCount <= 0) {
    throw new Error('Add at least one photo for the slideshow.');
  }
  const spokenDuration =
    Number.isFinite(narrationDuration) && narrationDuration > 0
      ? narrationDuration
      : 0;
  const duration = spokenDuration
    ? Math.max(MIN_REEL_SECONDS, spokenDuration)
    : Math.max(MIN_REEL_SECONDS, photoCount * DEFAULT_REEL_PHOTO_SECONDS);
  if (duration > MAX_REEL_SECONDS) {
    throw new Error(
      `Facebook reels must be ${MIN_REEL_SECONDS} seconds to ${Math.floor(MAX_REEL_SECONDS / 60)} minutes (this one is ${duration.toFixed(1)}s).`,
    );
  }
  return { duration, secondsPerPhoto: duration / photoCount };
}

export type ReelPhotoFrameOptions = {
  images: HTMLImageElement[];
  time: number;
  duration: number;
  presetId: string;
  loopPhotos: boolean;
  attachments: ReelAttachment[];
  values: Record<string, PresetValues>;
  narrationPeaks?: number[] | null;
  narrationDuration?: number;
  effectId?: string | null;
  captionCues?: NarrationCaptionCue[];
  captionStyleId?: NarrationCaptionStyleId;
};

export function drawReelPhotoFrame(
  context: CanvasRenderingContext2D,
  options: ReelPhotoFrameOptions,
): void {
  const box = { w: CANVAS_W, h: CANVAS_H };
  const effects = planEffects(options.attachments, options.duration, options.values);
  const frames = plannedFrames(effects, options.time);
  let zoom = 1;
  for (const { effect, local } of frames) {
    if (effect.preset.scale) zoom *= effect.preset.scale(local);
  }

  context.clearRect(0, 0, CANVAS_W, CANVAS_H);
  context.fillStyle = '#000000';
  context.fillRect(0, 0, CANVAS_W, CANVAS_H);
  context.save();
  context.translate(CANVAS_W / 2, CANVAS_H / 2);
  context.scale(zoom, zoom);
  context.translate(-CANVAS_W / 2, -CANVAS_H / 2);
  drawSlideshowFrame(
    context,
    options.images,
    options.time,
    options.duration,
    box,
    options.presetId,
    { loop: options.loopPhotos },
  );
  context.restore();

  drawReelEffect(context, options.effectId, options.time);

  if (options.narrationPeaks?.length) {
    drawNarrationWaveform(context, {
      box,
      peaks: options.narrationPeaks,
      elapsed: options.time,
      duration: options.narrationDuration ?? options.duration,
    });
  }

  for (const { effect, local } of frames) {
    const draw = effectRenderer(effect);
    if (!draw) continue;
    context.save();
    draw(context, local, effect.preset.duration, effect.values);
    context.restore();
  }
  if (options.captionCues?.length) {
    drawNarrationCaptions(context, options.captionCues, options.time * 1000, {
      width: CANVAS_W,
      height: CANVAS_H,
      styleId: options.captionStyleId,
    });
  }
}

export async function loadReelPhotoImages(
  sources: string[],
  signal?: AbortSignal,
): Promise<HTMLImageElement[]> {
  return Promise.all(
    sources.map(
      (source) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const image = new window.Image();
          const timer = setTimeout(() => {
            image.onload = null;
            image.onerror = null;
            reject(new Error('A photo could not be loaded for the slideshow.'));
          }, 15_000);
          const abort = () => {
            clearTimeout(timer);
            image.onload = null;
            image.onerror = null;
            reject(new DOMException('Aborted', 'AbortError'));
          };
          image.onload = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            resolve(image);
          };
          image.onerror = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            reject(new Error('A photo could not be loaded for the slideshow.'));
          };
          signal?.addEventListener('abort', abort, { once: true });
          image.src = source;
        }),
    ),
  );
}

export type BakeReelPhotoSlideshowOptions = {
  images: string[];
  narration?: Blob;
  attachments: ReelAttachment[];
  values: Record<string, PresetValues>;
  presetId: string;
  loopPhotos: boolean;
  showWaveform?: boolean;
  effectId?: string | null;
  captionCues?: NarrationCaptionCue[];
  captionStyleId?: NarrationCaptionStyleId;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
};

export async function bakeReelPhotoSlideshow(
  options: BakeReelPhotoSlideshowOptions,
): Promise<Blob> {
  if (!options.images.length) {
    throw new Error('Add at least one photo for the slideshow.');
  }
  if (options.effectId && !getReelEffect(options.effectId)) {
    throw new Error('Unknown reel effect.');
  }
  const mimeType = pickMimeType();
  if (!mimeType || typeof HTMLCanvasElement === 'undefined') {
    throw new Error('This browser cannot record the photo slideshow.');
  }
  const throwIfAborted = () => {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
  };
  throwIfAborted();

  const images = await loadReelPhotoImages(options.images, options.signal);
  throwIfAborted();
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is unavailable.');

  const audioContext = new AudioContext();
  let audioMix: Awaited<ReturnType<typeof createAudioMix>>;
  try {
    audioMix = await createAudioMix(audioContext, {
      narration: options.narration,
    });
    throwIfAborted();
  } catch (error) {
    await audioContext.close().catch(() => {});
    throw error;
  }
  let timing: ReelPhotoTiming;
  try {
    timing = planReelPhotoTiming(images.length, audioMix.duration);
  } catch (error) {
    audioMix.stop();
    await audioContext.close().catch(() => {});
    throw error;
  }
  const narrationPeaks =
    options.showWaveform && audioMix.narrationBuffer
      ? computeNarrationPeaks(audioMix.narrationBuffer)
      : null;

  let stream: MediaStream;
  try {
    stream = canvas.captureStream(FPS);
    for (const track of audioMix.destination.stream.getAudioTracks()) {
      stream.addTrack(track);
    }
  } catch (error) {
    audioMix.stop();
    await audioContext.close().catch(() => {});
    throw error;
  }

  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 8_000_000,
  });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  const finished = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      const container = mimeType.startsWith('video/mp4')
        ? 'video/mp4'
        : 'video/webm';
      resolve(new Blob(chunks, { type: container }));
    };
    recorder.onerror = () => reject(new Error('Recording failed.'));
  });

  const frameOptions: Omit<ReelPhotoFrameOptions, 'time'> = {
    images,
    duration: timing.duration,
    presetId: options.presetId,
    loopPhotos: options.loopPhotos,
    attachments: options.attachments,
    values: options.values,
    narrationPeaks,
    narrationDuration: audioMix.duration,
    effectId: options.effectId,
    captionCues: options.captionCues,
    captionStyleId: options.captionStyleId,
  };
  drawReelPhotoFrame(context, { ...frameOptions, time: 0 });
  recorder.start(250);
  if (options.narration) audioMix.startNarration();
  const startedAt = performance.now();
  const narrationStartedAt = options.narration
    ? audioContext.currentTime
    : null;

  let playbackError: Error | null = null;
  try {
    await new Promise<void>((resolve, reject) => {
      const minFrameMs = 1000 / FPS;
      let lastFrameAt = startedAt;
      let raf = 0;
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        cancelAnimationFrame(raf);
        options.signal?.removeEventListener('abort', onAbort);
        if (
          typeof document !== 'undefined' &&
          typeof document.removeEventListener === 'function'
        ) {
          document.removeEventListener('visibilitychange', onVisibility);
        }
        if (error) reject(error);
        else resolve();
      };
      const onAbort = () => finish(new DOMException('Aborted', 'AbortError'));
      const onVisibility = () => {
        if (document.hidden) {
          finish(new Error('Keep this tab visible while the reel is rendering.'));
        }
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (
        typeof document !== 'undefined' &&
        typeof document.addEventListener === 'function'
      ) {
        document.addEventListener('visibilitychange', onVisibility);
      }
      const tick = () => {
        const now = performance.now();
        const wallElapsed = (now - startedAt) / 1000;
        const narrationElapsed =
          narrationStartedAt === null
            ? 0
            : Math.max(0, audioContext.currentTime - narrationStartedAt);
        const elapsed =
          narrationStartedAt !== null && narrationElapsed < audioMix.duration
            ? narrationElapsed
            : wallElapsed;
        if (now - lastFrameAt >= minFrameMs) {
          do {
            lastFrameAt += minFrameMs;
          } while (now - lastFrameAt >= minFrameMs);
          drawReelPhotoFrame(context, { ...frameOptions, time: elapsed });
          options.onProgress?.(Math.min(1, elapsed / timing.duration));
        }
        if (elapsed >= timing.duration - 0.02) {
          finish();
          return;
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    });
  } catch (error) {
    playbackError =
      error instanceof Error ? error : new Error('The bake was interrupted.');
  }

  if (recorder.state !== 'inactive') recorder.stop();
  let blob: Blob;
  try {
    blob = await finished;
  } finally {
    stream.getTracks().forEach((track) => track.stop());
    audioMix.stop();
    await audioContext.close().catch(() => {});
  }
  if (playbackError) throw playbackError;
  if (blob.size === 0) throw new Error('Recording produced no data.');
  return blob;
}
