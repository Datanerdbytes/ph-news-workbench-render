"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import {
  activeTextsAt,
  type TextOverlay,
} from "@/lib/videos/edits";
import { cn } from "@/lib/utils";

type DragState = {
  pointerId: number;
  overlay: TextOverlay;
  bounds: DOMRect;
};

/**
 * Text overlay layer for the editor preview: mirrors the bake by rendering
 * every visible overlay (activeTextsAt) at its normalized position, and lets
 * each one be dragged to a new x/y. The compositor sizes fonts from the
 * preview box width so on-screen matches the baked frame proportionally.
 */
export function TextOverlayPreview({
  texts,
  time,
  disabled,
  onPositionChange,
}: {
  texts: TextOverlay[];
  time: number;
  disabled: boolean;
  onPositionChange: (id: string, x: number, y: number) => void;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const active = activeTextsAt(texts, time);

  function beginDrag(event: PointerEvent<HTMLDivElement>, overlay: TextOverlay) {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const bounds = boxRef.current?.getBoundingClientRect();
    if (!bounds || !bounds.width || !bounds.height) return;
    dragRef.current = { pointerId: event.pointerId, overlay, bounds };
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const x = (event.clientX - drag.bounds.left) / drag.bounds.width;
    const y = (event.clientY - drag.bounds.top) / drag.bounds.height;
    onPositionChange(
      drag.overlay.id,
      Math.min(1, Math.max(0, Number(x.toFixed(3)))),
      Math.min(1, Math.max(0, Number(y.toFixed(3)))),
    );
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.overlay.id) {
      if ((event.currentTarget as HTMLElement).hasPointerCapture(drag.pointerId)) {
        (event.currentTarget as HTMLElement).releasePointerCapture(drag.pointerId);
      }
    }
    dragRef.current = null;
  }

  function keyDrag(event: KeyboardEvent<HTMLDivElement>, overlay: TextOverlay) {
    if (disabled) return;
    const step = event.shiftKey ? 0.05 : 0.01;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    onPositionChange(
      overlay.id,
      Math.min(1, Math.max(0, overlay.x + move[0])),
      Math.min(1, Math.max(0, overlay.y + move[1])),
    );
  }

  return (
    <div
      ref={boxRef}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className="pointer-events-none absolute inset-0"
    >
      {active.map((overlay) => (
        <div
          key={overlay.id}
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-roledescription="movable text overlay"
          aria-label={`Text overlay: ${overlay.text || "untitled"}. Use arrow keys to reposition.`}
          onPointerDown={(event) => beginDrag(event, overlay)}
          onKeyDown={(event) => keyDrag(event, overlay)}
          className={cn(
            "pointer-events-auto absolute max-w-[90%] -translate-x-1/2 -translate-y-1/2 whitespace-pre-wrap break-words text-center font-bold leading-tight",
            disabled ? "cursor-not-allowed" : "cursor-move",
          )}
          style={{
            left: `${overlay.x * 100}%`,
            top: `${overlay.y * 100}%`,
            fontSize: `${overlay.fontScale * 100}cqw`,
            color: overlay.color,
            fontFamily: overlay.fontFamily,
            backgroundColor: overlay.backgroundColor,
            textAlign: overlay.align ?? "center",
            textShadow: "0 1px 3px rgba(0, 0, 0, 0.8)",
          }}
        >
          {overlay.text}
        </div>
      ))}
    </div>
  );
}
