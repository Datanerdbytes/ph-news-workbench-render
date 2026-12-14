"use client";

import { useEffect, useRef, useState } from "react";
import {
  avatarPlacementHeight,
  clampAvatarPlacement,
  type AvatarPlacement,
} from "@/lib/videos/composition";
import { useAvatarPreview } from "@/lib/videos/use-avatar-preview";
import { cn } from "@/lib/utils";

const DEFAULT_AVATAR_ASPECT = 16 / 9;

/**
 * Non-interactive talking-avatar layer for the editor preview: mirrors the
 * publish-time bake (drawAvatarVideo + avatarPlacementPixels) by stretching
 * the avatar video into its normalized placement box above the footage, texts,
 * and captions. Playback follows the shared playhead; the layer hides once the
 * avatar runs past its own duration, matching the bake's ended handling.
 */
export function AvatarPreviewLayer({
  avatarUrl,
  placement,
  transparent,
  time,
  playing,
}: {
  avatarUrl: string;
  placement: AvatarPlacement;
  transparent: boolean;
  time: number;
  playing: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const preview = useAvatarPreview(avatarUrl);
  const [aspect, setAspect] = useState(DEFAULT_AVATAR_ASPECT);
  const [duration, setDuration] = useState(0);

  const safePlacement = clampAvatarPlacement(placement, aspect);
  const height = avatarPlacementHeight(safePlacement, aspect);
  // The bake stops drawing the avatar once its element fires ended, so past
  // the avatar's own length the published output shows only the footage.
  const pastEnd = duration > 0 && time >= duration - 0.05;

  // Follow the shared playhead: seek on drift, play/pause with the timeline's
  // A-roll element. Mirrors the B-roll sync tolerances in video-editor.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !preview.url || pastEnd) return;
    const target = Math.min(time, duration || time);
    if (Math.abs(video.currentTime - target) > (playing ? 0.3 : 0.08)) {
      video.currentTime = target;
    }
    if (playing) {
      if (video.paused) void video.play().catch(() => {});
    } else if (!video.paused) {
      video.pause();
    }
  }, [preview.url, time, playing, pastEnd, duration]);

  if (preview.error || !preview.url || pastEnd) return null;

  return (
    <div
      className="pointer-events-none absolute"
      style={{
        left: `${safePlacement.x * 100}%`,
        top: `${safePlacement.y * 100}%`,
        width: `${safePlacement.width * 100}%`,
        height: `${height * 100}%`,
      }}
      data-testid="editor-avatar-layer"
    >
      <video
        ref={videoRef}
        src={preview.url}
        playsInline
        preload="auto"
        muted
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          const source = video.videoWidth / video.videoHeight;
          if (Number.isFinite(source) && source > 0) setAspect(source);
          if (Number.isFinite(video.duration) && video.duration > 0) {
            setDuration(video.duration);
          }
          video.currentTime = 0;
        }}
        className={cn(
          "h-full w-full object-fill",
          transparent ? "bg-transparent" : "bg-black",
        )}
        aria-label="Talking avatar preview"
      />
    </div>
  );
}
