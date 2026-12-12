"use client";

import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CornerDownLeft,
  CornerDownRight,
  Crosshair,
  Download,
  Loader2,
  Maximize2,
  Move,
  Pause,
  Play,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Button } from "@/components/ui/button";
import {
  COMPOSITION_HEIGHT,
  COMPOSITION_WIDTH,
  MIN_AVATAR_WIDTH,
  avatarPlacementHeight,
  avatarPlacementPreset,
  clampAvatarPlacement,
  clampOriginalAudioVolume,
  moveAvatarPlacement,
  resizeAvatarPlacement,
  type AvatarPlacement,
  type AvatarPlacementPreset,
} from "@/lib/videos/composition";
import { imageSrc } from "@/lib/format";
import { useAvatarPreview } from "@/lib/videos/use-avatar-preview";
import { cn } from "@/lib/utils";

type AvatarOverlayEditorProps = {
  avatarUrl: string;
  baseVideoUrl: string | null;
  images: string[];
  placement: AvatarPlacement;
  onPlacementChange: (placement: AvatarPlacement) => void;
  originalAudioVolume: number;
  onOriginalAudioVolumeChange: (volume: number) => void;
  /** Removes the footage audio without muting the avatar's speech. */
  muteOriginalAudio?: boolean;
  transparent?: boolean;
  disabled: boolean;
  onDownload?: () => Promise<void>;
  downloading?: boolean;
  downloadProgress?: number | null;
  downloadError?: string | null;
};

type DragState = {
  mode: "move" | "resize";
  pointerId: number;
  startX: number;
  startY: number;
  placement: AvatarPlacement;
  target: HTMLElement;
};

const PRESETS: {
  id: AvatarPlacementPreset;
  label: string;
  icon: typeof CornerDownRight;
}[] = [
  { id: "lower-right", label: "Lower right", icon: CornerDownRight },
  { id: "lower-left", label: "Lower left", icon: CornerDownLeft },
  { id: "center", label: "Center", icon: Crosshair },
  { id: "full-width", label: "Full width", icon: Maximize2 },
];

function samePlacement(a: AvatarPlacement, b: AvatarPlacement): boolean {
  return (
    Math.abs(a.x - b.x) < 0.001 &&
    Math.abs(a.y - b.y) < 0.001 &&
    Math.abs(a.width - b.width) < 0.001
  );
}

export function AvatarOverlayEditor({
  avatarUrl,
  baseVideoUrl,
  images,
  placement,
  onPlacementChange,
  originalAudioVolume,
  onOriginalAudioVolumeChange,
  muteOriginalAudio = false,
  transparent = false,
  disabled,
  onDownload,
  downloading = false,
  downloadProgress = null,
  downloadError = null,
}: AvatarOverlayEditorProps) {
  const previewRef = useRef<HTMLDivElement>(null);
  const baseVideoRef = useRef<HTMLVideoElement>(null);
  const avatarVideoRef = useRef<HTMLVideoElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const preview = useAvatarPreview(avatarUrl);
  const avatarPreviewUrl = preview.url;
  const [avatarAspect, setAvatarAspect] = useState(16 / 9);
  const [playingSource, setPlayingSource] = useState<string | null>(null);
  const [duckOriginal, setDuckOriginal] = useState(false);
  const editingDisabled = disabled || downloading;
  const changePlacement = (next: AvatarPlacement) => {
    if (!editingDisabled) onPlacementChange(next);
  };
  const changeOriginalAudioVolume = (next: number) => {
    if (!editingDisabled) onOriginalAudioVolumeChange(next);
  };
  const isPlaying =
    playingSource === avatarUrl && !editingDisabled && Boolean(avatarPreviewUrl);
  const safePlacement = clampAvatarPlacement(placement, avatarAspect);
  const safeVolume = clampOriginalAudioVolume(originalAudioVolume);
  const baseImage = images[0];
  const imageCount = images.length;
  const height = avatarPlacementHeight(safePlacement, avatarAspect);
  const maxWidth = Math.min(
    1,
    (avatarAspect * COMPOSITION_HEIGHT) / COMPOSITION_WIDTH,
  );
  const minWidth = Math.min(MIN_AVATAR_WIDTH, maxWidth);

  useEffect(() => {
    if (!editingDisabled) return;
    const drag = dragRef.current;
    if (drag && drag.target.hasPointerCapture(drag.pointerId)) {
      drag.target.releasePointerCapture(drag.pointerId);
    }
    dragRef.current = null;
  }, [editingDisabled]);

  useEffect(() => {
    const videos = [baseVideoRef.current, avatarVideoRef.current].filter(
      (video): video is HTMLVideoElement => Boolean(video),
    );
    if (!isPlaying) {
      for (const video of videos) video.pause();
      return;
    }
    const toPlay = videos.filter((video) => !video.ended);
    void Promise.all(toPlay.map((video) => video.play())).catch(() => {
      setPlayingSource(null);
      setDuckOriginal(false);
    });
  }, [isPlaying, avatarUrl, baseVideoUrl]);

  useEffect(() => {
    const base = baseVideoRef.current;
    if (!base) return;
    base.volume = muteOriginalAudio ? 0 : isPlaying && duckOriginal ? safeVolume : 1;
  }, [isPlaying, duckOriginal, safeVolume, baseVideoUrl, muteOriginalAudio]);

  function beginDrag(
    event: PointerEvent<HTMLElement>,
    mode: DragState["mode"],
  ) {
    if (editingDisabled || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      placement: safePlacement,
      target: event.currentTarget,
    };
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const preview = previewRef.current;
    if (editingDisabled || !drag || !preview || drag.pointerId !== event.pointerId) return;
    const bounds = preview.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const deltaX = (event.clientX - drag.startX) / bounds.width;
    const deltaY = (event.clientY - drag.startY) / bounds.height;
    if (drag.mode === "move") {
      changePlacement(
        moveAvatarPlacement(drag.placement, deltaX, deltaY, avatarAspect),
      );
      return;
    }
    const verticalWidth =
      (deltaY * avatarAspect * COMPOSITION_HEIGHT) / COMPOSITION_WIDTH;
    changePlacement(
      resizeAvatarPlacement(
        drag.placement,
        drag.placement.width + (deltaX + verticalWidth) / 2,
        avatarAspect,
      ),
    );
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.target.hasPointerCapture(event.pointerId)) {
      drag.target.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
  }

  function handleOverlayKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (editingDisabled || event.target !== event.currentTarget) return;
    const step = event.shiftKey ? 0.05 : 0.01;
    const movements: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const movement = movements[event.key];
    if (movement) {
      event.preventDefault();
      changePlacement(
        moveAvatarPlacement(safePlacement, movement[0], movement[1], avatarAspect),
      );
      return;
    }
    if (["+", "=", "-", "_"].includes(event.key)) {
      event.preventDefault();
      const direction = event.key === "-" || event.key === "_" ? -1 : 1;
      changePlacement(
        resizeAvatarPlacement(
          safePlacement,
          safePlacement.width + direction * 0.02,
          avatarAspect,
        ),
      );
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      changePlacement(avatarPlacementPreset("lower-right", avatarAspect));
    }
  }

  function togglePlayback() {
    if (editingDisabled || !avatarPreviewUrl) return;
    if (!isPlaying) {
      const baseEnded = Boolean(baseVideoRef.current?.ended);
      const avatarEnded = Boolean(avatarVideoRef.current?.ended);
      if (baseEnded) {
        for (const video of [baseVideoRef.current, avatarVideoRef.current]) {
          if (video) video.currentTime = 0;
        }
      } else if (avatarEnded) {
        // keep avatar at end; do not reset
      }
      setDuckOriginal(Boolean(baseVideoRef.current));
    } else {
      setDuckOriginal(false);
    }
    setPlayingSource(isPlaying ? null : avatarUrl);
  }

  function stopWhenFinished() {
    const base = baseVideoRef.current;
    const avatar = avatarVideoRef.current;
    if (avatar?.ended) setDuckOriginal(false);
    if (avatar?.ended && (!base || base.ended)) setPlayingSource(null);
  }

  return (
    <section
      aria-labelledby="avatar-overlay-heading"
      className="rounded-xl border border-border bg-card p-3 sm:p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3
            id="avatar-overlay-heading"
            className="flex min-h-11 items-center gap-2 text-sm font-semibold"
          >
            <Move className="h-4 w-4 text-primary" aria-hidden="true" />
            Avatar overlay
          </h3>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            Position the avatar over your attachment, then bake both into one 16:9 video.
          </p>
        </div>
        <div className="flex shrink-0 items-start gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={togglePlayback}
            disabled={disabled || downloading || !avatarPreviewUrl}
            className="min-h-11 shrink-0"
            aria-label={isPlaying ? "Pause overlay preview" : "Play overlay preview"}
          >
            {isPlaying ? (
              <Pause className="mr-2 h-4 w-4" aria-hidden="true" />
            ) : (
              <Play className="mr-2 h-4 w-4" aria-hidden="true" />
            )}
            {isPlaying ? "Pause" : "Preview"}
          </Button>
          {onDownload ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void onDownload()}
              disabled={disabled || downloading || !avatarPreviewUrl}
              className="min-h-11 shrink-0"
              aria-label="Download avatar overlay"
            >
              {downloading ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Download className="mr-2 h-4 w-4" aria-hidden="true" />
              )}
              {downloading
                ? downloadProgress !== null
                  ? `Rendering ${Math.round(downloadProgress * 100)}%`
                  : "Rendering…"
                : "Download"}
            </Button>
          ) : null}
        </div>
      </div>
      {preview.error || downloadError ? (
        <p role="alert" className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive">
          {preview.error ?? downloadError}
        </p>
      ) : null}
      {downloading ? (
        <p role="status" className="mt-2 text-xs leading-5 text-muted-foreground">
          Rendering the overlay into an MP4 with your current placement and volume.
          The download starts when it finishes — keep this tab open.
        </p>
      ) : null}

      <div
        ref={previewRef}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className="relative mt-3 aspect-video w-full overflow-visible rounded-lg border border-border bg-black"
      >
        <div className="absolute inset-0 overflow-hidden rounded-lg">
          {baseVideoUrl ? (
            <video
              ref={baseVideoRef}
              src={baseVideoUrl}
              playsInline
              preload="metadata"
              onEnded={stopWhenFinished}
              onLoadedMetadata={() => {
                setPlayingSource(null);
                for (const video of [baseVideoRef.current, avatarVideoRef.current]) {
                  if (video?.readyState) video.currentTime = 0;
                }
              }}
              className="h-full w-full object-cover"
              aria-label="Attached video beneath the avatar"
            />
          ) : baseImage ? (
            <img
              src={imageSrc(baseImage)}
              alt="Attached photo beneath the avatar"
              className="h-full w-full object-cover"
            />
          ) : null}
        </div>

        <div
          className="pointer-events-none absolute"
          style={{
            left: `${safePlacement.x * 100}%`,
            top: `${safePlacement.y * 100}%`,
            width: `${safePlacement.width * 100}%`,
            height: `${height * 100}%`,
          }}
        >
          <div
            role="button"
            tabIndex={editingDisabled ? -1 : 0}
            aria-label="Avatar overlay. Use arrow keys to move, plus or minus to resize, and Home to reset."
            aria-describedby="avatar-overlay-help"
            aria-disabled={editingDisabled}
            aria-roledescription="movable video overlay"
            onPointerDown={(event) => beginDrag(event, "move")}
            onKeyDown={handleOverlayKeyDown}
            className={cn(
              // The preview wrapper disables pointer events so the footage
              // beneath stays non-interactive; the movable overlay must
              // opt back in or drag and keyboard focus stop working.
              "pointer-events-auto group relative h-full w-full touch-none select-none border-2 border-white shadow-lg outline-none transition-[box-shadow]",
              transparent ? "bg-transparent" : "bg-black",
              editingDisabled
                ? "cursor-not-allowed"
                : "cursor-move focus-visible:ring-4 focus-visible:ring-primary/70",
            )}
          >
            {avatarPreviewUrl ? (
              <video
                ref={avatarVideoRef}
                src={avatarPreviewUrl}
                playsInline
                preload="metadata"
                onLoadedMetadata={(event) => {
                  setPlayingSource(null);
                  for (const source of [baseVideoRef.current, avatarVideoRef.current]) {
                    if (source?.readyState) source.currentTime = 0;
                  }
                  const video = event.currentTarget;
                  const aspect = video.videoWidth / video.videoHeight;
                  if (!Number.isFinite(aspect) || aspect <= 0) return;
                  setAvatarAspect(aspect);
                  changePlacement(clampAvatarPlacement(safePlacement, aspect));
                }}
                onEnded={stopWhenFinished}
                className="pointer-events-none h-full w-full object-fill"
                aria-hidden="true"
              />
            ) : null}
            <span className="pointer-events-none absolute left-1 top-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white">
              Avatar
            </span>
          </div>
          <button
            type="button"
            onPointerDown={(event) => beginDrag(event, "resize")}
            disabled={editingDisabled}
            aria-label="Resize avatar overlay"
            className="pointer-events-auto absolute -bottom-2 -right-2 grid size-11 touch-none place-items-center rounded-full border-2 border-white bg-primary text-primary-foreground shadow-md outline-none transition-transform hover:scale-105 focus-visible:ring-4 focus-visible:ring-primary/60 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Maximize2 className="size-4" aria-hidden="true" />
          </button>
        </div>

        {imageCount > 1 && !baseVideoUrl ? (
          <span className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/70 px-2 py-1 text-[10px] font-medium text-white">
            Photo 1 of {imageCount}
          </span>
        ) : null}
      </div>

      <p
        id="avatar-overlay-help"
        className="mt-2 text-xs leading-5 text-muted-foreground"
      >
        Drag to move or use the corner handle to resize. Keyboard: arrow keys move,
        Shift + arrows move faster, + / − resize, and Home resets the position.
        {muteOriginalAudio
          ? "Preview includes the avatar's audio; the attached video is muted throughout."
          : "Preview includes the avatar's audio and ducks the attached video while the avatar speaks."}
      </p>

      <div className="mt-4 space-y-4 border-t border-border/60 pt-3">
        <fieldset>
          <legend className="text-xs font-medium">Position presets</legend>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {PRESETS.map((preset) => {
              const Icon = preset.icon;
              const selected = samePlacement(
                safePlacement,
                avatarPlacementPreset(preset.id, avatarAspect),
              );
              return (
                <Button
                  key={preset.id}
                  type="button"
                  variant={selected ? "secondary" : "outline"}
                  size="sm"
                  onClick={() =>
                    changePlacement(
                      avatarPlacementPreset(preset.id, avatarAspect),
                    )
                  }
                  disabled={editingDisabled}
                  aria-pressed={selected}
                  className="min-h-11 w-full"
                >
                  <Icon className="mr-2 h-4 w-4" aria-hidden="true" />
                  {preset.label}
                </Button>
              );
            })}
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <span className="text-xs font-medium">Fine movement</span>
            <div className="mt-2 flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() =>
                  changePlacement(
                    moveAvatarPlacement(safePlacement, -0.02, 0, avatarAspect),
                  )
                }
                disabled={editingDisabled}
                aria-label="Move avatar left"
                className="h-11 w-11"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() =>
                  changePlacement(
                    moveAvatarPlacement(safePlacement, 0, -0.02, avatarAspect),
                  )
                }
                disabled={editingDisabled}
                aria-label="Move avatar up"
                className="h-11 w-11"
              >
                <ArrowUp className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() =>
                  changePlacement(
                    moveAvatarPlacement(safePlacement, 0, 0.02, avatarAspect),
                  )
                }
                disabled={editingDisabled}
                aria-label="Move avatar down"
                className="h-11 w-11"
              >
                <ArrowDown className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() =>
                  changePlacement(
                    moveAvatarPlacement(safePlacement, 0.02, 0, avatarAspect),
                  )
                }
                disabled={editingDisabled}
                aria-label="Move avatar right"
                className="h-11 w-11"
              >
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>

          <label className="block space-y-1.5 text-xs font-medium">
            <span className="flex items-center justify-between gap-2">
              Avatar size
              <span className="font-normal tabular-nums text-muted-foreground">
                {Math.round(safePlacement.width * 100)}%
              </span>
            </span>
            <input
              type="range"
              min={minWidth}
              max={maxWidth}
              step={0.01}
              value={safePlacement.width}
              onChange={(event) =>
                changePlacement(
                  resizeAvatarPlacement(
                    safePlacement,
                    Number(event.target.value),
                    avatarAspect,
                  ),
                )
              }
              disabled={editingDisabled}
              className="mt-4 h-2 w-full cursor-pointer accent-primary"
            />
          </label>
        </div>

        {baseVideoUrl && !muteOriginalAudio ? (
          <label className="block space-y-1.5 text-xs font-medium">
            <span className="flex items-center justify-between gap-2">
              Original video volume
              <span className="font-normal tabular-nums text-muted-foreground">
                {Math.round(safeVolume * 100)}%
              </span>
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={safeVolume}
              onChange={(event) =>
                changeOriginalAudioVolume(
                  clampOriginalAudioVolume(Number(event.target.value)),
                )
              }
              disabled={editingDisabled}
              className="h-2 w-full cursor-pointer accent-primary"
            />
            <span className="block text-[11px] font-normal leading-5 text-muted-foreground">
              The attached audio plays at this level while the avatar speaks, then
              returns to full volume.
            </span>
          </label>
        ) : null}

        <p className="rounded-md bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground">
          Overlay edits do not regenerate the paid avatar. They are applied when you
          publish or schedule. Without an attachment, the avatar video is used as-is.
        </p>
      </div>
    </section>
  );
}
