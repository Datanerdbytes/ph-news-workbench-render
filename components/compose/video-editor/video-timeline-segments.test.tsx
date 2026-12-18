// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type EditorTimeline,
  type ARollSegment,
} from "@/lib/videos/edits";
import { VideoTimeline, type TimelineHandle } from "./video-timeline";

const PIXELS_PER_SECOND = 100;

function segments(...list: ARollSegment[]): EditorTimeline {
  return { aRoll: { trim: null, segments: list }, bRoll: [], texts: [] };
}

function props(overrides: Record<string, unknown> = {}) {
  return {
    aRollUrl: "blob:a-roll",
    aRollDuration: 30,
    timeline: { aRoll: { trim: null }, bRoll: [], texts: [] } as EditorTimeline,
    onChange: vi.fn(),
    disabled: false,
    handleRef: { current: null } as React.RefObject<TimelineHandle | null>,
    pixelsPerSecond: PIXELS_PER_SECOND,
    ...overrides,
  };
}

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
});

afterEach(cleanup);

describe("VideoTimeline — A-roll segments", () => {
  it("renders one block per segment in compacted playback order", () => {
    // seg a: source 0..4 (4s), seg b: source 10..16 (6s).
    const timeline = segments(
      { id: "a", startSec: 0, endSec: 4 },
      { id: "b", startSec: 10, endSec: 16 },
    );
    render(<VideoTimeline {...props({ timeline })} />);
    const blocks = screen.getAllByTestId(/^a-roll-segment-/);
    expect(blocks).toHaveLength(2);
    // Compacted timeline coordinates: a at left 0 (width 400), b follows
    // immediately at left 400 (width 600). The removed source gap 4..10
    // does not appear in the lane.
    expect(blocks[0].style.left).toBe("0px");
    expect(blocks[0].style.width).toBe("400px");
    expect(blocks[1].style.left).toBe("400px");
    expect(blocks[1].style.width).toBe("600px");
  });

  it("shows a single full-length block for an untrimmed clip", () => {
    render(<VideoTimeline {...props()} />);
    const blocks = screen.getAllByTestId(/^a-roll-segment-/);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].style.width).toBe("3000px"); // full 30s source
  });

  it("splits the segment at the playhead via the Split action", () => {
    const timeline = segments({ id: "a", startSec: 0, endSec: 20 });
    const p = props({ timeline });
    const handle: React.RefObject<TimelineHandle | null> = {
      current: null,
    };
    render(<VideoTimeline {...p} handleRef={handle} />);
    // Move playhead to t=8 (committed via act so the Split handler reads it).
    act(() => handle.current?.seekTo(8));
    fireEvent.click(screen.getByRole("button", { name: /split at playhead/i }));
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    const out = next.aRoll.segments!;
    expect(out).toHaveLength(2);
    expect(out[0].endSec).toBeCloseTo(8, 5);
    expect(out[1].startSec).toBeCloseTo(8, 5);
    expect(out[1].endSec).toBe(20);
  });

  it("removes a segment via its delete control", () => {
    const timeline = segments(
      { id: "a", startSec: 0, endSec: 4 },
      { id: "b", startSec: 10, endSec: 16 },
    );
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    fireEvent.click(screen.getByRole("button", { name: /delete segment b/i }));
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.segments!.map((s) => s.id)).toEqual(["a"]);
  });

  it("reorders segments with move-left / move-right controls", () => {
    const timeline = segments(
      { id: "a", startSec: 0, endSec: 4 },
      { id: "b", startSec: 10, endSec: 16 },
    );
    const p = props({ timeline });
    render(<VideoTimeline {...p} />);
    fireEvent.click(screen.getByRole("button", { name: /move segment b left/i }));
    const next = p.onChange.mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.segments!.map((s) => s.id)).toEqual(["b", "a"]);
  });

  it("does not offer move-left on the first segment or move-right on the last", () => {
    const timeline = segments(
      { id: "a", startSec: 0, endSec: 4 },
      { id: "b", startSec: 10, endSec: 16 },
    );
    render(<VideoTimeline {...props({ timeline })} />);
    expect(screen.queryByRole("button", { name: /move segment a left/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /move segment b right/i })).toBeNull();
    expect(screen.getByRole("button", { name: /move segment a right/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /move segment b left/i })).toBeTruthy();
  });

  it("disables segment editing controls while disabled", () => {
    const timeline = segments(
      { id: "a", startSec: 0, endSec: 4 },
      { id: "b", startSec: 10, endSec: 16 },
    );
    const p = props({ timeline, disabled: true });
    render(<VideoTimeline {...p} />);
    const del = screen.getByRole("button", { name: /delete segment b/i });
    expect(del).toHaveProperty("disabled", true);
    const split = screen.getByRole("button", { name: /split at playhead/i });
    expect(split).toHaveProperty("disabled", true);
  });
});
