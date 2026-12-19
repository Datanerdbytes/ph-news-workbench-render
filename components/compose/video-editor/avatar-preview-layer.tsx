"use client";

import { useEffect, useRef, useState } from "react";
import { useAvatarPreview } from "@/lib/videos/use-avatar-preview";
import { cn } from "@/lib/utils";

const DEFAULT_AVATAR_ASPECT = 16 / 9;

/**
 * Talking-avatar playback for the editor preview. The parent owns its
 * aspect-preserving placement box, so preview and bake share geometry.
 * The avatar composites above the footage, texts,
 * and captions. Playback follows the shared playhead through the avatar
 * clip windows; the layer hides outside them (and once the avatar runs past
 * its own duration), matching the bake's clip/ended handling.
 * The preview is deliberately unmuted — the bake mixes the avatar's audio
 * under the footage, and the editor preview should sound like it (the
 * A-roll mute toggle silences only the footage).
 */
export function AvatarPreviewLayer({
  avatarUrl,
  transparent,
  time,
  sourceTime,
  muted = false,
  playing,
  onAspectChange,
  onDurationChange,
}: {
  avatarUrl: string;
  transparent: boolean;
  /** Timeline time; used as the direct source target when sourceTime is absent. */
  time: number;
  /** Per-clip mute: silence the avatar only inside a muted clip window. */
  muted?: boolean;
  /**
   * Avatar-source time for the current playhead, or null when the playhead
   * is outside every avatar clip window (gap / deleted clips): the layer
   * hides then, exactly like the bake stops drawing the avatar there.
   */
  sourceTime?: number | null;
  playing: boolean;
  onAspectChange?: (aspect: number) => void;
  onDurationChange?: (durationSec: number) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const preview = useAvatarPreview(avatarUrl);
  const [aspect, setAspect] = useState(DEFAULT_AVATAR_ASPECT);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    onAspectChange?.(aspect);
  }, [aspect, onAspectChange]);

  useEffect(() => {
    if (duration > 0) onDurationChange?.(duration);
  }, [duration, onDurationChange]);

  // Effective avatar-source target: the editor maps the playhead through
  // the avatar clip windows (null in a gap); legacy callers pass only the
  // timeline time, which doubles as the source time.
  const target = sourceTime === undefined ? time : sourceTime;
  // The bake stops drawing the avatar once its element fires ended, so past
  // the avatar's own length the published output shows only the footage.
  const pastEnd =
    target === null || (duration > 0 && target >= duration - 0.05);

  // Follow the shared playhead: seek on drift, play/pause with the timeline's
  // A-roll element. Mirrors the B-roll sync tolerances in video-editor.
  // Outside every clip window (target null) the layer hides and pauses.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !preview.url) return;
    video.muted = muted;
    if (pastEnd || target === null) {
      if (!video.paused) video.pause();
      return;
    }
    const clampedTarget = Math.min(target, duration || target);
    if (Math.abs(video.currentTime - clampedTarget) > (playing ? 0.3 : 0.08)) {
      video.currentTime = clampedTarget;
    }
    if (playing) {
      if (video.paused) void video.play().catch(() => {});
    } else if (!video.paused) {
      video.pause();
    }
  }, [preview.url, time, sourceTime, target, muted, playing, pastEnd, duration]);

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
