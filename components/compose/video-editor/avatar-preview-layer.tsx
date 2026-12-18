"use client";

import { useEffect, useRef, useState } from "react";
import { useAvatarPreview } from "@/lib/videos/use-avatar-preview";
import { cn } from "@/lib/utils";

const DEFAULT_AVATAR_ASPECT = 16 / 9;

/**
 * Talking-avatar playback for the editor preview. The parent owns its
 * aspect-preserving placement box, so preview and bake share geometry.
 * The avatar composites above the footage, texts,
 * and captions. Playback follows the shared playhead; the layer hides once the
 * avatar runs past its own duration, matching the bake's ended handling.
 * The preview is deliberately unmuted — the bake mixes the avatar's audio
 * under the footage, and the editor preview should sound like it (the
 * A-roll mute toggle silences only the footage).
 */
export function AvatarPreviewLayer({
  avatarUrl,
  transparent,
  time,
  playing,
  onAspectChange,
}: {
  avatarUrl: string;
  transparent: boolean;
  time: number;
  playing: boolean;
  onAspectChange?: (aspect: number) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const preview = useAvatarPreview(avatarUrl);
  const [aspect, setAspect] = useState(DEFAULT_AVATAR_ASPECT);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    onAspectChange?.(aspect);
  }, [aspect, onAspectChange]);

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
      className="pointer-events-none absolute inset-0"
      data-testid="editor-avatar-layer"
    >
      <video
        ref={videoRef}
        src={preview.url}
        playsInline
        preload="auto"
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
