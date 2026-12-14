import { describe, expect, it } from "vitest";
import {
  emptyTimeline,
  moveSegment,
  removeSegment,
  resolveSegments,
  segmentAtTimelineTime,
  sourceToTimeline,
  splitSegmentAt,
  timelineToSource,
  timelineDuration,
  type ARollClip,
  type EditorTimeline,
} from "./edits";

function aRollWith(trim: ARollClip["trim"], segments?: ARollClip["segments"]): ARollClip {
  return segments === undefined ? { trim } : { trim, segments };
}

function makeTimeline(aRoll: ARollClip): EditorTimeline {
  return { aRoll, bRoll: [], texts: [] };
}

describe("resolveSegments", () => {
  it("returns the whole clip as one segment when there is no trim and no segments", () => {
    const segments = resolveSegments(aRollWith(null), 30);
    expect(segments).toHaveLength(1);
    expect(segments[0].startSec).toBe(0);
    expect(segments[0].endSec).toBe(30);
  });

  it("treats a legacy trim as a single segment", () => {
    const segments = resolveSegments(aRollWith({ startSec: 5, endSec: 20 }), 30);
    expect(segments).toHaveLength(1);
    expect(segments[0].startSec).toBe(5);
    expect(segments[0].endSec).toBe(20);
  });

  it("prefers explicit segments over a legacy trim", () => {
    const aRoll = aRollWith({ startSec: 5, endSec: 20 }, [
      { id: "a", startSec: 0, endSec: 4 },
      { id: "b", startSec: 10, endSec: 14 },
    ]);
    const segments = resolveSegments(aRoll, 30);
    expect(segments.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("clamps segments into the source duration and drops empty ones", () => {
    const aRoll = aRollWith(null, [
      { id: "a", startSec: -5, endSec: 4 },
      { id: "b", startSec: 28, endSec: 99 },
      { id: "empty", startSec: 10, endSec: 10 },
      { id: "inverted", startSec: 12, endSec: 8 },
    ]);
    const segments = resolveSegments(aRoll, 30);
    expect(segments.map((s) => s.id)).toEqual(["a", "b"]);
    expect(segments[0].startSec).toBe(0);
    expect(segments[1].endSec).toBe(30);
  });

  it("falls back to the whole clip when every segment is empty", () => {
    const aRoll = aRollWith(null, [{ id: "empty", startSec: 5, endSec: 5 }]);
    const segments = resolveSegments(aRoll, 30);
    expect(segments).toHaveLength(1);
    expect(segments[0].startSec).toBe(0);
    expect(segments[0].endSec).toBe(30);
  });

  it("assigns stable ids to segments derived from a legacy trim", () => {
    const first = resolveSegments(aRollWith({ startSec: 5, endSec: 20 }), 30);
    const second = resolveSegments(aRollWith({ startSec: 5, endSec: 20 }), 30);
    expect(first[0].id).toBe(second[0].id);
    expect(first[0].id).toBeTruthy();
  });
});

describe("timelineDuration with segments", () => {
  it("sums the lengths of all segments", () => {
    const timeline = makeTimeline(
      aRollWith(null, [
        { id: "a", startSec: 0, endSec: 4 },
        { id: "b", startSec: 10, endSec: 16 },
      ]),
    );
    expect(timelineDuration(timeline, 30)).toBe(10);
  });

  it("keeps the legacy single-trim behaviour", () => {
    const timeline = makeTimeline(aRollWith({ startSec: 5, endSec: 15 }));
    expect(timelineDuration(timeline, 42)).toBe(10);
  });

  it("returns the source duration when there are no edits", () => {
    expect(timelineDuration(makeTimeline(aRollWith(null)), 42)).toBe(42);
  });
});

describe("segmentAtTimelineTime", () => {
  const segments = [
    { id: "a", startSec: 0, endSec: 4 }, // timeline 0..4
    { id: "b", startSec: 10, endSec: 16 }, // timeline 4..10
    { id: "c", startSec: 20, endSec: 22 }, // timeline 10..12
  ];

  it("finds the segment covering a timeline time", () => {
    expect(segmentAtTimelineTime(segments, 0)?.id).toBe("a");
    expect(segmentAtTimelineTime(segments, 3.9)?.id).toBe("a");
    expect(segmentAtTimelineTime(segments, 4)?.id).toBe("b");
    expect(segmentAtTimelineTime(segments, 9.9)?.id).toBe("b");
    expect(segmentAtTimelineTime(segments, 10)?.id).toBe("c");
  });

  it("returns null past the end of the timeline", () => {
    expect(segmentAtTimelineTime(segments, 12)).toBeNull();
    expect(segmentAtTimelineTime(segments, 99)).toBeNull();
  });

  it("returns null for a negative time", () => {
    expect(segmentAtTimelineTime(segments, -1)).toBeNull();
  });
});

describe("timelineToSource", () => {
  const segments = [
    { id: "a", startSec: 0, endSec: 4 }, // timeline 0..4
    { id: "b", startSec: 10, endSec: 16 }, // timeline 4..10
  ];

  it("maps a time in the first segment", () => {
    expect(timelineToSource(segments, 0)).toBe(0);
    expect(timelineToSource(segments, 2)).toBe(2);
  });

  it("maps a time in a later segment using its own source offset", () => {
    // t=4 is the start of segment b, whose source starts at 10.
    expect(timelineToSource(segments, 4)).toBe(10);
    expect(timelineToSource(segments, 6)).toBe(12);
  });

  it("clamps to the final source frame at/past the timeline end", () => {
    expect(timelineToSource(segments, 10)).toBe(16);
    expect(timelineToSource(segments, 50)).toBe(16);
  });

  it("clamps a negative time to the first source frame", () => {
    expect(timelineToSource(segments, -3)).toBe(0);
  });
});

describe("sourceToTimeline", () => {
  const segments = [
    { id: "a", startSec: 0, endSec: 4 }, // timeline 0..4
    { id: "b", startSec: 10, endSec: 16 }, // timeline 4..10
  ];

  it("inverts timelineToSource within each segment", () => {
    for (const t of [0, 2, 3.9, 4, 6, 9.9]) {
      const source = timelineToSource(segments, t);
      expect(sourceToTimeline(segments, source)).toBeCloseTo(t, 5);
    }
  });

  it("maps a source time inside a later segment to its timeline offset", () => {
    // source 12 is 2s into segment b (source start 10), which begins at t=4.
    expect(sourceToTimeline(segments, 12)).toBeCloseTo(6, 5);
  });

  it("clamps a source time before the first segment to 0", () => {
    const shifted = [
      { id: "a", startSec: 5, endSec: 9 },
      { id: "b", startSec: 20, endSec: 24 },
    ];
    expect(sourceToTimeline(shifted, 0)).toBe(0);
    expect(sourceToTimeline(shifted, 3)).toBe(0);
  });

  it("clamps a source time past the last segment to the total duration", () => {
    expect(sourceToTimeline(segments, 99)).toBeCloseTo(10, 5);
  });

  it("maps a source time in a removed gap to the following segment start", () => {
    // source 7 is between segment a (ends 4) and segment b (starts 10): the
    // gap is cut, so the playhead belongs at segment b's timeline start (4).
    expect(sourceToTimeline(segments, 7)).toBeCloseTo(4, 5);
  });
});

describe("splitSegmentAt", () => {
  it("splits the segment covering the playhead into two", () => {
    const aRoll = aRollWith({ startSec: 0, endSec: 20 });
    const next = splitSegmentAt(aRoll, 8, 30);
    const segments = resolveSegments(next, 30);
    expect(segments).toHaveLength(2);
    expect(segments[0].startSec).toBe(0);
    expect(segments[0].endSec).toBe(8);
    expect(segments[1].startSec).toBe(8);
    expect(segments[1].endSec).toBe(20);
  });

  it("splits only the targeted segment, leaving others intact", () => {
    const aRoll = aRollWith(null, [
      { id: "a", startSec: 0, endSec: 4 },
      { id: "b", startSec: 10, endSec: 20 },
    ]);
    // playhead at timeline t=6 → segment b at source 12.
    const next = splitSegmentAt(aRoll, 6, 30);
    const segments = resolveSegments(next, 30);
    expect(segments.map((s) => [s.startSec, s.endSec])).toEqual([
      [0, 4],
      [10, 12],
      [12, 20],
    ]);
  });

  it("does nothing when the playhead is outside any segment", () => {
    const aRoll = aRollWith({ startSec: 0, endSec: 10 });
    const next = splitSegmentAt(aRoll, 99, 30);
    expect(resolveSegments(next, 30)).toHaveLength(1);
  });

  it("does nothing on a segment boundary (would create a zero-length piece)", () => {
    const aRoll = aRollWith({ startSec: 0, endSec: 10 });
    const next = splitSegmentAt(aRoll, 0, 30);
    expect(resolveSegments(next, 30)).toHaveLength(1);
  });

  it("gives the two new segments distinct ids", () => {
    const next = splitSegmentAt(aRollWith({ startSec: 0, endSec: 20 }), 8, 30);
    const segments = resolveSegments(next, 30);
    expect(segments[0].id).not.toBe(segments[1].id);
  });
});

describe("removeSegment", () => {
  it("removes a segment by id, joining the timeline gap", () => {
    const aRoll = aRollWith(null, [
      { id: "a", startSec: 0, endSec: 4 },
      { id: "b", startSec: 10, endSec: 16 },
      { id: "c", startSec: 20, endSec: 24 },
    ]);
    const next = removeSegment(aRoll, "b", 30);
    const segments = resolveSegments(next, 30);
    expect(segments.map((s) => s.id)).toEqual(["a", "c"]);
  });

  it("keeps at least one segment when the last is removed", () => {
    const aRoll = aRollWith(null, [{ id: "a", startSec: 0, endSec: 10 }]);
    const next = removeSegment(aRoll, "a", 30);
    // Removing the only segment is a no-op (must not produce an empty timeline).
    expect(resolveSegments(next, 30)).toHaveLength(1);
  });

  it("is a no-op for an unknown id", () => {
    const aRoll = aRollWith(null, [
      { id: "a", startSec: 0, endSec: 4 },
      { id: "b", startSec: 10, endSec: 16 },
    ]);
    const next = removeSegment(aRoll, "zzz", 30);
    expect(resolveSegments(next, 30).map((s) => s.id)).toEqual(["a", "b"]);
  });
});

describe("moveSegment", () => {
  const aRoll = aRollWith(null, [
    { id: "a", startSec: 0, endSec: 4 },
    { id: "b", startSec: 10, endSec: 16 },
    { id: "c", startSec: 20, endSec: 24 },
  ]);

  it("moves a segment earlier", () => {
    const next = moveSegment(aRoll, "c", 0, 30);
    expect(resolveSegments(next, 30).map((s) => s.id)).toEqual(["c", "a", "b"]);
  });

  it("moves a segment later", () => {
    const next = moveSegment(aRoll, "a", 2, 30);
    expect(resolveSegments(next, 30).map((s) => s.id)).toEqual(["b", "c", "a"]);
  });

  it("clamps an out-of-range index", () => {
    const next = moveSegment(aRoll, "a", 99, 30);
    expect(resolveSegments(next, 30).map((s) => s.id)).toEqual(["b", "c", "a"]);
  });

  it("keeps order unchanged when moving to the same index", () => {
    const next = moveSegment(aRoll, "b", 1, 30);
    expect(resolveSegments(next, 30).map((s) => s.id)).toEqual(["a", "b", "c"]);
  });
});

describe("emptyTimeline still has no edits", () => {
  it("resolves to the full source and has no explicit segments", () => {
    expect(resolveSegments(emptyTimeline.aRoll, 30)).toHaveLength(1);
    expect(emptyTimeline.aRoll.segments).toBeUndefined();
  });
});
