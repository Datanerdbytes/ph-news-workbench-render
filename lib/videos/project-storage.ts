// Phase 4: serializable timeline snapshot for project recovery.
//
// The whole point of IndexedDB (vs localStorage) is that it structured-clones
// Blobs/Files without reading their bytes — so a B-roll clip's `File` survives
// a page reload intact. `previewUrl`, on the other hand, is editor-owned and
// session-scoped; it is deliberately NOT persisted and is regenerated here on
// restore. Text overlays and segment geometry are plain data and round-trip
// as-is. Unknown/future schema versions and corrupt payloads are rejected
// rather than guessed at, so an incompatible draft never breaks the editor.

import {
  resolveTrackOrder,
  type AvatarClip,
  type BRollClip,
  type EditorTimeline,
  type ImageClip,
  type TextOverlay,
  type TimelineLayerKind,
} from "./edits";

/** Bumped when the snapshot shape changes incompatibly. */
export const TIMELINE_SNAPSHOT_VERSION = 1;

/**
 * Whether two File objects are the same picked file re-attached (e.g. after
 * a refresh left the composer empty but a draft survives). Name + size +
 * type must match, and modified time must match when both sides recorded
 * one — this is what lets re-attaching a clip resume its saved edits
 * instead of resetting them.
 */
export function sameVideoFile(a: File, b: File): boolean {
  if (a.name !== b.name || a.size !== b.size || a.type !== b.type) return false;
  return a.lastModified === b.lastModified || a.lastModified === 0 || b.lastModified === 0;
}

/** B-roll clip without the session-scoped preview URL. */
export type BRollSnapshot = Omit<BRollClip, "previewUrl"> & {
  file?: File | undefined;
};

/** Image clip without the session-scoped preview URL. */
export type ImageSnapshot = Omit<ImageClip, "previewUrl"> & {
  file?: File | undefined;
};

export type TimelineSnapshotPayload = {
  aRoll: EditorTimeline["aRoll"];
  bRoll: BRollSnapshot[];
  texts: TextOverlay[];
  images: ImageSnapshot[];
  trackOrder?: TimelineLayerKind[];
  avatarPlacement?: EditorTimeline["avatarPlacement"];
  avatarClips?: AvatarClip[];
};

export type TimelineSnapshot = TimelineSnapshotPayload & {
  version: number;
};

/** Capture a timeline as a persistable snapshot (File objects kept). */
export function serializeTimeline(timeline: EditorTimeline): TimelineSnapshotPayload {
  return {
    aRoll: {
      trim: timeline.aRoll.trim,
      segments: timeline.aRoll.segments,
      muted: timeline.aRoll.muted,
      x: timeline.aRoll.x,
      y: timeline.aRoll.y,
      width: timeline.aRoll.width,
      height: timeline.aRoll.height,
    },
    bRoll: timeline.bRoll.map((clip) => {
      // Strip previewUrl — it's session-scoped and meaningless after reload.
      const { previewUrl: _previewUrl, ...rest } = clip;
      return rest;
    }),
    images: (timeline.images ?? []).map((clip) => {
      const { previewUrl: _previewUrl, ...rest } = clip;
      return rest;
    }),
    // Absent (legacy drafts) stays absent; an explicit [] (all clips deleted)
    // round-trips as [] so the avatar doesn't resurrect full-length.
    // File-backed avatar clips (cross-lane B-roll pieces) persist their
    // File like B-roll; previewUrl is session-scoped and stripped.
    avatarClips: timeline.avatarClips
      ? timeline.avatarClips.map((clip) => {
          const { previewUrl: _previewUrl, ...rest } = clip;
          return rest;
        })
      : undefined,
    trackOrder: timeline.trackOrder
      ? resolveTrackOrder(timeline)
      : undefined,
    texts: timeline.texts.map((overlay) => ({ ...overlay })),
    avatarPlacement: timeline.avatarPlacement,
  };
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp01(value: unknown, fallback: number): number {
  const n = finiteOr(value, fallback);
  return Math.min(1, Math.max(0, n));
}

function dimension(value: unknown, fallback: number): number {
  return Math.min(16, Math.max(0.05, finiteOr(value, fallback)));
}

function parseAvatarClip(raw: unknown): AvatarClip | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const placement =
    record.x !== undefined || record.y !== undefined || record.width !== undefined || record.height !== undefined;
  // File-backed clips (cross-lane B-roll pieces) restore their File and
  // regenerate the session-scoped preview URL, like B-roll. Without a
  // surviving File the clip falls back to the shared avatar source.
  const fileBacked = record.file instanceof File;
  return {
    id: typeof record.id === "string" ? record.id : `restored-${Math.random().toString(36).slice(2, 8)}`,
    sourceStartSec: Math.max(0, finiteOr(record.sourceStartSec, 0)),
    timelineStartSec: Math.max(0, finiteOr(record.timelineStartSec, 0)),
    durationSec: Math.max(0.1, finiteOr(record.durationSec, 1)),
    ...(fileBacked
      ? {
          file: record.file as File,
          previewUrl: URL.createObjectURL(record.file as File),
          ...(record.muted === true ? { muted: true } : {}),
        }
      : {}),
    ...(placement
      ? {
          x: clamp01(record.x, 0.5),
          y: clamp01(record.y, 0.5),
          width: dimension(record.width, 1),
          height: dimension(record.height, 1),
        }
      : {}),
  };
}

function parseBRoll(raw: unknown): BRollClip | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  // Without the actual File there is no media to show — drop the clip rather
  // than restoring a dead placeholder.
  if (!(record.file instanceof File)) return null;
  const placement =
    record.x !== undefined || record.y !== undefined || record.width !== undefined || record.height !== undefined;
  const clip: BRollClip = {
    id: typeof record.id === "string" ? record.id : `restored-${Math.random().toString(36).slice(2, 8)}`,
    file: record.file,
    previewUrl: URL.createObjectURL(record.file),
    sourceStartSec: finiteOr(record.sourceStartSec, 0),
    timelineStartSec: finiteOr(record.timelineStartSec, 0),
    durationSec: finiteOr(record.durationSec, 1),
    ...(record.muted === true ? { muted: true } : {}),
    ...(placement
      ? {
          x: clamp01(record.x, 0.5),
          y: clamp01(record.y, 0.5),
          width: dimension(record.width, 1),
          height: dimension(record.height, 1),
        }
      : {}),
  };
  return clip;
}

function parseImage(raw: unknown): ImageClip | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  // Same rule as B-roll: no surviving File, no clip.
  if (!(record.file instanceof File)) return null;
  const placement =
    record.x !== undefined || record.y !== undefined || record.width !== undefined || record.height !== undefined;
  return {
    id: typeof record.id === "string" ? record.id : `restored-${Math.random().toString(36).slice(2, 8)}`,
    file: record.file,
    previewUrl: URL.createObjectURL(record.file),
    startSec: Math.max(0, finiteOr(record.startSec, 0)),
    durationSec: Math.max(0.1, finiteOr(record.durationSec, 1)),
    role: record.role === "background" ? "background" : "overlay",
    ...(placement
      ? {
          x: clamp01(record.x, 0.5),
          y: clamp01(record.y, 0.5),
          width: dimension(record.width, 1),
          height: dimension(record.height, 1),
        }
      : {}),
  };
}

function parseText(raw: unknown): TextOverlay | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string") return null;
  const align = record.align === "left" || record.align === "right" || record.align === "center"
    ? record.align
    : undefined;
  return {
    id: record.id,
    text: typeof record.text === "string" ? record.text : "",
    startSec: finiteOr(record.startSec, 0),
    endSec: finiteOr(record.endSec, 1),
    x: clamp01(record.x, 0.5),
    y: clamp01(record.y, 0.5),
    fontScale: finiteOr(record.fontScale, 0.05),
    color: typeof record.color === "string" ? record.color : "#ffffff",
    ...(typeof record.fontFamily === "string" ? { fontFamily: record.fontFamily } : {}),
    ...(typeof record.backgroundColor === "string" ? { backgroundColor: record.backgroundColor } : {}),
    ...(align ? { align } : {}),
  };
}

/**
 * Rebuild a usable timeline from a stored snapshot. Returns null for a
 * corrupt or future-version payload; recovers what it can from a partial one
 * (a B-roll whose File failed to survive is dropped, texts still restore).
 */
export function parseTimelineSnapshot(snapshot: unknown): EditorTimeline | null {
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const record = snapshot as Record<string, unknown>;
  if (typeof record.version !== "number") return null;
  // A newer schema may mean anything; refuse to guess.
  if (record.version > TIMELINE_SNAPSHOT_VERSION) return null;

  const aRollRaw = record.aRoll as Record<string, unknown> | undefined;
  const aRoll: EditorTimeline["aRoll"] = {
    trim: aRollRaw?.trim && typeof aRollRaw.trim === "object"
      ? {
          startSec: Math.max(0, finiteOr((aRollRaw.trim as Record<string, unknown>).startSec, 0)),
          endSec: Math.max(0, finiteOr((aRollRaw.trim as Record<string, unknown>).endSec, 0)),
        }
      : null,
    segments: Array.isArray(aRollRaw?.segments)
      ? (aRollRaw!.segments as EditorTimeline["aRoll"]["segments"])
      : undefined,
    ...(aRollRaw?.muted === true ? { muted: true } : {}),
    ...(aRollRaw?.x !== undefined || aRollRaw?.y !== undefined || aRollRaw?.width !== undefined || aRollRaw?.height !== undefined
      ? {
          x: clamp01(aRollRaw?.x, 0.5),
          y: clamp01(aRollRaw?.y, 0.5),
          width: dimension(aRollRaw?.width, 1),
          height: dimension(aRollRaw?.height, 1),
        }
      : {}),
  };

  const bRoll: BRollClip[] = [];
  for (const raw of Array.isArray(record.bRoll) ? record.bRoll : []) {
    const clip = parseBRoll(raw);
    if (clip) bRoll.push(clip);
  }

  const texts: TextOverlay[] = [];
  for (const raw of Array.isArray(record.texts) ? record.texts : []) {
    const overlay = parseText(raw);
    if (overlay) texts.push(overlay);
  }

  const images: ImageClip[] = [];
  for (const raw of Array.isArray(record.images) ? record.images : []) {
    const clip = parseImage(raw);
    if (clip) images.push(clip);
  }

  const trackOrder = Array.isArray(record.trackOrder)
    ? resolveTrackOrder({
        trackOrder: record.trackOrder as TimelineLayerKind[],
      })
    : undefined;

  const avatarRaw = record.avatarPlacement as Record<string, unknown> | undefined;
  const avatarPlacement = avatarRaw ? {
    x: clamp01(avatarRaw.x, 0.63),
    y: clamp01(avatarRaw.y, 0.63),
    width: clamp01(avatarRaw.width, 0.34),
  } : undefined;

  // Absent on pre-avatar-clip drafts: stays undefined so the implicit
  // full-length clip applies. A stored list (even empty) is honored as-is.
  const avatarClips = Array.isArray(record.avatarClips)
    ? record.avatarClips
        .map(parseAvatarClip)
        .filter((clip): clip is AvatarClip => clip !== null)
    : undefined;

  return {
    aRoll,
    bRoll,
    texts,
    images,
    trackOrder,
    avatarPlacement,
    ...(avatarClips !== undefined ? { avatarClips } : {}),
  };
}
