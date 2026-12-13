// LOCKED SHARED CONTRACT — lib/videos/edits.ts
// The model layer implements these pure functions; the bake (lib/videos/bake.ts)
// and the editor UI (components/compose/video-editor/) consume them.
// Framework-agnostic: no React, no DOM beyond the File/Blob types below.

export type TrimRange = { startSec: number; endSec: number };

export type ARollClip = {
  /** Trim of the main attached clip, in source seconds. null = full clip. */
  trim: TrimRange | null;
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
};

export type EditorTimeline = {
  aRoll: ARollClip;
  bRoll: BRollClip[];
  texts: TextOverlay[];
};

export const emptyTimeline: EditorTimeline = {
  aRoll: { trim: null },
  bRoll: [],
  texts: [],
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

/** Total timeline length: trimmed A-roll if trim set, else sourceDuration. */
export function timelineDuration(timeline: EditorTimeline, sourceDuration: number): number {
  const trim = timeline.aRoll.trim;
  if (!trim) return sourceDuration;
  return Math.max(0, trim.endSec - trim.startSec);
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

/** True when the timeline is A-roll only with a trim and nothing on other tracks. */
export function isTrimOnly(timeline: EditorTimeline): boolean {
  return (
    timeline.aRoll.trim !== null &&
    timeline.bRoll.length === 0 &&
    timeline.texts.length === 0
  );
}
