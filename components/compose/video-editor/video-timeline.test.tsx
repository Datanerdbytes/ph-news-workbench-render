// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  emptyTimeline,
  type BRollClip,
  type EditorTimeline,
  type TextOverlay,
} from "@/lib/videos/edits";
import { VideoTimeline, type TimelineHandle } from "./video-timeline";

const PIXELS_PER_SECOND = 100;

function makeFile(name: string): File {
  return new File(["x"], name, { type: "video/mp4" });
}

function makeClip(overrides: Partial<BRollClip> = {}): BRollClip {
  return {
    id: "b1",
    file: makeFile("drone.mp4"),
    previewUrl: "blob:drone",
    sourceStartSec: 0,
    timelineStartSec: 2,
    durationSec: 4,
    ...overrides,
  };
}

function makeText(overrides: Partial<TextOverlay> = {}): TextOverlay {
  return {
    id: "t1",
    text: "Hello",
    startSec: 1,
    endSec: 3,
    x: 0.5,
    y: 0.5,
    fontScale: 0.05,
    color: "#ffffff",
    ...overrides,
  };
}

function timelineWith(overrides: Partial<EditorTimeline> = {}): EditorTimeline {
  return { ...emptyTimeline, ...overrides };
}

function props(overrides: Record<string, unknown> = {}) {
  return {
    aRollUrl: "blob:a-roll",
    aRollDuration: 30,
    timeline: timelineWith(),
    onChange: vi.fn(),
    disabled: false,
    handleRef: { current: null } as React.RefObject<TimelineHandle | null>,
    pixelsPerSecond: PIXELS_PER_SECOND,
    ...overrides,
  };
}

/** Mock the lane's geometry so pointer events map to known seconds. */
function mockLaneGeometry() {
  const lane = screen.getByTestId("timeline-lane");
  vi.spyOn(lane, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 3000,
    bottom: 144,
    width: 3000,
    height: 144,
    toJSON: () => ({}),
  });
  return lane;
}

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
});

afterEach(cleanup);

describe("VideoTimeline", () => {
  it("renders A-roll, B-roll and text tracks", () => {
    render(<VideoTimeline {...props()} />);
    expect(screen.getByText("A-roll")).toBeTruthy();
    expect(screen.getByText("B-roll")).toBeTruthy();
    expect(screen.getByText("Text")).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Trim start" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Trim end" })).toBeTruthy();
  });

  it("shows one block per B-roll clip and one bar per text overlay", () => {
    const timeline = timelineWith({
      bRoll: [makeClip(), makeClip({ id: "b2", file: makeFile("street.mp4") })],
      texts: [makeText(), makeText({ id: "t2", text: "Second" })],
    });
    render(<VideoTimeline {...props({ timeline })} />);
    expect(screen.getByRole("button", { name: /B-roll clip drone.mp4/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /B-roll clip street.mp4/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Text overlay Hello/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Text overlay Second/ })).toBeTruthy();
  });

  it("clamps the trim start on keyboard nudge", () => {
    const timeline = timelineWith({
      aRoll: { trim: { startSec: 0.05, endSec: 20 } },
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);

    const handle = screen.getByRole("slider", { name: "Trim start" });
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    // startSec -0.1 → clamped to 0.
    expect(next.aRoll.trim!.startSec).toBe(0);
    expect(next.aRoll.trim!.endSec).toBe(20);
  });

  it("moves a B-roll clip with pointer drag", () => {
    const clip = makeClip({ timelineStartSec: 2, durationSec: 4 });
    const timeline = timelineWith({ bRoll: [clip] });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const block = screen.getByRole("button", { name: /B-roll clip drone.mp4/ });
    // pointerDown at x = 250 → t = 2.5s; grabOffset = 2.5 - 2 = 0.5
    fireEvent.pointerDown(block, { button: 0, pointerId: 1, clientX: 250 });
    // drag to x = 550 → t = 5.5; new start = 5.5 - 0.5 = 5.0
    fireEvent.pointerMove(lane, { pointerId: 1, clientX: 550 });
    fireEvent.pointerUp(lane, { pointerId: 1 });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.bRoll[0].timelineStartSec).toBeCloseTo(5, 1);
    expect(next.bRoll[0].durationSec).toBe(4);
  });

  it("maps a B-roll drag through split A-roll segments", () => {
    const clip = makeClip({ timelineStartSec: 1, durationSec: 1 });
    const timeline = timelineWith({
      aRoll: {
        trim: null,
        segments: [
          { id: "a", startSec: 0, endSec: 4 },
          { id: "b", startSec: 10, endSec: 16 },
        ],
      },
      bRoll: [clip],
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const block = screen.getByRole("button", { name: /B-roll clip drone.mp4/ });
    expect(block.style.left).toBe("100px");
    // Pointer at source 11s maps to compacted timeline 5s. The clip is grabbed
    // at its left edge, so its next timeline start is exactly 5s.
    fireEvent.pointerDown(block, { button: 0, pointerId: 51, clientX: 100 });
    fireEvent.pointerMove(lane, { pointerId: 51, clientX: 1100 });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.bRoll[0].timelineStartSec).toBeCloseTo(5, 5);
  });

  it("maps a text drag and its rendered position through split A-roll segments", () => {
    const overlay = makeText({ startSec: 5, endSec: 7 });
    const timeline = timelineWith({
      aRoll: {
        trim: null,
        segments: [
          { id: "a", startSec: 0, endSec: 4 },
          { id: "b", startSec: 10, endSec: 16 },
        ],
      },
      texts: [overlay],
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const bar = screen.getByRole("button", { name: /Text overlay Hello/ });
    // Timeline 5s begins at source 11s, not source 5s (which was removed).
    expect(bar.style.left).toBe("1100px");
    fireEvent.pointerDown(bar, { button: 0, pointerId: 52, clientX: 1100 });
    fireEvent.pointerMove(lane, { pointerId: 52, clientX: 1200 });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.texts[0].startSec).toBeCloseTo(6, 5);
    expect(next.texts[0].endSec).toBeCloseTo(8, 5);
  });

  it("resizes a text overlay start using segment-mapped pointer time", () => {
    const overlay = makeText({ startSec: 5, endSec: 7 });
    const timeline = timelineWith({
      aRoll: {
        trim: null,
        segments: [
          { id: "a", startSec: 0, endSec: 4 },
          { id: "b", startSec: 10, endSec: 16 },
        ],
      },
      texts: [overlay],
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const handle = screen.getAllByRole("slider", { name: "Resize text start" })[0];
    fireEvent.pointerDown(handle, { button: 0, pointerId: 53, clientX: 1100 });
    fireEvent.pointerMove(lane, { pointerId: 53, clientX: 1150 });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.texts[0].startSec).toBeCloseTo(5.5, 5);
  });

  it("resizes a B-roll clip by dragging its end edge", () => {
    const clip = makeClip({ timelineStartSec: 2, durationSec: 4 });
    const timeline = timelineWith({ bRoll: [clip] });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const handle = screen.getAllByRole("slider", { name: "Resize B-roll end" })[0];
    fireEvent.pointerDown(handle, { button: 0, pointerId: 2, clientX: 600 });
    fireEvent.pointerMove(lane, { pointerId: 2, clientX: 900 });
    fireEvent.pointerUp(lane, { pointerId: 2 });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    // new end = 9s → duration = 9 - 2 = 7
    expect(next.bRoll[0].timelineStartSec).toBe(2);
    expect(next.bRoll[0].durationSec).toBeCloseTo(7, 1);
  });

  it("moves a text overlay with pointer drag", () => {
    const overlay = makeText({ startSec: 1, endSec: 3 });
    const timeline = timelineWith({ texts: [overlay] });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const bar = screen.getByRole("button", { name: /Text overlay Hello/ });
    // pointerDown at x = 150 → t = 1.5; grabOffset = 0.5
    fireEvent.pointerDown(bar, { button: 0, pointerId: 3, clientX: 150 });
    fireEvent.pointerMove(lane, { pointerId: 3, clientX: 450 });
    fireEvent.pointerUp(lane, { pointerId: 3 });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    // new start = 4.5 - 0.5 = 4; duration 2 preserved
    expect(next.texts[0].startSec).toBeCloseTo(4, 1);
    expect(next.texts[0].endSec).toBeCloseTo(6, 1);
  });

  it("resizes a text overlay by dragging its start edge", () => {
    const overlay = makeText({ startSec: 1, endSec: 3 });
    const timeline = timelineWith({ texts: [overlay] });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const handle = screen.getAllByRole("slider", { name: "Resize text start" })[0];
    fireEvent.pointerDown(handle, { button: 0, pointerId: 4, clientX: 100 });
    fireEvent.pointerMove(lane, { pointerId: 4, clientX: 250 });
    fireEvent.pointerUp(lane, { pointerId: 4 });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.texts[0].startSec).toBeCloseTo(2.5, 1);
    expect(next.texts[0].endSec).toBe(3);
  });

  it("nudges a focused B-roll clip with arrow keys", () => {
    const clip = makeClip({ timelineStartSec: 2, durationSec: 4 });
    const timeline = timelineWith({ bRoll: [clip] });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);

    const block = screen.getByRole("button", { name: /B-roll clip drone.mp4/ });
    fireEvent.keyDown(block, { key: "ArrowRight" });
    let next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.bRoll[0].timelineStartSec).toBeCloseTo(2.1, 1);

    fireEvent.keyDown(block, { key: "ArrowRight", shiftKey: true });
    next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.bRoll[0].timelineStartSec).toBeCloseTo(3, 1);
  });

  it("nudges a text overlay window with arrow keys", () => {
    const overlay = makeText({ startSec: 1, endSec: 3 });
    const timeline = timelineWith({ texts: [overlay] });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);

    const bar = screen.getByRole("button", { name: /Text overlay Hello/ });
    fireEvent.keyDown(bar, { key: "ArrowLeft" });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.texts[0].startSec).toBeCloseTo(0.9, 1);
    expect(next.texts[0].endSec).toBeCloseTo(2.9, 1);
  });

  it("scrubs the playhead and sets video.currentTime on ruler click", () => {
    const p = props();
    const { container } = render(<VideoTimeline {...p} />);
    // The ruler maps clientX to time; give it geometry.
    const ruler = screen.getByRole("slider", { name: "Timeline playhead" });
    const lane = screen.getByTestId("timeline-lane");
    vi.spyOn(lane, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 3000,
      bottom: 144,
      width: 3000,
      height: 144,
      toJSON: () => ({}),
    });

    const video = container.querySelector("video") as HTMLVideoElement;
    const currentTimeSpy = vi.spyOn(video, "currentTime", "set");

    fireEvent.pointerDown(ruler, { button: 0, pointerId: 9, clientX: 500 });
    fireEvent.pointerUp(lane, { pointerId: 9 });

    // t = 5s → sourceTime = trimStart(0) + 5 = 5
    expect(currentTimeSpy).toHaveBeenCalled();
    expect(currentTimeSpy.mock.calls.at(-1)![0]).toBeCloseTo(5, 1);
  });

  it("sizes the lane from the full source duration with the trim region highlighted (#8)", () => {
    const timeline = timelineWith({
      aRoll: { trim: { startSec: 5, endSec: 10 } },
    });
    render(<VideoTimeline {...props({ timeline })} />);
    const region = screen.getByTestId("a-roll-trim-region");
    // aRollDuration=30, pixelsPerSecond=100 → trim start 500px, width 500px.
    expect(region.style.left).toBe("500px");
    expect(region.style.width).toBe("500px");
    // The scrollable content spans the full 30s source, not the 5s trim.
    const scrollContent = region.closest(".overflow-x-auto")!
      .firstElementChild as HTMLElement;
    expect(scrollContent.style.width).toBe("3000px");
  });

  it("lets the trim end handle drag back out past the current trim (#3)", () => {
    const timeline = timelineWith({
      aRoll: { trim: { startSec: 0, endSec: 10 } },
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    mockLaneGeometry();

    const handle = screen.getByRole("slider", { name: "Trim end" });
    // Drag outward to source x=2500 → 25s, beyond the current 10s trim end.
    fireEvent.pointerDown(handle, { button: 0, pointerId: 20, clientX: 1000 });
    fireEvent.pointerMove(screen.getByTestId("timeline-lane"), {
      pointerId: 20,
      clientX: 2500,
    });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.trim!.endSec).toBe(25);
    expect(next.aRoll.trim!.startSec).toBe(0);
  });

  it("lets the trim start handle drag back out to an earlier source time (#3)", () => {
    const timeline = timelineWith({
      aRoll: { trim: { startSec: 10, endSec: 20 } },
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    mockLaneGeometry();

    const handle = screen.getByRole("slider", { name: "Trim start" });
    // Drag outward to source x=300 → 3s, before the current 10s trim start.
    fireEvent.pointerDown(handle, { button: 0, pointerId: 21, clientX: 1000 });
    fireEvent.pointerMove(screen.getByTestId("timeline-lane"), {
      pointerId: 21,
      clientX: 300,
    });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.trim!.startSec).toBe(3);
    expect(next.aRoll.trim!.endSec).toBe(20);
  });

  it("captures the scrub pointer on the ruler and scrubs on ruler pointermove (#4)", () => {
    const p = props();
    const { container } = render(<VideoTimeline {...p} />);
    const ruler = screen.getByRole("slider", { name: "Timeline playhead" });
    const lane = screen.getByTestId("timeline-lane");
    vi.spyOn(lane, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 3000, bottom: 144, width: 3000, height: 144,
      toJSON: () => ({}),
    });
    const video = container.querySelector("video") as HTMLVideoElement;
    const currentTimeSpy = vi.spyOn(video, "currentTime", "set");
    const captureSpy = vi.spyOn(ruler, "setPointerCapture");

    fireEvent.pointerDown(ruler, { button: 0, pointerId: 22, clientX: 0 });
    // Capture target must be the ruler — the element that receives pointermove.
    expect(captureSpy).toHaveBeenCalledWith(22);

    fireEvent.pointerMove(ruler, { pointerId: 22, clientX: 800 });
    expect(currentTimeSpy.mock.calls.at(-1)![0]).toBeCloseTo(8, 1);

    fireEvent.pointerUp(ruler, { pointerId: 22 });
  });

  it("clamps keyboard B-roll end-resize to the timeline duration (#7)", () => {
    const clip = makeClip({ timelineStartSec: 28, durationSec: 1 });
    const timeline = timelineWith({ bRoll: [clip] });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);

    const handle = screen.getAllByRole("slider", { name: "Resize B-roll end" })[0];
    // 28 + 1 (existing end 29) + repeated +1 shift nudges must not exceed 30.
    fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.bRoll[0].timelineStartSec + next.bRoll[0].durationSec).toBeLessThanOrEqual(30);
  });

  it("blocks all editing while disabled", () => {
    const timeline = timelineWith({
      bRoll: [makeClip()],
      texts: [makeText()],
    });
    const p = props({ timeline, disabled: true });
    render(<VideoTimeline {...p} />);

    const block = screen.getByRole("button", { name: /B-roll clip drone.mp4/ });
    fireEvent.pointerDown(block, { button: 0, pointerId: 11, clientX: 250 });
    fireEvent.keyDown(block, { key: "ArrowRight" });

    const bar = screen.getByRole("button", { name: /Text overlay Hello/ });
    fireEvent.keyDown(bar, { key: "ArrowRight" });

    const handle = screen.getByRole("slider", { name: "Trim start" });
    fireEvent.keyDown(handle, { key: "ArrowRight" });

    expect(p.onChange).not.toHaveBeenCalled();
    expect(block.getAttribute("aria-disabled")).toBe("true");
    expect(block.getAttribute("tabindex")).toBe("-1");
  });
});
