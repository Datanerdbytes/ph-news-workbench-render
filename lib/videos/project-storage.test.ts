// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  serializeTimeline,
  parseTimelineSnapshot,
  TIMELINE_SNAPSHOT_VERSION,
  type TimelineSnapshot,
} from "./project-storage";
import { emptyTimeline, type EditorTimeline } from "./edits";

function makeFile(name: string): File {
  return new File(["x"], name, { type: "video/mp4" });
}

function makeTimeline(): EditorTimeline {
  return {
    aRoll: {
      trim: { startSec: 1, endSec: 5 },
      x: 0.25,
      y: 0.3,
      width: 1.5,
      height: 0.4,
      segments: [
        { id: "a", startSec: 0, endSec: 4 },
        { id: "b", startSec: 10, endSec: 16 },
      ],
    },
    bRoll: [
      {
        id: "b1",
        file: makeFile("drone.mp4"),
        previewUrl: "blob:drone",
        sourceStartSec: 1,
        timelineStartSec: 2,
        durationSec: 3,
        x: 0.7,
        y: 0.3,
        width: 1.4,
        height: 1.2,
      },
    ],
    texts: [
      {
        id: "t1",
        text: "Hello",
        startSec: 1,
        endSec: 3,
        x: 0.5,
        y: 0.8,
        fontScale: 0.05,
        color: "#ffffff",
        fontFamily: "Georgia",
        backgroundColor: "#000000",
        align: "left",
      },
    ],
    avatarPlacement: { x: 0, y: 0.1, width: 1 },
  };
}

describe("serializeTimeline", () => {
  it("captures segments, B-roll files, and texts with style fields", () => {
    const timeline = makeTimeline();
    const snap = serializeTimeline(timeline);
    expect(snap.aRoll.segments).toEqual(timeline.aRoll.segments);
    expect(snap.bRoll).toHaveLength(1);
    // The File instance itself is kept: IndexedDB structured-clones it.
    expect(snap.bRoll[0].file).toBe(timeline.bRoll[0].file);
    expect(snap.bRoll[0].file!.name).toBe("drone.mp4");
    // previewUrl is editor-owned and regenerated on restore.
    expect("previewUrl" in snap.bRoll[0]).toBe(false);
    expect(snap.texts[0].fontFamily).toBe("Georgia");
    expect(snap.texts[0].backgroundColor).toBe("#000000");
    expect(snap.texts[0].align).toBe("left");
  });

  it("serializes the empty timeline to an empty snapshot", () => {
    const snap = serializeTimeline(emptyTimeline);
    expect(snap.aRoll.trim).toBeNull();
    expect(snap.aRoll.segments).toBeUndefined();
    expect(snap.bRoll).toEqual([]);
    expect(snap.texts).toEqual([]);
  });
});

describe("parseTimelineSnapshot", () => {
  it("rebuilds a usable timeline from a valid snapshot", () => {
    const timeline = makeTimeline();
    const snap: TimelineSnapshot = {
      version: TIMELINE_SNAPSHOT_VERSION,
      ...serializeTimeline(timeline),
    };
    const parsed = parseTimelineSnapshot(snap);
    expect(parsed).not.toBeNull();
    expect(parsed!.aRoll.segments).toEqual(timeline.aRoll.segments);
    expect(parsed!.bRoll[0].file).toBeInstanceOf(File);
    expect(parsed!.bRoll[0].file!.name).toBe("drone.mp4");
    // previewUrl is regenerated (non-empty, different from the dropped one).
    expect(parsed!.bRoll[0].previewUrl).toMatch(/^blob:/);
    expect(parsed!.bRoll[0].x).toBe(0.7);
    expect(parsed!.aRoll).toMatchObject({ trim: { startSec: 1, endSec: 5 }, x: 0.25, y: 0.3, width: 1.5, height: 0.4 });
    expect(parsed!.bRoll[0]).toMatchObject({ width: 1.4, height: 1.2 });
    expect(parsed!.texts[0].align).toBe("left");
  });

  it("returns null for a null input", () => {
    expect(parseTimelineSnapshot(null)).toBeNull();
  });

  it("returns null for a non-object input", () => {
    expect(parseTimelineSnapshot("nope")).toBeNull();
    expect(parseTimelineSnapshot(42)).toBeNull();
  });

  it("returns null for a future version", () => {
    const snap = {
      version: TIMELINE_SNAPSHOT_VERSION + 1,
      ...serializeTimeline(makeTimeline()),
    };
    // A newer schema may mean anything; refuse to guess.
    expect(parseTimelineSnapshot(snap)).toBeNull();
  });

  it("accepts an older-versioned snapshot shape-wise", () => {
    const snap = {
      version: 1,
      ...serializeTimeline(makeTimeline()),
    };
    expect(parseTimelineSnapshot(snap)).not.toBeNull();
  });

  it("drops B-roll entries with a missing file", () => {
    const snap: TimelineSnapshot = {
      version: TIMELINE_SNAPSHOT_VERSION,
      ...serializeTimeline(makeTimeline()),
    };
    // Simulate a File that failed to survive storage.
    (snap.bRoll[0] as { file?: unknown }).file = undefined;
    const parsed = parseTimelineSnapshot(snap);
    expect(parsed!.bRoll).toEqual([]);
    // Texts still restore: partial recovery beats none.
    expect(parsed!.texts).toHaveLength(1);
  });

  it("coerces invalid numeric fields to safe defaults", () => {
    const snap: TimelineSnapshot = {
      version: TIMELINE_SNAPSHOT_VERSION,
      ...serializeTimeline(makeTimeline()),
    };
    (snap.texts[0] as { startSec?: unknown }).startSec = "not a number";
    const parsed = parseTimelineSnapshot(snap);
    expect(parsed!.texts[0].startSec).toBe(0);
  });
});
