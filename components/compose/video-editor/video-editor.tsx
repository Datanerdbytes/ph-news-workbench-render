"use client";

import {
  Fragment,
  useEffect,
  useRef,
  useState,
} from "react";
import { ArrowLeft, Redo2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  focusFirstIn,
  trapTabFocus,
  useDismissable,
} from "@/lib/dialog-a11y";
import { formatExportElapsed } from "@/lib/videos/export-format";
import {
  aRollPlacement,
  activeAvatarClipAt,
  activeBRollsAt,
  activeImagesAt,
  avatarSourceTimeAt,
  bRollPlacement,
  bRollSourceTime,
  imagePlacement,
  resolveAvatarClips,
  resolveSegments,
  resolveTrackOrder,
  timelineDuration,
  timelineExtent,
  timelineToSource,
  type ARollSegment,
  type EditorTimeline,
} from "@/lib/videos/edits";
import {
  canRedo,
  canUndo,
  commitHistory,
  commitPosition,
  createHistory,
  redoHistory,
  timelinesEqual,
  undoHistory,
  type EditHistory,
} from "@/lib/videos/edit-history";
import {
  avatarPlacementToRect,
  rectToAvatarPlacement,
  verticalStackPlacements,
  type AvatarPlacement,
  type VideoPlacement,
} from "@/lib/videos/composition";
import {
  ASPECT_RATIO_PRESETS,
  DEFAULT_FRAME,
  aspectPreset,
  aspectPresetRatio,
  fitFrameBox,
  frameObjectFit,
  type AspectPresetId,
  type FrameFit,
  type VideoFrame,
} from "@/lib/videos/frame";
import {
  DEFAULT_CAPTION_FONT_SCALE,
  type NarrationCaptionCue,
  type NarrationCaptionStyleId,
} from "@/lib/narration-captions";
import { SubtitleSizeSlider } from "../narration-caption-controls";
import { AvatarPreviewLayer } from "./avatar-preview-layer";
import { VideoPlacementLayer } from "./video-placement-layer";
import { CaptionsPreviewLayer } from "./captions-preview-layer";
import { BRollTrackControls } from "./broll-track-controls";
import { ImageTrackControls } from "./image-track-controls";
import { TextOverlayControls } from "./text-overlay-controls";
import { TextOverlayPreview } from "./text-overlay-preview";
import {
  EditorPublishTargets,
  type EditorPublishConnectionState,
} from "../editor-publish-targets";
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
  /** Generated talking-avatar URL composited above footage/text/captions. */
  avatarUrl?: string;
  avatarPlacement?: AvatarPlacement;
  onAvatarPlacementChange?: (placement: AvatarPlacement) => void;
  avatarTransparent?: boolean;
  /** Timed subtitle cues; when present the preview draws them like the bake. */
  captionCues?: NarrationCaptionCue[];
  captionStyleId?: NarrationCaptionStyleId;
  captionFontScale?: number;
  onCaptionFontScaleChange?: (scale: number) => void;
  /**
   * Controlled output frame (Phase 3). Compose owns it so the same preset/fit
   * drives both the preview and the export bake. When omitted the editor keeps
   * its own local frame state (standalone use).
   */
  frame?: VideoFrame;
  onFrameChange?: (next: VideoFrame) => void;
  /**
   * Export the edited video as an MP4/WebM download. Compose supplies the
   * handler (it owns the bake); when omitted no export control is shown.
   * `exportProgress` (0..1 or null) drives the progress label and disables the
   * button while rendering; `exportFormat` labels the recorded container;
   * `exportError` surfaces a retryable failure.
   */
  onExport?: () => void;
  exportProgress?: number | null;
  exportFormat?: string;
  exportError?: string;
  /** Seconds since the export started; shown alongside progress. */
  exportElapsedSec?: number;
  /**
   * Cross-posting composed by the parent (Compose owns the draft, story,
   * connections, and the final-video resolver). When omitted, no publish
   * targets are shown (standalone use).
   */
  publishDraft?: string;
  publishStoryTitle?: string | null;
  publishBusyPlatform?: "youtube" | "instagram" | null;
  publishDisabled?: boolean;
  youtubeConnection?: EditorPublishConnectionState;
  instagramConnection?: EditorPublishConnectionState;
  facebookConnection?: EditorPublishConnectionState;
  onPublishYouTube?: () => void;
  onPublishInstagram?: () => void;
  onPublishFacebook?: () => void;
};

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds - m * 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * True when the keystroke landed in a field where the browser's native text
 * undo should win — hijacking Ctrl/Cmd+Z inside a textarea would undo a whole
 * timeline edit instead of the last character typed.
 */
function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}

export default function VideoEditor({
  open,
  aRollUrl,
  aRollDuration,
  timeline,
  onChange,
  onClose,
  disabled = false,
  avatarUrl,
  avatarPlacement,
  onAvatarPlacementChange,
  avatarTransparent = false,
  captionCues,
  captionStyleId = "bounce",
  captionFontScale = DEFAULT_CAPTION_FONT_SCALE,
  onCaptionFontScaleChange,
  frame: frameProp,
  onFrameChange,
  onExport,
  exportProgress = null,
  exportFormat,
  exportError,
  exportElapsedSec,
  publishDraft,
  publishStoryTitle = null,
  publishBusyPlatform = null,
  publishDisabled = false,
  youtubeConnection,
  instagramConnection,
  facebookConnection,
  onPublishYouTube,
  onPublishInstagram,
  onPublishFacebook,
}: VideoEditorProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const timelineHandleRef = useRef<TimelineHandle | null>(null);
  const aRollPreviewRef = useRef<HTMLVideoElement | null>(null);
  // Every visible B-roll element, keyed by clip id, so PiP layers and the
  // legacy full-frame clip all follow the same play/pause/seek sync.
  const bRollVideosRef = useRef(new Map<string, HTMLVideoElement>());
  // File-backed avatar clips (cross-lane B-roll pieces) each own an element.
  const avatarFileVideosRef = useRef(new Map<string, HTMLVideoElement>());
  const [selected, setSelected] = useState<TrackSelection | null>(null);
  const [selectedVideoLayer, setSelectedVideoLayer] = useState<"aRoll" | "avatar" | null>(null);
  const [placementGesture, setPlacementGesture] = useState<string | null>(null);
  const placementGestureRef = useRef<string | null>(null);
  const [localAvatarAspect, setLocalAvatarAspect] = useState<number | null>(null);
  // Avatar source length, reported by the preview layer's metadata. Bounds
  // avatar-clip resolution (and the timeline's trim handles) — 0 until the
  // preview video has loaded metadata.
  const [avatarDuration, setAvatarDuration] = useState(0);
  const effectiveAvatarPlacement = timeline.avatarPlacement ?? avatarPlacement;
  const avatarAspect = localAvatarAspect ?? 16 / 9;
  const [aRollAspect, setARollAspect] = useState(16 / 9);
  const [bRollAspects, setBRollAspects] = useState<Record<string, number>>({});
  const [imageAspects, setImageAspects] = useState<Record<string, number>>({});
  const [timelineTime, setTimelineTime] = useState(0);
  // Keep the latest resolved segments available to the per-frame loop
  // without a stale closure; the visible preview seeks through the same
  // segment mapping the timeline plays, so split/reordered edits show the
  // frames actually being played.
  const segmentsRef = useRef<ARollSegment[]>(
    resolveSegments(timeline.aRoll, aRollDuration),
  );
  useEffect(() => {
    segmentsRef.current = resolveSegments(timeline.aRoll, aRollDuration);
  }, [timeline, aRollDuration]);
  // Mirror playback state so the visible preview plays/pauses with the
  // timeline's hidden A-roll element (which actually drives playback).
  const aRollPlayingRef = useRef(false);
  // React-visible copy of playback state for the avatar layer; kept separate
  // from the ref so the per-frame seek tolerance stays ref-only and cheap.
  const [playing, setPlaying] = useState(false);
  // Output frame is preview/export state, not edit state: it lives outside the
  // timeline document so changing it never dirties the undo stack. When the
  // parent supplies `frame`/`onFrameChange` it is controlled (Compose owns it
  // for export); otherwise the editor keeps local state.
  const [localFrame, setLocalFrame] = useState<VideoFrame>(DEFAULT_FRAME);
  const frame = frameProp ?? localFrame;
  const previewAreaRef = useRef<HTMLDivElement | null>(null);
  const [previewArea, setPreviewArea] = useState({ width: 0, height: 0 });

  // Undo/redo lives here rather than in the parent: the editor is the only
  // place timeline edits are produced, so history can follow each onChange
  // without the compose page having to hold a second copy of the document.
  const [history, setHistory] = useState<EditHistory>(() => createHistory(timeline));
  const historyRef = useRef(history);
  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  // Reconcile edits that did not come from this editor (e.g. the parent
  // swapping in a new source clip): keep our history when the incoming
  // timeline is the one we just committed, otherwise start fresh.
  const lastTimelinePropRef = useRef(timeline);
  useEffect(() => {
    if (lastTimelinePropRef.current === timeline) return;
    lastTimelinePropRef.current = timeline;
    setHistory((current) =>
      timelinesEqual(current.present, timeline) ? current : createHistory(timeline),
    );
  }, [timeline]);

  function stepHistory(direction: "undo" | "redo") {
    const current = historyRef.current;
    const next = direction === "undo" ? undoHistory(current) : redoHistory(current);
    if (next === current) return;
    // Advance the ref eagerly so a double-click in the same frame steps twice.
    historyRef.current = next;
    setHistory(next);
    onChange(next.present);
  }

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

  // Measure the preview area so the frame can be sized to the exact ratio with
  // fitFrameBox. Without a measurement the frame falls back to CSS
  // aspect-ratio, which cannot satisfy both width and height caps at once.
  useEffect(() => {
    if (!open) return;
    const node = previewAreaRef.current;
    if (!node) return;
    const measure = () =>
      setPreviewArea((previous) => {
        const width = node.clientWidth;
        const height = node.clientHeight;
        return previous.width === width && previous.height === height
          ? previous
          : { width, height };
      });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open]);

  const totalDuration = timelineDuration(timeline, aRollDuration);
  // Full laid-out length incl. overlay tails past the A-roll end: drives
  // the clock display and cross-post format derivation (the published
  // video is this long).
  const extent = timelineExtent(timeline, aRollDuration);
  // Avatar source time at the playhead, mapped through the placed avatar
  // clips (null in a gap between clips, where the preview hides the avatar
  // exactly like the bake). Before the preview reports the avatar duration,
  // fall back to the furthest stored clip end / the timeline length so
  // explicit clips still resolve instead of vanishing mid-load.
  const avatarSourceDuration =
    avatarDuration > 0
      ? avatarDuration
      : timeline.avatarClips?.length
        ? timeline.avatarClips.reduce(
            (max, clip) => Math.max(max, clip.sourceStartSec + clip.durationSec),
            0,
          )
        : totalDuration;
  const resolvedAvatarClips = resolveAvatarClips(timeline, avatarSourceDuration);
  // The shared avatar element only plays shared-source clips; file-backed
  // (cross-lane) clips render through their own elements below.
  const sharedAvatarClips = resolvedAvatarClips.filter((clip) => !clip.file);
  const avatarSourceTime = avatarUrl
    ? avatarSourceTimeAt(sharedAvatarClips, timelineTime)
    : null;
  const activeSharedAvatarClip = avatarUrl
    ? activeAvatarClipAt(sharedAvatarClips, timelineTime)
    : null;
  const activeAvatarFileClips = resolvedAvatarClips.filter(
    (clip) =>
      clip.file &&
      clip.previewUrl &&
      timelineTime >= clip.timelineStartSec &&
      timelineTime < clip.timelineStartSec + clip.durationSec,
  );
  const frameRatio = aspectPresetRatio(frame.presetId);
  const frameBox = fitFrameBox(previewArea, frameRatio);
  const framePreset = aspectPreset(frame.presetId);
  const selectedBRollId = selected?.kind === "bRoll" ? selected.id : null;
  const stackClip = timeline.bRoll.find((clip) => clip.id === selectedBRollId) ?? timeline.bRoll[0];
  const canStack = Boolean(
    avatarUrl && effectiveAvatarPlacement && onAvatarPlacementChange && stackClip &&
    (frame.presetId === "9:16" || frame.presetId === "4:5"),
  );
  // Fit letterboxes the footage; fill crops it. Shared by both video layers
  // so the composite matches the frame it is baked into.
  const fitClass =
    frameObjectFit(frame.fit) === "cover" ? "object-cover" : "object-contain";

  function setFrame(next: VideoFrame | ((current: VideoFrame) => VideoFrame)) {
    if (onFrameChange) {
      const resolved = typeof next === "function" ? next(frame) : next;
      onFrameChange(resolved);
    } else {
      setLocalFrame(next);
    }
  }

  function selectAspect(presetId: AspectPresetId) {
    setFrame((current) =>
      current.presetId === presetId ? current : { ...current, presetId },
    );
  }

  function selectFit(fit: FrameFit) {
    setFrame((current) => (current.fit === fit ? current : { ...current, fit }));
  }

  const editingDisabled = disabled || exportProgress !== null;
  const activeBRolls = activeBRollsAt(timeline.bRoll, timelineTime);
  // Topmost (last) active clip drives the "B-roll active" hint and keeps the
  // legacy single-clip behaviors intact.
  const activeBRoll = activeBRolls[activeBRolls.length - 1] ?? null;

  // The timeline owns the A-roll <video> element (its playhead drives time).
  // Sample it each frame so the preview composites on the same clock, and
  // seek the visible preview A-roll to trimStart + playhead so scrubbing
  // moves the actual frame (the element never advances on its own).
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const loop = () => {
      const handle = timelineHandleRef.current;
      const preview = aRollPreviewRef.current;
      if (handle) {
        const playhead = handle.playhead;
        setTimelineTime((previous) =>
          Math.abs(previous - playhead) > 0.01 ? playhead : previous,
        );
        if (preview) {
          const target = timelineToSource(segmentsRef.current, playhead);
          // Widen the tolerance during playback so the advancing preview
          // clock isn't re-seeked by tiny per-frame drift; keep it tight when
          // paused so a scrub lands exactly on the playhead.
          const playing = aRollPlayingRef.current;
          const tolerance = playing ? 0.3 : 0.08;
          if (Math.abs(preview.currentTime - target) > tolerance) {
            preview.currentTime = target;
          }
          if (playing) {
            if (preview.paused) void preview.play().catch(() => {});
          } else if (!preview.paused) {
            preview.pause();
          }
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // Mirror play/pause from the timeline's hidden A-roll <video> to the visible
  // preview. The timeline drives playback; this keeps the frame advancing in
  // sync instead of being re-seeked by the rAF loop on every frame.
  useEffect(() => {
    if (!open) return;
    const timelineVideo = panelRef.current?.querySelector<HTMLVideoElement>(
      'video[data-testid="timeline-a-roll"]',
    );
    if (!timelineVideo) return;
    const sync = () => {
      const next = !timelineVideo.paused;
      aRollPlayingRef.current = next;
      setPlaying((previous) => (previous === next ? previous : next));
    };
    timelineVideo.addEventListener("play", sync);
    timelineVideo.addEventListener("pause", sync);
    timelineVideo.addEventListener("ended", sync);
    sync();
    return () => {
      timelineVideo.removeEventListener("play", sync);
      timelineVideo.removeEventListener("pause", sync);
      timelineVideo.removeEventListener("ended", sync);
    };
  }, [open]);

  // Sync every active B-roll <video> to its own clip's source time and mirror
  // play/pause with the timeline's A-roll element. Inactive clips pause too
  // — otherwise a split piece keeps playing its audio past its window.
  useEffect(() => {
    const activeIds = new Set(activeBRolls.map((clip) => clip.id));
    for (const clip of activeBRolls) {
      const video = bRollVideosRef.current.get(clip.id);
      if (!video) continue;
      const sourceTime = bRollSourceTime(clip, timelineTime);
      if (Math.abs(video.currentTime - sourceTime) > 0.3) {
        video.currentTime = sourceTime;
      }
      if (playing) {
        if (video.paused) void video.play().catch(() => {});
      } else if (!video.paused) {
        video.pause();
      }
    }
    for (const [id, video] of bRollVideosRef.current) {
      if (!activeIds.has(id) && !video.paused) video.pause();
    }
  }, [activeBRolls, timelineTime, playing]);

  // Sync file-backed avatar clips to their own source times, mirroring
  // the B-roll sync above (including pausing inactive clips).
  useEffect(() => {
    const activeIds = new Set(activeAvatarFileClips.map((clip) => clip.id));
    for (const clip of activeAvatarFileClips) {
      const video = avatarFileVideosRef.current.get(clip.id);
      if (!video) continue;
      const sourceTime = clip.sourceStartSec + (timelineTime - clip.timelineStartSec);
      if (Math.abs(video.currentTime - sourceTime) > 0.3) {
        video.currentTime = sourceTime;
      }
      if (playing) {
        if (video.paused) void video.play().catch(() => {});
      } else if (!video.paused) {
        video.pause();
      }
    }
    for (const [id, video] of avatarFileVideosRef.current) {
      if (!activeIds.has(id) && !video.paused) video.pause();
    }
  }, [activeAvatarFileClips, timelineTime, playing]);

  function handleTimelineChange(next: EditorTimeline, sel?: TrackSelection) {
    if (sel) setSelected(sel);
    setHistory((current) => commitHistory(current, next));
    onChange(next);
  }

  function updateTextPosition(id: string, x: number, y: number) {
    const next: EditorTimeline = {
      ...timeline,
      texts: timeline.texts.map((text) =>
        text.id === id ? { ...text, x, y } : text,
      ),
    };
    // Drags fire per pointermove; commitPosition folds the whole gesture into
    // one undo step instead of one entry per frame.
    setHistory((current) => commitPosition(current, next));
    onChange(next);
  }

  function updateVideoPlacement(next: EditorTimeline) {
    const gestureId = placementGesture ?? placementGestureRef.current ?? undefined;
    placementGestureRef.current = null;
    setHistory((current) => commitPosition(current, next, gestureId));
    onChange(next);
  }

  function endPlacementGesture() {
    placementGestureRef.current = placementGesture;
    setPlacementGesture(null);
  }

  function updateAvatarRect(rect: VideoPlacement) {
    updateVideoPlacement({ ...timeline, avatarPlacement: rectToAvatarPlacement(rect) });
  }

  function applyVerticalStack() {
    const clip = stackClip;
    if (!clip || !effectiveAvatarPlacement || !onAvatarPlacementChange) return;
    const stacked = verticalStackPlacements(
      avatarAspect,
      bRollAspects[clip.id] ?? 16 / 9,
      framePreset.width,
      framePreset.height,
    );
    handleTimelineChange({
      ...timeline,
      avatarPlacement: stacked.avatar,
      bRoll: timeline.bRoll.map((item) => item.id === clip.id ? { ...item, ...stacked.bRoll } : item),
    }, { kind: "bRoll", id: clip.id });
  }

  /** Handle Ctrl/Cmd+Z (undo) and Ctrl/Cmd+Shift+Z or Ctrl+Y (redo). */
  function handleHistoryShortcut(event: KeyboardEvent): boolean {
    if (editingDisabled) return false;
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return false;
    const key = event.key.toLowerCase();
    const wantsRedo = key === "y" || (key === "z" && event.shiftKey);
    if (!wantsRedo && key !== "z") return false;
    if (isTextEntryTarget(event.target)) return false;
    event.preventDefault();
    stepHistory(wantsRedo ? "redo" : "undo");
    return true;
  }

  const activeImages = activeImagesAt(timeline.images ?? [], timelineTime);

  if (!open) return null;

  const editorSegments = resolveSegments(timeline.aRoll, aRollDuration);
  const outerTrimStart = editorSegments[0]?.startSec ?? 0;
  const outerTrimEnd =
    editorSegments[editorSegments.length - 1]?.endSec ?? aRollDuration;
  const trimLabel =
    editorSegments.length === 1 &&
    outerTrimStart <= 0 &&
    aRollDuration > 0 &&
    outerTrimEnd >= aRollDuration
      ? "Full clip"
      : `${formatClock(outerTrimStart)} – ${formatClock(outerTrimEnd)}${
          editorSegments.length > 1
            ? ` · ${editorSegments.length} segments`
            : ""
        }`;

  return (
    <div className="fixed inset-0 z-[80] flex bg-background">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Video editor"
        onKeyDown={(event) => {
          if (handleHistoryShortcut(event.nativeEvent)) return;
          if (panelRef.current) trapTabFocus(panelRef.current, event.nativeEvent);
        }}
        className="flex h-full w-full flex-col overflow-hidden bg-card"
        data-testid="video-editor-panel"
      >
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onClose}
              disabled={editingDisabled}
              aria-label="Back to Compose"
            >
              <ArrowLeft aria-hidden="true" />
              Back to Compose
            </Button>
            <h2 className="truncate text-sm font-semibold">Video editor</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Aspect ratio"
              className="flex items-center gap-0.5 rounded-lg border border-border p-0.5"
            >
              {ASPECT_RATIO_PRESETS.map((preset) => {
                const selected = frame.presetId === preset.id;
                return (
                  <Button
                    key={preset.id}
                    type="button"
                    size="sm"
                    variant={selected ? "secondary" : "ghost"}
                    aria-pressed={selected}
                    aria-label={preset.id}
                    title={`${preset.label} · ${preset.width} × ${preset.height}`}
                    onClick={() => selectAspect(preset.id)}
                    disabled={editingDisabled}
                  >
                    {preset.id}
                  </Button>
                );
              })}
            </div>
            <div
              role="group"
              aria-label="Frame fit"
              className="flex items-center gap-0.5 rounded-lg border border-border p-0.5"
            >
              {(["fit", "fill"] as const).map((fit) => {
                const selected = frame.fit === fit;
                const label = fit === "fit" ? "Fit" : "Fill";
                return (
                  <Button
                    key={fit}
                    type="button"
                    size="sm"
                    variant={selected ? "secondary" : "ghost"}
                    aria-pressed={selected}
                    aria-label={label}
                    title={
                      fit === "fit"
                        ? "Show the whole video, letterboxing where needed"
                        : "Fill the frame, cropping where needed"
                    }
                    onClick={() => selectFit(fit)}
                    disabled={editingDisabled}
                  >
                    {label}
                  </Button>
                );
              })}
            </div>
            {publishDraft !== undefined &&
            youtubeConnection &&
            instagramConnection &&
            onPublishYouTube ? (
              <EditorPublishTargets
                layout="header"
                draft={publishDraft}
                storyTitle={publishStoryTitle}
                youtubeVideoPresent
                firstImageUrl={null}
                hasVideo
                youtube={youtubeConnection}
                instagram={instagramConnection}
                facebook={facebookConnection}
                frameWidth={framePreset.width}
                frameHeight={framePreset.height}
                durationSeconds={extent}
                onPublishFacebook={onPublishFacebook}
                busyPlatform={publishBusyPlatform}
                disabled={editingDisabled || publishDisabled}
                onPublishYouTube={onPublishYouTube}
                onPublishInstagram={onPublishInstagram ?? (() => {})}
              />
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => stepHistory("undo")}
              disabled={editingDisabled || !canUndo(history)}
            >
              <Undo2 aria-hidden="true" />
              Undo
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => stepHistory("redo")}
              disabled={editingDisabled || !canRedo(history)}
            >
              <Redo2 aria-hidden="true" />
              Redo
            </Button>
            {onExport ? (
              <>
                {exportError ? (
                  <p role="alert" className="max-w-48 text-xs text-destructive">
                    {exportError}
                  </p>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onExport}
                  disabled={disabled || exportProgress !== null}
                >
                  {exportProgress !== null ? (
                    <span data-testid="export-progress">{Math.round(exportProgress * 100)}%</span>
                  ) : null}
                  {exportProgress !== null && exportElapsedSec !== undefined ? (
                    <span data-testid="export-elapsed" className="text-muted-foreground">
                      {formatExportElapsed(exportElapsedSec)}
                    </span>
                  ) : null}
                  {exportProgress !== null ? "Rendering…" : `Export ${exportFormat ?? "video"}`}
                </Button>
              </>
            ) : null}
            <Button type="button" size="sm" onClick={onClose} disabled={editingDisabled}>
              Done
            </Button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
            <div
              ref={previewAreaRef}
              className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg border border-border bg-black/40"
            >
              <div
                className="relative overflow-hidden rounded-md bg-black"
                style={{
                  aspectRatio: String(frameRatio),
                  width: frameBox.width > 0 ? frameBox.width : undefined,
                  height: frameBox.height > 0 ? frameBox.height : undefined,
                  containerType: "inline-size",
                }}
                data-testid="editor-preview"
              >
                {/* Background images always sit under the A-roll. */}
                {activeImages
                  .filter((clip) => clip.role === "background")
                  .map((clip) => (
                    <img
                      key={clip.id}
                      src={clip.previewUrl}
                      alt=""
                      aria-label={`Background image ${clip.file.name}`}
                      className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                    />
                  ))}
                {/* A-roll base layer: legacy full-frame, or a freeform placement. */}
                <VideoPlacementLayer
                  label="A-roll"
                  placement={aRollPlacement(timeline.aRoll)}
                  sourceAspect={aRollAspect}
                  canvasWidth={framePreset.width}
                  canvasHeight={framePreset.height}
                  disabled={editingDisabled}
                  selected={selectedVideoLayer === "aRoll"}
                  onSelect={() => {
                    setSelectedVideoLayer("aRoll");
                    setSelected(null);
                  }}
                  onGestureStart={setPlacementGesture}
                  onGestureEnd={endPlacementGesture}
                  onChange={(placement) => updateVideoPlacement({
                    ...timeline,
                    aRoll: { ...timeline.aRoll, ...placement },
                  })}
                >
                  <video
                    ref={aRollPreviewRef}
                    src={aRollUrl}
                    playsInline
                    preload="metadata"
                    muted
                    className={`pointer-events-none h-full w-full ${fitClass}`}
                    aria-label="Edited video preview"
                    onLoadedMetadata={(event) => {
                      const video = event.currentTarget;
                      if (video.videoWidth > 0 && video.videoHeight > 0) {
                        setARollAspect(video.videoWidth / video.videoHeight);
                      }
                    }}
                  />
                </VideoPlacementLayer>
                {/* Overlay groups composite in track order (bottom → top),
                    mirroring the bake. Captions sit right above B-roll. */}
                {resolveTrackOrder(timeline).map((kind) =>
                  kind === "broll" ? (
                    <Fragment key={kind}>
                      {activeBRolls.map((clip) => {
                        const placement = bRollPlacement(clip);
                        const isFullFrame =
                          placement.width >= 1 && placement.height >= 1;
                        return (
                          <VideoPlacementLayer
                            key={clip.id}
                            testId={`b-roll-layer-${clip.id}`}
                            label="B-roll"
                            placement={placement}
                            sourceAspect={bRollAspects[clip.id] ?? 16 / 9}
                            canvasWidth={framePreset.width}
                            canvasHeight={framePreset.height}
                            disabled={editingDisabled}
                            selected={selectedBRollId === clip.id}
                            onSelect={() => {
                              setSelected({ kind: "bRoll", id: clip.id });
                              setSelectedVideoLayer(null);
                            }}
                            onGestureStart={setPlacementGesture}
                            onGestureEnd={endPlacementGesture}
                            onChange={(next) => updateVideoPlacement({
                              ...timeline,
                              bRoll: timeline.bRoll.map((item) => item.id === clip.id ? { ...item, ...next } : item),
                            })}
                          >
                            <video
                              ref={(el) => {
                                if (el) bRollVideosRef.current.set(clip.id, el);
                                else bRollVideosRef.current.delete(clip.id);
                              }}
                              src={clip.previewUrl}
                              playsInline
                              preload="auto"
                              muted={Boolean(clip.muted)}
                              className={`pointer-events-none h-full w-full ${isFullFrame ? fitClass : "object-cover"}`}
                              aria-label="B-roll preview"
                              onLoadedMetadata={(event) => {
                                const video = event.currentTarget;
                                if (video.videoWidth > 0 && video.videoHeight > 0) {
                                  setBRollAspects((current) => ({ ...current, [clip.id]: video.videoWidth / video.videoHeight }));
                                }
                              }}
                              onLoadedData={(event) => {
                                event.currentTarget.currentTime = bRollSourceTime(clip, timelineTime);
                              }}
                            />
                          </VideoPlacementLayer>
                        );
                      })}
                      {captionCues?.length ? (
                        <CaptionsPreviewLayer
                          cues={captionCues}
                          time={timelineTime}
                          styleId={captionStyleId}
                          fontScale={captionFontScale}
                        />
                      ) : null}
                    </Fragment>
                  ) : kind === "image" ? (
                    <Fragment key={kind}>
                      {activeImages
                        .filter((clip) => clip.role === "overlay")
                        .map((clip) => (
                          <VideoPlacementLayer
                            key={clip.id}
                            testId={`image-layer-${clip.id}`}
                            label="Image"
                            placement={imagePlacement(clip)}
                            sourceAspect={imageAspects[clip.id] ?? 16 / 9}
                            canvasWidth={framePreset.width}
                            canvasHeight={framePreset.height}
                            disabled={editingDisabled}
                            selected={
                              selected?.kind === "image" && selected.id === clip.id
                            }
                            onSelect={() => {
                              setSelected({ kind: "image", id: clip.id });
                              setSelectedVideoLayer(null);
                            }}
                            onGestureStart={setPlacementGesture}
                            onGestureEnd={endPlacementGesture}
                            onChange={(next) => updateVideoPlacement({
                              ...timeline,
                              images: (timeline.images ?? []).map((item) =>
                                item.id === clip.id ? { ...item, ...next } : item,
                              ),
                            })}
                          >
                            <img
                              src={clip.previewUrl}
                              alt=""
                              aria-label={`Image overlay ${clip.file.name}`}
                              className="pointer-events-none h-full w-full object-cover"
                              onLoad={(event) => {
                                const img = event.currentTarget;
                                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                                  setImageAspects((current) => ({
                                    ...current,
                                    [clip.id]: img.naturalWidth / img.naturalHeight,
                                  }));
                                }
                              }}
                            />
                          </VideoPlacementLayer>
                        ))}
                    </Fragment>
                  ) : kind === "text" ? (
                    <Fragment key={kind}>
                      <TextOverlayPreview
                        texts={timeline.texts}
                        time={timelineTime}
                        disabled={editingDisabled}
                        onPositionChange={updateTextPosition}
                      />
                    </Fragment>
                  ) : (
                    <Fragment key={kind}>
                      {avatarUrl && effectiveAvatarPlacement ? (
                        <VideoPlacementLayer
                          label="avatar"
                          placement={avatarPlacementToRect(effectiveAvatarPlacement, avatarAspect, framePreset.width, framePreset.height)}
                          sourceAspect={avatarAspect}
                          canvasWidth={framePreset.width}
                          canvasHeight={framePreset.height}
                          disabled={editingDisabled || !onAvatarPlacementChange}
                          selected={selectedVideoLayer === "avatar"}
                          bounded
                          onSelect={() => {
                            setSelectedVideoLayer("avatar");
                            setSelected(null);
                          }}
                          onGestureStart={setPlacementGesture}
                          onGestureEnd={endPlacementGesture}
                          onChange={updateAvatarRect}
                        >
                          <AvatarPreviewLayer
                            avatarUrl={avatarUrl}
                            transparent={avatarTransparent}
                            time={timelineTime}
                            sourceTime={avatarSourceTime}
                            muted={Boolean(activeSharedAvatarClip?.muted)}
                            playing={playing}
                            onAspectChange={setLocalAvatarAspect}
                            onDurationChange={setAvatarDuration}
                          />
                        </VideoPlacementLayer>
                      ) : null}
                      {/* File-backed avatar clips (cross-lane B-roll pieces)
                          preview at their own PiP placement, like B-roll. */}
                      {activeAvatarFileClips.map((clip) => (
                        <VideoPlacementLayer
                          key={clip.id}
                          testId={`avatar-file-layer-${clip.id}`}
                          label="avatar"
                          placement={bRollPlacement(clip)}
                          sourceAspect={bRollAspects[clip.id] ?? 16 / 9}
                          canvasWidth={framePreset.width}
                          canvasHeight={framePreset.height}
                          disabled={editingDisabled}
                          selected={selected?.kind === "avatar" && selected.id === clip.id}
                          onSelect={() => {
                            setSelected({ kind: "avatar", id: clip.id });
                            setSelectedVideoLayer(null);
                          }}
                          onGestureStart={setPlacementGesture}
                          onGestureEnd={endPlacementGesture}
                          onChange={(next) => updateVideoPlacement({
                            ...timeline,
                            avatarClips: (timeline.avatarClips ?? []).map((item) =>
                              item.id === clip.id ? { ...item, ...next } : item,
                            ),
                          })}
                        >
                          <video
                            ref={(el) => {
                              if (el) avatarFileVideosRef.current.set(clip.id, el);
                              else avatarFileVideosRef.current.delete(clip.id);
                            }}
                            src={clip.previewUrl}
                            playsInline
                            preload="auto"
                            muted={Boolean(clip.muted)}
                            className="pointer-events-none h-full w-full object-cover"
                            aria-label="Avatar clip preview"
                            onLoadedMetadata={(event) => {
                              const video = event.currentTarget;
                              if (video.videoWidth > 0 && video.videoHeight > 0) {
                                setBRollAspects((current) => ({ ...current, [clip.id]: video.videoWidth / video.videoHeight }));
                              }
                            }}
                            onLoadedData={(event) => {
                              event.currentTarget.currentTime =
                                clip.sourceStartSec + (timelineTime - clip.timelineStartSec);
                            }}
                          />
                        </VideoPlacementLayer>
                      ))}
                    </Fragment>
                  ),
                )}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs tabular-nums text-muted-foreground">
              <span>
                {formatClock(timelineTime)} / {formatClock(extent)}
                {activeBRoll ? " · B-roll active" : ""}
              </span>
              <span>
                {framePreset.label} {framePreset.width} × {framePreset.height}
              </span>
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
                Drag the handles on the A-roll track to trim. Select a video layer to move or resize it.
                {avatarUrl
                  ? " Avatar clips drag, trim, and split like B-roll — gaps hide the avatar."
                  : ""}
              </p>
              <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-xs font-medium">
                <span>Mute A-roll audio</span>
                <input
                  type="checkbox"
                  checked={Boolean(timeline.aRoll.muted)}
                  disabled={editingDisabled}
                  aria-label="Mute A-roll audio"
                  onChange={(event) =>
                    handleTimelineChange({
                      ...timeline,
                      aRoll: {
                        ...timeline.aRoll,
                        muted: event.target.checked,
                      },
                    })
                  }
                  className="size-4 accent-primary"
                />
              </label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={editingDisabled || timeline.aRoll.width === undefined}
                onClick={() => handleTimelineChange({
                  ...timeline,
                  aRoll: { ...timeline.aRoll, x: undefined, y: undefined, width: undefined, height: undefined },
                })}
              >
                Reset A-roll placement
              </Button>
            </section>
            {canStack ? (
              <section aria-label="Vertical layout" className="space-y-2">
                <h3 className="text-sm font-semibold">Vertical layout</h3>
                <Button type="button" size="sm" variant="outline" disabled={editingDisabled} onClick={applyVerticalStack}>
                  Stack avatar over B-roll
                </Button>
                <p className="text-xs leading-5 text-muted-foreground">
                  Fits the avatar and selected B-roll into the top and bottom halves without stretching.
                </p>
              </section>
            ) : null}
            {captionCues?.length && onCaptionFontScaleChange ? (
              <section aria-label="Subtitle controls" className="space-y-2">
                <h3 className="text-sm font-semibold">Subtitles</h3>
                <SubtitleSizeSlider
                  fontScale={captionFontScale}
                  onFontScaleChange={onCaptionFontScaleChange}
                  disabled={editingDisabled}
                  className="h-2 w-full cursor-pointer accent-primary disabled:opacity-60"
                />
              </section>
            ) : null}
            <BRollTrackControls
              timeline={timeline}
              onChange={handleTimelineChange}
              aRollDuration={aRollDuration}
              selectedClipId={selected?.kind === "bRoll" ? selected.id : null}
              onSelectClip={(id) => setSelected({ kind: "bRoll", id })}
              disabled={editingDisabled}
              handleRef={timelineHandleRef}
            />
            <ImageTrackControls
              timeline={timeline}
              onChange={handleTimelineChange}
              aRollDuration={aRollDuration}
              selectedClipId={selected?.kind === "image" ? selected.id : null}
              onSelectClip={(id) => setSelected({ kind: "image", id })}
              disabled={editingDisabled}
              handleRef={timelineHandleRef}
            />
            <TextOverlayControls
              timeline={timeline}
              onChange={handleTimelineChange}
              aRollDuration={aRollDuration}
              selectedTextId={selected?.kind === "text" ? selected.id : null}
              onSelectText={(id) => setSelected(id ? { kind: "text", id } : null)}
              disabled={editingDisabled}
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
            disabled={editingDisabled}
            handleRef={timelineHandleRef}
            avatarUrl={avatarUrl}
            avatarDuration={avatarSourceDuration}
          />
        </div>
      </div>
    </div>
  );
}
