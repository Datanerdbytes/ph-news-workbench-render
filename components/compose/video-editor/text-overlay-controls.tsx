"use client";

import { Plus, Trash2, Type, ArrowUp, ArrowDown, AlignLeft, AlignCenter, AlignRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { timelineDuration, type EditorTimeline, type TextOverlay } from "@/lib/videos/edits";
import type { TimelineHandle } from "./video-timeline";

const FONT_FAMILIES = [
  { id: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif", label: "System" },
  { id: "Georgia, 'Times New Roman', serif", label: "Serif" },
  { id: "'Courier New', monospace", label: "Mono" },
  { id: "'Arial Black', sans-serif", label: "Bold" },
] as const;

const FONT_MIN = 0.02;
const FONT_MAX = 0.15;

export function TextOverlayControls({
  timeline,
  onChange,
  aRollDuration,
  selectedTextId,
  onSelectText,
  disabled,
  handleRef,
}: {
  timeline: EditorTimeline;
  onChange: (next: EditorTimeline, selected?: { kind: "text"; id: string }) => void;
  aRollDuration: number;
  selectedTextId: string | null;
  onSelectText: (id: string | null) => void;
  disabled: boolean;
  handleRef: React.RefObject<TimelineHandle | null>;
}) {
  const selected = timeline.texts.find((text) => text.id === selectedTextId) ?? null;

  function update(id: string, patch: Partial<TextOverlay>) {
    onChange(
      {
        ...timeline,
        texts: timeline.texts.map((text) => (text.id === id ? { ...text, ...patch } : text)),
      },
      { kind: "text", id },
    );
  }

  function addText() {
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `text-${Date.now()}`;
    const totalDuration = timelineDuration(timeline, aRollDuration);
    const start = Math.min(handleRef.current?.playhead ?? 0, Math.max(0, totalDuration - 0.1));
    const overlay: TextOverlay = {
      id,
      text: "Your text",
      startSec: start,
      endSec: Math.min(totalDuration, start + 3),
      x: 0.5,
      y: 0.8,
      fontScale: 0.05,
      color: "#ffffff",
    };
    onChange({ ...timeline, texts: [...timeline.texts, overlay] }, { kind: "text", id });
    onSelectText(id);
  }

  function remove(id: string) {
    onChange({ ...timeline, texts: timeline.texts.filter((text) => text.id !== id) });
    if (selectedTextId === id) onSelectText(null);
  }

  function move(id: string, direction: "up" | "down") {
    const index = timeline.texts.findIndex((text) => text.id === id);
    if (index < 0) return;
    const target = direction === "up" ? index + 1 : index - 1;
    if (target < 0 || target >= timeline.texts.length) return;
    const next = [...timeline.texts];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange({ ...timeline, texts: next }, { kind: "text", id });
  }

  return (
    <section aria-label="Text overlay controls" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Type className="h-4 w-4 text-primary" aria-hidden="true" />
          Text overlays
        </h3>
        <Button type="button" variant="outline" size="sm" onClick={addText} disabled={disabled}>
          <Plus aria-hidden="true" />
          Add text
        </Button>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        Add a caption, then drag it on the preview to position it.
      </p>

      {timeline.texts.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" aria-label="Text overlay list">
          {timeline.texts.map((text) => (
            <Button
              key={text.id}
              type="button"
              size="sm"
              variant={text.id === selectedTextId ? "secondary" : "outline"}
              aria-pressed={text.id === selectedTextId}
              onClick={() => onSelectText(text.id)}
              className="max-w-full"
            >
              <span className="truncate">{text.text || "Text"}</span>
            </Button>
          ))}
        </div>
      ) : null}

      {!selected ? (
        <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
          Select a text overlay to edit its content and timing.
        </p>
      ) : (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <label className="block space-y-1 text-xs font-medium">
            Text content
            <textarea
              value={selected.text}
              rows={2}
              disabled={disabled}
              onChange={(event) => update(selected.id, { text: event.target.value })}
              className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1 text-xs font-medium">
              <span className="flex justify-between gap-2">
                Font size
                <span className="font-normal tabular-nums text-muted-foreground">
                  {Math.round(selected.fontScale * 100)}%
                </span>
              </span>
              <input
                type="range"
                min={FONT_MIN}
                max={FONT_MAX}
                step={0.005}
                value={selected.fontScale}
                disabled={disabled}
                aria-label="Font size"
                onChange={(event) =>
                  update(selected.id, { fontScale: Number(event.target.value) })
                }
                className="mt-3 h-2 w-full accent-primary"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium">
              Font family
              <select
                value={selected.fontFamily ?? FONT_FAMILIES[0].id}
                disabled={disabled}
                aria-label="Font family"
                onChange={(event) => update(selected.id, { fontFamily: event.target.value })}
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                {FONT_FAMILIES.map((font) => (
                  <option key={font.id} value={font.id}>
                    {font.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1 text-xs font-medium">
              Text color
              <input
                type="color"
                value={selected.color}
                disabled={disabled}
                aria-label="Text color"
                onChange={(event) => update(selected.id, { color: event.target.value })}
                className="h-8 w-full cursor-pointer rounded-md border border-border bg-background p-1 disabled:opacity-50"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium">
              Background
              <input
                type="color"
                value={selected.backgroundColor ?? "#000000"}
                disabled={disabled}
                aria-label="Background color"
                onChange={(event) => update(selected.id, { backgroundColor: event.target.value })}
                className="h-8 w-full cursor-pointer rounded-md border border-border bg-background p-1 disabled:opacity-50"
              />
            </label>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-medium">Align</span>
            <div className="flex items-center gap-0.5 rounded-lg border border-border p-0.5">
              {([
                { value: "left", icon: AlignLeft, label: "Left" },
                { value: "center", icon: AlignCenter, label: "Center" },
                { value: "right", icon: AlignRight, label: "Right" },
              ] as const).map(({ value, icon: Icon, label }) => (
                <Button
                  key={value}
                  type="button"
                  size="icon-sm"
                  variant={(selected.align ?? "center") === value ? "secondary" : "ghost"}
                  disabled={disabled}
                  aria-label={`Align ${label.toLowerCase()}`}
                  aria-pressed={(selected.align ?? "center") === value}
                  onClick={() => update(selected.id, { align: value })}
                >
                  <Icon aria-hidden="true" />
                </Button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-0.5">
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={disabled}
                aria-label="Bring text forward"
                title="Bring forward"
                onClick={() => move(selected.id, "up")}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={disabled}
                aria-label="Send text backward"
                title="Send backward"
                onClick={() => move(selected.id, "down")}
              >
                <ArrowDown aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1 text-xs font-medium">
              Start (seconds)
              <input
                type="number"
                min={0}
                max={selected.endSec}
                step={0.1}
                value={selected.startSec}
                disabled={disabled}
                onChange={(event) =>
                  update(selected.id, {
                    startSec: Math.min(
                      Math.max(0, Number(event.target.value) || 0),
                      selected.endSec - 0.1,
                    ),
                  })
                }
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium">
              End (seconds)
              <input
                type="number"
                min={selected.startSec}
                max={aRollDuration}
                step={0.1}
                value={selected.endSec}
                disabled={disabled}
                onChange={(event) =>
                  update(selected.id, {
                    endSec: Math.max(
                      Math.min(aRollDuration, Number(event.target.value) || 0),
                      selected.startSec + 0.1,
                    ),
                  })
                }
                className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              />
            </label>
          </div>

          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={disabled}
            onClick={() => remove(selected.id)}
          >
            <Trash2 aria-hidden="true" />
            Delete text
          </Button>
        </div>
      )}
    </section>
  );
}
