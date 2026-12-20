import { pickMimeType } from '@/lib/reels/bake';
import { finalizeBakedVideo } from '@/lib/reels/browser-normalize';
import {
  createAudioMix,
  MAX_NARRATED_SECONDS,
  type AudioMix,
} from './audio-mix';
import {
  drawAvatarVideo,
  loadAvatarVideo,
  type LoadedAvatarVideo,
} from './avatar-video';
import {
  DEFAULT_AVATAR_PLACEMENT,
  type AvatarPlacement,
  type VideoPlacement,
} from './composition';
import { ASPECT_RATIO_PRESETS, type VideoFrame } from './frame';
import {
  captionFontSize,
  drawNarrationCaptions,
  type NarrationCaptionCue,
  type NarrationCaptionStyleId,
} from '@/lib/narration-captions';
import {
  getVideoPreset,
  planVideoEffects,
  plannedVideoFrames,
  videoEffectRenderer,
  type AnimationBox,
  type PlannedVideoEffect,
  type PresetValues,
  type VideoAttachment,
} from './presets';
import {
  aRollPlacement,
  activeAvatarClipAt,
  activeBRollAt,
  activeBRollsAt,
  activeImagesAt,
  activeTextsAt,
  avatarSourceTimeAt,
  bRollPlacement,
  bRollSourceTime,
  imagePlacement,
  resolveAvatarClips,
  resolveSegments,
  resolveTrackOrder,
  segmentAtTimelineTime,
  sourceToTimeline,
  timelineToSource,
  type ARollSegment,
  type AvatarClip,
  type BRollClip,
  type EditorTimeline,
  type ImageClip,
  type TextOverlay,
} from './edits';

/**
 * Bakes video overlays into footage, in the browser, at the requested aspect
 * ratio.
 *
 * The video plays through once while each frame is composited onto a
 * source-aspect canvas (longest side capped at 1920) or a cover-cropped 16:9
 * canvas: footage, any camera zoom, then every attached overlay. The canvas
 * stream is recorded together with the video's audio, and the caller finalizes
 * the recording with finalizeBakedVideo (browser-normalize.ts) before publishing.
 */

const MAX_SIDE = 1920;

/** Output canvas size for source footage, keeping aspect and even dimensions. */
export function outputSize(vw: number, vh: number, maxSide = MAX_SIDE) {
  const width = Number.isFinite(vw) && vw > 0 ? vw : 1920;
  const height = Number.isFinite(vh) && vh > 0 ? vh : 1080;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return { w: even(width * scale), h: even(height * scale) };
}

export function widescreenSize(maxSide = MAX_SIDE) {
  return outputSize(1920, 1080, maxSide);
}

/**
 * Resolve the output canvas size from an optional explicit frame preset.
 * When a preset is given, its exact social dimensions (e.g. 1080x1920 for
 * 9:16) win over the source aspect; otherwise the source size is preserved
 * (capped at maxSide). This is the export-parity half of Phase 3.
 */
export function bakeOutputSize(
  frame: { presetId: string } | undefined,
  vw: number,
  vh: number,
  maxSide = MAX_SIDE,
): { w: number; h: number } {
  if (frame) {
    const preset = ASPECT_RATIO_PRESETS.find((p) => p.id === frame.presetId);
    if (preset) {
      const scale = Math.min(1, maxSide / Math.max(preset.width, preset.height));
      const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
      return { w: even(preset.width * scale), h: even(preset.height * scale) };
    }
  }
  return outputSize(vw, vh, maxSide);
}

/** Draw the current video frame cover-cropped into the output box. */
function drawFootage(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  box: AnimationBox,
  zoom: number,
  contain = false
) {
  const vw = video.videoWidth || 16;
  const vh = video.videoHeight || 9;
  // Contain letterboxes the footage inside the box; cover crops it to fill.
  const scale = (contain ? Math.min(box.w / vw, box.h / vh) : Math.max(box.w / vw, box.h / vh)) * zoom;
  const dw = vw * scale;
  const dh = vh * scale;
  ctx.drawImage(video, (box.w - dw) / 2, (box.h - dh) / 2, dw, dh);
}

/** Draw a source inside a normalized rectangle without changing its aspect. */
export function drawPlacedVideo(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  placement: VideoPlacement,
  box: AnimationBox,
  fit: "contain" | "cover" = "contain",
  zoom = 1,
): void {
  const dw = placement.width * box.w;
  const dh = placement.height * box.h;
  const dx = (placement.x - placement.width / 2) * box.w;
  const dy = (placement.y - placement.height / 2) * box.h;
  const vw = video.videoWidth || 16;
  const vh = video.videoHeight || 9;
  const scale = (fit === "contain" ? Math.min(dw / vw, dh / vh) : Math.max(dw / vw, dh / vh)) * zoom;
  const sw = vw * scale;
  const sh = vh * scale;
  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.drawImage(video, dx + (dw - sw) / 2, dy + (dh - sh) / 2, sw, sh);
  ctx.restore();
}

/**
 * Draw a B-roll clip into its picture-in-picture rectangle: the clip covers
 * its placement box (mirroring the preview's object-cover). Legacy clips
 * without geometry still cover the entire frame, so old timelines bake
 * identically to before.
 */
export function drawPlacedBRoll(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  // Only the placement fields are read, so file-backed avatar clips (which
  // carry B-roll placement) draw through the same helper.
  clip: Pick<BRollClip, 'x' | 'y' | 'width' | 'height'>,
  box: AnimationBox,
): void {
  const placement = bRollPlacement(clip);
  if (placement.width >= 1 && placement.height >= 1) {
    drawFootage(ctx, video, box, 1);
    return;
  }
  const dw = placement.width * box.w;
  const dh = placement.height * box.h;
  const dx = (placement.x - placement.width / 2) * box.w;
  const dy = (placement.y - placement.height / 2) * box.h;
  const vw = video.videoWidth || 16;
  const vh = video.videoHeight || 9;
  const scale = Math.max(dw / vw, dh / vh);
  const sw = vw * scale;
  const sh = vh * scale;
  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.drawImage(video, dx + (dw - sw) / 2, dy + (dh - sh) / 2, sw, sh);
  ctx.restore();
}

/**
 * Draw an image clip into its placement rect, cover-cropped like the B-roll
 * PiP layers. A clip without geometry covers the whole frame — that is also
 * how background images render (full-bleed behind the A-roll).
 */
export function drawPlacedImage(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  clip: ImageClip,
  box: AnimationBox,
): void {
  const placement = imagePlacement(clip);
  const iw = image.naturalWidth || 16;
  const ih = image.naturalHeight || 9;
  if (placement.width >= 1 && placement.height >= 1) {
    const scale = Math.max(box.w / iw, box.h / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.drawImage(image, (box.w - dw) / 2, (box.h - dh) / 2, dw, dh);
    return;
  }
  const dw = placement.width * box.w;
  const dh = placement.height * box.h;
  const dx = (placement.x - placement.width / 2) * box.w;
  const dy = (placement.y - placement.height / 2) * box.h;
  const scale = Math.max(dw / iw, dh / ih);
  const sw = iw * scale;
  const sh = ih * scale;
  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.drawImage(image, dx + (dw - sw) / 2, dy + (dh - sh) / 2, sw, sh);
  ctx.restore();
}

export type BakeVideoOptions = {
  /** Blob URL of the source footage. */
  videoUrl: string;
  attachments: VideoAttachment[];
  values: Record<string, PresetValues>;
  onProgress?: (fraction: number) => void;
  /** Longest output side; defaults to 1920. */
  maxSide?: number;
  /**
   * MediaRecorder video bitrate, bits/sec; defaults to 8 Mbps (publish
   * quality). Download/export callers pass a lower rate so a one-minute
   * file stays a reasonable size (~8 Mbps is ~60 MB/min before audio).
   */
  videoBitrate?: number;
  aspectRatio?: 'source' | '16:9';
  /**
   * Explicit output frame (Phase 3): preset dimensions + fit. When present it
   * overrides aspectRatio for the canvas size and drawFootage's fit/fill
   * behavior, so the exported MP4 matches the editor's preview frame.
   */
  frame?: VideoFrame;
  /** Generated speech mixed at full volume over the footage. */
  narration?: Blob;
  /** Timed narration words drawn after the footage overlays. */
  captionCues?: NarrationCaptionCue[];
  captionStyleId?: NarrationCaptionStyleId;
  /** Subtitle size multiplier relative to the default 3.5% frame width. */
  captionFontScale?: number;
  /** Original footage volume while narration or an avatar is present. */
  originalAudioVolume?: number;
  /** Managed avatar MP4 composited above the footage. */
  avatarUrl?: string;
  avatarPlacement?: AvatarPlacement;
  /**
   * Optional multi-track timeline (A-roll trim + B-roll + timed texts). When
   * absent the bake behaves exactly as the single-source path. B-roll covers
   * the frame visually during its window — A-roll audio keeps playing — and
   * timed texts are drawn after footage but before the avatar.
   */
  timeline?: EditorTimeline;
};

/**
 * Draws one timed text overlay: centered at (x*w, y*h), sized relative to the
 * frame width, with a dark stroke + soft shadow so it stays legible over
 * arbitrary footage. Exported for tests.
 */
export function drawText(
  ctx: CanvasRenderingContext2D,
  overlay: TextOverlay,
  box: AnimationBox,
): void {
  const fontSize = Math.max(1, Math.round(box.w * overlay.fontScale));
  const cx = overlay.x * box.w;
  const cy = overlay.y * box.h;
  const fontFamily = overlay.fontFamily ?? 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  ctx.save();
  ctx.font = `600 ${fontSize}px ${fontFamily}`;
  ctx.textAlign = overlay.align ?? 'center';
  ctx.textBaseline = 'middle';
  // Soft drop shadow first, then a dark stroke for edges, then the fill.
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = Math.max(2, Math.round(fontSize * 0.12));
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(1, Math.round(fontSize * 0.04));
  ctx.lineWidth = Math.max(2, Math.round(fontSize * 0.08));
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(0,0,0,0.85)';
  // Optional background box behind the text.
  if (overlay.backgroundColor) {
    const metrics = ctx.measureText(overlay.text);
    const padding = Math.round(fontSize * 0.2);
    const textWidth = metrics.width;
    const boxW = textWidth + padding * 2;
    const boxH = fontSize + padding * 2;
    const align = overlay.align ?? 'center';
    const boxX = align === 'left' ? cx - padding : align === 'right' ? cx - textWidth - padding : cx - textWidth / 2 - padding;
    ctx.save();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = overlay.backgroundColor;
    ctx.fillRect(boxX, cy - boxH / 2, boxW, boxH);
    ctx.restore();
  }
  if (ctx.strokeText) ctx.strokeText(overlay.text, cx, cy);
  ctx.fillStyle = overlay.color;
  ctx.fillText(overlay.text, cx, cy);
  ctx.restore();
}

/**
 * Loads a hidden, muted <video> for one b-roll clip and waits for metadata.
 *
 * The bake MUST NOT depend on the editor-owned `clip.previewUrl` — the editor
 * revokes it when a clip is removed or the controls unmount, which would
 * otherwise leave the bake with a dead blob: URL by publish time. Instead we
 * create our own object URL from `clip.file` and hand the owned URL back so
 * the caller can revoke exactly what we created during cleanup. We never
 * revoke `clip.previewUrl`.
 */
async function loadBRollVideo(
  clip: BRollClip,
): Promise<{ element: HTMLVideoElement; ownedUrl: string }> {
  if (!(clip.file instanceof Blob)) {
    throw new Error('Could not read a b-roll clip.');
  }
  const ownedUrl = URL.createObjectURL(clip.file);
  const el = document.createElement('video');
  el.src = ownedUrl;
  el.playsInline = true;
  el.preload = 'auto';
  // B-roll audio enters the mix (see createAudioMix call) unless the clip
  // is explicitly muted in the editor.
  el.muted = clip.muted ?? false;
  if (el.muted) el.setAttribute('muted', '');
  el.setAttribute('playsinline', '');
  try {
    await new Promise<void>((resolve, reject) => {
      el.onloadedmetadata = () => resolve();
      el.onerror = () => reject(new Error('Could not read a b-roll clip.'));
    });
  } catch (error) {
    // Release our own URL immediately on failure so a failed load doesn't
    // leak; the caller only has to clean up successfully loaded clips.
    el.onloadedmetadata = null;
    el.onerror = null;
    el.pause();
    el.removeAttribute('src');
    el.load();
    URL.revokeObjectURL(ownedUrl);
    throw error;
  }
  return { element: el, ownedUrl };
}

/**
 * Loads a hidden <img> for one image clip, mirroring loadBRollVideo's
 * ownership rules: the bake creates its own object URL from `clip.file`
 * (never the editor-owned previewUrl) and hands it back for revocation.
 */
async function loadImageClip(
  clip: ImageClip,
): Promise<{ element: HTMLImageElement; ownedUrl: string }> {
  if (!(clip.file instanceof Blob)) {
    throw new Error('Could not read an image clip.');
  }
  const ownedUrl = URL.createObjectURL(clip.file);
  const el = document.createElement('img');
  el.src = ownedUrl;
  try {
    await new Promise<void>((resolve, reject) => {
      if (el.complete && el.naturalWidth > 0) {
        resolve();
        return;
      }
      el.onload = () => resolve();
      el.onerror = () => reject(new Error('Could not read an image clip.'));
    });
  } catch (error) {
    el.onload = null;
    el.onerror = null;
    el.removeAttribute('src');
    URL.revokeObjectURL(ownedUrl);
    throw error;
  }
  return { element: el, ownedUrl };
}

/**
 * The clock captions are drawn against during a bake. With an avatar (and
 * no narration), the avatar element's playhead is the clock its recorded
 * audio runs on, so captions must follow it — the timeline/wall clock
 * races ahead during any element stall and permanently offsets captions.
 * Narration keeps its own audio clock via the timeline time; without an
 * avatar the timeline time is the only clock there is.
 */
export function bakeCaptionTimeSeconds(input: {
  hasNarration: boolean;
  avatarPlayhead: number | null;
  timelineTime: number;
}): number {
  return !input.hasNarration && input.avatarPlayhead !== null
    ? input.avatarPlayhead
    : input.timelineTime;
}

/**
 * Draws one composited frame: footage (with every active camera zoom
 * multiplied in), then each active overlay in attachment order. Exported for
 * tests.
 */
export function composeVideoFrame(
  ctx: CanvasRenderingContext2D,
  effects: PlannedVideoEffect[],
  videoTime: number,
  draw: (zoom: number) => void,
  box: AnimationBox,
  captionCues?: NarrationCaptionCue[],
  narrationTime = 0,
  captionStyleId?: NarrationCaptionStyleId,
  captionFontScale?: number,
): void {
  let zoom = 1;
  const frames = plannedVideoFrames(effects, videoTime);
  for (const { effect, local } of frames) {
    if (effect.preset.scale) zoom *= effect.preset.scale(local);
  }
  draw(zoom);
  for (const { effect, local } of frames) {
    const render = videoEffectRenderer(effect);
    if (!render) continue;
    ctx.save();
    render(ctx, local, effect.preset.duration, effect.values, box);
    ctx.restore();
  }
  if (captionCues?.length) {
    ctx.save();
    drawNarrationCaptions(ctx, captionCues, narrationTime * 1000, {
      width: box.w,
      height: box.h,
      fontSize: captionFontSize(box.w, captionFontScale),
      styleId: captionStyleId,
    });
    ctx.restore();
  }
}

/**
 * Renders the video with the picked animations baked in. Resolves with the
 * recording (MP4 where the browser supports it, WebM otherwise); throws when
 * the browser cannot record.
 */
export async function bakeVideoAnimation(
  options: BakeVideoOptions
): Promise<Blob> {
  const {
    videoUrl,
    attachments,
    values,
    onProgress,
    maxSide,
    aspectRatio = 'source',
    frame,
    narration,
    captionCues,
    captionStyleId,
    captionFontScale,
    originalAudioVolume,
    avatarUrl,
    avatarPlacement = DEFAULT_AVATAR_PLACEMENT,
    timeline,
  } = options;
  const hasAvatar = Boolean(avatarUrl);
  const hasNarration = Boolean(narration);
  // A muted A-roll silences the footage even when the caller allows it.
  const effectiveOriginalVolume = timeline?.aRoll.muted
    ? 0
    : originalAudioVolume;
  const mutesOriginalAudio = effectiveOriginalVolume === 0;
  if (hasAvatar && hasNarration) {
    throw new Error('Choose either a voice-over or an avatar video for the bake.');
  }
  if (captionCues?.length && !hasNarration && !hasAvatar) {
    throw new Error('Generate a voice-over before adding animated subtitles.');
  }
  const usable = attachments.some((attachment) => {
    const preset = getVideoPreset(attachment.presetId);
    return (
      preset &&
      preset.id !== 'none' &&
      (preset.draw || preset.scale) &&
      preset.slots.includes(attachment.slot)
    );
  });
  const trim = timeline?.aRoll.trim ?? null;
  const hasSegments = Boolean(timeline?.aRoll.segments?.length);
  const hasTimeline = Boolean(
    timeline &&
      (trim ||
        hasSegments ||
        timeline.bRoll.length ||
        timeline.texts.length ||
        timeline.aRoll.width !== undefined ||
        timeline.avatarClips !== undefined),
  );
  if (!usable && !hasNarration && !hasAvatar && !mutesOriginalAudio && !hasTimeline && !frame) {
    throw new Error('Unknown animation preset.');
  }

  const mimeType = pickMimeType();
  if (!mimeType || typeof HTMLCanvasElement === 'undefined') {
    throw new Error(
      hasAvatar
        ? 'This browser cannot record the avatar composite.'
        : hasNarration
          ? 'This browser cannot record the voice-over.'
          : 'This browser cannot record the animation.'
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

  let loadedAvatar: LoadedAvatarVideo | undefined;
  if (avatarUrl) {
    try {
      loadedAvatar = await loadAvatarVideo(avatarUrl);
    } catch (error) {
      video.src = '';
      throw error;
    }
  }
  const avatar = loadedAvatar?.video;
  const avatarDuration =
    avatar && Number.isFinite(avatar.duration) && avatar.duration > 0
      ? avatar.duration
      : 0;
  // Placed avatar clips (drag/trim/split in the editor): resolved against
  // the avatar source so playback below can seek/pause per clip window.
  // No stored clips = the legacy implicit full-length clip. File-backed
  // clips keep their own media and are never clamped to this duration.
  // Resolved even without an avatar element: file-backed clips carry their
  // own media and bake like B-roll, while shared-source clips clamp away
  // when there is no avatar source to play them from.
  const avatarClips: AvatarClip[] = resolveAvatarClips(
    timeline ?? {},
    avatarDuration,
  );
  // Legacy bakes (no stored clips) wait for the avatar's ended event; only
  // explicitly placed clips may finish by timeline position, because an
  // element paused in a trailing gap never fires ended.
  const avatarClipsExplicit = timeline?.avatarClips !== undefined;
  const avatarTail = avatarClips.reduce(
    (max, clip) => Math.max(max, clip.timelineStartSec + clip.durationSec),
    0,
  );
  // Clips playing the shared avatar element vs. cross-lane file-backed
  // clips playing their own media (loaded like B-roll below).
  const sharedAvatarClips = avatarClips.filter((clip) => !clip.file);
  const fileAvatarClips = avatarClips.filter((clip) => clip.file && clip.previewUrl);
  // The avatar only starts at take-off when a clip covers timeline 0;
  // otherwise the tick loop starts it when its first window opens.
  const avatarActiveAtStart = Boolean(
    avatar && activeAvatarClipAt(sharedAvatarClips, 0),
  );
  // Preload one hidden <video> per file-backed avatar clip (cross-lane
  // B-roll pieces on the Avatar lane), with bake-owned object URLs from
  // clip.file — same ownership rules as B-roll below.
  const avatarFileVideos = new Map<AvatarClip, HTMLVideoElement>();
  const avatarFileOwnedUrls = new Map<AvatarClip, string>();
  const releaseAvatarFileVideos = () => {
    for (const [clip, el] of avatarFileVideos) {
      el.onloadedmetadata = null;
      el.onerror = null;
      el.pause();
      el.removeAttribute('src');
      el.load();
      const owned = avatarFileOwnedUrls.get(clip);
      if (owned) URL.revokeObjectURL(owned);
    }
    avatarFileVideos.clear();
    avatarFileOwnedUrls.clear();
  };
  if (fileAvatarClips.length) {
    try {
      for (const clip of fileAvatarClips) {
        const { element, ownedUrl } = await loadBRollVideo({
          ...clip,
          file: clip.file!,
          previewUrl: clip.previewUrl!,
        });
        avatarFileVideos.set(clip, element);
        avatarFileOwnedUrls.set(clip, ownedUrl);
      }
    } catch (error) {
      releaseAvatarFileVideos();
      video.src = '';
      releaseAvatarFileVideos(); loadedAvatar?.release();
      throw error;
    }
  }
  // Preload one hidden <video> per b-roll clip. Unmuted clips feed the
  // audio mix below; muted clips stay visual-only.
  // Each clip gets a bake-owned object URL from clip.file (NOT the editor-
  // owned previewUrl, which the editor may have already revoked); the owned
  // URLs are tracked so cleanup can revoke exactly what we created.
  const bRollVideos = new Map<BRollClip, HTMLVideoElement>();
  const bRollOwnedUrls = new Map<BRollClip, string>();
  if (timeline?.bRoll.length) {
    try {
      for (const clip of timeline.bRoll) {
        const { element, ownedUrl } = await loadBRollVideo(clip);
        bRollVideos.set(clip, element);
        bRollOwnedUrls.set(clip, ownedUrl);
      }
    } catch (error) {
      // Release any already-loaded clips and revoke only the URLs we created.
      for (const [clip, el] of bRollVideos) {
        el.onloadedmetadata = null;
        el.onerror = null;
        el.pause();
        el.removeAttribute('src');
        el.load();
        const owned = bRollOwnedUrls.get(clip);
        if (owned) URL.revokeObjectURL(owned);
      }
      bRollVideos.clear();
      bRollOwnedUrls.clear();
      video.src = '';
      throw error;
    }
  }
  // Preload one hidden <img> per image clip, with bake-owned object URLs
  // (same ownership rule as B-roll: never revoke the editor's previewUrl).
  const imageElements = new Map<ImageClip, HTMLImageElement>();
  const imageOwnedUrls = new Map<ImageClip, string>();
  if (timeline?.images?.length) {
    try {
      for (const clip of timeline.images) {
        const { element, ownedUrl } = await loadImageClip(clip);
        imageElements.set(clip, element);
        imageOwnedUrls.set(clip, ownedUrl);
      }
    } catch (error) {
      for (const [clip, el] of imageElements) {
        el.removeAttribute('src');
        const owned = imageOwnedUrls.get(clip);
        if (owned) URL.revokeObjectURL(owned);
      }
      imageElements.clear();
      imageOwnedUrls.clear();
      for (const [clip, el] of bRollVideos) {
        el.onloadedmetadata = null;
        el.onerror = null;
        el.pause();
        el.removeAttribute('src');
        el.load();
        const owned = bRollOwnedUrls.get(clip);
        if (owned) URL.revokeObjectURL(owned);
      }
      bRollVideos.clear();
      bRollOwnedUrls.clear();
      video.src = '';
      throw error;
    }
  }
  const box = frame
    ? bakeOutputSize(frame, video.videoWidth, video.videoHeight, maxSide)
    : aspectRatio === '16:9'
      ? widescreenSize(maxSide)
      : outputSize(video.videoWidth, video.videoHeight, maxSide);
  // Fit letterboxes (contain) inside the frame; fill crops to cover it.
  const contain = frame?.fit === 'fit';
  const canvas = document.createElement('canvas');
  canvas.width = box.w;
  canvas.height = box.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    releaseAvatarFileVideos(); loadedAvatar?.release();
    video.src = '';
    throw new Error('Canvas is unavailable.');
  }
  const drawARoll = (zoom: number) => {
    if (timeline?.aRoll.width !== undefined) {
      drawPlacedVideo(ctx, video, aRollPlacement(timeline.aRoll), box, contain ? "contain" : "cover", zoom);
    } else {
      drawFootage(ctx, video, box, zoom, contain);
    }
  };

  const audioCtx = new AudioContext();
  let audioMix: AudioMix;
  try {
    audioMix = await createAudioMix(audioCtx, {
      video,
      avatar,
      bRoll: [
        ...[...bRollVideos]
          .filter(([clip]) => !clip.muted)
          .map(([, element]) => element),
        // File-backed avatar clips mix like B-roll audio while they play.
        ...[...avatarFileVideos]
          .filter(([clip]) => !clip.muted)
          .map(([, element]) => element),
      ],
      narration,
      originalVolume: effectiveOriginalVolume,
    });
  } catch (error) {
    releaseAvatarFileVideos(); loadedAvatar?.release();
    video.src = '';
    await audioCtx.close().catch(() => {});
    throw error;
  }
  const videoDuration =
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  // (Avatar clips/duration are resolved right after the avatar element
  // loads, above, so file-backed clips can preload before the audio mix.)
  // Canonical ordered A-roll segments: a legacy single trim resolves to one
  // segment, an untouched clip to the full source. All playback below maps
  // through these so split/reordered segments bake correctly.
  const segments: ARollSegment[] = timeline
    ? resolveSegments(timeline.aRoll, videoDuration)
    : [{ id: 'full', startSec: 0, endSec: videoDuration }];
  // The rendered length on the A-roll timeline: the sum of kept segment
  // durations. Text/b-roll windows live in these compacted coordinates.
  let segmentTotal = 0;
  for (const segment of segments) segmentTotal += Math.max(0, segment.endSec - segment.startSec);
  const timelineSourceDuration = segmentTotal || videoDuration;
  const bRollTail =
    timeline?.bRoll.reduce(
      (max, clip) => Math.max(max, clip.timelineStartSec + clip.durationSec),
      0,
    ) ?? 0;
  const textTail =
    timeline?.texts.reduce((max, overlay) => Math.max(max, overlay.endSec), 0) ?? 0;
  const renderDuration = Math.max(
    timelineSourceDuration,
    audioMix.duration,
    bRollTail,
    textTail,
    avatarTail,
  );
  if ((hasNarration || hasAvatar) && renderDuration > MAX_NARRATED_SECONDS) {
    audioMix.stop();
    releaseAvatarFileVideos(); loadedAvatar?.release();
    video.src = '';
    await audioCtx.close().catch(() => {});
    throw new Error(
      hasAvatar
        ? 'Avatar composite videos are limited to 10 minutes.'
        : 'Narrated videos are limited to 10 minutes.',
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
    releaseAvatarFileVideos(); loadedAvatar?.release();
    video.src = '';
    await audioCtx.close().catch(() => {});
    throw error;
  }

  try {
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: options.videoBitrate ?? 8_000_000,
      audioBitsPerSecond: 128_000,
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

    video.currentTime = 0;
    // Open the take at the first kept segment's source start, so the recording
    // opens on the first kept frame and the audio (captured from this same
    // element) begins there too. For a legacy trim this is trim.startSec.
    if (hasTimeline) video.currentTime = segments[0]?.startSec ?? 0;
    for (const clip of timeline?.bRoll ?? []) {
      const el = bRollVideos.get(clip);
      if (!el) continue;
      el.currentTime = clip.sourceStartSec;
      el.pause();
    }
    if (avatar) avatar.currentTime = sharedAvatarClips[0]?.sourceStartSec ?? 0;
    for (const [clip, el] of avatarFileVideos) {
      el.currentTime = clip.sourceStartSec;
      el.pause();
    }
    // Check before attaching playback handlers: the tab can already be hidden
    // when the take starts, and no visibilitychange event will fire for it.
    if (document.hidden) {
      throw new Error(
        hasAvatar
          ? 'The tab was hidden, so the avatar composite bake was stopped.'
          : hasNarration
            ? 'The tab was hidden, so the voice-over bake was stopped.'
            : 'The tab was hidden, so the animation bake was stopped.'
      );
    }

    // Effects are planned against the trimmed length so camera moves and
    // slot-relative overlays land on the visible portion of the clip.
    const effects = planVideoEffects(attachments, timelineSourceDuration, values);
    // The A-roll element plays the kept segments in order; the timeline clock
    // is the compacted sum of kept segments. videoTime passed to compose is
    // always in that compacted timeline space, so effect/text/b-roll windows
    // line up with the edited sequence.
    // Source-clock at which the A-roll element stops feeding frames: the end
    // of the last kept segment.
    const lastSegment = segments[segments.length - 1];
    const aRollSourceStop = lastSegment
      ? Math.min(lastSegment.endSec, videoDuration || lastSegment.endSec)
      : videoDuration;
    // Tail: a b-roll or text window may run past the A-roll end. We keep
    // drawing until the later of (a-roll timeline end, last b-roll/text end)
    // — using the renderDuration computed above, which already includes them.
    const holdForAudio = audioMix.duration > timelineSourceDuration;
    // The timeline is anchored to the first play() that reports playback has
    // started. Starting the render loop before either promise settles keeps
    // the canvas fed while the two elements race to begin.
    let playbackStartedAt: number | null = null;
    let narrationStartedAt: number | null = null;
    // Narration drives captions and overlays from one clock. The source audio
    // is captured from the same media element that draws the footage, so a
    // buffering pause freezes overlays alongside it instead of letting words
    // run ahead on a wall clock.
    const narrationElapsed = () =>
      narrationStartedAt === null
        ? 0
        : Math.max(0, audioCtx.currentTime - narrationStartedAt);
    const renderControl: { stop: ((error: Error) => void) | null } = {
      stop: null,
    };

    recorder.start(250);

    // Draw while the play() promises settle. They resolve independently, and
    // an avatar that starts first would otherwise advance before the first
    // frame is captured, dropping its opening seconds from the composite.
    const rendered = new Promise<void>((resolve, reject) => {
      const fps = 30;
      const minFrameMs = 1000 / fps;
      const loopStartedAt = performance.now();
      let lastFrameTime = loopStartedAt;
      let lastProgressAt = loopStartedAt;
      let lastAvatarProgressAt = loopStartedAt;
      let lastPlayhead = 0;
      let lastAvatarPlayhead = 0;
      // Latest timeline time the tick loop composited; finishIfReady (also
      // called from element ended handlers) reads it to tell whether every
      // avatar clip window has been rendered yet.
      let lastTimelineTime = 0;
      // Per-portion mute automation is only engaged when a segment or a
      // shared-source avatar clip is muted; otherwise the legacy
      // duck/restore ramps run untouched.
      const dynamicGain =
        segments.some((segment) => segment.muted) ||
        sharedAvatarClips.some((clip) => clip.muted);
      let lastDesiredOriginal: number | null = null;
      let lastDesiredAvatar: number | null = null;
      let videoEnded = false;
      // The avatar can finish before its listener is installed when the
      // footage's play() resolves later.
      let avatarEnded = avatar?.ended ?? false;
      // The clip that was active when the element fired ended. That same
      // clip stays done (its source is exhausted); only a *later* clip
      // replaying earlier source re-arms playback.
      let avatarEndedClipId: string | null = null;
      let raf = 0;
      let settled = false;
      function finish(error?: Error) {
        if (settled) return;
        settled = true;
        cancelAnimationFrame(raf);
        document.removeEventListener('visibilitychange', onVisibility);
        if (error) reject(error);
        else resolve();
      }
      renderControl.stop = finish;
      function finishIfReady() {
        const elapsed =
          playbackStartedAt === null
            ? 0
            : (performance.now() - playbackStartedAt) / 1000;
        // A b-roll/text tail outlives the A-roll. Once the last kept segment
        // has ended, keep rendering on the wall clock until the full timeline
        // extent has been captured instead of cutting the tail off.
        const aRollDone = hasTimeline
          ? videoEnded || video.currentTime >= aRollSourceStop - 0.02
          : videoEnded;
        // A voice-over that ends before the footage must not truncate the
        // video: narration done AND footage done are both required (mirrors
        // the reels bake's sourceFinished && narrationFinished). Otherwise a
        // 10s voice-over over a 30s clip would publish a 10s video. When the
        // render extends past the A-roll (longer narration or a b-roll/text
        // tail), the wall clock must also reach that full extent.
        const narrationDone =
          narrationElapsed() >= audioMix.duration - 0.02;
        const timelineDone = hasNarration
          ? narrationDone &&
            aRollDone &&
            (renderDuration > timelineSourceDuration
              ? elapsed >= renderDuration - 0.02
              : true)
          : holdForAudio
            ? elapsed >= renderDuration - 0.02
            : renderDuration > timelineSourceDuration
              ? aRollDone && elapsed >= renderDuration - 0.02
              : aRollDone;
        // The avatar is done when its element ended, when it has no clips,
        // or once the composited timeline has passed the last clip window
        // (an element paused in a trailing gap never fires `ended`).
        const avatarDone =
          !avatar ||
          avatarClips.length === 0 ||
          avatarEnded ||
          (avatarClipsExplicit && lastTimelineTime >= avatarTail - 0.02);
        if (timelineDone && avatarDone) finish();
      }
      function onVisibility() {
        if (document.hidden) {
          finish(
            new Error(
              hasAvatar
                ? 'The tab was hidden, so the avatar composite bake was stopped.'
                : hasNarration
                  ? 'The tab was hidden, so the voice-over bake was stopped.'
                  : 'The tab was hidden, so the animation bake was stopped.'
            )
          );
        }
      }
      const tick = () => {
        const now = performance.now();
        // Raw source playhead clamped into the kept span; the timeline clock is
        // the inverse segment mapping of that source position.
        const sourceNow = videoEnded
          ? aRollSourceStop
          : Math.min(
              Math.max(segments[0]?.startSec ?? 0, video.currentTime),
              Math.min(aRollSourceStop, videoDuration || aRollSourceStop),
            );
        const playhead = sourceToTimeline(segments, sourceNow);
        const avatarPlayhead =
          avatar && !avatarEnded
            ? Math.min(avatar.currentTime, avatarDuration || avatar.currentTime)
            : avatarDuration;
        const elapsed =
          playbackStartedAt === null
            ? 0
            : (now - playbackStartedAt) / 1000;
        const aRollReachedEnd =
          videoEnded || sourceNow >= aRollSourceStop - 0.02;
        // Timeline time in compacted segment coordinates. With a narration or
        // an audio/b-roll tail the wall clock drives the tail past the A-roll
        // end; otherwise the segment-mapped playhead is the timeline clock.
        const timelineTime =
          hasNarration
            ? narrationElapsed()
            : holdForAudio
              ? elapsed
              : renderDuration > timelineSourceDuration && aRollReachedEnd
                ? Math.min(elapsed, renderDuration)
                : playhead;
        lastTimelineTime = timelineTime;
        // Avatar clip window at this timeline time (null in a gap and past
        // the last clip). Drives playback control, drawing, and the stall
        // guard below, so a paused avatar in a gap is never a "stall".
        const rawAvatarActiveClip = avatar
          ? activeAvatarClipAt(sharedAvatarClips, timelineTime)
          : null;
        // A clip whose source already ended stays inactive until a
        // different clip window opens (handled by the re-arm below).
        const avatarActiveClip =
          rawAvatarActiveClip && avatarEnded && rawAvatarActiveClip.id === avatarEndedClipId
            ? null
            : rawAvatarActiveClip;
        const avatarSourceTime = avatar
          ? avatarSourceTimeAt(sharedAvatarClips, timelineTime)
          : null;
        // Per-portion mute: muted A-roll segments silence the footage and
        // muted avatar clips silence the avatar, only while their window
        // is active. Desired gains are pushed only when they change.
        if (dynamicGain) {
          const baseVolume = effectiveOriginalVolume ?? 1;
          let desiredOriginal = baseVolume;
          if (baseVolume > 0) {
            const segment = segmentAtTimelineTime(segments, timelineTime);
            if (segment?.muted) {
              desiredOriginal = 0;
            } else if (avatar && avatarActiveClip && !avatarActiveClip.muted) {
              desiredOriginal = baseVolume;
            } else if (avatar) {
              desiredOriginal = 1;
            }
          }
          if (desiredOriginal !== lastDesiredOriginal) {
            audioMix.setOriginalGain(desiredOriginal);
            lastDesiredOriginal = desiredOriginal;
          }
          if (avatar) {
            const desiredAvatar = avatarActiveClip?.muted ? 0 : 1;
            if (desiredAvatar !== lastDesiredAvatar) {
              audioMix.setAvatarGain(desiredAvatar);
              lastDesiredAvatar = desiredAvatar;
            }
          }
        }
        // Boundary seek: during real playback, when the element's source clock
        // runs into a cut (past the current segment's end), jump it to the next
        // kept segment's source start so removed footage is never baked.
        if (!videoEnded && !video.paused && hasSegments) {
          const target = timelineToSource(segments, playhead);
          if (target - video.currentTime > 0.25) {
            video.currentTime = target;
          }
        }
        // Active b-roll for this timeline time, bottom-to-top. PiP mode keeps
        // every overlapping clip (each drawn into its own placement rect);
        // legacy full-frame mode keeps the single-topmost behavior.
        const activeClips = timeline?.bRoll.length
          ? activeBRollsAt(timeline.bRoll, timelineTime)
          : [];
        const activeBRoll = timeline?.bRoll.length
          ? activeBRollAt(timeline.bRoll, timelineTime)
          : null;
        const hasPlacedBRoll = activeClips.some(
          (clip) => bRollPlacement(clip).width < 1 || bRollPlacement(clip).height < 1,
        );
        if (now - lastFrameTime >= minFrameMs) {
          do {
            lastFrameTime += minFrameMs;
          } while (now - lastFrameTime >= minFrameMs);
          ctx.clearRect(0, 0, box.w, box.h);
          // B-roll playback control: in PiP mode every active clip plays (each
          // visible simultaneously); in legacy full-frame mode only the single
          // topmost clip plays. Inactive clips pause and rewind.
          for (const [clip, el] of bRollVideos) {
            const isActive = hasPlacedBRoll
              ? activeClips.includes(clip)
              : clip === activeBRoll;
            if (isActive) {
              const sourceTime = bRollSourceTime(clip, timelineTime);
              if (el.paused) {
                // Seek first, play once settled: re-seeking every frame
                // while play() is pending makes each play() abort, leaving
                // re-entered windows (split pieces) paused and silent.
                if (Math.abs(el.currentTime - sourceTime) > 0.25) {
                  el.currentTime = sourceTime;
                } else {
                  void el.play().catch(() => {});
                }
              } else if (Math.abs(el.currentTime - sourceTime) > 0.25) {
                // Drift correction against the wall/timeline clock.
                el.currentTime = sourceTime;
              }
            } else if (!el.paused) {
              el.pause();
              el.currentTime = clip.sourceStartSec;
            }
          }
          // Avatar playback control: play/seek inside clip windows, pause
          // (and restore the footage volume) in the gaps between them. A
          // later window may replay earlier source, so an ended element is
          // re-armed by the seek below.
          if (avatar) {
            if (avatarActiveClip && avatarSourceTime !== null) {
              if (avatarEnded) {
                avatarEnded = false;
                avatarEndedClipId = null;
              }
              if (avatar.paused) {
                // Same seek-then-play settling as B-roll above: seeking
                // on every frame while play() is pending aborts each
                // play() and the window stays silent.
                if (Math.abs(avatar.currentTime - avatarSourceTime) > 0.25) {
                  avatar.currentTime = avatarSourceTime;
                } else {
                  void avatar
                    .play()
                    .then(() => {
                      playbackStartedAt ??= performance.now();
                      audioMix.startAvatar();
                    })
                    .catch(() => {});
                }
              } else if (Math.abs(avatar.currentTime - avatarSourceTime) > 0.25) {
                avatar.currentTime = avatarSourceTime;
              }
              // Idempotent while ducked; re-ducks when a window reopens
              // after a gap restored the footage volume.
              audioMix.startAvatar();
            } else if (!avatar.paused) {
              avatar.pause();
              audioMix.restoreOriginalAudio();
            }
          }
          // File-backed avatar clips play their own elements like B-roll:
          // seek+play inside their window, pause+park outside it.
          for (const [clip, el] of avatarFileVideos) {
            const inWindow =
              timelineTime >= clip.timelineStartSec &&
              timelineTime < clip.timelineStartSec + clip.durationSec;
            if (inWindow) {
              const sourceTime =
                clip.sourceStartSec + (timelineTime - clip.timelineStartSec);
              if (el.paused) {
                if (Math.abs(el.currentTime - sourceTime) > 0.25) {
                  el.currentTime = sourceTime;
                } else {
                  void el.play().catch(() => {});
                }
              } else if (Math.abs(el.currentTime - sourceTime) > 0.25) {
                el.currentTime = sourceTime;
              }
            } else if (!el.paused) {
              el.pause();
              el.currentTime = clip.sourceStartSec;
            }
          }
          // Background images always sit under the A-roll.
          const activeImages = timeline?.images?.length
            ? activeImagesAt(timeline.images, timelineTime)
            : [];
          for (const clip of activeImages) {
            if (clip.role !== "background") continue;
            const img = imageElements.get(clip);
            if (img) drawPlacedImage(ctx, img, clip, box);
          }
          // A-roll only here (effects/zoom); overlay groups and captions are
          // composited below in the timeline's track order.
          composeVideoFrame(
            ctx,
            effects,
            timelineTime,
            (zoom) => {
              drawARoll(zoom);
            },
            box,
            undefined,
            0,
            undefined,
            captionFontScale,
          );
          let frameZoom = 1;
          for (const planned of plannedVideoFrames(effects, timelineTime)) {
            if (planned.effect.preset.scale) {
              frameZoom *= planned.effect.preset.scale(planned.local);
            }
          }
          const drawBrollGroup = () => {
            if (hasPlacedBRoll) {
              for (const clip of activeClips) {
                const el = bRollVideos.get(clip);
                if (el) drawPlacedBRoll(ctx, el, clip, box);
              }
            } else if (activeBRoll) {
              const el = bRollVideos.get(activeBRoll);
              if (el) drawFootage(ctx, el, box, frameZoom, contain);
            }
          };
          const drawCaptionGroup = () => {
            if (!captionCues?.length) return;
            drawNarrationCaptions(
              ctx,
              captionCues,
              bakeCaptionTimeSeconds({
                hasNarration,
                avatarPlayhead: avatar ? avatarPlayhead : null,
                timelineTime,
              }) * 1000,
              {
                width: box.w,
                height: box.h,
                fontSize: captionFontSize(box.w, captionFontScale),
                styleId: captionStyleId,
              },
            );
          };
          for (const kind of resolveTrackOrder(timeline ?? {})) {
            if (kind === "broll") {
              drawBrollGroup();
              drawCaptionGroup();
            } else if (kind === "image") {
              for (const clip of activeImages) {
                if (clip.role === "background") continue;
                const img = imageElements.get(clip);
                if (img) drawPlacedImage(ctx, img, clip, box);
              }
            } else if (kind === "text") {
              if (timeline?.texts.length) {
                for (const overlay of activeTextsAt(
                  timeline.texts,
                  timelineTime,
                )) {
                  drawText(ctx, overlay, box);
                }
              }
            } else if (avatarClips.length) {
              // Avatar group in clip order: shared-source clips draw the
              // avatar element at the avatar placement; file-backed clips
              // draw their own element at their B-roll placement.
              for (const clip of avatarClips) {
                if (clip.file) {
                  const el = avatarFileVideos.get(clip);
                  if (
                    el &&
                    timelineTime >= clip.timelineStartSec &&
                    timelineTime < clip.timelineStartSec + clip.durationSec
                  ) {
                    drawPlacedBRoll(ctx, el, clip, box);
                  }
                } else if (
                  avatar &&
                  avatarActiveClip &&
                  clip.id === avatarActiveClip.id &&
                  !avatarEnded
                ) {
                  drawAvatarVideo(ctx, avatar, avatarPlacement, box.w, box.h);
                }
              }
            }
          }
          if (renderDuration) {
            onProgress?.(Math.min(1, timelineTime / renderDuration));
          }
        }
        if (!videoEnded && videoDuration && playhead >= videoDuration - 0.05) {
          videoEnded = true;
        }
        finishIfReady();
        if (settled) return;
        // Stall guards only count time after playback starts; a slow play()
        // must not be mistaken for stopped media.
        const progressStart = playbackStartedAt ?? loopStartedAt;
        if (!videoEnded && (aRollReachedEnd || playhead > lastPlayhead + 0.01)) {
          lastPlayhead = playhead;
          lastProgressAt = now;
        } else if (
          !videoEnded &&
          playbackStartedAt !== null &&
          now - Math.max(lastProgressAt, progressStart) > 15_000
        ) {
          finish(new Error('The attached video stopped playing during the bake.'));
          return;
        }
        if (avatar && !avatarEnded && !avatarActiveClip) {
          // Paused in a gap (or before/after every clip): not a stall.
          // Keep the progress clock fresh so re-entering a window that
          // replays earlier source isn't mistaken for stopped media.
          lastAvatarPlayhead = avatarPlayhead;
          lastAvatarProgressAt = now;
        } else if (avatar && !avatarEnded && avatarPlayhead > lastAvatarPlayhead + 0.01) {
          lastAvatarPlayhead = avatarPlayhead;
          lastAvatarProgressAt = now;
        } else if (
          avatar &&
          !avatarEnded &&
          avatarActiveClip &&
          playbackStartedAt !== null &&
          now - Math.max(lastAvatarProgressAt, progressStart) > 15_000
        ) {
          finish(new Error('The avatar stopped playing during the bake.'));
          return;
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      document.addEventListener('visibilitychange', onVisibility);
      // The tab can already be hidden by the time the listener lands (the
      // user switched away while playback was starting); no event fires in
      // that case, so reject up front.
      if (document.hidden) {
        onVisibility();
        return;
      }
      // A recorder failure has to end the take too — otherwise the fallback
      // waits for the rest of a long clip before it can run.
      finished.catch((error: unknown) => {
        finish(error instanceof Error ? error : new Error('Recording failed.'));
      });
      video.onended = () => {
        videoEnded = true;
        finishIfReady();
      };
      video.onerror = () =>
        finish(new Error('The attached video stopped playing during the bake.'));
      if (avatar) {
        avatar.onended = () => {
          avatarEnded = true;
          avatarEndedClipId =
            activeAvatarClipAt(sharedAvatarClips, lastTimelineTime)?.id ?? null;
          // Restore the footage volume when the avatar actually ends rather
          // than at a wall-clock estimate from when play() was requested.
          audioMix.restoreOriginalAudio();
          finishIfReady();
        };
        avatar.onerror = () =>
          finish(new Error('The avatar stopped playing during the bake.'));
      }
    });

    let playbackError: Error | null = null;
    try {
      const plays: Promise<void>[] = [
        video.play().then(() => {
          playbackStartedAt ??= performance.now();
        }),
      ];
      if (avatar && avatarActiveAtStart) {
        // Duck once the avatar reports it is playing; play() can resolve well
        // after the request, and the ramp is anchored to the AudioContext
        // clock. When no clip covers timeline 0 the tick loop starts (and
        // ducks) the avatar when its first window opens instead.
        plays.push(
          avatar.play().then(() => {
            playbackStartedAt ??= performance.now();
            audioMix.startAvatar();
          })
        );
      }
      await Promise.all(plays);
    } catch {
      // Never retry muted: the audio is captured through the AudioContext from
      // these elements, so muted playback would bake silent video.
      const blocked = new Error(
        hasAvatar
          ? 'Playback was blocked, so the avatar composite bake was skipped. Try posting again.'
          : hasNarration
            ? 'Playback was blocked, so the voice-over bake was skipped. Try posting again.'
            : 'Playback was blocked, so the animation bake was skipped. Try posting again — the video still publishes without it.'
      );
      renderControl.stop?.(blocked);
      await rendered.catch(() => {});
      playbackError = blocked;
    }
    if (!playbackError) {
      playbackStartedAt ??= performance.now();
      if (!hasAvatar) audioMix.startNarration();
      if (hasNarration) narrationStartedAt = audioCtx.currentTime;
      try {
        await rendered;
      } catch (error) {
        playbackError =
          error instanceof Error ? error : new Error('The bake was interrupted.');
      }
    }

    video.pause();
    avatar?.pause();
    video.onended = null;
    video.onerror = null;
    if (avatar) {
      avatar.onended = null;
      avatar.onerror = null;
    }
    if (recorder.state !== 'inactive') recorder.stop();
    let blob: Blob | null = null;
    try {
      blob = await finished;
    } catch (error) {
      playbackError ??=
        error instanceof Error ? error : new Error('Recording failed.');
    }
    if (playbackError) throw playbackError;
    if (!blob || blob.size === 0) throw new Error('Recording produced no data.');
    return blob;
  } finally {
    video.pause();
    stream.getTracks().forEach((track) => track.stop());
    audioMix.stop();
    releaseAvatarFileVideos(); loadedAvatar?.release();
    // Release b-roll elements with the same pause + removeAttribute + load
    // idiom used by avatar-video, so the browser drops the decode buffers,
    // and revoke exactly the object URLs the bake created from clip.file.
    // The editor-owned clip.previewUrl is never revoked here.
    for (const [clip, el] of bRollVideos) {
      el.onloadedmetadata = null;
      el.onerror = null;
      el.pause();
      el.removeAttribute('src');
      el.load();
      const owned = bRollOwnedUrls.get(clip);
      if (owned) URL.revokeObjectURL(owned);
    }
    bRollVideos.clear();
    bRollOwnedUrls.clear();
    for (const [clip, el] of imageElements) {
      el.removeAttribute('src');
      const owned = imageOwnedUrls.get(clip);
      if (owned) URL.revokeObjectURL(owned);
    }
    imageElements.clear();
    imageOwnedUrls.clear();
    await audioCtx.close().catch(() => {});
    video.src = '';
  }
}

/**
 * Bakes the attached animations into the footage and finalizes the recording
 * into a publishable MP4. Throws on failure; callers fall back to the original
 * clip.
 */
export async function bakeAndFinalizeVideo(
  options: BakeVideoOptions
): Promise<File> {
  const baked = await bakeVideoAnimation(options);
  const aspectRatio = options.aspectRatio ?? 'source';
  // An explicit frame preset already sized the canvas exactly; finalize must
  // preserve those dimensions instead of re-cropping (the MP4 remux is a
  // lossless stream copy, so preserveAspect is all that's needed).
  return finalizeBakedVideo(baked, options.onProgress, {
    preserveAspect: Boolean(options.frame) ||
      (aspectRatio === 'source' &&
        (Boolean(options.narration) ||
          Boolean(options.captionCues?.length) ||
          (options.timeline?.aRoll.muted
            ? 0
            : options.originalAudioVolume) === 0 ||
          Boolean(options.avatarUrl))),
    aspectRatio: !options.frame && aspectRatio === '16:9' ? '16:9' : undefined,
    name: options.avatarUrl
      ? 'avatar-composite.mp4'
      : options.narration
        ? 'narrated-video.mp4'
        : undefined,
  });
}
