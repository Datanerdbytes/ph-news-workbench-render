import { createAudioMix } from '@/lib/videos/audio-mix';
import {
  drawNarrationCaptions,
  type NarrationCaptionCue,
  type NarrationCaptionStyleId,
} from '@/lib/narration-captions';
import { drawReelEffect, getReelEffect } from './effects';
import { MAX_REEL_SECONDS, MIN_REEL_SECONDS } from './limits';
import {
  effectRenderer,
  getPreset,
  planEffects,
  plannedFrames,
  type PlannedEffect,
  type PresetValues,
  type ReelAttachment,
} from '@/lib/reels/presets';

/**
 * Bakes the picked animation presets into reel footage, in the browser.
 *
 * The video plays through once while each frame is drawn onto a 1080×1920
 * canvas — first the cover-cropped footage (scaled by any active camera
 * preset), then each slot attachment's overlay at the current time — so what
 * gets recorded is already the composited reel. The canvas stream is recorded
 * together with the video's audio into H.264 MP4 when the browser can record
 * it (WebM otherwise); finalizeBakedVideo (browser-normalize.ts) then turns
 * the recording into the progressive MP4 the publish route needs.
 */

const CANVAS_W = 1080;
const CANVAS_H = 1920;
const DESIGN_W = 1080;
const DESIGN_H = 1920;

export function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  const candidates = [
    // MP4/H.264 first: the baked reel can then publish straight to Facebook.
    // A WebM bake depends on /api/reels/prepare to transcode, which answers
    // 503 on Vercel — leaving no way to turn the WebM into the MP4 the
    // publish route requires.
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1.4d002a,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

/** Draw the current video frame cover-cropped into the design space, with an optional camera zoom. */
function drawFootage(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  zoom: number
) {
  const vw = video.videoWidth || 9;
  const vh = video.videoHeight || 16;
  const scale = Math.max(DESIGN_W / vw, DESIGN_H / vh) * zoom;
  const dw = vw * scale;
  const dh = vh * scale;
  ctx.drawImage(video, (DESIGN_W - dw) / 2, (DESIGN_H - dh) / 2, dw, dh);
}

export type BakeOptions = {
  /** Blob URL of the (already normalized) source footage. */
  videoUrl: string;
  /** Slot attachments picked in the composer; drawn in the order given. */
  attachments: ReelAttachment[];
  /** Edited text values keyed by preset id. */
  values: Record<string, PresetValues>;
  narration?: Blob;
  originalAudioVolume?: number;
  captionCues?: NarrationCaptionCue[];
  captionStyleId?: NarrationCaptionStyleId;
  effectId?: string | null;
  onProgress?: (fraction: number) => void;
};

/**
 * Draws one composited frame: the footage (with every active camera zoom
 * multiplied in), then each active overlay in attachment order. Looped
 * effects play their cycle again every `duration` seconds, each pass following
 * the previous one, and stop once the closing effect starts. Exported for
 * tests.
 */
export function composeFrame(
  ctx: CanvasRenderingContext2D,
  effects: PlannedEffect[],
  videoTime: number,
  drawFootage: (zoom: number) => void,
  effectId?: string | null,
  effectTime = videoTime,
  captionCues?: NarrationCaptionCue[],
  narrationTime = 0,
  captionStyleId?: NarrationCaptionStyleId,
): void {
  let zoom = 1;
  const frames = plannedFrames(effects, videoTime);
  for (const { effect, local } of frames) {
    if (effect.preset.scale) zoom *= effect.preset.scale(local);
  }
  drawFootage(zoom);
  drawReelEffect(ctx, effectId, effectTime);
  for (const { effect, local } of frames) {
    const draw = effectRenderer(effect);
    if (!draw) continue;
    ctx.save();
    draw(ctx, local, effect.preset.duration, effect.values);
    ctx.restore();
  }
  if (captionCues?.length) {
    drawNarrationCaptions(ctx, captionCues, narrationTime * 1000, {
      width: DESIGN_W,
      height: DESIGN_H,
      styleId: captionStyleId,
    });
  }
}

/**
 * Renders the reel with the picked animations baked in. Resolves with the
 * recorded WebM; throws when the browser cannot record (caller falls back to
 * the original footage).
 */
export async function bakeReelAnimation(options: BakeOptions): Promise<Blob> {
  const {
    videoUrl,
    attachments,
    values,
    narration,
    originalAudioVolume,
    captionCues,
    captionStyleId,
    effectId,
    onProgress,
  } = options;
  const hasNarration = Boolean(narration);
  const hasEffect = Boolean(getReelEffect(effectId));
  const mutesOriginalAudio = originalAudioVolume === 0;
  if (effectId && !hasEffect) {
    throw new Error('Unknown reel effect.');
  }
  // Reject a fully unknown attachment before touching the DOM; planEffects
  // re-filters after metadata once the reel duration is known.
  const usable = attachments.some((attachment) => {
    const preset = getPreset(attachment.presetId);
    return (
      preset &&
      preset.id !== 'none' &&
      (preset.draw || preset.scale) &&
      preset.slots.includes(attachment.slot)
    );
  });
  if (!usable && !hasNarration && !hasEffect && !mutesOriginalAudio) {
    throw new Error('Unknown animation preset.');
  }
  const mimeType = pickMimeType();
  if (!mimeType || typeof HTMLCanvasElement === 'undefined') {
    throw new Error(
      hasNarration || hasEffect || mutesOriginalAudio
        ? 'This browser cannot record the reel.'
        : 'This browser cannot record the animation.',
    );
  }

  const video = document.createElement('video');
  video.src = videoUrl;
  video.playsInline = true;
  video.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error('Could not read the video.'));
  });

  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_W;
  canvas.height = CANVAS_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable.');
  ctx.scale(CANVAS_W / DESIGN_W, CANVAS_H / DESIGN_H);

  const audioCtx = new AudioContext();
  let audioMix: Awaited<ReturnType<typeof createAudioMix>>;
  try {
    audioMix = await createAudioMix(audioCtx, {
      video,
      narration,
      originalVolume: originalAudioVolume,
    });
  } catch (error) {
    await audioCtx.close().catch(() => {});
    video.src = '';
    throw error;
  }

  const sourceDuration =
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  const duration = Math.max(sourceDuration, audioMix.duration);
  if (!sourceDuration) {
    audioMix.stop();
    await audioCtx.close().catch(() => {});
    video.src = '';
    throw new Error('Could not read the reel duration.');
  }
  if (duration < MIN_REEL_SECONDS || duration > MAX_REEL_SECONDS) {
    audioMix.stop();
    await audioCtx.close().catch(() => {});
    video.src = '';
    throw new Error(
      `Facebook reels must be ${MIN_REEL_SECONDS} seconds to ${Math.floor(MAX_REEL_SECONDS / 60)} minutes (this one is ${duration.toFixed(1)}s).`,
    );
  }

  let stream: MediaStream;
  try {
    stream = canvas.captureStream(30);
    for (const track of audioMix.destination.stream.getAudioTracks()) {
      stream.addTrack(track);
    }
  } catch (error) {
    audioMix.stop();
    await audioCtx.close().catch(() => {});
    video.src = '';
    throw error;
  }

  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };

  const finished = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      // Tag the blob with the container we asked the recorder for — callers
      // branch on it (MP4 publishes straight, WebM needs a transcode).
      const container = mimeType.startsWith('video/mp4') ? 'video/mp4' : 'video/webm';
      resolve(new Blob(chunks, { type: container }));
    };
    recorder.onerror = () => reject(new Error('Recording failed.'));
  });

  video.currentTime = 0;
  try {
    await video.play();
  } catch {
    audioMix.stop();
    await audioCtx.close().catch(() => {});
    stream.getTracks().forEach((track) => track.stop());
    video.src = '';
    throw new Error(
      'Playback was blocked, so the reel could not be rendered. Try posting again.',
    );
  }
  recorder.start(250);
  if (hasNarration) audioMix.startNarration();
  const narrationStartedAt = hasNarration ? audioCtx.currentTime : null;

  const effects = planEffects(attachments, sourceDuration, values);

  let playbackError: Error | null = null;
  try {
    await new Promise<void>((resolve, reject) => {
      const fps = 30;
      const minFrameMs = 1000 / fps;
      const start = performance.now();
      let lastFrameTime = start;
      let lastProgressAt = start;
      let lastPlayhead = 0;
      let videoEnded = false;
      let raf = 0;
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        cancelAnimationFrame(raf);
        if (
          typeof document !== 'undefined' &&
          typeof document.removeEventListener === 'function'
        ) {
          document.removeEventListener('visibilitychange', onVisibility);
        }
        if (error) reject(error);
        else resolve();
      };
      const onVisibility = () => {
        if (document.hidden) {
          finish(new Error('Keep this tab visible while the reel is rendering.'));
        }
      };
      if (
        typeof document !== 'undefined' &&
        typeof document.addEventListener === 'function'
      ) {
        document.addEventListener('visibilitychange', onVisibility);
      }
      const narrationElapsed = () =>
        narrationStartedAt === null
          ? 0
          : Math.max(0, audioCtx.currentTime - narrationStartedAt);
      const finishIfReady = () => {
        const sourceFinished =
          videoEnded ||
          (sourceDuration > 0 && video.currentTime >= sourceDuration - 0.05);
        const narrationFinished =
          !hasNarration || narrationElapsed() >= audioMix.duration - 0.02;
        if (sourceFinished && narrationFinished) finish();
      };
      const tick = () => {
        const now = performance.now();
        const playhead = Math.min(video.currentTime, sourceDuration);
        // Draw the frame the element is presenting right now at 30 fps. Never
        // assign video.currentTime here: every seek restarts audio decoding,
        // and the captured soundtrack comes out choppy once Facebook plays it.
        // Advance by a fixed frame step so sub-33ms callbacks keep the remainder.
        if (now - lastFrameTime >= minFrameMs) {
          do {
            lastFrameTime += minFrameMs;
          } while (now - lastFrameTime >= minFrameMs);
          ctx.clearRect(0, 0, DESIGN_W, DESIGN_H);
          composeFrame(
            ctx,
            effects,
            playhead,
            (zoom) => drawFootage(ctx, video, zoom),
            effectId,
            Math.max(playhead, narrationElapsed()),
            captionCues,
            narrationElapsed(),
            captionStyleId,
          );
          const sourceProgress = sourceDuration
            ? Math.min(1, playhead / sourceDuration)
            : 0;
          const narrationProgress = audioMix.duration
            ? Math.min(1, narrationElapsed() / audioMix.duration)
            : 0;
          onProgress?.(Math.max(sourceProgress, narrationProgress));
        }
        finishIfReady();
        if (settled) return;
        // Playback stalls (buffering, a decoding error) would otherwise hang
        // the bake forever now that no seek keeps the playhead moving.
        if (!videoEnded && video.currentTime < sourceDuration - 0.05) {
          if (playhead > lastPlayhead + 0.01) {
            lastPlayhead = playhead;
            lastProgressAt = now;
          } else if (now - lastProgressAt > 15_000) {
            finish(new Error('The video stopped playing during the bake.'));
            return;
          }
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      video.onended = () => {
        videoEnded = true;
        finishIfReady();
      };
      video.onerror = () =>
        finish(new Error('The video stopped playing during the bake.'));
    });
  } catch (error) {
    playbackError =
      error instanceof Error ? error : new Error('The bake was interrupted.');
  }

  video.pause();
  if (recorder.state !== 'inactive') recorder.stop();
  let blob: Blob;
  try {
    blob = await finished;
  } finally {
    stream.getTracks().forEach((track) => track.stop());
    audioMix.stop();
    await audioCtx.close().catch(() => {});
    video.src = '';
  }
  if (playbackError) throw playbackError;
  if (blob.size === 0) throw new Error('Recording produced no data.');
  return blob;
}
