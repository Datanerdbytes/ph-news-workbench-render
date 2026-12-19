// Undo/redo for the compose video editor.
//
// Framework-agnostic like lib/videos/edits.ts: plain immutable snapshots of the
// EditorTimeline with no React or DOM dependency, so the editor component can
// stay a thin renderer and the history rules stay unit-testable.
//
// The model is snapshot based (each entry is a whole timeline). Timelines are
// small — a trim, a handful of B-roll windows, and some text overlays — so
// copying them is cheap, and restoring an exact snapshot is far less bug-prone
// than replaying inverse operations.

import { clampVideoPlacement, type AvatarPlacement } from "./composition";
import {
  resolveTrackOrder,
  type EditorTimeline,
  type ImageClip,
} from "./edits";

/** Maximum number of undo steps retained; the oldest snapshots fall off. */
export const MAX_HISTORY = 50;

export type EditHistory = {
  /** Older snapshots, oldest first. */
  past: EditorTimeline[];
  /** The timeline currently shown in the editor. */
  present: EditorTimeline;
  /** Snapshots undone from `present`, nearest first. */
  future: EditorTimeline[];
  /** Active pointer/keyboard placement gesture, not part of the edit document. */
  gestureId?: string;
};

/** Two numbers are "the same" when they differ only by float noise. */
const EPSILON = 1e-6;

function numbersEqual(a: number, b: number): boolean {
  return Math.abs(a - b) < EPSILON;
}

function trimsEqual(a: EditorTimeline["aRoll"]["trim"], b: EditorTimeline["aRoll"]["trim"]): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return numbersEqual(a.startSec, b.startSec) && numbersEqual(a.endSec, b.endSec);
}

/** Ordered A-roll segment equality: same ids, same order, same bounds. */
function segmentsEqual(
  a: EditorTimeline["aRoll"]["segments"],
  b: EditorTimeline["aRoll"]["segments"],
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].id !== b[i].id) return false;
    if (!numbersEqual(a[i].startSec, b[i].startSec)) return false;
    if (!numbersEqual(a[i].endSec, b[i].endSec)) return false;
    if (Boolean(a[i].muted) !== Boolean(b[i].muted)) return false;
  }
  return true;
}

type PlacementRecord = { x?: number; y?: number; width?: number; height?: number };

function placementEqual(a: PlacementRecord, b: PlacementRecord): boolean {
  const left = clampVideoPlacement(a);
  const right = clampVideoPlacement(b);
  return numbersEqual(left.x, right.x) && numbersEqual(left.y, right.y) &&
    numbersEqual(left.width, right.width) && numbersEqual(left.height, right.height);
}

/** A-roll equality: timing, segments, mute, and footage placement. */
function aRollTimingEqual(a: EditorTimeline["aRoll"], b: EditorTimeline["aRoll"]): boolean {
  return (
    trimsEqual(a.trim, b.trim) &&
    segmentsEqual(a.segments, b.segments) &&
    Boolean(a.muted) === Boolean(b.muted)
  );
}

/** Image-clip equality ignoring placement (windows, role, identity). */
function imagesEqualExceptPlacement(
  a: readonly ImageClip[],
  b: readonly ImageClip[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left.id !== right.id) return false;
    if (left.previewUrl !== right.previewUrl) return false;
    if (!numbersEqual(left.startSec, right.startSec)) return false;
    if (!numbersEqual(left.durationSec, right.durationSec)) return false;
    if (left.role !== right.role) return false;
  }
  return true;
}

function trackOrdersEqual(a: EditorTimeline, b: EditorTimeline): boolean {
  const left = resolveTrackOrder(a);
  const right = resolveTrackOrder(b);
  return left.every((kind, index) => kind === right[index]);
}

function aRollEqual(a: EditorTimeline["aRoll"], b: EditorTimeline["aRoll"]): boolean {
  return aRollTimingEqual(a, b) && placementEqual(a, b);
}

function bRollEqual(a: EditorTimeline["bRoll"], b: EditorTimeline["bRoll"]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left.id !== right.id) return false;
    if (left.previewUrl !== right.previewUrl) return false;
    if (!numbersEqual(left.sourceStartSec, right.sourceStartSec)) return false;
    if (!numbersEqual(left.timelineStartSec, right.timelineStartSec)) return false;
    if (!numbersEqual(left.durationSec, right.durationSec)) return false;
    if (Boolean(left.muted) !== Boolean(right.muted)) return false;
  }
  return true;
}

/** Avatar-clip equality: same ids, order, source trims, and placements. */
function avatarClipsEqual(
  a: EditorTimeline["avatarClips"],
  b: EditorTimeline["avatarClips"],
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].id !== b[i].id) return false;
    if (!numbersEqual(a[i].sourceStartSec, b[i].sourceStartSec)) return false;
    if (!numbersEqual(a[i].timelineStartSec, b[i].timelineStartSec)) return false;
    if (!numbersEqual(a[i].durationSec, b[i].durationSec)) return false;
    // File-backed (cross-lane) clips: preview identity like B-roll.
    if (a[i].previewUrl !== b[i].previewUrl) return false;
    if (Boolean(a[i].muted) !== Boolean(b[i].muted)) return false;
  }
  return true;
}

/** Every overlay field except the draggable x/y anchor. */
function textsEqualExceptPosition(a: EditorTimeline["texts"], b: EditorTimeline["texts"]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left.id !== right.id) return false;
    if (left.text !== right.text) return false;
    if (!numbersEqual(left.startSec, right.startSec)) return false;
    if (!numbersEqual(left.endSec, right.endSec)) return false;
    if (!numbersEqual(left.fontScale, right.fontScale)) return false;
    if (left.color !== right.color) return false;
    if (left.fontFamily !== right.fontFamily) return false;
    if (left.backgroundColor !== right.backgroundColor) return false;
    if (left.align !== right.align) return false;
  }
  return true;
}

/**
 * Structural equality for timelines: true when the two snapshots would render
 * and bake identically. The B-roll `File` object is intentionally ignored —
 * two snapshots that differ only in which File instance backs a clip are the
 * same edit, and treating them as different would pollute the undo stack with
 * no-op entries.
 */
function avatarPlacementEqual(a: AvatarPlacement | undefined, b: AvatarPlacement | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return numbersEqual(a.x, b.x) && numbersEqual(a.y, b.y) && numbersEqual(a.width, b.width);
}

export function timelinesEqual(a: EditorTimeline, b: EditorTimeline): boolean {
  if (a === b) return true;
  if (!aRollEqual(a.aRoll, b.aRoll)) return false;
  if (!bRollEqual(a.bRoll, b.bRoll)) return false;
  if (a.texts.length !== b.texts.length) return false;
  if (!textsEqualExceptPosition(a.texts, b.texts)) return false;
  if (!imagesEqualExceptPlacement(a.images ?? [], b.images ?? [])) return false;
  if (!trackOrdersEqual(a, b)) return false;
  if (!avatarClipsEqual(a.avatarClips, b.avatarClips)) return false;
  if (!avatarPlacementEqual(a.avatarPlacement, b.avatarPlacement)) return false;
  if (!placementEqual(a.aRoll, b.aRoll)) return false;
  for (let i = 0; i < a.bRoll.length; i += 1) {
    if (!placementEqual(a.bRoll[i], b.bRoll[i])) return false;
  }
  const aImages = a.images ?? [];
  const bImages = b.images ?? [];
  for (let i = 0; i < aImages.length; i += 1) {
    if (!placementEqual(aImages[i], bImages[i])) return false;
  }
  const aAvatarClips = a.avatarClips ?? [];
  const bAvatarClips = b.avatarClips ?? [];
  for (let i = 0; i < aAvatarClips.length; i += 1) {
    if (!placementEqual(aAvatarClips[i], bAvatarClips[i])) return false;
  }

  for (let i = 0; i < a.texts.length; i += 1) {
    if (!numbersEqual(a.texts[i].x, b.texts[i].x)) return false;
    if (!numbersEqual(a.texts[i].y, b.texts[i].y)) return false;
  }

  return true;
}

/**
 * True when `next` is `previous` with nothing changed except text-overlay
 * anchors — i.e. the user dragged (or arrow-nudged) text around. Used to fold
 * a whole drag gesture into one undo step instead of one per pointermove.
 */
export function isPositionOnlyChange(previous: EditorTimeline, next: EditorTimeline): boolean {
  if (previous === next) return false;
  if (!aRollTimingEqual(previous.aRoll, next.aRoll)) return false;
  if (!bRollEqual(previous.bRoll, next.bRoll)) return false;
  if (previous.texts.length !== next.texts.length) return false;
  if (!textsEqualExceptPosition(previous.texts, next.texts)) return false;
  if (!imagesEqualExceptPlacement(previous.images ?? [], next.images ?? [])) return false;
  if (!trackOrdersEqual(previous, next)) return false;
  // Avatar-clip timing is content, not a placement gesture: it never folds
  // into a position-only drag coalesce.
  if (!avatarClipsEqual(previous.avatarClips, next.avatarClips)) return false;

  // Video drag/resize gestures use the same coalescing rule as text anchors.
  if (!avatarPlacementEqual(previous.avatarPlacement, next.avatarPlacement)) return true;
  if (!placementEqual(previous.aRoll, next.aRoll)) return true;
  for (let i = 0; i < previous.bRoll.length; i += 1) {
    if (!placementEqual(previous.bRoll[i], next.bRoll[i])) return true;
  }
  const previousImages = previous.images ?? [];
  const nextImages = next.images ?? [];
  for (let i = 0; i < previousImages.length; i += 1) {
    if (!placementEqual(previousImages[i], nextImages[i])) return true;
  }
  const previousAvatarClips = previous.avatarClips ?? [];
  const nextAvatarClips = next.avatarClips ?? [];
  for (let i = 0; i < previousAvatarClips.length; i += 1) {
    if (!placementEqual(previousAvatarClips[i], nextAvatarClips[i])) return true;
  }

  // Something must actually have moved; identical anchors are no change at all.
  for (let i = 0; i < previous.texts.length; i += 1) {
    const before = previous.texts[i];
    const after = next.texts[i];
    if (!numbersEqual(before.x, after.x) || !numbersEqual(before.y, after.y)) return true;
  }

  return false;
}

export function createHistory(present: EditorTimeline): EditHistory {
  return { past: [], present, future: [] };
}

export function canUndo(history: EditHistory): boolean {
  return history.past.length > 0;
}

export function canRedo(history: EditHistory): boolean {
  return history.future.length > 0;
}

/** Append to `past`, dropping the oldest snapshots beyond MAX_HISTORY. */
function pushCapped(past: EditorTimeline[], snapshot: EditorTimeline): EditorTimeline[] {
  const next = [...past, snapshot];
  if (next.length > MAX_HISTORY) {
    next.splice(0, next.length - MAX_HISTORY);
  }
  return next;
}

/**
 * Record a new timeline as the present. Committing a timeline equal to the
 * present returns the same history object unchanged (no-op edits never create
 * undo steps), and any pending redo branch is discarded.
 */
export function commitHistory(history: EditHistory, next: EditorTimeline): EditHistory {
  if (timelinesEqual(history.present, next)) return history;
  return {
    past: pushCapped(history.past, history.present),
    present: next,
    future: [],
  };
}

/**
 * Record a text-position change (drag or arrow nudge). The first move of a
 * gesture pushes a normal undo entry; later moves in the same gesture replace
 * the present instead, so one drag collapses into one undo step rather than
 * one per pointermove.
 */
export function commitPosition(
  history: EditHistory,
  next: EditorTimeline,
  gestureId?: string,
): EditHistory {
  if (timelinesEqual(history.present, next)) return history;
  const previous = history.past[history.past.length - 1];
  const activeGesture = history as EditHistory & { gestureId?: string };
  if (gestureId && activeGesture.gestureId === gestureId) {
    return { past: history.past, present: next, future: [], gestureId };
  }
  // Legacy text nudges without an explicit gesture retain the old coalescing.
  if (!gestureId && previous !== undefined && isPositionOnlyChange(previous, history.present)) {
    return { past: history.past, present: next, future: [] };
  }
  return { ...commitHistory(history, next), gestureId };
}

/** Step back one snapshot, moving the present onto the redo stack. */
export function undoHistory(history: EditHistory): EditHistory {
  if (!canUndo(history)) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

/** Step forward one snapshot, moving the present back onto the undo stack. */
export function redoHistory(history: EditHistory): EditHistory {
  if (!canRedo(history)) return history;
  const [next, ...rest] = history.future;
  return {
    past: pushCapped(history.past, history.present),
    present: next,
    future: rest,
  };
}
