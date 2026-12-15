"use client";

import { Maximize2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import {
  moveVideoPlacement,
  resizeVideoPlacement,
  videoPlacementLeft,
  videoPlacementTop,
  type VideoPlacement,
} from "@/lib/videos/composition";
import { cn } from "@/lib/utils";

type DragState = {
  mode: "move" | "resize";
  pointerId: number;
  startX: number;
  startY: number;
  placement: VideoPlacement;
  target: HTMLElement;
  onChange: (placement: VideoPlacement) => void;
};

/** Interactive chrome around a video layer; media playback stays with its caller. */
export function VideoPlacementLayer({
  label,
  placement,
  sourceAspect,
  canvasWidth,
  canvasHeight,
  disabled,
  selected,
  bounded = false,
  testId,
  children,
  onSelect,
  onChange,
  onGestureStart,
  onGestureEnd,
}: {
  label: string;
  placement: VideoPlacement;
  sourceAspect: number;
  canvasWidth: number;
  canvasHeight: number;
  disabled: boolean;
  selected: boolean;
  bounded?: boolean;
  testId?: string;
  children: ReactNode;
  onSelect: () => void;
  onChange: (placement: VideoPlacement) => void;
  onGestureStart?: (id: string) => void;
  onGestureEnd?: () => void;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const gestureRef = useRef<{ move: (event: globalThis.PointerEvent) => void; end: (event: globalThis.PointerEvent) => void } | null>(null);
  const onGestureEndRef = useRef(onGestureEnd);
  useEffect(() => {
    onGestureEndRef.current = onGestureEnd;
  }, [onGestureEnd]);

  const endDrag = useCallback((event: globalThis.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (typeof drag.target.hasPointerCapture === "function" && drag.target.hasPointerCapture(drag.pointerId)) {
      drag.target.releasePointerCapture(drag.pointerId);
    }
    dragRef.current = null;
    const gesture = gestureRef.current;
    if (gesture) {
      window.removeEventListener("pointermove", gesture.move);
      window.removeEventListener("pointerup", gesture.end);
      window.removeEventListener("pointercancel", gesture.end);
    }
    gestureRef.current = null;
    setDragging(false);
    onGestureEndRef.current?.();
  }, []);

  function moveDrag(event: globalThis.PointerEvent) {
    const drag = dragRef.current;
    const frame = boxRef.current?.closest('[data-testid="editor-preview"]') ?? boxRef.current;
    const bounds = frame?.getBoundingClientRect();
    if (disabled || !drag || drag.pointerId !== event.pointerId || !bounds?.width || !bounds.height) return;
    const dx = (event.clientX - drag.startX) / bounds.width;
    const dy = (event.clientY - drag.startY) / bounds.height;
    drag.onChange(drag.mode === "move"
      ? moveVideoPlacement(drag.placement, dx, dy, bounded)
      : resizeVideoPlacement(
        { ...drag.placement, x: 0.5, y: 0.5 },
        dx, dy, sourceAspect, canvasWidth, canvasHeight,
      ));
  }

  useEffect(() => {
    if (!disabled) return;
    const drag = dragRef.current;
    if (drag) endDrag({ pointerId: drag.pointerId } as globalThis.PointerEvent);
  }, [disabled, endDrag]);

  useEffect(() => () => {
    const drag = dragRef.current;
    if (drag) endDrag({ pointerId: drag.pointerId } as globalThis.PointerEvent);
  }, [endDrag]);

  function beginDrag(event: PointerEvent<HTMLElement>, mode: DragState["mode"]) {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      placement,
      target: event.currentTarget,
      onChange,
    };
    setDragging(true);
    gestureRef.current = { move: moveDrag, end: endDrag };
    window.addEventListener("pointermove", moveDrag);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    onSelect();
    onGestureStart?.(`${label}-${mode}-${event.pointerId}`);
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || event.target !== event.currentTarget) return;
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "+", "=", "-", "_"].includes(event.key)) {
      onGestureStart?.(`${label}-keyboard-${event.key}`);
    }
    const step = event.shiftKey ? 0.05 : 0.01;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      onChange(moveVideoPlacement(placement, move[0], move[1], bounded));
      onGestureEnd?.();
    } else if (["+", "=", "-", "_"].includes(event.key)) {
      event.preventDefault();
      const direction = event.key === "-" || event.key === "_" ? -1 : 1;
      onChange(resizeVideoPlacement(
        placement, direction * 0.02, 0, sourceAspect, canvasWidth, canvasHeight,
      ));
      onGestureEnd?.();
    }
  }

  return (
    <div
      ref={boxRef}
      className={cn("group/placement absolute", (selected || dragging) && "outline outline-2 outline-primary")}
      style={{
        left: `${videoPlacementLeft(placement) * 100}%`,
        top: `${videoPlacementTop(placement) * 100}%`,
        width: `${placement.width * 100}%`,
        height: `${placement.height * 100}%`,
      }}
      data-testid={testId}
      data-video-layer={label}
    >
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-label={`${label} layer. Drag to move; arrow keys move, plus or minus resizes.`}
        aria-roledescription="movable video layer"
        aria-disabled={disabled}
        onPointerDown={(event) => beginDrag(event, "move")}
        onKeyDown={keyDown}
        onFocus={onSelect}
        className={cn(
          "relative h-full w-full touch-none select-none",
          disabled ? "cursor-not-allowed" : "cursor-move",
        )}
      >
        {children}
      </div>
      <button
        type="button"
        aria-label={`Resize ${label}`}
        disabled={disabled}
        onPointerDown={(event) => beginDrag(event, "resize")}
        className={cn(
          "absolute bottom-0 right-0 z-20 grid size-8 touch-none place-items-center rounded-full border-2 border-white bg-primary text-primary-foreground shadow-md",
          selected || dragging ? "opacity-100" : "opacity-0 group-hover/placement:opacity-100 focus-visible:opacity-100",
        )}
      >
        <Maximize2 className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
