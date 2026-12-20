"use client";

import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  GripVertical,
  Pause,
  Play,
  Scissors,
  Trash2,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Button } from "@/components/ui/button";
import {
  adjustSegmentEnd,
  adjustSegmentStart,
  avatarClipToBRollClip,
  bRollClipToAvatarClip,
  moveSegment,
  removeSegment,
  resolveAvatarClips,
  resolveSegments,
  resolveTrackOrder,
  segmentAtTimelineTime,
  sourceToTimeline,
  splitAvatarClipsAt,
  splitBRollClipsAt,
  splitImageClipsAt,
  splitSegmentAt,
  splitTextOverlaysAt,
  timelineDuration,
  timelineExtent,
  timelineToSource,
  type ARollSegment,
  type AvatarClip,
  type BRollClip,
  type EditorTimeline,
  type ImageClip,
  type TextOverlay,
  type TimelineLayerKind,
} from "@/lib/videos/edits";
import { cn } from "@/lib/utils";

export type TrackSelection =
  | { kind: "aRoll"; which: "start" | "end" }
  | { kind: "bRoll"; id: string }
  | { kind: "image"; id: string }
  | { kind: "text"; id: string }
  | { kind: "avatar"; id: string };

export type TimelineHandle = {
  playhead: number;
  seekTo: (timelineTime: number) => void;
};

/** Lanes the Split button can target (the last lane the user worked in). */
type SplitLane = "aRoll" | "broll" | "image" | "text" | "avatar";

type SegmentSnapshot = {
  id: string;
  startSec: number;
  endSec: number;
  timelineStartSec: number;
  timelineEndSec: number;
};

type DragState =
  | { kind: "scrub"; pointerId: number }
  | {
      kind: "segment-start" | "segment-end";
      pointerId: number;
      id: string;
      originTime: number;
      originalStartSec: number;
      originalEndSec: number;
    }
  | {
      kind: "segment-move";
      pointerId: number;
      id: string;
      grabOffsetSec: number;
      originalIndex: number;
      /** Mutable: insertion index under the pointer during the drag. */
      previewIndex: number;
      snapshot: SegmentSnapshot[];
    }
  | {
      kind: "broll-move" | "broll-start" | "broll-end";
      pointerId: number;
      clip: BRollClip;
      grabOffsetSec: number;
      /** Mutable: clip as last committed during a move (cross-lane drops). */
      latest?: BRollClip;
    }
  | {
      kind: "text-move" | "text-start" | "text-end";
      pointerId: number;
      overlay: TextOverlay;
      grabOffsetSec: number;
    }
  | {
      kind: "image-move" | "image-start" | "image-end";
      pointerId: number;
      clip: ImageClip;
      grabOffsetSec: number;
    }
  | {
      kind: "avatar-move" | "avatar-start" | "avatar-end";
      pointerId: number;
      clip: AvatarClip;
      grabOffsetSec: number;
      /** Mutable: clip as last committed during a move (cross-lane drops). */
      latest?: AvatarClip;
    }
  | {
      kind: "lane-reorder";
      pointerId: number;
      layer: TimelineLayerKind;
      startY: number;
      startIndex: number;
    };

const MIN_CLIP_SECONDS = 0.1;

/** Default lane height in px; the toolbar slider grows lanes up to MAX. */
const DEFAULT_LANE_HEIGHT_PX = 36;
const MIN_LANE_HEIGHT_PX = 36;
const MAX_LANE_HEIGHT_PX = 96;
const LANE_HEIGHT_STEP_PX = 12;
const LANE_HEIGHT_STORAGE_KEY = "ph-news-timeline-lane-height";

function snapLaneHeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LANE_HEIGHT_PX;
  const snapped =
    Math.round((value - MIN_LANE_HEIGHT_PX) / LANE_HEIGHT_STEP_PX) *
      LANE_HEIGHT_STEP_PX +
    MIN_LANE_HEIGHT_PX;
  return Math.min(MAX_LANE_HEIGHT_PX, Math.max(MIN_LANE_HEIGHT_PX, snapped));
}

const MIN_PIXELS_PER_SECOND = 4;
const MAX_PIXELS_PER_SECOND = 320;
const ZOOM_STEP = 1.25;
const NUDGE_SECONDS = 0.1;
const NUDGE_SHIFT_SECONDS = 1;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function timeLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00.0";
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, "0")}`;
}

function computeSegmentLayouts(
  segments: ReadonlyArray<{ startSec: number; endSec: number }>,
  pixelsPerSecond: number,
): Array<{ left: number; length: number }> {
  const layouts: Array<{ left: number; length: number }> = [];
  let cursor = 0;
  for (const segment of segments) {
    const length = Math.max(0, segment.endSec - segment.startSec);
    layouts.push({ left: cursor * pixelsPerSecond, length });
    cursor += length;
  }
  return layouts;
}

/** Shared timing scale + drag math for the three tracks. */
export function VideoTimeline({
  aRollUrl,
  aRollDuration,
  timeline,
  onChange,
  disabled,
  handleRef,
  pixelsPerSecond: initialPixelsPerSecond = 80,
  avatarUrl,
  avatarDuration = 0,
}: {
  aRollUrl: string;
  aRollDuration: number;
  timeline: EditorTimeline;
  onChange: (next: EditorTimeline, selected?: TrackSelection) => void;
  disabled: boolean;
  handleRef: React.RefObject<TimelineHandle | null>;
  /** Initial zoom; the toolbar controls own the scale afterwards. */
  pixelsPerSecond?: number;
  /** When present, an Avatar lane joins the reorderable overlay tracks. */
  avatarUrl?: string;
  /** Avatar source length in seconds; bounds avatar trim handles. */
  avatarDuration?: number;
}) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [laneDragOrder, setLaneDragOrder] = useState<TimelineLayerKind[] | null>(null);
  // The lane Split currently targets: whichever lane the user last clicked,
  // focused, or dragged in (A-roll by default). Split cuts only that lane.
  const [splitLane, setSplitLane] = useState<SplitLane>("aRoll");
  // Lane a dragged video clip is hovering (cross-lane move target).
  const [hoverLane, setHoverLane] = useState<SplitLane | null>(null);
  // Segment id order previewed during a segment body drag-reorder.
  const [segmentDragOrder, setSegmentDragOrder] = useState<string[] | null>(null);
  // Track lane height (toolbar slider, persisted): taller lanes are far
  // easier to grab and trim precisely.
  const [laneHeightPx, setLaneHeightPx] = useState<number>(() => {
    try {
      const stored = window.localStorage.getItem(LANE_HEIGHT_STORAGE_KEY);
      return stored === null
        ? DEFAULT_LANE_HEIGHT_PX
        : snapLaneHeight(Number(stored));
    } catch {
      return DEFAULT_LANE_HEIGHT_PX;
    }
  });
  const clipHeightPx = Math.max(12, laneHeightPx - 18);
  const [pixelsPerSecond, setPixelsPerSecond] = useState(() =>
    clamp(
      initialPixelsPerSecond,
      MIN_PIXELS_PER_SECOND,
      MAX_PIXELS_PER_SECOND,
    ),
  );
  useEffect(() => {
    setPixelsPerSecond(
      clamp(
        initialPixelsPerSecond,
        MIN_PIXELS_PER_SECOND,
        MAX_PIXELS_PER_SECOND,
      ),
    );
  }, [initialPixelsPerSecond]);
  useEffect(() => {
    try {
      window.localStorage.setItem(LANE_HEIGHT_STORAGE_KEY, String(laneHeightPx));
    } catch {
      // Storage unavailable (private mode/quota): height just won't persist.
    }
  }, [laneHeightPx]);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const laneRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  // Latest time/total for the imperative handle without stale closures.
  const latestRef = useRef({ time: 0, totalDuration: 0, extent: 0 });

  const totalDuration = timelineDuration(timeline, aRollDuration);
  // Canonical ordered segments: a single legacy trim resolves to one segment,
  // an untouched clip to the full source. All source-time mapping below goes
  // through these so split/reordered segments play back correctly.
  const segments = resolveSegments(timeline.aRoll, aRollDuration);
  // Avatar clips resolved against the avatar source. Before the preview
  // reports the avatar's duration (metadata pending), fall back to the
  // furthest stored source end — or the timeline length for the implicit
  // full-length clip — so the lane never flashes empty mid-load.
  const avatarSourceDuration =
    avatarDuration > 0
      ? avatarDuration
      : timeline.avatarClips?.length
        ? timeline.avatarClips.reduce(
            (max, clip) => Math.max(max, clip.sourceStartSec + clip.durationSec),
            0,
          )
        : totalDuration;
  const avatarClips = resolveAvatarClips(timeline, avatarSourceDuration);
  // During a segment body drag the lane previews the reordered sequence;
  // playback mapping (segmentsRef) always uses the canonical order.
  const orderedSegments = segmentDragOrder
    ? segmentDragOrder
        .map((id) => segments.find((segment) => segment.id === id))
        .filter((segment): segment is ARollSegment => Boolean(segment))
    : segments;
  const displaySegments =
    orderedSegments.length === segments.length ? orderedSegments : segments;
  // Outer bounds are no longer a separate concept: per-segment edge handles
  // trim the first segment's start / last segment's end in place.
  const segmentsRef = useRef(segments);
  // Laid-out extent: the A-roll length extended by overlay clips placed
  // past its end (tails the bake renders). The lane, ruler, seek range,
  // and overlay drag bounds all use this so clips can be positioned
  // anywhere — including after the A-roll stops talking.
  const extent = timelineExtent(timeline, aRollDuration);
  // The lane is sized to the compacted timeline: segments lay end-to-end in
  // playback order, so the lane shows the sequence the bake will produce.
  const contentWidth = Math.max(extent * pixelsPerSecond, 1);
  // Overlay lanes top→bottom = front→back (reverse of the bottom→top track
  // order the bake composites in). During a lane drag the local preview
  // order drives the lane positions; the drop commits once.
  const laneOrder = [...resolveTrackOrder(timeline)].reverse();
  const displayLanes = laneDragOrder ?? laneOrder;
  const laneIndex = (kind: TimelineLayerKind) => displayLanes.indexOf(kind);

  function commitLaneOrder(displayOrder: TimelineLayerKind[]) {
    onChange({ ...timeline, trackOrder: [...displayOrder].reverse() });
  }

  function renderLaneHeader(kind: TimelineLayerKind, label: string) {
    const index = laneIndex(kind);
    const swap = (direction: -1 | 1) => {
      const target = index + direction;
      if (target < 0 || target >= displayLanes.length) return;
      const next = [...displayLanes];
      [next[index], next[target]] = [next[target], next[index]];
      commitLaneOrder(next);
    };
    return (
      <div className="absolute left-1 top-1 z-10 flex items-center gap-0.5">
        <button
          type="button"
          aria-label={`Reorder ${label} layer`}
          title="Drag to reorder layer"
          disabled={disabled}
          className="grid size-5 cursor-grab touch-none place-items-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          onPointerDown={(e) =>
            beginDrag(e, {
              kind: "lane-reorder",
              pointerId: e.pointerId,
              layer: kind,
              startY: e.clientY,
              startIndex: index,
            })
          }
        >
          <GripVertical className="h-3 w-3" aria-hidden="true" />
        </button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="h-5 w-5"
          aria-label={`Move ${label} layer up`}
          title="Bring layer forward"
          disabled={disabled || index <= 0}
          onClick={() => swap(-1)}
        >
          <ChevronUp className="h-3 w-3" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="h-5 w-5"
          aria-label={`Move ${label} layer down`}
          title="Send layer backward"
          disabled={disabled || index >= displayLanes.length - 1}
          onClick={() => swap(1)}
        >
          <ChevronDown className="h-3 w-3" aria-hidden="true" />
        </Button>
        <span className="ml-0.5 text-[9px] font-medium text-muted-foreground">
          {label}
        </span>
      </div>
    );
  }

  function timelineToSourceTime(t: number): number {
    return timelineToSource(segments, t);
  }

  /**
   * Keep the playhead inside the scroll viewport. Long clips are far wider
   * than the visible lane (at 80px/s a 2-minute clip is ~9,600px), so
   * without this the playhead simply travels off-screen and looks frozen
   * at the last visible second.
   */
  const scrollToPlayhead = useCallback((x: number, edgeInset = 0) => {
    const scroller = scrollRef.current;
    if (!scroller || scroller.clientWidth <= 0) return;
    const left = scroller.scrollLeft;
    const right = left + scroller.clientWidth;
    if (x < left) {
      scroller.scrollLeft = Math.max(0, x - 40);
    } else if (x > right - edgeInset) {
      scroller.scrollLeft = Math.max(0, x - scroller.clientWidth * 0.25);
    }
  }, []);

  function zoomBy(factor: number) {
    setPixelsPerSecond((prev) =>
      clamp(
        Math.round(prev * factor),
        MIN_PIXELS_PER_SECOND,
        MAX_PIXELS_PER_SECOND,
      ),
    );
  }

  function zoomToFit() {
    const scroller = scrollRef.current;
    if (!scroller || extent <= 0) return;
    setPixelsPerSecond(
      clamp(
        Math.floor(scroller.clientWidth / extent),
        MIN_PIXELS_PER_SECOND,
        MAX_PIXELS_PER_SECOND,
      ),
    );
  }

  function seekTo(t: number) {
    const clamped = clamp(t, 0, extent);
    setTime(clamped);
    scrollToPlayhead(clamped * pixelsPerSecond);
    const video = videoRef.current;
    if (video) video.currentTime = timelineToSourceTime(clamped);
  }

  useEffect(() => {
    latestRef.current = { time, totalDuration, extent };
  });

  useImperativeHandle(handleRef, () => ({
    get playhead() {
      return latestRef.current.time;
    },
    seekTo(t: number) {
      const { extent: ext } = latestRef.current;
      const clamped = clamp(t, 0, ext);
      setTime(clamped);
      scrollToPlayhead(clamped * pixelsPerSecond);
      const video = videoRef.current;
      if (video) {
        video.currentTime = timelineToSource(segmentsRef.current, clamped);
      }
    },
  }), [scrollToPlayhead]);

  /**
   * Pointer x → timeline time (the lane is in compacted timeline coords).
   * Deliberately NOT clamped to the current extent: segment edge drags are
   * delta-based from the drag origin, and overlay clips must be draggable
   * past the current end (extending the timeline as they go) — the pointer
   * routinely sits outside the lane's current width mid-drag. The generous
   * upper clamp only guards against runaway coordinates.
   */
  function timeAtClientX(clientX: number): number {
    const lane = laneRef.current;
    if (!lane) return 0;
    const rect = lane.getBoundingClientRect();
    if (!rect.width) return 0;
    return clamp(
      (clientX - rect.left) / pixelsPerSecond,
      -aRollDuration,
      Math.max(aRollDuration, extent) + 3600,
    );
  }

  /** Lane under a pointer Y (cross-lane drag targeting), else null. */
  function laneAtClientY(clientY: number): SplitLane | null {
    const lane = laneRef.current;
    if (!lane) return null;
    for (const el of lane.querySelectorAll<HTMLElement>("[data-lane]")) {
      const rect = el.getBoundingClientRect();
      if (clientY >= rect.top && clientY < rect.bottom) {
        return el.dataset.lane as SplitLane;
      }
    }
    return null;
  }

  function beginDrag(event: ReactPointerEvent<HTMLElement>, state: DragState) {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    // Working in a lane makes it the Split target (scrubbing/reordering
    // the lane stack itself does not).
    if (state.kind.startsWith("segment-")) setSplitLane("aRoll");
    else if (state.kind.startsWith("broll-")) setSplitLane("broll");
    else if (state.kind.startsWith("image-")) setSplitLane("image");
    else if (state.kind.startsWith("text-")) setSplitLane("text");
    else if (state.kind.startsWith("avatar-")) setSplitLane("avatar");
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { ...state, pointerId: event.pointerId };
  }

  function moveDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    // The lane is in compacted timeline coordinates, so the pointer already
    // gives timeline time directly.
    const t = timeAtClientX(event.clientX);
    // Carry move drags toward the scrolled edge so a clip can be dragged
    // past the visible pane (the extent grows as it moves).
    if (drag.kind.endsWith("-move")) {
      const scroller = scrollRef.current;
      if (scroller && scroller.clientWidth > 0) {
        const rect = scroller.getBoundingClientRect();
        if (event.clientX > rect.right - 48) {
          scroller.scrollLeft += event.clientX - (rect.right - 48);
        } else if (event.clientX < rect.left + 48) {
          scroller.scrollLeft = Math.max(
            0,
            scroller.scrollLeft - (rect.left + 48 - event.clientX),
          );
        }
      }
    }

    if (drag.kind === "scrub") {
      seekTo(t);
      return;
    }
    if (drag.kind === "segment-move") {
      // Body drag reorders the segment in the compacted sequence: preview
      // the new order live (committed once on drop, like lane reordering).
      const dragged = drag.snapshot.find((s) => s.id === drag.id);
      if (!dragged) return;
      const lengthSec = dragged.timelineEndSec - dragged.timelineStartSec;
      const center = t - drag.grabOffsetSec + lengthSec / 2;
      const remaining = drag.snapshot.filter((s) => s.id !== drag.id);
      let insertAt = 0;
      for (const s of remaining) {
        if (center >= (s.timelineStartSec + s.timelineEndSec) / 2) insertAt += 1;
      }
      drag.previewIndex = insertAt;
      const order = remaining.map((s) => s.id);
      order.splice(insertAt, 0, drag.id);
      setSegmentDragOrder(order);
      return;
    }
    if (drag.kind === "segment-start" || drag.kind === "segment-end") {
      // Edge drags are delta-based from the drag origin: in compacted
      // coordinates the edge's own position moves as segments resize, so an
      // absolute pointer->source mapping would feed back on itself.
      const delta = t - drag.originTime;
      const nextAroll =
        drag.kind === "segment-start"
          ? adjustSegmentStart(
              timeline.aRoll,
              drag.id,
              drag.originalStartSec + delta,
              aRollDuration,
            )
          : adjustSegmentEnd(
              timeline.aRoll,
              drag.id,
              drag.originalEndSec + delta,
              aRollDuration,
            );
      onChange(
        { ...timeline, aRoll: nextAroll },
        { kind: "aRoll", which: drag.kind === "segment-start" ? "start" : "end" },
      );
      return;
    }
    if (drag.kind === "broll-move" || drag.kind === "broll-start" || drag.kind === "broll-end") {
      const clip = drag.clip;
      let next: BRollClip;
      if (drag.kind === "broll-move") {
        const start = Math.max(0, t - drag.grabOffsetSec);
        next = { ...clip, timelineStartSec: start };
      } else if (drag.kind === "broll-start") {
        const start = clamp(t, 0, clip.timelineStartSec + clip.durationSec - MIN_CLIP_SECONDS);
        next = {
          ...clip,
          timelineStartSec: start,
          sourceStartSec: Math.max(0, clip.sourceStartSec + (start - clip.timelineStartSec)),
          durationSec: clip.durationSec - (start - clip.timelineStartSec),
        };
      } else {
        const end = Math.max(clip.timelineStartSec + MIN_CLIP_SECONDS, t);
        next = { ...clip, durationSec: end - clip.timelineStartSec };
      }
      if (drag.kind === "broll-move") {
        drag.latest = next;
        setHoverLane(laneAtClientY(event.clientY) === "avatar" && avatarUrl ? "avatar" : null);
      }
      onChange(
        {
          ...timeline,
          bRoll: timeline.bRoll.map((c) => (c.id === clip.id ? next : c)),
        },
        { kind: "bRoll", id: clip.id },
      );
      return;
    }
    if (
      drag.kind === "avatar-move" ||
      drag.kind === "avatar-start" ||
      drag.kind === "avatar-end"
    ) {
      const clip = drag.clip;
      let next: AvatarClip;
      if (drag.kind === "avatar-move") {
        const start = Math.max(0, t - drag.grabOffsetSec);
        next = { ...clip, timelineStartSec: start };
      } else if (drag.kind === "avatar-start") {
        const start = clamp(
          t,
          0,
          clip.timelineStartSec + clip.durationSec - MIN_CLIP_SECONDS,
        );
        const delta = start - clip.timelineStartSec;
        const sourceStartSec = clamp(
          clip.sourceStartSec + delta,
          0,
          Math.max(0, avatarSourceDuration - MIN_CLIP_SECONDS),
        );
        next = {
          ...clip,
          timelineStartSec: start,
          sourceStartSec,
          durationSec: Math.max(
            MIN_CLIP_SECONDS,
            clip.durationSec - (sourceStartSec - clip.sourceStartSec),
          ),
        };
      } else {
        const end = Math.max(clip.timelineStartSec + MIN_CLIP_SECONDS, t);
        // The source end is the other bound: trimming right past the end of
        // the avatar footage would run the clip dry mid-window.
        const maxDuration = Math.max(
          MIN_CLIP_SECONDS,
          avatarSourceDuration - clip.sourceStartSec,
        );
        next = {
          ...clip,
          durationSec: Math.min(end - clip.timelineStartSec, maxDuration),
        };
      }
      if (drag.kind === "avatar-move") {
        drag.latest = next;
        setHoverLane(laneAtClientY(event.clientY) === "broll" ? "broll" : null);
      }
      onChange(
        {
          ...timeline,
          avatarClips: avatarClips.map((c) => (c.id === clip.id ? next : c)),
        },
        { kind: "avatar", id: clip.id },
      );
      return;
    }
    if (drag.kind === "lane-reorder") {
      const target = clamp(
        drag.startIndex + Math.round((event.clientY - drag.startY) / laneHeightPx),
        0,
        displayLanes.length - 1,
      );
      setLaneDragOrder((prev) => {
        const next = (prev ?? laneOrder).filter((kind) => kind !== drag.layer);
        next.splice(target, 0, drag.layer);
        return next;
      });
      return;
    }
    if (
      drag.kind === "image-move" ||
      drag.kind === "image-start" ||
      drag.kind === "image-end"
    ) {
      const clip = drag.clip;
      let next: ImageClip;
      if (drag.kind === "image-move") {
        const start = Math.max(0, t - drag.grabOffsetSec);
        next = { ...clip, startSec: start };
      } else if (drag.kind === "image-start") {
        const start = clamp(
          t,
          0,
          clip.startSec + clip.durationSec - MIN_CLIP_SECONDS,
        );
        next = {
          ...clip,
          startSec: start,
          durationSec: clip.durationSec - (start - clip.startSec),
        };
      } else {
        const end = Math.max(clip.startSec + MIN_CLIP_SECONDS, t);
        next = { ...clip, durationSec: end - clip.startSec };
      }
      onChange(
        {
          ...timeline,
          images: (timeline.images ?? []).map((c) =>
            c.id === clip.id ? next : c,
          ),
        },
        { kind: "image", id: clip.id },
      );
      return;
    }
    if (drag.kind !== "text-move" && drag.kind !== "text-start" && drag.kind !== "text-end") {
      return;
    }
    // text tracks
    const overlay = drag.overlay;
    const duration = overlay.endSec - overlay.startSec;
    let next: TextOverlay;
    if (drag.kind === "text-move") {
      const start = Math.max(0, t - drag.grabOffsetSec);
      next = { ...overlay, startSec: start, endSec: start + duration };
    } else if (drag.kind === "text-start") {
      const start = clamp(t, 0, overlay.endSec - MIN_CLIP_SECONDS);
      next = { ...overlay, startSec: start };
    } else {
      const end = Math.max(overlay.startSec + MIN_CLIP_SECONDS, t);
      next = { ...overlay, endSec: end };
    }
    onChange(
      {
        ...timeline,
        texts: timeline.texts.map((o) => (o.id === overlay.id ? next : o)),
      },
      { kind: "text", id: overlay.id },
    );
  }

  /**
   * Cross-lane drop: an avatar clip released over the B-roll lane becomes
   * a B-roll clip sourced from the avatar video. File-backed clips reuse
   * their file; shared-source clips fetch the avatar media once. A failed
   * fetch leaves the clip on the Avatar lane at its dropped position
   * (already committed by the move drag).
   */
  async function convertAvatarDropToBRoll(clip: AvatarClip) {
    let file = clip.file;
    let previewUrl = clip.previewUrl;
    if (!file || !previewUrl) {
      if (!avatarUrl) return;
      try {
        const { fetchValidatedAvatarBlob } = await import("@/lib/videos/avatar-video");
        const blob = await fetchValidatedAvatarBlob(avatarUrl);
        file = new File([blob], "avatar-clip.mp4", {
          type: blob.type || "video/mp4",
        });
        previewUrl = URL.createObjectURL(file);
      } catch {
        return;
      }
    }
    const converted = avatarClipToBRollClip(
      clip,
      file,
      previewUrl,
      timeline.avatarPlacement,
    );
    onChange(
      {
        ...timeline,
        avatarClips: avatarClips.filter((c) => c.id !== clip.id),
        bRoll: [...timeline.bRoll, converted],
      },
      { kind: "bRoll", id: converted.id },
    );
  }

  function endDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.kind === "segment-move") {
      if (drag.previewIndex !== drag.originalIndex) {
        onChange({
          ...timeline,
          aRoll: moveSegment(timeline.aRoll, drag.id, drag.previewIndex, aRollDuration),
        });
      }
      setSegmentDragOrder(null);
      return;
    }
    if (drag.kind === "avatar-move") {
      setHoverLane(null);
      if (laneAtClientY(event.clientY) === "broll") {
        void convertAvatarDropToBRoll(drag.latest ?? drag.clip);
      }
      return;
    }
    if (drag.kind === "broll-move") {
      setHoverLane(null);
      if (avatarUrl && laneAtClientY(event.clientY) === "avatar") {
        const clip = drag.latest ?? drag.clip;
        const converted = bRollClipToAvatarClip(clip);
        onChange(
          {
            ...timeline,
            bRoll: timeline.bRoll.filter((c) => c.id !== clip.id),
            avatarClips: [...avatarClips, converted],
          },
          { kind: "avatar", id: converted.id },
        );
      }
      return;
    }
    if (drag.kind === "lane-reorder") {
      if (
        laneDragOrder &&
        laneDragOrder.some((kind, index) => kind !== laneOrder[index])
      ) {
        onChange({ ...timeline, trackOrder: [...laneDragOrder].reverse() });
      }
      setLaneDragOrder(null);
    }
  }

  function togglePlayback() {
    const video = videoRef.current;
    if (!video) return;
    if (playing) {
      video.pause();
      setPlaying(false);
    } else {
      if (time >= extent) seekTo(0);
      void video.play().catch(() => setPlaying(false));
      setPlaying(true);
    }
  }

  function nudge(
    event: KeyboardEvent<HTMLElement>,
    apply: (delta: number) => void,
  ) {
    if (disabled) return;
    const direction =
      event.key === "ArrowLeft" || event.key === "ArrowDown"
        ? -1
        : event.key === "ArrowRight" || event.key === "ArrowUp"
          ? 1
          : 0;
    if (!direction) return;
    event.preventDefault();
    event.stopPropagation();
    apply(direction * (event.shiftKey ? NUDGE_SHIFT_SECONDS : NUDGE_SECONDS));
  }

  // The lane uses compacted TIMELINE coordinates: segments lay end-to-end
  // in playback order and every element (segments, B-roll, text, playhead)
  // is positioned at its timeline-time pixel. Segment blocks therefore show
  // the sequence the bake will produce; source mapping happens only where
  // the hidden element clock is read/written.
  const playheadStyle: CSSProperties = {
    left: `${time * pixelsPerSecond}px`,
  };
  const segmentLayouts = computeSegmentLayouts(displaySegments, pixelsPerSecond);
  // Tick density adapts to zoom so second labels never overlap when zoomed out.
  const rulerStepSeconds =
    pixelsPerSecond >= 40 ? 1 : pixelsPerSecond >= 22 ? 2 : pixelsPerSecond >= 12 ? 5 : pixelsPerSecond >= 7 ? 10 : 15;

  // Playhead follows the A-roll video. The playhead is the inverse segment
  // mapping of the element's source clock, so split/reordered segments place
  // the playhead correctly. During playback the element also seeks across
  // segment boundaries: when the source clock passes the current segment's
  // end, jump to the next segment's source start.
  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onTime = () => {
      const sourceTime = video.currentTime;
      const current = segmentsRef.current;
      const t = clamp(sourceToTimeline(current, sourceTime), 0, extent);
      setTime(t);
      if (t >= totalDuration - 0.02 && !video.paused) {
        // A-roll finished. With an overlay tail beyond it, hold the last
        // frame and let the tail clock (below) run the playhead on; this
        // pause is element-internal, playback state stays on.
        video.pause();
        if (extent <= totalDuration + 0.02) setPlaying(false);
        return;
      }
      // Boundary jump: if the source clock has run past the segment it was
      // playing, seek to the source frame the playhead now maps to.
      if (!video.paused) {
        const target = timelineToSource(current, t);
        if (Math.abs(target - sourceTime) > 0.3) {
          video.currentTime = target;
        }
      }
    };
    video.addEventListener("timeupdate", onTime);
    const t = clamp(sourceToTimeline(segmentsRef.current, video.currentTime), 0, extent);
    setTime(t);
    return () => video.removeEventListener("timeupdate", onTime);
  }, [totalDuration, extent]);

  // Tail clock: past the A-roll end the source element stops advancing, so
  // walk the playhead on wall time until the extent. Overlay clips placed
  // in the tail preview against this clock, exactly like the bake.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const { time: current, totalDuration: total, extent: ext } = latestRef.current;
      if (current >= ext) {
        setPlaying(false);
        return;
      }
      if (current >= total - 0.02) {
        setTime(Math.min(ext, current + Math.max(0, dt)));
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  /** Element ended/paused: keep tail playback running when a tail exists. */
  function handleSourceEndedOrPaused() {
    const { time: t, totalDuration: total, extent: ext } = latestRef.current;
    if (ext > total && t >= total - 0.05 && t < ext) return;
    setPlaying(false);
  }

  // During playback the lane scrolls to keep the advancing playhead in
  // view (with a small right-edge inset so it doesn't hug the border).
  useEffect(() => {
    if (playing) {
      scrollToPlayhead(time * pixelsPerSecond, 48);
    } else {
      // Keep the playhead in view across zooms/seeks while paused too.
      scrollToPlayhead(time * pixelsPerSecond);
    }
  }, [time, playing, pixelsPerSecond, scrollToPlayhead]);

  // Sync the element if the timeline/segments change underneath it.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const target = timelineToSourceTime(time);
    if (Math.abs(video.currentTime - target) > 0.25) {
      video.currentTime = target;
    }
    // Only resync when the segment layout changes; timeupdate drives normal
    // playback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segments]);

  useEffect(() => {
    const video = videoRef.current;
    if (disabled && video && !video.paused) {
      video.pause();
      setPlaying(false);
    }
  }, [disabled]);

  // The hidden element is the preview's only audible A-roll source; keep its
  // mute property in sync with the clip (the JSX attribute alone does not
  // update the property after mount) and with per-segment mute at the
  // current playhead.
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = Boolean(
        timeline.aRoll.muted ||
          segmentAtTimelineTime(segmentsRef.current, time)?.muted,
      );
    }
  }, [timeline.aRoll.muted, segments, time]);

  return (
    <div className="flex flex-col gap-2">
      <video
        ref={videoRef}
        src={aRollUrl}
        playsInline
        preload="metadata"
        muted={Boolean(timeline.aRoll.muted)}
        onEnded={handleSourceEndedOrPaused}
        onPause={handleSourceEndedOrPaused}
        className="hidden"
        aria-hidden="true"
        data-testid="timeline-a-roll"
      />
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          onClick={togglePlayback}
          disabled={disabled}
          aria-label={playing ? "Pause preview" : "Play preview"}
        >
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          aria-label="Split at playhead"
          title={`Split the ${splitLane === "aRoll" ? "A-roll" : splitLane === "avatar" ? "avatar clip" : splitLane === "broll" ? "B-roll clip" : splitLane === "image" ? "image clip" : "text overlay"} at the playhead`}
          onClick={() => {
            // Split cuts only the selected lane (the last lane clicked,
            // focused, or dragged in; A-roll by default) — never every
            // track at once.
            switch (splitLane) {
              case "avatar": {
                if (!avatarUrl) return;
                const nextAvatarClips = splitAvatarClipsAt(avatarClips, time);
                if (nextAvatarClips !== avatarClips) {
                  onChange({ ...timeline, avatarClips: nextAvatarClips });
                }
                return;
              }
              case "broll": {
                const nextBRoll = splitBRollClipsAt(timeline.bRoll, time);
                if (nextBRoll !== timeline.bRoll) {
                  onChange({ ...timeline, bRoll: nextBRoll });
                }
                return;
              }
              case "image": {
                const current = timeline.images ?? [];
                const nextImages = splitImageClipsAt(current, time);
                if (nextImages !== current) {
                  onChange({ ...timeline, images: nextImages });
                }
                return;
              }
              case "text": {
                const nextTexts = splitTextOverlaysAt(timeline.texts, time);
                if (nextTexts !== timeline.texts) {
                  onChange({ ...timeline, texts: nextTexts });
                }
                return;
              }
              default:
                onChange({
                  ...timeline,
                  aRoll: splitSegmentAt(timeline.aRoll, time, aRollDuration),
                });
            }
          }}
        >
          <Scissors aria-hidden="true" />
          Split
        </Button>
        <span className="tabular-nums">
          {timeLabel(time)} / {timeLabel(extent)}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <span className="text-[10px] font-medium text-muted-foreground">Tracks</span>
          <input
            type="range"
            min={MIN_LANE_HEIGHT_PX}
            max={MAX_LANE_HEIGHT_PX}
            step={LANE_HEIGHT_STEP_PX}
            value={laneHeightPx}
            disabled={disabled}
            aria-label="Track height"
            title="Track height"
            className="h-1.5 w-16 accent-primary"
            onChange={(event) =>
              setLaneHeightPx(snapLaneHeight(Number(event.target.value)))
            }
          />
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={() => zoomBy(1 / ZOOM_STEP)}
            disabled={disabled || pixelsPerSecond <= MIN_PIXELS_PER_SECOND}
            aria-label="Zoom out timeline"
            title="Zoom out"
          >
            <ZoomOut aria-hidden="true" />
          </Button>
          <input
            type="range"
            min={MIN_PIXELS_PER_SECOND}
            max={MAX_PIXELS_PER_SECOND}
            step={1}
            value={pixelsPerSecond}
            disabled={disabled}
            aria-label="Timeline zoom"
            className="h-1.5 w-28 accent-primary"
            onChange={(event) =>
              setPixelsPerSecond(
                clamp(
                  Number(event.target.value) || 80,
                  MIN_PIXELS_PER_SECOND,
                  MAX_PIXELS_PER_SECOND,
                ),
              )
            }
          />
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={() => zoomBy(ZOOM_STEP)}
            disabled={disabled || pixelsPerSecond >= MAX_PIXELS_PER_SECOND}
            aria-label="Zoom in timeline"
            title="Zoom in"
          >
            <ZoomIn aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={zoomToFit}
            disabled={disabled || extent <= 0}
            aria-label="Fit timeline to width"
            title="Fit the whole timeline to the visible width"
          >
            Fit
          </Button>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="overflow-x-auto rounded-md border border-border bg-muted/30"
      >
        <div
          className="relative"
          style={{ width: contentWidth, minWidth: "100%" }}
        >
          {/* Ruler */}
          <div
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label="Timeline playhead"
            aria-valuemin={0}
            aria-valuemax={Number(extent.toFixed(1))}
            aria-valuenow={Number(time.toFixed(1))}
            aria-valuetext={`${timeLabel(time)} of ${timeLabel(extent)}`}
            aria-disabled={disabled}
            onPointerDown={(e) => {
              beginDrag(e, { kind: "scrub", pointerId: e.pointerId });
              seekTo(timeAtClientX(e.clientX));
            }}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={(e) => nudge(e, (delta) => seekTo(time + delta))}
            className="relative h-6 cursor-ew-resize touch-none select-none border-b border-border bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {Array.from(
              { length: Math.floor(extent / rulerStepSeconds) + 1 },
              (_, i) => i * rulerStepSeconds,
            ).map((sec) => (
              <span
                key={sec}
                className="pointer-events-none absolute top-0 h-full border-l border-border/70 pl-1 text-[9px] leading-6 text-muted-foreground"
                style={{ left: sec * pixelsPerSecond }}
              >
                {`${sec}s`}
              </span>
            ))}
            <div
              data-testid="playhead"
              className="pointer-events-none absolute top-0 z-20 h-full w-px bg-primary"
              style={playheadStyle}
            />
          </div>

          {/* Track lanes share the ruler's coordinate space and drag surface. */}
          <div
            ref={laneRef}
            data-testid="timeline-lane"
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onPointerDownCapture={(e) => {
              const laneEl = (e.target as HTMLElement).closest<HTMLElement>("[data-lane]");
              if (laneEl?.dataset.lane) setSplitLane(laneEl.dataset.lane as SplitLane);
            }}
            onFocusCapture={(e) => {
              const laneEl = (e.target as HTMLElement).closest<HTMLElement>("[data-lane]");
              if (laneEl?.dataset.lane) setSplitLane(laneEl.dataset.lane as SplitLane);
            }}
            className="relative flex flex-col"
          >
            {/* A-roll segments laid end-to-end in playback (compacted
                timeline) order. Removed source simply does not appear; each
                segment's edges drag its own source bounds. */}
            <div
              data-lane="aRoll"
              className="relative border-b border-border/60 bg-card/40"
              style={{ order: 0, height: laneHeightPx }}
            >
              <span className="pointer-events-none absolute left-1 top-1 z-10 text-[9px] font-medium text-muted-foreground">
                A-roll
              </span>
              {displaySegments.map((segment, index) => {
                const left = segmentLayouts[index].left;
                const width = Math.max(
                  segmentLayouts[index].length * pixelsPerSecond,
                  12,
                );
                const label = `Segment ${index + 1}`;
                return (
                  <div
                    key={segment.id}
                    data-testid={`a-roll-segment-${segment.id}`}
                    role="group"
                    aria-label={label}
                    title="Drag to reorder this segment"
                    onPointerDown={(e) => {
                      const canonicalLayouts = computeSegmentLayouts(segments, pixelsPerSecond);
                      const canonicalIndex = segments.findIndex((s) => s.id === segment.id);
                      const startSec = canonicalLayouts[canonicalIndex].left / pixelsPerSecond;
                      beginDrag(e, {
                        kind: "segment-move",
                        pointerId: e.pointerId,
                        id: segment.id,
                        grabOffsetSec: timeAtClientX(e.clientX) - startSec,
                        originalIndex: canonicalIndex,
                        previewIndex: canonicalIndex,
                        snapshot: segments.map((s, i) => ({
                          id: s.id,
                          startSec: s.startSec,
                          endSec: s.endSec,
                          timelineStartSec: canonicalLayouts[i].left / pixelsPerSecond,
                          timelineEndSec:
                            canonicalLayouts[i].left / pixelsPerSecond +
                            canonicalLayouts[i].length,
                        })),
                      });
                    }}
                    className="absolute top-[18px] z-10 flex h-[18px] cursor-move touch-none items-center gap-0.5 rounded bg-primary/40 px-0.5"
                    style={{ left, width, top: 18, height: clipHeightPx }}
                  >
                    {(["start", "end"] as const).map((edge) => (
                      <span
                        key={edge}
                        role="slider"
                        tabIndex={disabled ? -1 : 0}
                        aria-label={`Trim segment ${index + 1} ${edge}`}
                        aria-valuemin={0}
                        aria-valuemax={Number(aRollDuration.toFixed(1))}
                        aria-valuenow={Number(
                          (edge === "start"
                            ? segment.startSec
                            : segment.endSec
                          ).toFixed(1),
                        )}
                        aria-disabled={disabled}
                        onPointerDown={(e) =>
                          beginDrag(e, {
                            kind:
                              edge === "start"
                                ? "segment-start"
                                : "segment-end",
                            pointerId: e.pointerId,
                            id: segment.id,
                            originTime: timeAtClientX(e.clientX),
                            originalStartSec: segment.startSec,
                            originalEndSec: segment.endSec,
                          })
                        }
                        onKeyDown={(e) =>
                          nudge(e, (delta) => {
                            const nextAroll =
                              edge === "start"
                                ? adjustSegmentStart(
                                    timeline.aRoll,
                                    segment.id,
                                    segment.startSec + delta,
                                    aRollDuration,
                                  )
                                : adjustSegmentEnd(
                                    timeline.aRoll,
                                    segment.id,
                                    segment.endSec + delta,
                                    aRollDuration,
                                  );
                            onChange(
                              { ...timeline, aRoll: nextAroll },
                              { kind: "aRoll", which: edge },
                            );
                          })
                        }
                        className={cn(
                          "absolute top-0 h-full w-2 cursor-ew-resize touch-none bg-primary-foreground/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          edge === "start" ? "left-0" : "right-0",
                          disabled && "cursor-not-allowed opacity-50",
                        )}
                      />
                    ))}
                    {index > 0 ? (
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        disabled={disabled}
                        aria-label={`Move segment ${segment.id} left`}
                        title="Move earlier"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() =>
                          onChange(
                            {
                              ...timeline,
                              aRoll: moveSegment(timeline.aRoll, segment.id, index - 1, aRollDuration),
                            },
                          )
                        }
                      >
                        <ArrowLeft aria-hidden="true" />
                      </Button>
                    ) : null}
                    {index < segments.length - 1 ? (
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        disabled={disabled}
                        aria-label={`Move segment ${segment.id} right`}
                        title="Move later"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() =>
                          onChange(
                            {
                              ...timeline,
                              aRoll: moveSegment(timeline.aRoll, segment.id, index + 1, aRollDuration),
                            },
                          )
                        }
                      >
                        <ArrowRight aria-hidden="true" />
                      </Button>
                    ) : null}
                    {segments.length > 1 ? (
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        disabled={disabled}
                        aria-label={`Delete segment ${segment.id}`}
                        title="Remove this segment"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() =>
                          onChange(
                            {
                              ...timeline,
                              aRoll: removeSegment(timeline.aRoll, segment.id, aRollDuration),
                            },
                          )
                        }
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={disabled}
                      aria-label={
                        segment.muted
                          ? `Unmute segment ${index + 1}`
                          : `Mute segment ${index + 1}`
                      }
                      title={
                        segment.muted
                          ? "Unmute this segment"
                          : "Mute only this segment"
                      }
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() =>
                        onChange({
                          ...timeline,
                          aRoll: {
                            ...timeline.aRoll,
                            trim: null,
                            segments: segments.map((s) => {
                              if (s.id !== segment.id) return s;
                              if (s.muted) {
                                const { muted: _muted, ...rest } = s;
                                return rest;
                              }
                              return { ...s, muted: true };
                            }),
                          },
                        })
                      }
                    >
                      {segment.muted ? (
                        <VolumeX aria-hidden="true" />
                      ) : (
                        <Volume2 aria-hidden="true" />
                      )}
                    </Button>
                  </div>
                );
              })}
            </div>

            {/* B-roll track */}
            <div
              data-lane="broll"
              className={cn(
                "relative border-b border-border/60 bg-card/20",
                hoverLane === "broll" && "bg-primary/10 ring-2 ring-inset ring-primary/60",
              )}
              style={{ order: 1 + laneIndex("broll"), height: laneHeightPx }}
            >
              {renderLaneHeader("broll", "B-roll")}
              {timeline.bRoll.map((clip) => {
                const left = clip.timelineStartSec * pixelsPerSecond;
                const width = Math.max(clip.durationSec * pixelsPerSecond, 12);
                return (
                  <div
                    key={clip.id}
                    role="button"
                    tabIndex={disabled ? -1 : 0}
                    aria-label={`B-roll clip ${clip.file.name}. Arrow keys move.`}
                    aria-roledescription="movable B-roll clip"
                    aria-disabled={disabled}
                    onPointerDown={(e) =>
                      beginDrag(e, {
                        kind: "broll-move",
                        pointerId: e.pointerId,
                        clip,
                        grabOffsetSec:
                          timeAtClientX(e.clientX) - clip.timelineStartSec,
                      })
                    }
                    onKeyDown={(e) =>
                      nudge(e, (delta) => {
                        const start = Math.max(0, clip.timelineStartSec + delta);
                        onChange(
                          {
                            ...timeline,
                            bRoll: timeline.bRoll.map((c) =>
                              c.id === clip.id ? { ...c, timelineStartSec: start } : c,
                            ),
                          },
                          { kind: "bRoll", id: clip.id },
                        );
                      })
                    }
                    className={cn(
                      "absolute top-[18px] flex h-[18px] cursor-move touch-none select-none items-center overflow-hidden rounded bg-emerald-500/70 px-3 text-[9px] font-medium text-emerald-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      disabled && "cursor-not-allowed opacity-50",
                    )}
                    style={{ left, width, top: 18, height: clipHeightPx }}
                  >
                    <span className="pointer-events-none truncate">{clip.file.name}</span>
                    <button
                      type="button"
                      aria-label={
                        clip.muted
                          ? `Unmute B-roll clip ${clip.file.name}`
                          : `Mute B-roll clip ${clip.file.name}`
                      }
                      title={clip.muted ? "Unmute this clip" : "Mute only this clip"}
                      disabled={disabled}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() =>
                        onChange(
                          {
                            ...timeline,
                            bRoll: timeline.bRoll.map((c) => {
                              if (c.id !== clip.id) return c;
                              if (c.muted) {
                                const { muted: _muted, ...rest } = c;
                                return rest;
                              }
                              return { ...c, muted: true };
                            }),
                          },
                          { kind: "bRoll", id: clip.id },
                        )
                      }
                      className="absolute right-0.5 top-1/2 grid size-3.5 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-emerald-950/40 text-emerald-100 hover:bg-emerald-950/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {clip.muted ? (
                        <VolumeX aria-hidden="true" className="size-2.5" />
                      ) : (
                        <Volume2 aria-hidden="true" className="size-2.5" />
                      )}
                    </button>
                    {(["start", "end"] as const).map((edge) => (
                      <span
                        key={edge}
                        role="slider"
                        tabIndex={disabled ? -1 : 0}
                        aria-label={`Resize B-roll ${edge}`}
                        aria-valuemin={0}
                        aria-valuemax={Number(extent.toFixed(1))}
                        aria-valuenow={Number(
                          (edge === "start"
                            ? clip.timelineStartSec
                            : clip.timelineStartSec + clip.durationSec
                          ).toFixed(1),
                        )}
                        aria-disabled={disabled}
                        onPointerDown={(e) =>
                          beginDrag(e, {
                            kind: edge === "start" ? "broll-start" : "broll-end",
                            pointerId: e.pointerId,
                            clip,
                            grabOffsetSec: 0,
                          })
                        }
                        onKeyDown={(e) =>
                          nudge(e, (delta) => {
                            let next: BRollClip;
                            if (edge === "start") {
                              const start = clamp(
                                clip.timelineStartSec + delta,
                                0,
                                clip.timelineStartSec + clip.durationSec - MIN_CLIP_SECONDS,
                              );
                              next = {
                                ...clip,
                                timelineStartSec: start,
                                sourceStartSec: Math.max(
                                  0,
                                  clip.sourceStartSec + (start - clip.timelineStartSec),
                                ),
                                durationSec: clip.durationSec - (start - clip.timelineStartSec),
                              };
                            } else {
                              next = {
                                ...clip,
                                durationSec: Math.max(
                                  MIN_CLIP_SECONDS,
                                  clip.durationSec + delta,
                                ),
                              };
                            }
                            onChange(
                              {
                                ...timeline,
                                bRoll: timeline.bRoll.map((c) =>
                                  c.id === clip.id ? next : c,
                                ),
                              },
                              { kind: "bRoll", id: clip.id },
                            );
                          })
                        }
                        className={cn(
                          "absolute top-0 h-full w-2 cursor-ew-resize touch-none bg-emerald-900/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          edge === "start" ? "left-0" : "right-0",
                        )}
                      />
                    ))}
                  </div>
                );
              })}
            </div>

            {/* Text track */}
            <div
              data-lane="text"
              className="relative border-b border-border/60 bg-card/20"
              style={{ order: 1 + laneIndex("text"), height: laneHeightPx }}
            >
              {renderLaneHeader("text", "Text")}
              {timeline.texts.map((overlay) => {
                const left = overlay.startSec * pixelsPerSecond;
                const width = Math.max(
                  (overlay.endSec - overlay.startSec) * pixelsPerSecond,
                  12,
                );
                return (
                  <div
                    key={overlay.id}
                    role="button"
                    tabIndex={disabled ? -1 : 0}
                    aria-label={`Text overlay ${overlay.text || "untitled"}. Arrow keys move.`}
                    aria-roledescription="movable text overlay"
                    aria-disabled={disabled}
                    onPointerDown={(e) =>
                      beginDrag(e, {
                        kind: "text-move",
                        pointerId: e.pointerId,
                        overlay,
                        grabOffsetSec:
                          timeAtClientX(e.clientX) - overlay.startSec,
                      })
                    }
                    onKeyDown={(e) =>
                      nudge(e, (delta) => {
                        const duration = overlay.endSec - overlay.startSec;
                        const start = Math.max(0, overlay.startSec + delta);
                        onChange(
                          {
                            ...timeline,
                            texts: timeline.texts.map((o) =>
                              o.id === overlay.id
                                ? { ...o, startSec: start, endSec: start + duration }
                                : o,
                            ),
                          },
                          { kind: "text", id: overlay.id },
                        );
                      })
                    }
                    className={cn(
                      "absolute top-[18px] flex h-[18px] cursor-move touch-none select-none items-center overflow-hidden rounded bg-amber-400/80 px-3 text-[9px] font-medium text-amber-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      disabled && "cursor-not-allowed opacity-50",
                    )}
                    style={{ left, width, top: 18, height: clipHeightPx }}
                  >
                    <span className="pointer-events-none truncate">
                      {overlay.text || "Text"}
                    </span>
                    {(["start", "end"] as const).map((edge) => (
                      <span
                        key={edge}
                        role="slider"
                        tabIndex={disabled ? -1 : 0}
                        aria-label={`Resize text ${edge}`}
                        aria-valuemin={0}
                        aria-valuemax={Number(extent.toFixed(1))}
                        aria-valuenow={Number(
                          (edge === "start" ? overlay.startSec : overlay.endSec).toFixed(1),
                        )}
                        aria-disabled={disabled}
                        onPointerDown={(e) =>
                          beginDrag(e, {
                            kind: edge === "start" ? "text-start" : "text-end",
                            pointerId: e.pointerId,
                            overlay,
                            grabOffsetSec: 0,
                          })
                        }
                        onKeyDown={(e) =>
                          nudge(e, (delta) => {
                            const next: TextOverlay =
                              edge === "start"
                                ? {
                                    ...overlay,
                                    startSec: clamp(
                                      overlay.startSec + delta,
                                      0,
                                      overlay.endSec - MIN_CLIP_SECONDS,
                                    ),
                                  }
                                : {
                                    ...overlay,
                                    endSec: Math.max(
                                      overlay.startSec + MIN_CLIP_SECONDS,
                                      overlay.endSec + delta,
                                    ),
                                  };
                            onChange(
                              {
                                ...timeline,
                                texts: timeline.texts.map((o) =>
                                  o.id === overlay.id ? next : o,
                                ),
                              },
                              { kind: "text", id: overlay.id },
                            );
                          })
                        }
                        className={cn(
                          "absolute top-0 h-full w-2 cursor-ew-resize touch-none bg-amber-900/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          edge === "start" ? "left-0" : "right-0",
                        )}
                      />
                    ))}
                  </div>
                );
              })}
            </div>

            {/* Images track */}
            <div
              data-lane="image"
              className="relative border-b border-border/60 bg-card/20"
              style={{ order: 1 + laneIndex("image"), height: laneHeightPx }}
            >
              {renderLaneHeader("image", "Images")}
              {(timeline.images ?? []).map((clip) => {
                const left = clip.startSec * pixelsPerSecond;
                const width = Math.max(clip.durationSec * pixelsPerSecond, 12);
                return (
                  <div
                    key={clip.id}
                    role="button"
                    tabIndex={disabled ? -1 : 0}
                    aria-label={`Image clip ${clip.file.name}. Arrow keys move.`}
                    aria-roledescription="movable image clip"
                    aria-disabled={disabled}
                    onPointerDown={(e) =>
                      beginDrag(e, {
                        kind: "image-move",
                        pointerId: e.pointerId,
                        clip,
                        grabOffsetSec: timeAtClientX(e.clientX) - clip.startSec,
                      })
                    }
                    onKeyDown={(e) =>
                      nudge(e, (delta) => {
                        const start = Math.max(0, clip.startSec + delta);
                        onChange(
                          {
                            ...timeline,
                            images: (timeline.images ?? []).map((c) =>
                              c.id === clip.id ? { ...c, startSec: start } : c,
                            ),
                          },
                          { kind: "image", id: clip.id },
                        );
                      })
                    }
                    className={cn(
                      "absolute top-[18px] flex h-[18px] cursor-move touch-none select-none items-center overflow-hidden rounded bg-sky-400/80 px-3 text-[9px] font-medium text-sky-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      disabled && "cursor-not-allowed opacity-50",
                    )}
                    style={{ left, width, top: 18, height: clipHeightPx }}
                  >
                    <span className="pointer-events-none truncate">
                      {clip.file.name}
                    </span>
                    {(["start", "end"] as const).map((edge) => (
                      <span
                        key={edge}
                        role="slider"
                        tabIndex={disabled ? -1 : 0}
                        aria-label={`Resize image ${edge}`}
                        aria-valuemin={0}
                        aria-valuemax={Number(extent.toFixed(1))}
                        aria-valuenow={Number(
                          (edge === "start"
                            ? clip.startSec
                            : clip.startSec + clip.durationSec
                          ).toFixed(1),
                        )}
                        aria-disabled={disabled}
                        onPointerDown={(e) =>
                          beginDrag(e, {
                            kind: edge === "start" ? "image-start" : "image-end",
                            pointerId: e.pointerId,
                            clip,
                            grabOffsetSec: 0,
                          })
                        }
                        onKeyDown={(e) =>
                          nudge(e, (delta) => {
                            const next: ImageClip =
                              edge === "start"
                                ? {
                                    ...clip,
                                    startSec: clamp(
                                      clip.startSec + delta,
                                      0,
                                      clip.startSec +
                                        clip.durationSec -
                                        MIN_CLIP_SECONDS,
                                    ),
                                    durationSec: Math.max(
                                      MIN_CLIP_SECONDS,
                                      clip.durationSec - delta,
                                    ),
                                  }
                                : {
                                    ...clip,
                                    durationSec: Math.max(
                                      MIN_CLIP_SECONDS,
                                      clip.durationSec + delta,
                                    ),
                                  };
                            onChange(
                              {
                                ...timeline,
                                images: (timeline.images ?? []).map((c) =>
                                  c.id === clip.id ? next : c,
                                ),
                              },
                              { kind: "image", id: clip.id },
                            );
                          })
                        }
                        className={cn(
                          "absolute top-0 h-full w-2 cursor-ew-resize touch-none bg-sky-900/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          edge === "start" ? "left-0" : "right-0",
                        )}
                      />
                    ))}
                  </div>
                );
              })}
            </div>

            {/* Avatar track: placed clips like B-roll — drag to move along
                the timeline, edge handles trim the source, Split breaks the
                clip at the playhead, and gaps hide the avatar. */}
            {avatarUrl ? (
              <div
                data-lane="avatar"
                className={cn(
                  "relative bg-card/20",
                  hoverLane === "avatar" && "bg-primary/10 ring-2 ring-inset ring-primary/60",
                )}
                style={{ order: 1 + laneIndex("avatar"), height: laneHeightPx }}
              >
                {renderLaneHeader("avatar", "Avatar")}
                {avatarClips.map((clip) => {
                  const left = clip.timelineStartSec * pixelsPerSecond;
                  const width = Math.max(clip.durationSec * pixelsPerSecond, 12);
                  return (
                    <div
                      key={clip.id}
                      role="button"
                      tabIndex={disabled ? -1 : 0}
                      aria-label={`Avatar clip starting at ${clip.timelineStartSec.toFixed(1)} seconds. Arrow keys move.`}
                      aria-roledescription="movable avatar clip"
                      aria-disabled={disabled}
                      onPointerDown={(e) =>
                        beginDrag(e, {
                          kind: "avatar-move",
                          pointerId: e.pointerId,
                          clip,
                          grabOffsetSec:
                            timeAtClientX(e.clientX) - clip.timelineStartSec,
                        })
                      }
                      onKeyDown={(e) =>
                        nudge(e, (delta) => {
                          const start = Math.max(0, clip.timelineStartSec + delta);
                          onChange(
                            {
                              ...timeline,
                              avatarClips: avatarClips.map((c) =>
                                c.id === clip.id ? { ...c, timelineStartSec: start } : c,
                              ),
                            },
                            { kind: "avatar", id: clip.id },
                          );
                        })
                      }
                      className={cn(
                        "absolute top-[18px] flex h-[18px] cursor-move touch-none select-none items-center overflow-hidden rounded bg-violet-400/70 px-3 text-[9px] font-medium text-violet-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        disabled && "cursor-not-allowed opacity-50",
                      )}
                      style={{ left, width, top: 18, height: clipHeightPx }}
                    >
                      <span className="pointer-events-none truncate">
                        Talking avatar
                      </span>
                      {(["start", "end"] as const).map((edge) => (
                        <span
                          key={edge}
                          role="slider"
                          tabIndex={disabled ? -1 : 0}
                          aria-label={`Trim avatar clip at ${clip.timelineStartSec.toFixed(1)}s ${edge}`}
                          aria-valuemin={0}
                          aria-valuemax={Number(avatarSourceDuration.toFixed(1))}
                          aria-valuenow={Number(
                            (edge === "start"
                              ? clip.sourceStartSec
                              : clip.sourceStartSec + clip.durationSec
                            ).toFixed(1),
                          )}
                          aria-disabled={disabled}
                          onPointerDown={(e) =>
                            beginDrag(e, {
                              kind: edge === "start" ? "avatar-start" : "avatar-end",
                              pointerId: e.pointerId,
                              clip,
                              grabOffsetSec: 0,
                            })
                          }
                          onKeyDown={(e) =>
                            nudge(e, (delta) => {
                              let next: AvatarClip;
                              if (edge === "start") {
                                const start = clamp(
                                  clip.timelineStartSec + delta,
                                  0,
                                  clip.timelineStartSec + clip.durationSec - MIN_CLIP_SECONDS,
                                );
                                const sourceDelta = start - clip.timelineStartSec;
                                const sourceStartSec = clamp(
                                  clip.sourceStartSec + sourceDelta,
                                  0,
                                  Math.max(0, avatarSourceDuration - MIN_CLIP_SECONDS),
                                );
                                next = {
                                  ...clip,
                                  timelineStartSec: start,
                                  sourceStartSec,
                                  durationSec: Math.max(
                                    MIN_CLIP_SECONDS,
                                    clip.durationSec - (sourceStartSec - clip.sourceStartSec),
                                  ),
                                };
                              } else {
                                next = {
                                  ...clip,
                                  durationSec: Math.min(
                                    Math.max(
                                      MIN_CLIP_SECONDS,
                                      clip.durationSec + delta,
                                    ),
                                    Math.max(
                                      MIN_CLIP_SECONDS,
                                      avatarSourceDuration - clip.sourceStartSec,
                                    ),
                                  ),
                                };
                              }
                              onChange(
                                {
                                  ...timeline,
                                  avatarClips: avatarClips.map((c) =>
                                    c.id === clip.id ? next : c,
                                  ),
                                },
                                { kind: "avatar", id: clip.id },
                              );
                            })
                          }
                          className={cn(
                            "absolute top-0 h-full w-2 cursor-ew-resize touch-none bg-violet-900/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            edge === "start" ? "left-0" : "right-0",
                          )}
                        />
                      ))}
                      <button
                        type="button"
                        aria-label={
                          clip.muted
                            ? `Unmute avatar clip at ${clip.timelineStartSec.toFixed(1)} seconds`
                            : `Mute avatar clip at ${clip.timelineStartSec.toFixed(1)} seconds`
                        }
                        title={clip.muted ? "Unmute this clip" : "Mute only this clip"}
                        disabled={disabled}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() =>
                          onChange(
                            {
                              ...timeline,
                              avatarClips: avatarClips.map((c) => {
                                if (c.id !== clip.id) return c;
                                if (c.muted) {
                                  const { muted: _muted, ...rest } = c;
                                  return rest;
                                }
                                return { ...c, muted: true };
                              }),
                            },
                            { kind: "avatar", id: clip.id },
                          )
                        }
                        className="absolute right-[18px] top-1/2 grid size-3.5 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-violet-950/40 text-violet-100 hover:bg-violet-950/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {clip.muted ? (
                          <VolumeX aria-hidden="true" className="size-2.5" />
                        ) : (
                          <Volume2 aria-hidden="true" className="size-2.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete avatar clip at ${clip.timelineStartSec.toFixed(1)} seconds`}
                        title="Delete this avatar clip"
                        disabled={disabled}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() =>
                          onChange({
                            ...timeline,
                            avatarClips: avatarClips.filter((c) => c.id !== clip.id),
                          })
                        }
                        className="absolute right-0.5 top-1/2 grid size-3.5 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-violet-950/40 text-violet-100 hover:bg-violet-950/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Trash2 aria-hidden="true" className="size-2.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
