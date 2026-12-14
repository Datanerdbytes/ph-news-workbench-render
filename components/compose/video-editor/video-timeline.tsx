"use client";

import { ArrowLeft, ArrowRight, Pause, Play, Scissors, Trash2 } from "lucide-react";
import {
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
  clampTrim,
  moveSegment,
  removeSegment,
  resolveSegments,
  sourceToTimeline,
  splitSegmentAt,
  timelineDuration,
  timelineToSource,
  type ARollSegment,
  type BRollClip,
  type EditorTimeline,
  type TextOverlay,
  type TrimRange,
} from "@/lib/videos/edits";
import { cn } from "@/lib/utils";

export type TrackSelection =
  | { kind: "aRoll"; which: "start" | "end" }
  | { kind: "bRoll"; id: string }
  | { kind: "text"; id: string };

export type TimelineHandle = {
  playhead: number;
  seekTo: (timelineTime: number) => void;
};

type DragState =
  | { kind: "scrub"; pointerId: number }
  | { kind: "trim-start" | "trim-end"; pointerId: number; original: TrimRange }
  | {
      kind: "broll-move" | "broll-start" | "broll-end";
      pointerId: number;
      clip: BRollClip;
      grabOffsetSec: number;
    }
  | {
      kind: "text-move" | "text-start" | "text-end";
      pointerId: number;
      overlay: TextOverlay;
      grabOffsetSec: number;
    };

const MIN_CLIP_SECONDS = 0.1;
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

/** Shared timing scale + drag math for the three tracks. */
export function VideoTimeline({
  aRollUrl,
  aRollDuration,
  timeline,
  onChange,
  disabled,
  handleRef,
  pixelsPerSecond = 80,
}: {
  aRollUrl: string;
  aRollDuration: number;
  timeline: EditorTimeline;
  onChange: (next: EditorTimeline, selected?: TrackSelection) => void;
  disabled: boolean;
  handleRef: React.RefObject<TimelineHandle | null>;
  pixelsPerSecond?: number;
}) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const laneRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  // Latest time/total/trim for the imperative handle without stale closures.
  const latestRef = useRef({ time: 0, totalDuration: 0, trimStart: 0 });

  const totalDuration = timelineDuration(timeline, aRollDuration);
  // Canonical ordered segments: a single legacy trim resolves to one segment,
  // an untouched clip to the full source. All source-time mapping below goes
  // through these so split/reordered segments play back correctly.
  const segments = resolveSegments(timeline.aRoll, aRollDuration);
  // Legacy trim bounds, used only to keep the single-trim handles working on
  // the first/last segment. When segments exist the first segment's start and
  // the last segment's end define the same outer bounds.
  const trim: TrimRange = {
    startSec: segments[0]?.startSec ?? 0,
    endSec: segments[segments.length - 1]?.endSec ?? aRollDuration,
  };
  // Size the lane from the full source duration so the trim region is just a
  // highlighted window inside it — otherwise source outside the trim is
  // unreachable and the handles can't re-extend the trim.
  const contentWidth = Math.max(aRollDuration * pixelsPerSecond, 1);

  function timelineToSourceTime(t: number): number {
    return timelineToSource(segments, t);
  }

  function seekTo(t: number) {
    const clamped = clamp(t, 0, totalDuration);
    setTime(clamped);
    const video = videoRef.current;
    if (video) video.currentTime = timelineToSourceTime(clamped);
  }

  useEffect(() => {
    latestRef.current = { time, totalDuration, trimStart: trim.startSec };
  });

  useImperativeHandle(handleRef, () => ({
    get playhead() {
      return latestRef.current.time;
    },
    seekTo(t: number) {
      const { totalDuration: total, trimStart } = latestRef.current;
      const clamped = clamp(t, 0, total);
      setTime(clamped);
      const video = videoRef.current;
      if (video) video.currentTime = trimStart + clamped;
    },
  }), []);

  function timeAtClientX(clientX: number): number {
    const lane = laneRef.current;
    if (!lane) return 0;
    const rect = lane.getBoundingClientRect();
    if (!rect.width) return 0;
    return clamp((clientX - rect.left) / pixelsPerSecond, 0, aRollDuration);
  }

  function beginDrag(event: ReactPointerEvent<HTMLElement>, state: DragState) {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { ...state, pointerId: event.pointerId };
  }

  function moveDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const sourceTime = timeAtClientX(event.clientX);
    // Overlay windows live in compacted timeline coordinates. Invert the
    // segment mapping so pointer positions on the source-width lane never
    // land in removed footage. Single-trim timelines map identically to the
    // previous sourceTime - trim.startSec calculation.
    const t = sourceToTimeline(segments, sourceTime);

    if (drag.kind === "scrub") {
      seekTo(t);
      return;
    }
    if (drag.kind === "trim-start" || drag.kind === "trim-end") {
      const next =
        drag.kind === "trim-start"
          ? clampTrim({ ...drag.original, startSec: sourceTime }, aRollDuration)
          : clampTrim({ ...drag.original, endSec: sourceTime }, aRollDuration);
      onChange(
        { ...timeline, aRoll: { trim: next } },
        { kind: "aRoll", which: drag.kind === "trim-start" ? "start" : "end" },
      );
      return;
    }
    if (drag.kind === "broll-move" || drag.kind === "broll-start" || drag.kind === "broll-end") {
      const clip = drag.clip;
      let next: BRollClip;
      if (drag.kind === "broll-move") {
        const start = clamp(t - drag.grabOffsetSec, 0, Math.max(0, totalDuration - clip.durationSec));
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
        const end = clamp(t, clip.timelineStartSec + MIN_CLIP_SECONDS, totalDuration);
        next = { ...clip, durationSec: end - clip.timelineStartSec };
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
    if (drag.kind !== "text-move" && drag.kind !== "text-start" && drag.kind !== "text-end") {
      return;
    }
    // text tracks
    const overlay = drag.overlay;
    const duration = overlay.endSec - overlay.startSec;
    let next: TextOverlay;
    if (drag.kind === "text-move") {
      const start = clamp(t - drag.grabOffsetSec, 0, Math.max(0, totalDuration - duration));
      next = { ...overlay, startSec: start, endSec: start + duration };
    } else if (drag.kind === "text-start") {
      const start = clamp(t, 0, overlay.endSec - MIN_CLIP_SECONDS);
      next = { ...overlay, startSec: start };
    } else {
      const end = clamp(t, overlay.startSec + MIN_CLIP_SECONDS, totalDuration);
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

  function endDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
  }

  function togglePlayback() {
    const video = videoRef.current;
    if (!video) return;
    if (playing) {
      video.pause();
      setPlaying(false);
    } else {
      if (time >= totalDuration) seekTo(0);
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

  // The lane uses SOURCE coordinates: the full source spans contentWidth, and
  // every element (segments, B-roll, text, playhead) is positioned at its
  // source-time pixel. The playhead is the source frame the current timeline
  // time maps to, so it tracks correctly across split/reordered segments.
  const playheadSource = timelineToSource(segments, time);
  const playheadStyle: CSSProperties = {
    left: `${playheadSource * pixelsPerSecond}px`,
  };

  // Playhead follows the A-roll video. The playhead is the inverse segment
  // mapping of the element's source clock, so split/reordered segments place
  // the playhead correctly. During playback the element also seeks across
  // segment boundaries: when the source clock passes the current segment's
  // end, jump to the next segment's source start.
  const segmentsRef = useRef(segments);
  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onTime = () => {
      const sourceTime = video.currentTime;
      const current = segmentsRef.current;
      const t = clamp(sourceToTimeline(current, sourceTime), 0, totalDuration);
      setTime(t);
      if (t >= totalDuration - 0.02 && !video.paused) {
        video.pause();
        setPlaying(false);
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
    const t = clamp(sourceToTimeline(segmentsRef.current, video.currentTime), 0, totalDuration);
    setTime(t);
    return () => video.removeEventListener("timeupdate", onTime);
  }, [totalDuration]);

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
  }, [trim.startSec, trim.endSec, segments.length]);

  useEffect(() => {
    const video = videoRef.current;
    if (disabled && video && !video.paused) {
      video.pause();
      setPlaying(false);
    }
  }, [disabled]);

  return (
    <div className="flex flex-col gap-2">
      <video
        ref={videoRef}
        src={aRollUrl}
        playsInline
        preload="metadata"
        onEnded={() => setPlaying(false)}
        onPause={() => setPlaying(false)}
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
          title="Split the segment at the playhead"
          onClick={() =>
            onChange({
              ...timeline,
              aRoll: splitSegmentAt(timeline.aRoll, time, aRollDuration),
            })
          }
        >
          <Scissors aria-hidden="true" />
          Split
        </Button>
        <span className="tabular-nums">
          {timeLabel(time)} / {timeLabel(totalDuration)}
        </span>
      </div>

      <div className="overflow-x-auto rounded-md border border-border bg-muted/30">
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
            aria-valuemax={Number(totalDuration.toFixed(1))}
            aria-valuenow={Number(time.toFixed(1))}
            aria-valuetext={`${timeLabel(time)} of ${timeLabel(totalDuration)}`}
            aria-disabled={disabled}
            onPointerDown={(e) => {
              beginDrag(e, { kind: "scrub", pointerId: e.pointerId });
              seekTo(sourceToTimeline(segments, timeAtClientX(e.clientX)));
            }}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={(e) => nudge(e, (delta) => seekTo(time + delta))}
            className="relative h-7 cursor-ew-resize touch-none select-none border-b border-border bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {Array.from({ length: Math.max(1, Math.ceil(aRollDuration) + 1) }, (_, i) => (
              <span
                key={i}
                className="pointer-events-none absolute top-0 h-full border-l border-border/70 pl-1 text-[10px] leading-7 text-muted-foreground"
                style={{ left: i * pixelsPerSecond }}
              >
                {i % 1 === 0 ? `${i}s` : ""}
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
            className="relative"
          >
            {/* A-roll segments, each drawn at its source position. A single
                legacy trim renders as one block; split/reordered segments show
                as separate blocks with the removed source as gaps. */}
            <div className="relative h-12 border-b border-border/60 bg-card/40">
              <span className="pointer-events-none absolute left-1 top-1 z-10 text-[10px] font-medium text-muted-foreground">
                A-roll
              </span>
              {/* Aggregate highlight across the kept source span, retained for
                  the single-trim layout assertion. */}
              <div
                data-testid="a-roll-trim-region"
                className="absolute top-5 h-6 rounded bg-primary/25"
                style={{
                  left: trim.startSec * pixelsPerSecond,
                  width: Math.max(0, (trim.endSec - trim.startSec) * pixelsPerSecond),
                }}
                aria-hidden="true"
              />
              {segments.map((segment, index) => {
                const left = segment.startSec * pixelsPerSecond;
                const width = Math.max(
                  (segment.endSec - segment.startSec) * pixelsPerSecond,
                  12,
                );
                const label = `Segment ${index + 1}`;
                return (
                  <div
                    key={segment.id}
                    data-testid={`a-roll-segment-${segment.id}`}
                    role="group"
                    aria-label={label}
                    className="absolute top-5 z-10 flex h-6 items-center gap-0.5 rounded bg-primary/40 px-0.5"
                    style={{ left, width }}
                  >
                    {index > 0 ? (
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        disabled={disabled}
                        aria-label={`Move segment ${segment.id} left`}
                        title="Move earlier"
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
                  </div>
                );
              })}
              {/* Trim handles operate on the outer bounds (first segment start,
                  last segment end), preserving the single-trim editing flow. */}
              {(["start", "end"] as const).map((which) => {
                const sourceSec = which === "start" ? trim.startSec : trim.endSec;
                return (
                  <div
                    key={which}
                    role="slider"
                    tabIndex={disabled ? -1 : 0}
                    aria-label={`Trim ${which === "start" ? "start" : "end"}`}
                    aria-valuemin={0}
                    aria-valuemax={Number(aRollDuration.toFixed(1))}
                    aria-valuenow={Number(sourceSec.toFixed(1))}
                    aria-disabled={disabled}
                    onPointerDown={(e) =>
                      beginDrag(e, {
                        kind: which === "start" ? "trim-start" : "trim-end",
                        pointerId: e.pointerId,
                        original: trim,
                      })
                    }
                    onKeyDown={(e) =>
                      nudge(e, (delta) => {
                        const next = clampTrim(
                          which === "start"
                            ? { ...trim, startSec: trim.startSec + delta }
                            : { ...trim, endSec: trim.endSec + delta },
                          aRollDuration,
                        );
                        onChange(
                          { ...timeline, aRoll: { trim: next } },
                          { kind: "aRoll", which },
                        );
                      })
                    }
                    className={cn(
                      "absolute top-5 z-10 flex h-6 w-3 cursor-ew-resize touch-none items-center justify-center rounded-sm bg-primary text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      disabled && "cursor-not-allowed opacity-50",
                    )}
                    style={{
                      left:
                        which === "start"
                          ? trim.startSec * pixelsPerSecond
                          : Math.max(0, trim.endSec * pixelsPerSecond - 12),
                    }}
                  >
                    <span className="h-3 w-px bg-primary-foreground/80" aria-hidden="true" />
                  </div>
                );
              })}
            </div>

            {/* B-roll track */}
            <div className="relative h-12 border-b border-border/60 bg-card/20">
              <span className="pointer-events-none absolute left-1 top-1 z-10 text-[10px] font-medium text-muted-foreground">
                B-roll
              </span>
              {timeline.bRoll.map((clip) => {
                const left = timelineToSource(segments, clip.timelineStartSec) * pixelsPerSecond;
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
                          sourceToTimeline(segments, timeAtClientX(e.clientX)) - clip.timelineStartSec,
                      })
                    }
                    onKeyDown={(e) =>
                      nudge(e, (delta) => {
                        const start = clamp(
                          clip.timelineStartSec + delta,
                          0,
                          Math.max(0, totalDuration - clip.durationSec),
                        );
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
                      "absolute top-5 flex h-6 cursor-move touch-none select-none items-center overflow-hidden rounded bg-emerald-500/70 px-3 text-[10px] font-medium text-emerald-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      disabled && "cursor-not-allowed opacity-50",
                    )}
                    style={{ left, width }}
                  >
                    <span className="pointer-events-none truncate">{clip.file.name}</span>
                    {(["start", "end"] as const).map((edge) => (
                      <span
                        key={edge}
                        role="slider"
                        tabIndex={disabled ? -1 : 0}
                        aria-label={`Resize B-roll ${edge}`}
                        aria-valuemin={0}
                        aria-valuemax={Number(totalDuration.toFixed(1))}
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
                                durationSec: clamp(
                                  clip.durationSec + delta,
                                  MIN_CLIP_SECONDS,
                                  Math.max(
                                    MIN_CLIP_SECONDS,
                                    totalDuration - clip.timelineStartSec,
                                  ),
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
            <div className="relative h-12 bg-card/20">
              <span className="pointer-events-none absolute left-1 top-1 z-10 text-[10px] font-medium text-muted-foreground">
                Text
              </span>
              {timeline.texts.map((overlay) => {
                const left = timelineToSource(segments, overlay.startSec) * pixelsPerSecond;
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
                          sourceToTimeline(segments, timeAtClientX(e.clientX)) - overlay.startSec,
                      })
                    }
                    onKeyDown={(e) =>
                      nudge(e, (delta) => {
                        const duration = overlay.endSec - overlay.startSec;
                        const start = clamp(
                          overlay.startSec + delta,
                          0,
                          Math.max(0, totalDuration - duration),
                        );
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
                      "absolute top-5 flex h-6 cursor-move touch-none select-none items-center overflow-hidden rounded bg-amber-400/80 px-3 text-[10px] font-medium text-amber-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      disabled && "cursor-not-allowed opacity-50",
                    )}
                    style={{ left, width }}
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
                        aria-valuemax={Number(totalDuration.toFixed(1))}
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
                                    endSec: clamp(
                                      overlay.endSec + delta,
                                      overlay.startSec + MIN_CLIP_SECONDS,
                                      totalDuration,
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
          </div>
        </div>
      </div>
    </div>
  );
}
