// LOCKED SHARED CONTRACT — lib/videos/edits.ts
// The model layer implements these pure functions; the bake (lib/videos/bake.ts)
// and the editor UI (components/compose/video-editor/) consume them.
// Framework-agnostic: no React, no DOM beyond the File/Blob types below.

import {
  DEFAULT_AVATAR_PLACEMENT,
  avatarPlacementToRect,
  clampVideoPlacement,
  type AvatarPlacement,
  type VideoPlacement,
} from "./composition";

export type TrimRange = { startSec: number; endSec: number };

/**
 * One kept piece of the main clip, in source seconds. Segments are ordered:
 * the timeline is their concatenation, so splitting, removing, and reordering
 * segments is how the user cuts and rearranges the A-roll.
 */
export type ARollSegment = {
  id: string;
  startSec: number;
  endSec: number;
  /** Silence only this segment's portion of the A-roll audio. */
  muted?: boolean;
};

export type ARollClip = {
  /** Trim of the main attached clip, in source seconds. null = full clip. */
  trim: TrimRange | null;
  /**
   * Silence the attached footage in preview and bake (avatar/narration
   * audio, if any, still plays). Unset = audible at the caller's volume.
   */
  muted?: boolean;
  /**
   * Ordered A-roll segments (Phase 1b). Optional and additive: when absent the
   * clip resolves from the legacy single `trim` (or the full source), so older
   * drafts and callers that only know about `trim` keep working unchanged.
   */
  segments?: ARollSegment[];
  /** Optional center-anchored footage rectangle in the output frame. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

export type BRollClip = {
  id: string;
  /** Original file the user attached (used for the bake + ffmpeg). */
  file: File;
  /** Object URL for preview/playback (URL.createObjectURL(file)). */
  previewUrl: string;
  /** Offset into the b-roll source where playback starts, seconds. */
  sourceStartSec: number;
  /** Where this clip begins on the A-roll timeline, seconds. */
  timelineStartSec: number;
  /** How long this clip covers the A-roll frame, seconds. */
  durationSec: number;
  /**
   * Silence this clip in preview and bake. Unset = audible: the clip's
   * audio is mixed at unity gain while its window is active.
   */
  muted?: boolean;
  /**
   * Picture-in-picture placement (Phase 2), normalized 0..1 of the frame.
   * x/y anchor the CENTER of the overlay; width/height are fractions of the
   * frame. Absent or unset means the legacy full-frame behavior.
   */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

export type TextOverlay = {
  id: string;
  text: string;
  /** Appear/disappear window on the A-roll timeline, seconds. */
  startSec: number;
  endSec: number;
  /** Center anchor, normalized 0..1 of frame width/height. */
  x: number;
  y: number;
  /** Font size as a fraction of frame width (e.g. 0.05). */
  fontScale: number;
  /** CSS color string. */
  color: string;
  /**
   * Optional styling (Phase 2). Every field is additive with a default that
   * matches the previous hardcoded renderers, so older drafts keep loading.
   */
  fontFamily?: string;
  /** CSS background color behind the text block; unset draws no box. */
  backgroundColor?: string;
  /** Horizontal alignment of multi-line text. Default 'center'. */
  align?: 'left' | 'center' | 'right';
};

/**
 * Resolve one B-roll clip's picture-in-picture box from its optional
 * normalized placement. Center-anchored, clamped into the frame, with the
 * legacy full-frame default (full width and height) when geometry is absent.
 */
export function bRollPlacement(
  clip: Pick<BRollClip, 'x' | 'y' | 'width' | 'height'>,
): VideoPlacement {
  return clampVideoPlacement(clip);
}

/** Legacy A-roll remains full-frame until the user places it explicitly. */
export function aRollPlacement(
  clip: Pick<ARollClip, 'x' | 'y' | 'width' | 'height'>,
): VideoPlacement {
  return clampVideoPlacement(clip);
}

/** Image overlay placement; absent geometry means full-frame (backgrounds always cover). */
export function imagePlacement(
  clip: Pick<ImageClip, 'x' | 'y' | 'width' | 'height'>,
): VideoPlacement {
  return clampVideoPlacement(clip);
}

/**
 * The B-roll clips whose half-open window contains t, bottom-to-top in array
 * order. Unlike activeBRollAt this returns EVERY overlapping clip so stacked
 * picture-in-picture layers can composite over the A-roll.
 */
export function activeBRollsAt(bRoll: BRollClip[], t: number): BRollClip[] {
  return bRoll.filter(
    (clip) => t >= clip.timelineStartSec && t < clip.timelineStartSec + clip.durationSec,
  );
}

/**
 * A still image placed on the timeline. `background` images fill the frame
 * behind the A-roll during their window; `overlay` images composite above
 * the footage inside their placement rect, stacked by track order.
 */
export type ImageClip = {
  id: string;
  /** Original file the user attached (used for the bake). */
  file: File;
  /** Object URL for preview/playback (URL.createObjectURL(file)). */
  previewUrl: string;
  /** Where this clip begins on the A-roll timeline, seconds. */
  startSec: number;
  /** How long this clip is visible on the timeline, seconds. */
  durationSec: number;
  role: "overlay" | "background";
  /**
   * Overlay placement (normalized 0..1 of the frame, center-anchored).
   * Absent means full-frame. Ignored for background images, which always
   * cover the whole frame.
   */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

/** Overlay groups that stack above the A-roll, bottom-to-top. */
export type TimelineLayerKind = "broll" | "image" | "text" | "avatar";

/** Default stacking (bottom → top) when a timeline carries no explicit order. */
export const DEFAULT_TRACK_ORDER: readonly TimelineLayerKind[] = [
  "broll",
  "image",
  "text",
  "avatar",
];

/**
 * Resolve a timeline's layer stacking order: keep the stored order's valid,
 * de-duplicated kinds, then append any missing kinds in default order.
 * Background images are not part of the order — they always sit under the
 * A-roll regardless of where the `image` group stacks.
 */
export function resolveTrackOrder(timeline: {
  trackOrder?: readonly TimelineLayerKind[] | undefined;
}): TimelineLayerKind[] {
  const valid = new Set<TimelineLayerKind>(DEFAULT_TRACK_ORDER);
  const ordered: TimelineLayerKind[] = [];
  for (const kind of timeline.trackOrder ?? []) {
    if (valid.has(kind) && !ordered.includes(kind)) ordered.push(kind);
  }
  for (const kind of DEFAULT_TRACK_ORDER) {
    if (!ordered.includes(kind)) ordered.push(kind);
  }
  return ordered;
}

/** Image clips whose half-open window [startSec, startSec+duration) contains t. */
export function activeImagesAt(images: readonly ImageClip[], t: number): ImageClip[] {
  return images.filter(
    (clip) => t >= clip.startSec && t < clip.startSec + clip.durationSec,
  );
}

export type EditorTimeline = {
  aRoll: ARollClip;
  bRoll: BRollClip[];
  texts: TextOverlay[];
  /** Still-image clips (overlay + background), in stacking order within the image group. */
  images?: ImageClip[];
  /**
   * Overlay stacking order (bottom → top) shared by the editor preview and
   * the bake. Absent resolves to DEFAULT_TRACK_ORDER.
   */
  trackOrder?: TimelineLayerKind[];
  /** Avatar placement participates in layout history and project recovery. */
  avatarPlacement?: AvatarPlacement;
  /**
   * Placed avatar clips (drag/trim/split/delete like B-roll). Absent means
   * the legacy behavior: one implicit full-length clip. An explicit empty
   * list means every avatar clip was deleted.
   */
  avatarClips?: AvatarClip[];
};

export const emptyTimeline: EditorTimeline = {
  aRoll: { trim: null },
  bRoll: [],
  texts: [],
  images: [],
};

/** Clamp a trim range into [0, sourceDuration], startSec < endSec. */
export function clampTrim(trim: TrimRange, sourceDuration: number): TrimRange {
  const duration = Number.isFinite(sourceDuration)
    ? Math.max(0, sourceDuration)
    : 0;
  const clamp = (value: number) =>
    Math.min(duration, Math.max(0, Number.isFinite(value) ? value : 0));
  const startSec = clamp(trim.startSec);
  const endSec = clamp(trim.endSec);
  // Guarantee startSec < endSec. A range that collapses (inverted, zero-length,
  // or clamped onto the same bound) falls back to the full source: a degenerate
  // trim carries no cut intent, and this always satisfies 0 <= start < end for
  // any positive source duration.
  if (endSec <= startSec) {
    return { startSec: 0, endSec: duration };
  }
  return { startSec, endSec };
}

/**
 * Total timeline length: the sum of the A-roll segment durations. With no
 * edits this is the full source; with a single legacy trim it is the trim
 * length; with several segments it is their combined length.
 */
export function timelineDuration(timeline: EditorTimeline, sourceDuration: number): number {
  const segments = resolveSegments(timeline.aRoll, sourceDuration);
  let total = 0;
  for (const segment of segments) total += Math.max(0, segment.endSec - segment.startSec);
  return total;
}

/**
 * Full laid-out timeline length: the A-roll duration extended by any
 * overlay clip (B-roll, text, image, avatar) placed past the A-roll end.
 * The bake already renders such tails (renderDuration includes them);
 * the editor uses this extent for its ruler, seek range, and drag bounds
 * so clips can be positioned beyond where the A-roll stops talking.
 */
export function timelineExtent(timeline: EditorTimeline, sourceDuration: number): number {
  let extent = timelineDuration(timeline, sourceDuration);
  for (const clip of timeline.bRoll) {
    extent = Math.max(extent, clip.timelineStartSec + clip.durationSec);
  }
  for (const overlay of timeline.texts) {
    extent = Math.max(extent, overlay.endSec);
  }
  for (const clip of timeline.images ?? []) {
    extent = Math.max(extent, clip.startSec + clip.durationSec);
  }
  for (const clip of timeline.avatarClips ?? []) {
    extent = Math.max(extent, clip.timelineStartSec + clip.durationSec);
  }
  return extent;
}

/** The single b-roll clip covering timeline time t, else null. Topmost wins. */
export function activeBRollAt(bRoll: BRollClip[], t: number): BRollClip | null {
  // Later array entries render on top — scan backwards so the topmost clip
  // whose half-open window [start, start + duration) contains t wins.
  for (let i = bRoll.length - 1; i >= 0; i -= 1) {
    const clip = bRoll[i];
    if (t >= clip.timelineStartSec && t < clip.timelineStartSec + clip.durationSec) {
      return clip;
    }
  }
  return null;
}

/** All text overlays visible at timeline time t, in array order. */
export function activeTextsAt(texts: TextOverlay[], t: number): TextOverlay[] {
  return texts.filter((overlay) => overlay.startSec <= t && t < overlay.endSec);
}

/** Map a timeline time to the b-roll clip's own source time. */
export function bRollSourceTime(clip: BRollClip, t: number): number {
  return clip.sourceStartSec + (t - clip.timelineStartSec);
}

/**
 * One placed piece of the talking-avatar video, modeled like a B-roll clip:
 * an explicit timeline position plus a source trim, so avatar clips can be
 * dragged, trimmed, split, and deleted independently — gaps between clips
 * simply hide the avatar for that stretch.
 */
export type AvatarClip = {
  id: string;
  /** Offset into the clip's source where this clip starts, seconds. */
  sourceStartSec: number;
  /** Where this clip begins on the A-roll timeline, seconds. */
  timelineStartSec: number;
  /** How long this clip covers the A-roll frame, seconds. */
  durationSec: number;
  /**
   * Cross-lane move: a B-roll file dragged onto the Avatar lane keeps its
   * own media. Absent means the clip plays the shared avatar source.
   */
  file?: File;
  /** Object URL for preview/playback of `file` (session-scoped). */
  previewUrl?: string;
  /** Silence a file-backed clip in preview and bake. */
  muted?: boolean;
  /** PiP placement for file-backed clips (center-anchored, like B-roll). */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

/**
 * Resolve a timeline's avatar clips against the avatar source duration.
 * When no clips are stored the avatar plays full-length from 0 (the legacy
 * behavior for drafts saved before avatar clips existed); an explicit empty
 * list means the user deleted every avatar clip. Stored clips are clamped
 * into the source: source/timeline starts into [0, duration]/[0, ∞) and the
 * visible length truncated at the source end, dropping clips that fall
 * entirely past it. Array order is preserved.
 */
export function resolveAvatarClips(
  timeline: { avatarClips?: AvatarClip[] },
  sourceDuration: number,
): AvatarClip[] {
  const duration = Number.isFinite(sourceDuration) ? Math.max(0, sourceDuration) : 0;
  if (timeline.avatarClips === undefined) {
    return duration > 0
      ? [{ id: "avatar-full", sourceStartSec: 0, timelineStartSec: 0, durationSec: duration }]
      : [];
  }
  const clips: AvatarClip[] = [];
  for (const clip of timeline.avatarClips) {
    const rawSource = Number.isFinite(clip.sourceStartSec) ? clip.sourceStartSec : 0;
    const requested = Number.isFinite(clip.durationSec) ? Math.max(0, clip.durationSec) : 0;
    const timelineStartSec = Number.isFinite(clip.timelineStartSec)
      ? Math.max(0, clip.timelineStartSec)
      : 0;
    if (clip.file) {
      // File-backed (cross-lane) clips play their own media, whose length
      // the avatar duration says nothing about: never clamp them to it.
      if (requested <= 0) continue;
      clips.push({
        ...clip,
        sourceStartSec: Math.max(0, rawSource),
        timelineStartSec,
        durationSec: requested,
      });
      continue;
    }
    const sourceStartSec = Math.min(duration, Math.max(0, rawSource));
    const durationSec = Math.min(requested, duration - sourceStartSec);
    if (durationSec <= 0) continue;
    clips.push({ ...clip, sourceStartSec, timelineStartSec, durationSec });
  }
  return clips;
}

/**
 * The avatar clip covering timeline time `t` (half-open window), else null.
 * Later array entries win when windows overlap, mirroring activeBRollAt.
 */
export function activeAvatarClipAt(clips: readonly AvatarClip[], t: number): AvatarClip | null {
  for (let i = clips.length - 1; i >= 0; i -= 1) {
    const clip = clips[i];
    if (t >= clip.timelineStartSec && t < clip.timelineStartSec + clip.durationSec) {
      return clip;
    }
  }
  return null;
}

/** Map a timeline time to the avatar source time, or null inside a gap. */
export function avatarSourceTimeAt(clips: readonly AvatarClip[], t: number): number | null {
  const clip = activeAvatarClipAt(clips, t);
  return clip ? clip.sourceStartSec + (t - clip.timelineStartSec) : null;
}

/**
 * Split the avatar clip containing timeline time `t` into two at that point,
 * so either piece can be dragged/trimmed independently. Returns the input
 * unchanged when `t` falls in a gap or exactly on a clip edge.
 */
export function splitAvatarClipsAt(clips: AvatarClip[], t: number): AvatarClip[] {
  const index = clips.findIndex(
    (clip) => t > clip.timelineStartSec && t < clip.timelineStartSec + clip.durationSec,
  );
  if (index < 0) return clips;
  const clip = clips[index];
  const firstDuration = t - clip.timelineStartSec;
  const second: AvatarClip = {
    ...clip,
    id: newSegmentId(),
    sourceStartSec: clip.sourceStartSec + firstDuration,
    timelineStartSec: t,
    durationSec: clip.durationSec - firstDuration,
  };
  const next = clips.slice();
  next.splice(index, 1, { ...clip, durationSec: firstDuration }, second);
  return next;
}

/**
 * Split the B-roll clip containing timeline time `t` into two at that point
 * (the second piece carries the source offset, mute, and placement).
 * Returns the input unchanged outside every clip or on an edge.
 */
export function splitBRollClipsAt(clips: BRollClip[], t: number): BRollClip[] {
  const index = clips.findIndex(
    (clip) => t > clip.timelineStartSec && t < clip.timelineStartSec + clip.durationSec,
  );
  if (index < 0) return clips;
  const clip = clips[index];
  const firstDuration = t - clip.timelineStartSec;
  const second: BRollClip = {
    ...clip,
    id: newSegmentId(),
    sourceStartSec: clip.sourceStartSec + firstDuration,
    timelineStartSec: t,
    durationSec: clip.durationSec - firstDuration,
  };
  const next = clips.slice();
  next.splice(index, 1, { ...clip, durationSec: firstDuration }, second);
  return next;
}

/**
 * Split the image clip containing timeline time `t` into two at that point.
 * Returns the input unchanged outside every clip or on an edge.
 */
export function splitImageClipsAt(clips: ImageClip[], t: number): ImageClip[] {
  const index = clips.findIndex(
    (clip) => t > clip.startSec && t < clip.startSec + clip.durationSec,
  );
  if (index < 0) return clips;
  const clip = clips[index];
  const firstDuration = t - clip.startSec;
  const second: ImageClip = {
    ...clip,
    id: newSegmentId(),
    startSec: t,
    durationSec: clip.durationSec - firstDuration,
  };
  const next = clips.slice();
  next.splice(index, 1, { ...clip, durationSec: firstDuration }, second);
  return next;
}

/**
 * Split the text overlay containing timeline time `t` into two at that point.
 * Returns the input unchanged outside every overlay or on an edge.
 */
export function splitTextOverlaysAt(overlays: TextOverlay[], t: number): TextOverlay[] {
  const index = overlays.findIndex((o) => t > o.startSec && t < o.endSec);
  if (index < 0) return overlays;
  const overlay = overlays[index];
  const second: TextOverlay = { ...overlay, id: newSegmentId(), startSec: t };
  const next = overlays.slice();
  next.splice(index, 1, { ...overlay, endSec: t }, second);
  return next;
}

/**
 * Cross-lane move: an avatar clip dropped on the B-roll lane becomes a
 * B-roll clip sourced from the avatar video. `file` is the avatar media
 * (reused when the avatar clip is already file-backed, fetched otherwise);
 * the placement rect is the avatar's current rect, expressed in B-roll's
 * center-anchored terms at the default 16:9 composition.
 */
export function avatarClipToBRollClip(
  clip: AvatarClip,
  file: File,
  previewUrl: string,
  placement: AvatarPlacement = DEFAULT_AVATAR_PLACEMENT,
): BRollClip {
  const rect = avatarPlacementToRect(placement, 16 / 9);
  return {
    id: newSegmentId(),
    file,
    previewUrl,
    sourceStartSec: clip.sourceStartSec,
    timelineStartSec: clip.timelineStartSec,
    durationSec: clip.durationSec,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  };
}

/**
 * Cross-lane move: a B-roll clip dropped on the Avatar lane becomes an
 * avatar clip carrying its own file, mute, and PiP placement, so it plays
 * its own footage inside the avatar layer instead of the shared avatar
 * source.
 */
export function bRollClipToAvatarClip(clip: BRollClip): AvatarClip {
  const placement = bRollPlacement(clip);
  return {
    id: newSegmentId(),
    sourceStartSec: clip.sourceStartSec,
    timelineStartSec: clip.timelineStartSec,
    durationSec: clip.durationSec,
    file: clip.file,
    previewUrl: clip.previewUrl,
    ...(clip.muted ? { muted: true } : {}),
    x: placement.x,
    y: placement.y,
    width: placement.width,
    height: placement.height,
  };
}

/**
 * True when the edit is a single contiguous source range and nothing else —
 * i.e. exactly one A-roll segment covering a strict sub-range of the source,
 * with empty B-roll and text tracks. Only this shape can take the fast
 * ffmpeg.wasm stream-copy path; split/reordered segments must go through the
 * bake because they are no longer one contiguous range.
 */
export function isTrimOnly(timeline: EditorTimeline): boolean {
  if (timeline.bRoll.length !== 0 || timeline.texts.length !== 0 || timeline.aRoll.width !== undefined) return false;
  // Image clips and explicitly placed avatar clips are real edits the
  // stream-copy path cannot render — they must go through the bake.
  if ((timeline.images?.length ?? 0) !== 0 || timeline.avatarClips !== undefined) return false;
  const segments = timeline.aRoll.segments;
  // A per-segment mute needs gain automation the stream-copy path lacks.
  if (segments?.some((segment) => segment.muted)) return false;
  // Legacy shape: a single trim.
  if (!segments || segments.length === 0) return timeline.aRoll.trim !== null;
  if (segments.length !== 1) return false;
  const segment = segments[0];
  // A single segment that covers the whole clip is not a trim.
  return !(segment.startSec <= 0 && segment.endSec <= 0);
}

// ---------------------------------------------------------------------------
// A-roll segment engine (Phase 1b)
//
// Pure, framework-agnostic functions that both the preview timeline and the
// bake share, so the source-time mapping and the split/remove/reorder rules
// live in exactly one tested place. Segments are the canonical model; the
// legacy single `trim` is resolved into a one-element segment list.
// ---------------------------------------------------------------------------

let segmentIdCounter = 0;

/** Unique-enough id for a segment created in the editor. */
function newSegmentId(): string {
  segmentIdCounter += 1;
  return `seg-${segmentIdCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Resolve an A-roll clip to its canonical ordered segment list, clamped into
 * [0, sourceDuration] with empty/inverted segments dropped. When the clip has
 * no usable segments (no edits, or everything degenerate) the whole source is
 * returned as a single segment, so playback always has something to show.
 */
export function resolveSegments(aRoll: ARollClip, sourceDuration: number): ARollSegment[] {
  const duration = Number.isFinite(sourceDuration) ? Math.max(0, sourceDuration) : 0;
  const raw: ARollSegment[] | undefined =
    aRoll.segments && aRoll.segments.length > 0
      ? aRoll.segments
      : aRoll.trim
        ? [{ id: `trim-${aRoll.trim.startSec}-${aRoll.trim.endSec}`, ...aRoll.trim }]
        : undefined;

  if (!raw) return [{ id: "full", startSec: 0, endSec: duration }];

  const clamped: ARollSegment[] = [];
  for (const segment of raw) {
    const startSec = Math.min(duration, Math.max(0, segment.startSec));
    const endSec = Math.min(duration, Math.max(0, segment.endSec));
    if (endSec <= startSec) continue; // drop empty/inverted
    clamped.push({
      id: segment.id,
      startSec,
      endSec,
      ...(segment.muted ? { muted: true } : {}),
    });
  }
  if (clamped.length === 0) return [{ id: "full", startSec: 0, endSec: duration }];
  return clamped;
}

/**
 * The segment whose half-open timeline window contains `t`, else null.
 * Segments are laid end-to-end: segment i starts where segment i-1 ended.
 */
export function segmentAtTimelineTime(
  segments: ARollSegment[],
  t: number,
): ARollSegment | null {
  if (t < 0) return null;
  let cursor = 0;
  for (const segment of segments) {
    const length = Math.max(0, segment.endSec - segment.startSec);
    if (t >= cursor && t < cursor + length) return segment;
    cursor += length;
  }
  return null;
}

/**
 * Map a timeline time to the A-roll source time, accounting for segment
 * boundaries. Within a segment the mapping is linear from that segment's
 * source start; past the end it clamps to the final source frame.
 */
export function timelineToSource(segments: ARollSegment[], t: number): number {
  if (segments.length === 0) return 0;
  if (t <= 0) return segments[0].startSec;
  let cursor = 0;
  for (const segment of segments) {
    const length = Math.max(0, segment.endSec - segment.startSec);
    if (t < cursor + length) return segment.startSec + (t - cursor);
    cursor += length;
  }
  return segments[segments.length - 1].endSec;
}

/**
 * Inverse of `timelineToSource`: map an A-roll source time back to the
 * playhead's timeline position. A source time inside a cut gap (a region no
 * segment covers) maps to the start of the following segment, so the playhead
 * never lands in removed footage. Clamped to [0, totalDuration].
 */
export function sourceToTimeline(segments: ARollSegment[], sourceTime: number): number {
  if (segments.length === 0) return 0;
  let cursor = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    const length = Math.max(0, segment.endSec - segment.startSec);
    if (sourceTime < segment.startSec) {
      // Before this segment (or in the gap before it): snap to its start.
      return cursor;
    }
    if (sourceTime <= segment.endSec) {
      return cursor + (sourceTime - segment.startSec);
    }
    cursor += length;
  }
  return cursor;
}

/** Total timeline length of a resolved segment list. */
function segmentsDuration(segments: ARollSegment[]): number {
  let total = 0;
  for (const segment of segments) total += Math.max(0, segment.endSec - segment.startSec);
  return total;
}

/** Store an explicit segment list on the clip, dropping the legacy trim. */
function withSegments(aRoll: ARollClip, segments: ARollSegment[]): ARollClip {
  return { ...aRoll, trim: null, segments };
}

/**
 * Split the segment under the timeline playhead `t` into two at that point.
 * No-op when the playhead falls outside every segment or exactly on a
 * boundary (which would create a zero-length piece).
 */
export function splitSegmentAt(
  aRoll: ARollClip,
  t: number,
  sourceDuration: number,
): ARollClip {
  const segments = resolveSegments(aRoll, sourceDuration);
  const total = segmentsDuration(segments);
  if (t <= 0 || t >= total) return aRoll;

  let cursor = 0;
  const result: ARollSegment[] = [];
  let split = false;
  for (const segment of segments) {
    const length = Math.max(0, segment.endSec - segment.startSec);
    const localT = t - cursor;
    if (!split && localT > 0 && localT < length) {
      const cutSource = segment.startSec + localT;
      const muted = segment.muted ? { muted: true } : {};
      result.push({ id: segment.id, startSec: segment.startSec, endSec: cutSource, ...muted });
      result.push({ id: newSegmentId(), startSec: cutSource, endSec: segment.endSec, ...muted });
      split = true;
    } else {
      result.push(segment);
    }
    cursor += length;
  }
  return split ? withSegments(aRoll, result) : aRoll;
}

/**
 * Remove a segment by id, joining the timeline gap. Removing the only segment
 * is a no-op so the timeline never becomes empty.
 */
export function removeSegment(
  aRoll: ARollClip,
  id: string,
  sourceDuration: number,
): ARollClip {
  const segments = resolveSegments(aRoll, sourceDuration);
  if (segments.length <= 1) return aRoll;
  const remaining = segments.filter((segment) => segment.id !== id);
  if (remaining.length === segments.length) return aRoll; // unknown id
  if (remaining.length === 0) return aRoll;
  return withSegments(aRoll, remaining);
}

/** Shortest segment the outer trim handles will leave behind, seconds. */
export const MIN_SEGMENT_SECONDS = 0.1;

/**
 * Move the outer trim start: adjust the FIRST segment's source start,
 * preserving every other segment and the clip placement. This is what the
 * timeline's trim-start handle drives — replacing the clip with a legacy
 * single trim (the pre-segment behavior) would silently discard split /
 * reorder edits. Clamped to [0, first.end - MIN_SEGMENT_SECONDS]; a no-op
 * returns the clip unchanged (same reference).
 */
export function adjustFirstSegmentStart(
  aRoll: ARollClip,
  startSec: number,
  sourceDuration: number,
): ARollClip {
  const first = resolveSegments(aRoll, sourceDuration)[0];
  return first
    ? adjustSegmentStart(aRoll, first.id, startSec, sourceDuration)
    : aRoll;
}

/**
 * Move the outer trim end: adjust the LAST segment's source end, preserving
 * every other segment and the clip placement. Clamped to
 * [last.start + MIN_SEGMENT_SECONDS, sourceDuration]; a no-op returns the
 * clip unchanged (same reference).
 */
export function adjustLastSegmentEnd(
  aRoll: ARollClip,
  endSec: number,
  sourceDuration: number,
): ARollClip {
  const segments = resolveSegments(aRoll, sourceDuration);
  const last = segments[segments.length - 1];
  return last
    ? adjustSegmentEnd(aRoll, last.id, endSec, sourceDuration)
    : aRoll;
}

/**
 * Move one segment's source start (its left edge in the timeline), clamped
 * to [0, segment.end - MIN_SEGMENT_SECONDS]. Other segments are untouched —
 * edges may meet or gap against neighbors in source time, which the model
 * already tolerates. Unknown id or an unmoved edge returns the clip as-is.
 */
export function adjustSegmentStart(
  aRoll: ARollClip,
  id: string,
  startSec: number,
  sourceDuration: number,
): ARollClip {
  const segments = resolveSegments(aRoll, sourceDuration);
  const index = segments.findIndex((segment) => segment.id === id);
  if (index < 0) return aRoll;
  const segment = segments[index];
  const requested = Number.isFinite(startSec) ? startSec : 0;
  const nextStart = Math.min(
    Math.max(0, segment.endSec - MIN_SEGMENT_SECONDS),
    Math.max(0, requested),
  );
  if (nextStart === segment.startSec) return aRoll;
  const next = segments.slice();
  next[index] = { ...segment, startSec: nextStart };
  return withSegments(aRoll, next);
}

/**
 * Move one segment's source end (its right edge), clamped to
 * [segment.start + MIN_SEGMENT_SECONDS, sourceDuration]. Unknown id or an
 * unmoved edge returns the clip as-is.
 */
export function adjustSegmentEnd(
  aRoll: ARollClip,
  id: string,
  endSec: number,
  sourceDuration: number,
): ARollClip {
  const segments = resolveSegments(aRoll, sourceDuration);
  const duration = Number.isFinite(sourceDuration)
    ? Math.max(0, sourceDuration)
    : 0;
  const index = segments.findIndex((segment) => segment.id === id);
  if (index < 0) return aRoll;
  const segment = segments[index];
  const requested = Number.isFinite(endSec) ? endSec : duration;
  const nextEnd = Math.min(
    duration,
    Math.max(segment.startSec + MIN_SEGMENT_SECONDS, requested),
  );
  if (nextEnd === segment.endSec) return aRoll;
  const next = segments.slice();
  next[index] = { ...segment, endSec: nextEnd };
  return withSegments(aRoll, next);
}

/**
 * Move a segment to a new index (drag-reorder). Indices are clamped; moving to
 * the same index is a no-op.
 */
export function moveSegment(
  aRoll: ARollClip,
  id: string,
  targetIndex: number,
  sourceDuration: number,
): ARollClip {
  const segments = resolveSegments(aRoll, sourceDuration);
  const from = segments.findIndex((segment) => segment.id === id);
  if (from < 0) return aRoll;
  const to = Math.min(segments.length - 1, Math.max(0, Math.round(targetIndex)));
  if (from === to) return aRoll;
  const next = segments.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return withSegments(aRoll, next);
}
