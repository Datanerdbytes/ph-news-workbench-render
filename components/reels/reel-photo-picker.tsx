"use client";

import Image from "next/image";
import { useRef, type ChangeEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  ImagePlus,
  Loader2,
  X,
} from "lucide-react";
import type { ReelPhoto } from "@/lib/reels/photos";
import { MAX_REEL_PHOTOS } from "@/lib/reels/limits";
import { cn } from "@/lib/utils";

export function ReelPhotoPicker({
  photos,
  busy,
  disabled,
  onAdd,
  onRemove,
  onMove,
}: {
  photos: ReelPhoto[];
  busy: boolean;
  disabled: boolean;
  onAdd: (files: File[]) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, direction: -1 | 1) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const full = photos.length >= MAX_REEL_PHOTOS;

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    if (files.length) onAdd(files);
    event.target.value = "";
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold">Photos</p>
          <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
            JPEG, PNG, or WebP · 20 MB each · up to {MAX_REEL_PHOTOS} photos
          </p>
        </div>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={disabled || busy || full}
          className="inline-flex min-h-11 items-center gap-2 rounded-md border border-input bg-background px-3 text-xs font-semibold shadow-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
          ) : (
            <ImagePlus className="size-4" aria-hidden />
          )}
          Add photos
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          tabIndex={-1}
          className="sr-only"
          onChange={handleChange}
          aria-label="Add photos to the reel"
        />
      </div>

      {photos.length ? (
        <ol className="space-y-2" aria-label="Reel photo order">
          {photos.map((photo, index) => (
            <li
              key={photo.id}
              className="flex items-center gap-3 rounded-lg border border-border/80 bg-background/60 p-2"
            >
              <Image
                src={photo.url}
                alt={`Photo ${index + 1}`}
                width={photo.width}
                height={photo.height}
                unoptimized
                className="size-14 shrink-0 rounded-md object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium">{photo.name}</p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {index + 1} of {photos.length} · {photo.width}×{photo.height}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => onMove(photo.id, -1)}
                  disabled={disabled || busy || index === 0}
                  aria-label={`Move ${photo.name} up`}
                  className="grid size-11 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ArrowUp className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => onMove(photo.id, 1)}
                  disabled={disabled || busy || index === photos.length - 1}
                  aria-label={`Move ${photo.name} down`}
                  className="grid size-11 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ArrowDown className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => onRemove(photo.id)}
                  disabled={disabled || busy}
                  aria-label={`Remove ${photo.name}`}
                  className="grid size-11 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className={cn("rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground")}>
          Add at least one photo to create a slideshow Reel.
        </p>
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {busy ? "Processing photos" : `${photos.length} photos selected`}
      </p>
    </div>
  );
}
