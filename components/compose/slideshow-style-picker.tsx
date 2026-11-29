"use client";

import { useEffect, useRef } from "react";
import { Images, Repeat } from "lucide-react";
import {
  SLIDESHOW_LOOP_SECONDS,
  SLIDESHOW_PRESETS,
  type SlideshowBox,
} from "@/lib/videos/slideshow-presets";
import { mountSlideshowPreset } from "@/lib/videos/slideshow-presets.preview";
import { cn } from "@/lib/utils";

const THUMB_W = 148;
const LANDSCAPE_BOX: SlideshowBox = { w: 480, h: 270 };
const PORTRAIT_BOX: SlideshowBox = { w: 270, h: 480 };

function PresetThumb({
  presetId,
  images,
  orientation = "landscape",
}: {
  presetId: string;
  images: string[];
  orientation?: "landscape" | "portrait";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const portrait = orientation === "portrait";
  const box = portrait ? PORTRAIT_BOX : LANDSCAPE_BOX;
  const width = portrait ? 96 : THUMB_W;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stage = document.createElement("div");
    stage.style.cssText = "position:absolute;inset:0;";
    el.appendChild(stage);
    let handle: { kill: () => void } | null = null;
    let cancelled = false;
    void mountSlideshowPreset(stage, presetId, images, box).then(
      (mounted) => {
        // The mount loads photos first, so it may resolve after unmount.
        if (cancelled) mounted?.kill();
        else handle = mounted;
      },
    );
    return () => {
      cancelled = true;
      handle?.kill();
      stage.remove();
    };
  }, [presetId, images, portrait, box]);

  return (
    <div
      ref={ref}
      style={{ width, height: (width * (portrait ? 16 : 9)) / (portrait ? 9 : 16) }}
      className="relative overflow-hidden rounded-md bg-foreground/90"
      aria-hidden="true"
    />
  );
}

type SlideshowStylePickerProps = {
  presetId: string;
  images: string[];
  /** Repeat the photos when the narration outlasts them. */
  loopPhotos: boolean;
  disabled?: boolean;
  className?: string;
  orientation?: "landscape" | "portrait";
  description?: string;
  showLoop?: boolean;
  onSelect: (presetId: string) => void;
  onLoopChange: (loop: boolean) => void;
};

export function SlideshowStylePicker({
  presetId,
  images,
  loopPhotos,
  disabled = false,
  className,
  orientation = "landscape",
  description = "How the attached photos move in the narrated slideshow video.",
  showLoop = true,
  onSelect,
  onLoopChange,
}: SlideshowStylePickerProps) {
  return (
    <div className={cn("rounded-xl border border-border/80 bg-muted/20 p-3 sm:p-4", className)}>
      <div className="flex min-h-11 items-center gap-2 text-sm font-semibold">
        <Images className="h-4 w-4 text-primary" aria-hidden="true" />
        Slideshow animation
      </div>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        {description}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {SLIDESHOW_PRESETS.map((preset) => {
          const active = preset.id === presetId;
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(preset.id)}
              disabled={disabled}
              className={cn(
                "flex w-[164px] flex-col gap-2 rounded-lg border p-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
                active
                  ? "border-primary bg-primary/5"
                  : "border-border bg-background hover:bg-accent",
              )}
            >
              <PresetThumb presetId={preset.id} images={images} orientation={orientation} />
              <span className="flex flex-col">
                <span className="text-xs font-semibold">{preset.name}</span>
                <span className="text-[11px] leading-4 text-muted-foreground">
                  {preset.description}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {showLoop ? (
      <div className="mt-3 border-t border-border/70 pt-3">
        <button
          type="button"
          role="switch"
          aria-checked={loopPhotos}
          onClick={() => onLoopChange(!loopPhotos)}
          disabled={disabled}
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-md text-left text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span className="flex items-center gap-2">
            <Repeat className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            Loop the photos
          </span>
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-[11px] font-medium",
              loopPhotos
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground",
            )}
          >
            {loopPhotos ? "On" : "Off"}
          </span>
        </button>
        <p className="text-[11px] leading-4 text-muted-foreground">
          {loopPhotos
            ? `Photos repeat every ${SLIDESHOW_LOOP_SECONDS} seconds, so a long voice-over keeps moving instead of lingering on each photo.`
            : "Photos are spread evenly across the voice-over, so each one stays on screen longer."}
        </p>
      </div>
      ) : null}
    </div>
  );
}
