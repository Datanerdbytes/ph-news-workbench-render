"use client";

/**
 * Renders a VP9 WebM video with an alpha channel onto a <canvas> so the
 * transparent pixels show through to the checkerboard behind it, instead of
 * compositing against the <video> element's UA black background.
 *
 * A regular <video> element composites alpha against its own background-color
 * (UA default: black). Drawing each frame to a canvas via drawImage() uses the
 * canvas compositing rules instead, which respects the canvas's own transparent
 * background and shows whatever CSS is behind it.
 */

import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";

type TransparentVideoPreviewProps = {
  src: string;
  className?: string;
  "aria-label"?: string;
};

export function TransparentVideoPreview({
  src,
  className,
  "aria-label": ariaLabel,
}: TransparentVideoPreviewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);

  // Draw one frame from the hidden video element onto the visible canvas.
  function drawFrame() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth || 1280;
      canvas.height = video.videoHeight || 720;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  }

  // Animation loop: draw frames while the video is playing.
  function startLoop() {
    function loop() {
      drawFrame();
      rafRef.current = requestAnimationFrame(loop);
    }
    rafRef.current = requestAnimationFrame(loop);
  }

  function stopLoop() {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }

  useEffect(() => {
    return () => stopLoop();
  }, []);

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().then(() => {
        setPlaying(true);
        startLoop();
      });
    } else {
      video.pause();
      setPlaying(false);
      stopLoop();
      drawFrame();
    }
  }

  return (
    <div className={`relative ${className ?? ""}`}>
      {/* Hidden video element — never shown directly, only used as a pixel source */}
      { }
      <video
        ref={videoRef}
        src={src}
        preload="metadata"
        playsInline
        className="sr-only"
        aria-hidden="true"
        onLoadedMetadata={() => {
          setReady(true);
          drawFrame();
        }}
        onEnded={() => {
          setPlaying(false);
          stopLoop();
          drawFrame();
        }}
        onSeeked={drawFrame}
      />

      {/* Canvas composites VP9 alpha against its own transparent background,
          which shows the checkerboard or whatever CSS is behind it */}
      <canvas
        ref={canvasRef}
        className="aspect-video w-full"
        aria-label={ariaLabel}
        role="img"
      />

      {/* Play/pause control — replaces native controls since we can't use them
          with a hidden video element */}
      <div className="absolute bottom-2 left-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={togglePlay}
          disabled={!ready}
          className="h-8 gap-1.5 bg-black/60 px-2 text-white hover:bg-black/80 border-white/30"
          aria-label={playing ? "Pause avatar preview" : "Play avatar preview"}
        >
          {playing ? (
            <Pause className="size-3" aria-hidden="true" />
          ) : (
            <Play className="size-3" aria-hidden="true" />
          )}
          <span className="text-xs">{playing ? "Pause" : "Play"}</span>
        </Button>
      </div>
    </div>
  );
}
