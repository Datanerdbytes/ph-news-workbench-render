// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  serializeTimeline,
  parseTimelineSnapshot,
  sameVideoFile,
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

describe("sameVideoFile", () => {
  const file = (
    name: string,
    content: string,
    overrides: { type?: string; lastModified?: number } = {},
  ) =>
    new File([content], name, {
      type: overrides.type ?? "video/mp4",
      lastModified: overrides.lastModified ?? 1700000000000,
    });

  it("matches the same file picked again (name, size, type, modified)", () => {
    expect(sameVideoFile(file("a.mp4", "x"), file("a.mp4", "x"))).toBe(true);
  });

  it("rejects different size, name, type, or modified time", () => {
    const base = file("a.mp4", "x");
    expect(sameVideoFile(base, file("a.mp4", "xx"))).toBe(false);
    expect(sameVideoFile(base, file("b.mp4", "x"))).toBe(false);
    expect(sameVideoFile(base, file("a.mp4", "x", { type: "video/quicktime" }))).toBe(false);
    expect(sameVideoFile(base, file("a.mp4", "x", { lastModified: 1700000000001 }))).toBe(false);
  });

  it("matches when one side has no recorded modified time", () => {
    const unknown = file("a.mp4", "x");
    Object.defineProperty(unknown, "lastModified", { value: 0, configurable: true });
    expect(sameVideoFile(file("a.mp4", "x"), unknown)).toBe(true);
  });
});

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

  it("round-trips A-roll mute, image clips, and track order", () => {
    const imageFile = new File(["img"], "still.jpg", { type: "image/jpeg" });
    const timeline: EditorTimeline = {
      ...makeTimeline(),
      aRoll: { trim: null, muted: true },
      images: [
        {
          id: "img-bg",
          file: imageFile,
          previewUrl: "blob:still",
          startSec: 2,
          durationSec: 6,
          role: "background",
        },
        {
          id: "img-ov",
          file: imageFile,
          previewUrl: "blob:still2",
          startSec: 4,
          durationSec: 3,
          role: "overlay",
          x: 0.7,
          y: 0.6,
          width: 0.4,
          height: 0.3,
        },
      ],
      trackOrder: ["text", "broll", "image", "avatar"],
    };
    const snap = serializeTimeline(timeline);
    expect(snap.aRoll.muted).toBe(true);
    expect(snap.images).toHaveLength(2);
    expect("previewUrl" in snap.images[0]).toBe(false);
    expect(snap.trackOrder).toEqual(["text", "broll", "image", "avatar"]);

    const parsed = parseTimelineSnapshot({
      version: TIMELINE_SNAPSHOT_VERSION,
      ...snap,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.aRoll.muted).toBe(true);
    expect(parsed!.images).toHaveLength(2);
    expect(parsed!.images![0].role).toBe("background");
    expect(parsed!.images![0].file).toBeInstanceOf(File);
    expect(parsed!.images![0].previewUrl).toMatch(/^blob:/);
    expect(parsed!.images![1]).toMatchObject({
      role: "overlay",
      x: 0.7,
      width: 0.4,
    });
    expect(parsed!.trackOrder).toEqual(["text", "broll", "image", "avatar"]);
  });

  it("round-trips B-roll clip mute", () => {
    const base = makeTimeline();
    const timeline: EditorTimeline = {
      ...base,
      bRoll: [
        { ...base.bRoll[0], muted: true },
        { ...base.bRoll[0], id: "b2", file: makeFile("waves.mp4") },
      ],
    };
    const snap = serializeTimeline(timeline);
    expect(snap.bRoll[0].muted).toBe(true);
    expect(snap.bRoll[1].muted).toBeUndefined();

    const parsed = parseTimelineSnapshot({
      version: TIMELINE_SNAPSHOT_VERSION,
      ...snap,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.bRoll).toHaveLength(2);
    expect(parsed!.bRoll[0].muted).toBe(true);
    expect(parsed!.bRoll[1].muted).toBeUndefined();
  });

  it("round-trips avatar clips including an explicit empty list", () => {
    const clips = [
      { id: "a", sourceStartSec: 10, timelineStartSec: 15, durationSec: 8 },
      { id: "b", sourceStartSec: 0, timelineStartSec: 30, durationSec: 5 },
    ];
    const timeline: EditorTimeline = { ...makeTimeline(), avatarClips: clips };
    const parsed = parseTimelineSnapshot({
      version: TIMELINE_SNAPSHOT_VERSION,
      ...serializeTimeline(timeline),
    });
    expect(parsed?.avatarClips).toEqual(clips);

    const emptied = parseTimelineSnapshot({
      version: TIMELINE_SNAPSHOT_VERSION,
      ...serializeTimeline({ ...makeTimeline(), avatarClips: [] }),
    });
    expect(emptied?.avatarClips).toEqual([]);

    // Absent on old drafts: stays undefined (implicit full-length clip).
    const legacy = parseTimelineSnapshot({
      version: TIMELINE_SNAPSHOT_VERSION,
      ...serializeTimeline(makeTimeline()),
    });
    expect(legacy?.avatarClips).toBeUndefined();
  });

  it("round-trips file-backed avatar clips (File kept, previewUrl regenerated)", () => {
    const file = new File(["piece"], "piece.mp4", { type: "video/mp4" });
    const timeline: EditorTimeline = {
      ...makeTimeline(),
      avatarClips: [
        {
          id: "f1",
          file,
          previewUrl: "blob:stale-session-url",
          sourceStartSec: 2,
          timelineStartSec: 7,
          durationSec: 4,
          muted: true,
          x: 0.3,
          y: 0.4,
          width: 0.5,
          height: 0.4,
        },
      ],
    };
    const parsed = parseTimelineSnapshot({
      version: TIMELINE_SNAPSHOT_VERSION,
      ...serializeTimeline(timeline),
    });
    expect(parsed?.avatarClips).toHaveLength(1);
    const restored = parsed!.avatarClips![0];
    expect(restored.file).toBe(file);
    expect(restored.previewUrl).not.toBe("blob:stale-session-url");
    expect(restored).toMatchObject({
      id: "f1",
      sourceStartSec: 2,
      timelineStartSec: 7,
      durationSec: 4,
      muted: true,
      x: 0.3,
      y: 0.4,
      width: 0.5,
      height: 0.4,
    });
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
