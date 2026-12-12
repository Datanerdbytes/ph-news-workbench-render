"use client";

import { Film, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Button } from "@/components/ui/button";
import { MAX_BROWSER_AUDIO_STRIP_BYTES } from "@/lib/reels/limits";
import {
  timelineDuration,
  type BRollClip,
  type EditorTimeline,
} from "@/lib/videos/edits";
import type { TimelineHandle } from "./video-timeline";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const i = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function BRollTrackControls({
  timeline,
  onChange,
  aRollDuration,
  selectedClipId,
  onSelectClip,
  disabled,
  handleRef,
}: {
  timeline: EditorTimeline;
  onChange: (next: EditorTimeline, selected?: { kind: "bRoll"; id: string }) => void;
  aRollDuration: number;
  selectedClipId: string | null;
  onSelectClip: (id: string) => void;
  disabled: boolean;
  handleRef: React.RefObject<TimelineHandle | null>;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Track only object URLs created by this component so removing/unmounting
  // revokes exactly the URLs the editor owns, not ones owned by a caller.
  const ownedUrlsRef = useRef(new Set<string>());

  useEffect(() => {
    const owned = ownedUrlsRef.current;
    return () => {
      for (const url of owned) URL.revokeObjectURL(url);
      owned.clear();
    };
  }, []);

  function updateClip(id: string, update: (clip: BRollClip) => BRollClip) {
    onChange(
      {
        ...timeline,
        bRoll: timeline.bRoll.map((clip) => (clip.id === id ? update(clip) : clip)),
      },
      { kind: "bRoll", id },
    );
  }

  function removeClip(id: string) {
    const clip = timeline.bRoll.find((item) => item.id === id);
    if (clip && ownedUrlsRef.current.has(clip.previewUrl)) {
      URL.revokeObjectURL(clip.previewUrl);
      ownedUrlsRef.current.delete(clip.previewUrl);
    }
    onChange({ ...timeline, bRoll: timeline.bRoll.filter((item) => item.id !== id) });
  }

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || disabled) return;
    setError(null);
    if (!["video/mp4", "video/quicktime"].includes(file.type)) {
      setError("Choose an MP4 or QuickTime video.");
      return;
    }
    if (file.size > MAX_BROWSER_AUDIO_STRIP_BYTES) {
      setError(
        `That B-roll is ${formatBytes(file.size)}. The limit is ${formatBytes(MAX_BROWSER_AUDIO_STRIP_BYTES)}.`,
      );
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    ownedUrlsRef.current.add(previewUrl);
    const duration = await new Promise<number>((resolve) => {
      const probe = document.createElement("video");
      probe.preload = "metadata";
      probe.onloadedmetadata = () => {
        const value = probe.duration;
        probe.src = "";
        resolve(Number.isFinite(value) && value > 0 ? value : 3);
      };
      probe.onerror = () => resolve(3);
      probe.src = previewUrl;
    });
    const totalDuration = timelineDuration(timeline, aRollDuration);
    const playhead = handleRef.current?.playhead ?? 0;
    if (playhead >= totalDuration) {
      URL.revokeObjectURL(previewUrl);
      ownedUrlsRef.current.delete(previewUrl);
      setError(
        "The playhead is past the A-roll trim end. Extend the trim or move the playhead before adding B-roll.",
      );
      return;
    }
    const clipDuration = Math.min(duration, totalDuration - playhead);
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `broll-${Date.now()}`;
    const clip: BRollClip = {
      id,
      file,
      previewUrl,
      sourceStartSec: 0,
      timelineStartSec: playhead,
      durationSec: clipDuration,
    };
    onChange({ ...timeline, bRoll: [...timeline.bRoll, clip] }, { kind: "bRoll", id });
  }

  return (
    <section aria-label="B-roll controls" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Film className="h-4 w-4 text-primary" aria-hidden="true" />
          B-roll
        </h3>
        <input
          ref={fileInputRef}
          type="file"
          accept="video/mp4,video/quicktime"
          className="sr-only"
          onChange={handleFile}
          disabled={disabled}
          aria-label="Choose B-roll video"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => fileInputRef.current?.click()}
        >
          <Plus aria-hidden="true" />
          Add B-roll
        </Button>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        Overlay a second clip above the main footage. New clips start at the playhead.
      </p>
      {error ? (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {timeline.bRoll.length === 0 ? (
        <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
          No B-roll clips yet.
        </p>
      ) : (
        <ul className="space-y-2">
          {timeline.bRoll.map((clip) => (
            <li
              key={clip.id}
              className={`rounded-lg border p-3 ${
                selectedClipId === clip.id ? "border-primary bg-primary/5" : "border-border"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSelectClip(clip.id)}
                  className="min-w-0 flex-1 truncate text-left text-xs font-medium"
                >
                  {clip.file.name}
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete B-roll ${clip.file.name}`}
                  disabled={disabled}
                  onClick={() => removeClip(clip.id)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
              <label className="mt-2 block space-y-1 text-xs font-medium">
                <span className="flex justify-between gap-2">
                  Source start
                  <span className="font-normal tabular-nums text-muted-foreground">
                    {clip.sourceStartSec.toFixed(1)}s
                  </span>
                </span>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={clip.sourceStartSec}
                  disabled={disabled}
                  aria-label={`Source start for ${clip.file.name}`}
                  onChange={(event) =>
                    updateClip(clip.id, (current) => ({
                      ...current,
                      sourceStartSec: Math.max(0, Number(event.target.value) || 0),
                    }))
                  }
                  className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                />
              </label>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
