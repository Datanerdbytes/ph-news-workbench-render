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

vi.mock("@/lib/videos/avatar-video", () => ({
  fetchValidatedAvatarBlob: async () =>
    new Blob(["avatar-bytes"], { type: "video/mp4" }),
}));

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
    avatarDuration: 30,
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
    expect(screen.getByRole("slider", { name: "Trim segment 1 start" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Trim segment 1 end" })).toBeTruthy();
  });

  it("shows one block per B-roll clip and one bar per text overlay", () => {
    const timeline = timelineWith({
      bRoll: [makeClip(), makeClip({ id: "b2", file: makeFile("street.mp4") })],
      texts: [makeText(), makeText({ id: "t2", text: "Second" })],
    });
    render(<VideoTimeline {...props({ timeline })} />);
    expect(screen.getByRole("button", { name: /^B-roll clip drone.mp4/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^B-roll clip street.mp4/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Text overlay Hello/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Text overlay Second/ })).toBeTruthy();
  });

  it("clamps the trim start on keyboard nudge", () => {
    const timeline = timelineWith({
      aRoll: { trim: { startSec: 0.05, endSec: 20 } },
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);

    const handle = screen.getByRole("slider", { name: "Trim segment 1 start" });
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    // startSec -0.1 → clamped to 0 (now expressed as the segment bound).
    expect(next.aRoll.segments).toEqual([
      expect.objectContaining({ startSec: 0, endSec: 20 }),
    ]);
    expect(next.aRoll.trim).toBeNull();
  });

  it("moves a B-roll clip with pointer drag", () => {
    const clip = makeClip({ timelineStartSec: 2, durationSec: 4 });
    const timeline = timelineWith({ bRoll: [clip] });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const block = screen.getByRole("button", { name: /^B-roll clip drone.mp4/ });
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

    const block = screen.getByRole("button", { name: /^B-roll clip drone.mp4/ });
    expect(block.style.left).toBe("100px");
    // Compacted lane: pointer x=600 is timeline 6s. The clip is grabbed at
    // its left edge (timeline 1s), so its next timeline start is exactly 6s.
    fireEvent.pointerDown(block, { button: 0, pointerId: 51, clientX: 100 });
    fireEvent.pointerMove(lane, { pointerId: 51, clientX: 600 });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.bRoll[0].timelineStartSec).toBeCloseTo(6, 5);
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
    // Compacted lane: timeline 5s sits at x=500 regardless of source gaps.
    expect(bar.style.left).toBe("500px");
    fireEvent.pointerDown(bar, { button: 0, pointerId: 52, clientX: 500 });
    fireEvent.pointerMove(lane, { pointerId: 52, clientX: 600 });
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
    fireEvent.pointerDown(handle, { button: 0, pointerId: 53, clientX: 500 });
    fireEvent.pointerMove(lane, { pointerId: 53, clientX: 550 });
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

    const block = screen.getByRole("button", { name: /^B-roll clip drone.mp4/ });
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

  it("scrolls the lane to follow the playhead during playback", () => {
    const p = props(); // 30s at 100px/s = 3000px lane, wider than the viewport
    const { container } = render(<VideoTimeline {...p} />);
    const scroller = screen
      .getByTestId("playhead")
      .closest(".overflow-x-auto")! as HTMLElement;
    Object.defineProperty(scroller, "clientWidth", {
      value: 500,
      configurable: true,
    });
    scroller.scrollLeft = 0;

    const video = container.querySelector("video") as HTMLVideoElement;
    fireEvent.click(screen.getByRole("button", { name: "Play preview" }));
    Object.defineProperty(video, "currentTime", {
      value: 20,
      writable: true,
      configurable: true,
    });
    fireEvent.timeUpdate(video);

    // Playhead at 20s (2000px) is past the 500px viewport: the lane must
    // have scrolled so the playhead is visible again, not stuck off-screen.
    expect(scroller.scrollLeft).toBeGreaterThan(0);
    expect(2000).toBeGreaterThanOrEqual(scroller.scrollLeft);
    expect(2000).toBeLessThanOrEqual(scroller.scrollLeft + 500);
  });

  it("drags an avatar clip along the timeline", () => {
    const timeline = timelineWith({
      avatarClips: [
        { id: "a1", sourceStartSec: 0, timelineStartSec: 0, durationSec: 10 },
      ],
    });
    const p = props({ timeline, avatarUrl: "blob:avatar" });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const block = screen.getByRole("button", {
      name: /Avatar clip starting at 0\.0 seconds/,
    });
    fireEvent.pointerDown(block, { button: 0, pointerId: 61, clientX: 100 });
    fireEvent.pointerMove(lane, { pointerId: 61, clientX: 600 });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.avatarClips).toHaveLength(1);
    expect(next.avatarClips![0].timelineStartSec).toBeCloseTo(5, 5);
    expect(next.avatarClips![0].sourceStartSec).toBeCloseTo(0, 5);
    expect(next.avatarClips![0].durationSec).toBeCloseTo(10, 5);
  });

  it("trims an avatar clip end with its edge handle", () => {
    const timeline = timelineWith({
      avatarClips: [
        { id: "a1", sourceStartSec: 0, timelineStartSec: 0, durationSec: 10 },
      ],
    });
    const p = props({ timeline, avatarUrl: "blob:avatar" });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const edge = screen.getByRole("slider", {
      name: "Trim avatar clip at 0.0s end",
    });
    fireEvent.pointerDown(edge, { button: 0, pointerId: 62, clientX: 1000 });
    fireEvent.pointerMove(lane, { pointerId: 62, clientX: 2000 });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.avatarClips![0].durationSec).toBeCloseTo(20, 5);
    expect(next.avatarClips![0].timelineStartSec).toBeCloseTo(0, 5);
  });

  it("splits only the selected lane: avatar when the avatar lane was last used", () => {
    const timeline = timelineWith({
      avatarClips: [
        { id: "a1", sourceStartSec: 0, timelineStartSec: 0, durationSec: 10 },
      ],
    });
    const p = props({ timeline, avatarUrl: "blob:avatar" });
    render(<VideoTimeline {...p} />);
    mockLaneGeometry();

    // Selecting the avatar lane (pointer down on its clip) makes it the
    // Split target.
    fireEvent.pointerDown(
      screen.getByRole("button", { name: /Avatar clip starting at 0\.0 seconds/ }),
      { button: 0, pointerId: 63, clientX: 100 },
    );
    fireEvent.pointerDown(
      screen.getByRole("slider", { name: "Timeline playhead" }),
      { button: 0, pointerId: 64, clientX: 600 },
    );
    fireEvent.click(screen.getByRole("button", { name: "Split at playhead" }));

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.avatarClips).toHaveLength(2);
    expect(next.avatarClips![0].durationSec).toBeCloseTo(6, 5);
    expect(next.avatarClips![1].timelineStartSec).toBeCloseTo(6, 5);
    expect(next.avatarClips![1].sourceStartSec).toBeCloseTo(6, 5);
    expect(next.avatarClips![1].durationSec).toBeCloseTo(4, 5);
    // The A-roll was not cut.
    expect(next.aRoll).toBe(timeline.aRoll);
    expect(
      screen.getByRole("button", { name: "Split at playhead" }).title,
    ).toMatch(/avatar/);
  });

  it("splits only the A-roll by default, leaving the avatar untouched", () => {
    const timeline = timelineWith({
      avatarClips: [
        { id: "a1", sourceStartSec: 0, timelineStartSec: 0, durationSec: 10 },
      ],
    });
    const p = props({ timeline, avatarUrl: "blob:avatar" });
    render(<VideoTimeline {...p} />);
    mockLaneGeometry();

    fireEvent.pointerDown(
      screen.getByRole("slider", { name: "Timeline playhead" }),
      { button: 0, pointerId: 65, clientX: 600 },
    );
    fireEvent.click(screen.getByRole("button", { name: "Split at playhead" }));

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.segments).toHaveLength(2);
    expect(next.avatarClips).toEqual(timeline.avatarClips);
  });

  it("splits a B-roll clip when the B-roll lane was last used", () => {
    const timeline = timelineWith({ bRoll: [makeClip()] }); // 2s..6s
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    mockLaneGeometry();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: /^B-roll clip drone\.mp4/ }),
      { button: 0, pointerId: 66, clientX: 300 },
    );
    fireEvent.pointerDown(
      screen.getByRole("slider", { name: "Timeline playhead" }),
      { button: 0, pointerId: 67, clientX: 400 },
    );
    fireEvent.click(screen.getByRole("button", { name: "Split at playhead" }));

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.bRoll).toHaveLength(2);
    expect(next.bRoll[0].durationSec).toBeCloseTo(2, 5);
    expect(next.bRoll[1].timelineStartSec).toBeCloseTo(4, 5);
    expect(next.bRoll[1].sourceStartSec).toBeCloseTo(2, 5);
    expect(next.bRoll[1].durationSec).toBeCloseTo(2, 5);
    expect(next.aRoll).toBe(timeline.aRoll);
  });

  it("reorders an A-roll segment by dragging its body along the timeline", () => {
    const timeline = timelineWith({
      aRoll: {
        trim: null,
        segments: [
          { id: "s1", startSec: 0, endSec: 10 },
          { id: "s2", startSec: 10, endSec: 20 },
        ],
      },
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    fireEvent.pointerDown(screen.getByTestId("a-roll-segment-s1"), {
      button: 0,
      pointerId: 68,
      clientX: 500,
    });
    fireEvent.pointerMove(lane, { pointerId: 68, clientX: 1600 });
    fireEvent.pointerUp(lane, { pointerId: 68, clientX: 1600 });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.segments?.map((s) => s.id)).toEqual(["s2", "s1"]);
  });

  /** Give every lane a distinct vertical band for cross-lane drop tests. */
  function mockLaneBands(container: HTMLElement) {
    const bands: Record<string, [number, number]> = {
      aRoll: [0, 36],
      broll: [36, 72],
      text: [72, 108],
      image: [108, 144],
      avatar: [144, 180],
    };
    for (const [lane, [top, bottom]] of Object.entries(bands)) {
      const el = container.querySelector(`[data-lane="${lane}"]`);
      if (!el) throw new Error(`lane ${lane} not rendered`);
      vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: top,
        top,
        left: 0,
        right: 3000,
        bottom,
        width: 3000,
        height: bottom - top,
        toJSON: () => ({}),
      } as DOMRect);
    }
  }

  it("moves an avatar clip to the B-roll lane on a cross-lane drop", async () => {
    const timeline = timelineWith({
      avatarClips: [
        { id: "a1", sourceStartSec: 0, timelineStartSec: 0, durationSec: 10 },
      ],
    });
    const p = props({ timeline, avatarUrl: "blob:avatar" });
    const { container } = render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();
    mockLaneBands(container);

    fireEvent.pointerDown(
      screen.getByRole("button", { name: /Avatar clip starting at 0\.0 seconds/ }),
      { button: 0, pointerId: 69, clientX: 100, clientY: 150 },
    );
    fireEvent.pointerMove(lane, { pointerId: 69, clientX: 600, clientY: 50 });
    fireEvent.pointerUp(lane, { pointerId: 69, clientX: 600, clientY: 50 });

    await vi.waitFor(() => {
      const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
      expect(next.bRoll).toHaveLength(1);
    });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.avatarClips).toEqual([]);
    expect(next.bRoll[0].file).toBeInstanceOf(File);
    expect(next.bRoll[0].timelineStartSec).toBeCloseTo(5, 5);
    expect(next.bRoll[0].durationSec).toBeCloseTo(10, 5);
  });

  it("moves a B-roll clip to the Avatar lane on a cross-lane drop", () => {
    const clip = makeClip({ id: "b1", timelineStartSec: 2, durationSec: 4 });
    const timeline = timelineWith({ bRoll: [clip] });
    const p = props({ timeline, avatarUrl: "blob:avatar" });
    const { container } = render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();
    mockLaneBands(container);

    fireEvent.pointerDown(
      screen.getByRole("button", { name: /^B-roll clip drone\.mp4/ }),
      { button: 0, pointerId: 70, clientX: 300, clientY: 50 },
    );
    fireEvent.pointerMove(lane, { pointerId: 70, clientX: 300, clientY: 160 });
    fireEvent.pointerUp(lane, { pointerId: 70, clientX: 300, clientY: 160 });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.bRoll).toEqual([]);
    expect(next.avatarClips).toHaveLength(2); // implicit avatar-full + converted
    const converted = next.avatarClips!.at(-1)!;
    expect(converted.file).toBe(clip.file);
    expect(converted.timelineStartSec).toBeCloseTo(2, 5);
    expect(converted.durationSec).toBeCloseTo(4, 5);
  });

  it("deletes an avatar clip with its delete button", () => {
    const timeline = timelineWith({
      avatarClips: [
        { id: "a1", sourceStartSec: 0, timelineStartSec: 0, durationSec: 10 },
        { id: "a2", sourceStartSec: 10, timelineStartSec: 15, durationSec: 5 },
      ],
    });
    const p = props({ timeline, avatarUrl: "blob:avatar" });
    render(<VideoTimeline {...p} />);

    fireEvent.click(
      screen.getByRole("button", { name: /Delete avatar clip at 0\.0 seconds/ }),
    );
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.avatarClips?.map((c) => c.id)).toEqual(["a2"]);
  });

  it("drags a B-roll clip past the A-roll end, extending the timeline", () => {
    const timeline = timelineWith({
      bRoll: [makeClip({ timelineStartSec: 2, durationSec: 4 })],
    });
    const p = props({ timeline }); // A-roll total is 30s
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: /^B-roll clip drone\.mp4/ }),
      { button: 0, pointerId: 71, clientX: 300 },
    );
    fireEvent.pointerMove(lane, { pointerId: 71, clientX: 3600 });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    // Pointer at 36s, grabbed 1s into the clip: starts at 35s, well past
    // the old total-duration clamp (30 - 4 = 26s).
    expect(next.bRoll[0].timelineStartSec).toBeCloseTo(35, 5);
  });

  it("mutes and unmutes only the clicked avatar clip", () => {
    const timeline = timelineWith({
      avatarClips: [
        { id: "a1", sourceStartSec: 0, timelineStartSec: 0, durationSec: 10 },
        { id: "a2", sourceStartSec: 10, timelineStartSec: 20, durationSec: 5 },
      ],
    });
    const p = props({ timeline, avatarUrl: "blob:avatar" });
    const { rerender } = render(<VideoTimeline {...p} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Mute avatar clip at 0.0 seconds" }),
    );
    let next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.avatarClips![0].muted).toBe(true);
    expect(next.avatarClips![1].muted).toBeUndefined();

    rerender(<VideoTimeline {...p} timeline={next} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Unmute avatar clip at 0.0 seconds" }),
    );
    next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.avatarClips![0].muted).toBeUndefined();
  });

  it("mutes only the clicked B-roll clip from its lane button", () => {
    const timeline = timelineWith({ bRoll: [makeClip()] });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Mute B-roll clip drone.mp4" }),
    );
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.bRoll[0].muted).toBe(true);
  });

  it("mutes only the clicked A-roll segment", () => {
    const timeline = timelineWith({
      aRoll: {
        trim: null,
        segments: [
          { id: "s1", startSec: 0, endSec: 10 },
          { id: "s2", startSec: 10, endSec: 20 },
        ],
      },
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);

    fireEvent.click(screen.getByRole("button", { name: "Mute segment 1" }));
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.segments![0].muted).toBe(true);
    expect(next.aRoll.segments![1].muted).toBeUndefined();
  });

  it("grows track lanes with the track-height slider", () => {
    const p = props();
    const { container } = render(<VideoTimeline {...p} />);
    const lane = container.querySelector<HTMLElement>('[data-lane="broll"]');
    expect(lane?.style.height).toBe("36px");

    fireEvent.change(screen.getByRole("slider", { name: "Track height" }), {
      target: { value: "72" },
    });
    expect(lane?.style.height).toBe("72px");
    expect(window.localStorage.getItem("ph-news-timeline-lane-height")).toBe("72");
    // Don't leak the persisted height into later tests in this file.
    window.localStorage.removeItem("ph-news-timeline-lane-height");
  });

  it("zooms the timeline in and out with buttons and slider", () => {
    const p = props(); // 30s at 100px/s
    render(<VideoTimeline {...p} />);
    const content = screen.getByTestId("timeline-lane").parentElement!;
    expect(content.style.width).toBe("3000px");

    fireEvent.click(screen.getByRole("button", { name: "Zoom in timeline" }));
    expect(content.style.width).toBe("3750px");

    fireEvent.click(screen.getByRole("button", { name: "Zoom out timeline" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out timeline" }));
    expect(content.style.width).toBe("2400px");

    fireEvent.change(screen.getByLabelText("Timeline zoom"), {
      target: { value: "50" },
    });
    expect(content.style.width).toBe("1500px");
  });

  it("fits the whole timeline to the visible width", () => {
    const p = props();
    render(<VideoTimeline {...p} />);
    const scroller = screen
      .getByTestId("playhead")
      .closest(".overflow-x-auto")! as HTMLElement;
    Object.defineProperty(scroller, "clientWidth", {
      value: 600,
      configurable: true,
    });

    fireEvent.click(screen.getByRole("button", { name: "Fit timeline to width" }));

    expect(screen.getByTestId("timeline-lane").parentElement!.style.width).toBe(
      "600px",
    );
  });

  it("lays segments out compacted in playback order (#8)", () => {
    const timeline = timelineWith({
      aRoll: { trim: { startSec: 5, endSec: 10 } },
    });
    render(<VideoTimeline {...props({ timeline })} />);
    const segment = screen.getByTestId("a-roll-segment-trim-5-10");
    // Compacted: the single kept segment starts at timeline 0 and the lane
    // spans the 5s timeline, not the 30s source.
    expect(segment.style.left).toBe("0px");
    expect(segment.style.width).toBe("500px");
    const scrollContent = segment.closest(".overflow-x-auto")!
      .firstElementChild as HTMLElement;
    expect(scrollContent.style.width).toBe("500px");
  });

  it("positions later segments after earlier ones in playback order", () => {
    const timeline = timelineWith({
      aRoll: {
        trim: null,
        segments: [
          { id: "a", startSec: 20, endSec: 30 },
          { id: "b", startSec: 0, endSec: 5 },
        ],
      },
    });
    render(<VideoTimeline {...props({ timeline })} />);
    // Reordered: segment a (source 20-30) plays first at left 0; b follows.
    expect(screen.getByTestId("a-roll-segment-a").style.left).toBe("0px");
    expect(screen.getByTestId("a-roll-segment-b").style.left).toBe("1000px");
  });

  it("lets the trim end handle drag back out past the current trim (#3)", () => {
    const timeline = timelineWith({
      aRoll: { trim: { startSec: 0, endSec: 10 } },
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    mockLaneGeometry();

    const handle = screen.getByRole("slider", { name: "Trim segment 1 end" });
    // Drag outward to source x=2500 → 25s, beyond the current 10s trim end.
    fireEvent.pointerDown(handle, { button: 0, pointerId: 20, clientX: 1000 });
    fireEvent.pointerMove(screen.getByTestId("timeline-lane"), {
      pointerId: 20,
      clientX: 2500,
    });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.segments).toEqual([
      expect.objectContaining({ startSec: 0, endSec: 25 }),
    ]);
    expect(next.aRoll.trim).toBeNull();
  });

  it("trims the first segment in place without collapsing segmented edits", () => {
    const timeline = timelineWith({
      aRoll: {
        trim: null,
        x: 0.4,
        segments: [
          { id: "a", startSec: 0, endSec: 10 },
          { id: "b", startSec: 20, endSec: 30 },
        ],
      },
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    mockLaneGeometry();

    const handle = screen.getByRole("slider", { name: "Trim segment 1 start" });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 22, clientX: 0 });
    fireEvent.pointerMove(screen.getByTestId("timeline-lane"), {
      pointerId: 22,
      clientX: 500,
    });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.segments).toEqual([
      { id: "a", startSec: 5, endSec: 10 },
      { id: "b", startSec: 20, endSec: 30 },
    ]);
    expect(next.aRoll.trim).toBeNull();
    expect(next.aRoll.x).toBe(0.4);
  });

  it("lets the trim start handle drag back out to an earlier source time (#3)", () => {
    const timeline = timelineWith({
      aRoll: { trim: { startSec: 10, endSec: 20 } },
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    mockLaneGeometry();

    const handle = screen.getByRole("slider", { name: "Trim segment 1 start" });
    // The start edge sits at lane x=0; drag 700px left of it (delta -7s)
    // to re-extend the start from 10s back to 3s.
    fireEvent.pointerDown(handle, { button: 0, pointerId: 21, clientX: 0 });
    fireEvent.pointerMove(screen.getByTestId("timeline-lane"), {
      pointerId: 21,
      clientX: -700,
    });

    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.segments).toEqual([
      expect.objectContaining({ startSec: 3, endSec: 20 }),
    ]);
    expect(next.aRoll.trim).toBeNull();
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

  it("moves an image clip with pointer drag in compacted coords", () => {
    const image = {
      id: "img1",
      file: makeFile("still.jpg"),
      previewUrl: "blob:still",
      startSec: 2,
      durationSec: 3,
      role: "overlay" as const,
    };
    const timeline = timelineWith({ images: [image] } as never);
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    const lane = mockLaneGeometry();

    const block = screen.getByRole("button", { name: /Image clip still.jpg/ });
    expect(block.style.left).toBe("200px");
    fireEvent.pointerDown(block, { button: 0, pointerId: 31, clientX: 200 });
    fireEvent.pointerMove(lane, { pointerId: 31, clientX: 400 });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.images![0].startSec).toBeCloseTo(4, 5);
    expect(next.images![0].durationSec).toBeCloseTo(3, 5);
  });

  it("reorders layers with the lane move buttons", () => {
    const timeline = timelineWith({
      bRoll: [makeClip()],
      texts: [makeText()],
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);

    fireEvent.click(screen.getByRole("button", { name: "Move Text layer up" }));
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.trackOrder).toEqual(["broll", "image", "avatar", "text"]);
  });

  it("reorders layers by dragging a lane grip", () => {
    const timeline = timelineWith({
      bRoll: [makeClip()],
      texts: [makeText()],
    });
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);

    const grip = screen.getByRole("button", { name: "Reorder B-roll layer" });
    fireEvent.pointerDown(grip, { button: 0, pointerId: 41, clientY: 200 });
    fireEvent.pointerMove(grip, { pointerId: 41, clientY: 128 });
    fireEvent.pointerUp(grip, { pointerId: 41 });
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    // B-roll dragged up two lanes in display order
    // [avatar, text, image, broll] → [avatar, broll, text, image]
    // → trackOrder (bottom-to-top) [image, text, broll, avatar].
    expect(next.trackOrder).toEqual(["image", "text", "broll", "avatar"]);
  });

  it("blocks all editing while disabled", () => {
    const timeline = timelineWith({
      bRoll: [makeClip()],
      texts: [makeText()],
    });
    const p = props({ timeline, disabled: true });
    render(<VideoTimeline {...p} />);

    const block = screen.getByRole("button", { name: /^B-roll clip drone.mp4/ });
    fireEvent.pointerDown(block, { button: 0, pointerId: 11, clientX: 250 });
    fireEvent.keyDown(block, { key: "ArrowRight" });

    const bar = screen.getByRole("button", { name: /Text overlay Hello/ });
    fireEvent.keyDown(bar, { key: "ArrowRight" });

    const handle = screen.getByRole("slider", { name: "Trim segment 1 start" });
    fireEvent.keyDown(handle, { key: "ArrowRight" });

    expect(screen.getByRole("button", { name: "Zoom in timeline" })).toBeDisabled();
    expect(screen.getByLabelText("Timeline zoom")).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Fit timeline to width" }),
    ).toBeDisabled();

    expect(p.onChange).not.toHaveBeenCalled();
    expect(block.getAttribute("aria-disabled")).toBe("true");
    expect(block.getAttribute("tabindex")).toBe("-1");
  });
});
