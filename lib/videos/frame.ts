// Social-media output frame for the compose video editor (Phase 1a).
//
// Framework-agnostic like lib/videos/edits.ts: the presets, the aspect math,
// and the fit mapping are pure so they can be unit-tested without a DOM.
//
// Phase 1a scope: the chosen frame is a *preview* concern only. It is
// deliberately NOT stored in EditorTimeline (a locked shared contract), so
// switching the frame never dirties the edit document or the undo stack.
// Persisting it and making the bake honour it is Phase 3 work.

export type AspectPresetId = "9:16" | "1:1" | "16:9" | "4:5";

export type AspectPreset = {
  id: AspectPresetId;
  /** Human label shown next to the id. */
  label: string;
  /** Export pixel width. */
  width: number;
  /** Export pixel height. */
  height: number;
};

/** How the footage sits inside the frame. */
export type FrameFit = "fit" | "fill";

export type VideoFrame = {
  presetId: AspectPresetId;
  fit: FrameFit;
};

export type FrameBox = { width: number; height: number };

/**
 * The four presets the MVP ships, ordered as they appear in the toolbar:
 * portrait, square, landscape, portrait feed.
 */
export const ASPECT_RATIO_PRESETS: readonly AspectPreset[] = [
  { id: "9:16", label: "Portrait", width: 1080, height: 1920 },
  { id: "1:1", label: "Square", width: 1080, height: 1080 },
  { id: "16:9", label: "Landscape", width: 1920, height: 1080 },
  { id: "4:5", label: "Portrait feed", width: 1080, height: 1350 },
] as const;

export const DEFAULT_ASPECT_PRESET_ID: AspectPresetId = "16:9";

/** Landscape, fit: matches the editor's previous fixed 16:9 contain preview. */
export const DEFAULT_FRAME: VideoFrame = {
  presetId: DEFAULT_ASPECT_PRESET_ID,
  fit: "fit",
};

function presetById(id: string): AspectPreset | undefined {
  return ASPECT_RATIO_PRESETS.find((preset) => preset.id === id);
}

/**
 * Resolve a preset id, falling back to the default. Drafts or URLs may carry
 * an id this build no longer ships, and the editor must still open.
 */
export function aspectPreset(id: string | null | undefined): AspectPreset {
  const found = id === null || id === undefined ? undefined : presetById(id);
  return found ?? (presetById(DEFAULT_ASPECT_PRESET_ID) as AspectPreset);
}

/** Width over height, e.g. 0.5625 for 9:16. */
export function aspectPresetRatio(id: string | null | undefined): number {
  const preset = aspectPreset(id);
  return preset.width / preset.height;
}

/** Fit letterboxes (contain); fill crops to cover the frame. */
export function frameObjectFit(fit: FrameFit): "contain" | "cover" {
  return fit === "fill" ? "cover" : "contain";
}

/**
 * Largest box of the requested ratio that fits inside `available`, centred by
 * the caller. Pure so the sizing math is testable without layout: the preview
 * area measures itself and hands the numbers here.
 */
export function fitFrameBox(available: FrameBox, ratio: number): FrameBox {
  if (!Number.isFinite(ratio) || ratio <= 0) return { width: 0, height: 0 };
  const width = Number.isFinite(available.width) ? Math.max(0, available.width) : 0;
  const height = Number.isFinite(available.height) ? Math.max(0, available.height) : 0;
  if (width === 0 || height === 0) return { width: 0, height: 0 };

  const widthFromHeight = height * ratio;
  if (widthFromHeight <= width) {
    return { width: widthFromHeight, height };
  }
  return { width, height: width / ratio };
}
