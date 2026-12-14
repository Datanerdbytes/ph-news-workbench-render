// Phase 4: persist the chosen output frame so it survives a page reload.
//
// The frame (aspect preset + fit) is small, fully serializable, and
// independent of any file handles — unlike the timeline, which holds File
// objects and blob URLs that cannot survive a reload. Keeping it in
// localStorage is the practical part of "preserve editing project state".

import {
  ASPECT_RATIO_PRESETS,
  DEFAULT_FRAME,
  type AspectPresetId,
  type FrameFit,
  type VideoFrame,
} from "./frame";

export const FRAME_STORAGE_KEY = "compose-video-frame";

function isPresetId(value: unknown): value is AspectPresetId {
  return (
    typeof value === "string" &&
    ASPECT_RATIO_PRESETS.some((preset) => preset.id === value)
  );
}

function isFit(value: unknown): value is FrameFit {
  return value === "fit" || value === "fill";
}

/**
 * Load the last-used frame from storage, falling back to the default when
 * nothing valid is stored. Never throws: a corrupt payload or a blocked
 * storage (private mode, quota) just means "no saved frame".
 */
export function loadStoredFrame(storage?: Storage): VideoFrame {
  try {
    const raw = storage?.getItem(FRAME_STORAGE_KEY);
    if (!raw) return DEFAULT_FRAME;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_FRAME;
    const record = parsed as Record<string, unknown>;
    return {
      presetId: isPresetId(record.presetId) ? record.presetId : DEFAULT_FRAME.presetId,
      fit: isFit(record.fit) ? record.fit : DEFAULT_FRAME.fit,
    };
  } catch {
    return DEFAULT_FRAME;
  }
}

/** Persist the frame. Never throws — a blocked storage is a silent no-op. */
export function saveStoredFrame(frame: VideoFrame, storage?: Storage): void {
  try {
    storage?.setItem(FRAME_STORAGE_KEY, JSON.stringify(frame));
  } catch {
    // Quota or security errors are fine to ignore for a cosmetic preference.
  }
}
