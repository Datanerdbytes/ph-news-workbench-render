"use client";

import {
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  focusFirstIn,
  trapTabFocus,
  useDismissable,
} from "@/lib/dialog-a11y";
import {
  activeBRollAt,
  bRollSourceTime,
  timelineDuration,
  type EditorTimeline,
} from "@/lib/videos/edits";
import { BRollTrackControls } from "./broll-track-controls";
import { TextOverlayControls } from "./text-overlay-controls";
import { TextOverlayPreview } from "./text-overlay-preview";
import {
  VideoTimeline,
  type TimelineHandle,
  type TrackSelection,
} from "./video-timeline";

export type VideoEditorProps = {
  open: boolean;
  aRollUrl: string;
  aRollDuration: number;
  timeline: EditorTimeline;
  onChange: (next: EditorTimeline) => void;
  onClose: () => void;
  disabled?: boolean;
};

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds - m * 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function VideoEditor({
  open,
  aRollUrl,
  aRollDuration,
  timeline,
  onChange,
  onClose,
  disabled = false,
}: VideoEditorProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const timelineHandleRef = useRef<TimelineHandle | null>(null);
  const bRollVideoRef = useRef<HTMLVideoElement | null>(null);
  const [selected, setSelected] = useState<TrackSelection | null>(null);
  const [timelineTime, setTimelineTime] = useState(0);

  useDismissable(open, (reason) => {
    if (reason === "escape") onClose();
  }, panelRef);

  useEffect(() => {
    if (!open) return;
    const returnFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    if (panelRef.current) focusFirstIn(panelRef.current);
    return () => returnFocus?.focus();
  }, [open]);

  const totalDuration = timelineDuration(timeline, aRollDuration);
  const activeBRoll = activeBRollAt(timeline.bRoll, timelineTime);
  const activeClipTime = activeBRoll
    ? bRollSourceTime(activeBRoll, timelineTime)
    : 0;

  // The timeline owns the A-roll <video> element (its playhead drives time).
  // Sample it each frame so the preview composites on the same clock.
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const loop = () => {
      const handle = timelineHandleRef.current;
      if (handle) setTimelineTime(handle.playhead);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // Sync the B-roll preview <video> to the active clip's source time and
  // mirror play/pause with the timeline's A-roll element.
  useEffect(() => {
    const video = bRollVideoRef.current;
    if (!video || !activeBRoll) return;
    if (Math.abs(video.currentTime - activeClipTime) > 0.3) {
      video.currentTime = activeClipTime;
    }
  }, [activeClipTime, activeBRoll]);

  function handleTimelineChange(next: EditorTimeline, sel?: TrackSelection) {
    if (sel) setSelected(sel);
    onChange(next);
  }

  function updateTextPosition(id: string, x: number, y: number) {
    onChange({
      ...timeline,
      texts: timeline.texts.map((text) =>
        text.id === id ? { ...text, x, y } : text,
      ),
    });
  }

  if (!open) return null;

  const trimLabel = timeline.aRoll.trim
    ? `${formatClock(timeline.aRoll.trim.startSec)} – ${formatClock(timeline.aRoll.trim.endSec)}`
    : "Full clip";

  return (
    <div className="fixed inset-0 z-[80] bg-black/70 p-2 sm:p-6">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Video editor"
        onKeyDown={(event) => {
          if (panelRef.current) trapTabFocus(panelRef.current, event.nativeEvent);
        }}
        className="mx-auto flex h-full w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
        data-testid="video-editor-panel"
      >
        <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold">Video editor</h2>
          <Button type="button" size="sm" onClick={onClose} disabled={disabled}>
            Done
          </Button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
            <div
              className="relative aspect-video w-full overflow-hidden rounded-lg border border-border bg-black"
              style={{ containerType: "inline-size" }}
              data-testid="editor-preview"
            >
              {/* A-roll base layer */}
              <video
                src={aRollUrl}
                playsInline
                preload="metadata"
                muted
                className="h-full w-full object-contain"
                aria-label="Edited video preview"
              />
              {/* Active B-roll layer */}
              {activeBRoll ? (
                <video
                  key={activeBRoll.id}
                  ref={bRollVideoRef}
                  src={activeBRoll.previewUrl}
                  playsInline
                  preload="auto"
                  muted
                  className="absolute inset-0 h-full w-full object-cover"
                  aria-label="B-roll preview"
                  onLoadedData={(event) => {
                    event.currentTarget.currentTime = activeClipTime;
                  }}
                />
              ) : null}
              {/* Text overlay layer */}
              <TextOverlayPreview
                texts={timeline.texts}
                time={timelineTime}
                disabled={disabled}
                onPositionChange={updateTextPosition}
              />
            </div>
            <div className="text-xs tabular-nums text-muted-foreground">
              {formatClock(timelineTime)} / {formatClock(totalDuration)}
              {activeBRoll ? " · B-roll active" : ""}
            </div>
          </div>

          <aside
            aria-label="Track controls"
            className="w-full shrink-0 space-y-5 overflow-y-auto border-t border-border p-4 lg:w-80 lg:border-l lg:border-t-0"
          >
            <section aria-label="Trim info" className="space-y-1">
              <h3 className="text-sm font-semibold">A-roll trim</h3>
              <p className="text-xs text-muted-foreground">{trimLabel}</p>
              <p className="text-xs leading-5 text-muted-foreground">
                Drag the handles on the A-roll track to trim.
              </p>
            </section>
            <BRollTrackControls
              timeline={timeline}
              onChange={handleTimelineChange}
              aRollDuration={aRollDuration}
              selectedClipId={selected?.kind === "bRoll" ? selected.id : null}
              onSelectClip={(id) => setSelected({ kind: "bRoll", id })}
              disabled={disabled}
              handleRef={timelineHandleRef}
            />
            <TextOverlayControls
              timeline={timeline}
              onChange={handleTimelineChange}
              aRollDuration={aRollDuration}
              selectedTextId={selected?.kind === "text" ? selected.id : null}
              onSelectText={(id) => setSelected(id ? { kind: "text", id } : null)}
              disabled={disabled}
              handleRef={timelineHandleRef}
            />
          </aside>
        </div>

        <div className="border-t border-border p-4">
          <VideoTimeline
            aRollUrl={aRollUrl}
            aRollDuration={aRollDuration}
            timeline={timeline}
            onChange={handleTimelineChange}
            disabled={disabled}
            handleRef={timelineHandleRef}
          />
        </div>
      </div>
    </div>
  );
}
