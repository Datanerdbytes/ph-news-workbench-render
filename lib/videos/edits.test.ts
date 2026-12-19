import { describe, expect, it } from "vitest";
import {
  activeAvatarClipAt,
  activeBRollAt,
  activeImagesAt,
  avatarClipToBRollClip,
  avatarSourceTimeAt,
  bRollClipToAvatarClip,
  resolveAvatarClips,
  splitAvatarClipsAt,
  splitBRollClipsAt,
  splitImageClipsAt,
  splitTextOverlaysAt,
  type ARollClip,
  type AvatarClip,
  activeTextsAt,
  resolveSegments,
  splitSegmentAt,
  timelineExtent,
  adjustFirstSegmentStart,
  adjustLastSegmentEnd,
  adjustSegmentEnd,
  adjustSegmentStart,
  bRollSourceTime,
  resolveTrackOrder,
  clampTrim,
  emptyTimeline,
  isTrimOnly,
  timelineDuration,
  type BRollClip,
  type EditorTimeline,
  type ImageClip,
  type TextOverlay,
} from "./edits";

let clipCounter = 0;

function makeBRoll(overrides: Partial<BRollClip> = {}): BRollClip {
  clipCounter += 1;
  return {
    id: overrides.id ?? `broll-${clipCounter}`,
    file: new File(["b-roll"], `clip-${clipCounter}.mp4`, { type: "video/mp4" }),
    previewUrl: `blob:preview-${clipCounter}`,
    sourceStartSec: 0,
    timelineStartSec: 0,
    durationSec: 5,
    ...overrides,
  };
}

let textCounter = 0;

function makeText(overrides: Partial<TextOverlay> = {}): TextOverlay {
  textCounter += 1;
  return {
    id: overrides.id ?? `text-${textCounter}`,
    text: "Headline",
    startSec: 0,
    endSec: 2,
    x: 0.5,
    y: 0.8,
    fontScale: 0.05,
    color: "#ffffff",
    ...overrides,
  };
}

function makeTimeline(overrides: Partial<EditorTimeline> = {}): EditorTimeline {
  return {
    aRoll: { trim: null },
    bRoll: [],
    texts: [],
    ...overrides,
  };
}

describe("emptyTimeline", () => {
  it("has no trim and no overlay tracks", () => {
    expect(emptyTimeline).toEqual({
      aRoll: { trim: null },
      bRoll: [],
      texts: [],
      images: [],
    });
    expect(isTrimOnly(emptyTimeline)).toBe(false);
  });
});

describe("clampTrim", () => {
  it("keeps a valid range unchanged", () => {
    expect(clampTrim({ startSec: 2, endSec: 8 }, 30)).toEqual({ startSec: 2, endSec: 8 });
    expect(clampTrim({ startSec: 0, endSec: 30 }, 30)).toEqual({ startSec: 0, endSec: 30 });
  });

  it("clamps a negative start to 0", () => {
    expect(clampTrim({ startSec: -5, endSec: 10 }, 30)).toEqual({ startSec: 0, endSec: 10 });
  });

  it("clamps an end past the source duration", () => {
    expect(clampTrim({ startSec: 20, endSec: 99 }, 30)).toEqual({ startSec: 20, endSec: 30 });
  });

  it("clamps both ends when the whole range sits outside the source", () => {
    expect(clampTrim({ startSec: -10, endSec: 500 }, 30)).toEqual({ startSec: 0, endSec: 30 });
  });

  it("falls back to the full source when the input is inverted", () => {
    // A degenerate trim carries no cut intent: clamping collapses to the full
    // source, which always satisfies startSec < endSec.
    expect(clampTrim({ startSec: 20, endSec: 10 }, 30)).toEqual({
      startSec: 0,
      endSec: 30,
    });
  });

  it("falls back to the full source for a zero-length trim", () => {
    expect(clampTrim({ startSec: 5, endSec: 5 }, 30)).toEqual({
      startSec: 0,
      endSec: 30,
    });
  });

  it("handles an inverted range past the end and keeps start < end", () => {
    const out = clampTrim({ startSec: 40, endSec: 35 }, 30);
    expect(out).toEqual({ startSec: 0, endSec: 30 });
    expect(out.startSec).toBeLessThan(out.endSec);
  });

  it("handles a range entirely past the source duration", () => {
    const out = clampTrim({ startSec: 50, endSec: 60 }, 30);
    expect(out).toEqual({ startSec: 0, endSec: 30 });
    expect(out.startSec).toBeLessThan(out.endSec);
  });

  it("handles zero and negative source durations without going negative", () => {
    expect(clampTrim({ startSec: 0, endSec: 10 }, 0)).toEqual({ startSec: 0, endSec: 0 });
    expect(clampTrim({ startSec: -1, endSec: 5 }, -3)).toEqual({ startSec: 0, endSec: 0 });
  });

  it("does not produce negative or NaN bounds from non-finite input", () => {
    const out = clampTrim({ startSec: Number.NaN, endSec: Number.POSITIVE_INFINITY }, 30);
    expect(out.startSec).toBe(0);
    expect(out.endSec).toBe(30);
  });
});

describe("timelineDuration", () => {
  it("returns the source duration when no trim is set", () => {
    expect(timelineDuration(emptyTimeline, 42)).toBe(42);
    expect(timelineDuration(makeTimeline({ bRoll: [makeBRoll()] }), 42)).toBe(42);
  });

  it("returns the trimmed A-roll length when a trim is set", () => {
    const timeline = makeTimeline({ aRoll: { trim: { startSec: 5, endSec: 15 } } });
    expect(timelineDuration(timeline, 42)).toBe(10);
  });

  it("counts a full-source trim as its own length", () => {
    const timeline = makeTimeline({ aRoll: { trim: { startSec: 0, endSec: 42 } } });
    expect(timelineDuration(timeline, 99)).toBe(42);
  });

  it("treats a degenerate zero-length trim as no cut (full source)", () => {
    // A zero-length trim carries no cut intent, matching clampTrim: the
    // segment resolver drops it and the timeline falls back to the full
    // source rather than reporting a zero-length timeline.
    const timeline = makeTimeline({ aRoll: { trim: { startSec: 10, endSec: 10 } } });
    expect(timelineDuration(timeline, 42)).toBe(42);
  });

  it("never returns a negative length for an inverted trim", () => {
    const timeline = makeTimeline({ aRoll: { trim: { startSec: 20, endSec: 10 } } });
    expect(timelineDuration(timeline, 42)).toBeGreaterThanOrEqual(0);
  });
});

describe("activeBRollAt", () => {
  it("returns null for an empty track", () => {
    expect(activeBRollAt([], 3)).toBeNull();
  });

  it("finds the clip whose half-open window contains t", () => {
    const clip = makeBRoll({ timelineStartSec: 2, durationSec: 4 });
    expect(activeBRollAt([clip], 2)).toBe(clip); // start inclusive
    expect(activeBRollAt([clip], 3.9)).toBe(clip);
    expect(activeBRollAt([clip], 5.999)).toBe(clip);
    expect(activeBRollAt([clip], 6)).toBeNull(); // end exclusive
  });

  it("returns null before and after the window", () => {
    const clip = makeBRoll({ timelineStartSec: 2, durationSec: 4 });
    expect(activeBRollAt([clip], 1.999)).toBeNull();
    expect(activeBRollAt([clip], 0)).toBeNull();
    expect(activeBRollAt([clip], 10)).toBeNull();
  });

  it("returns null in a gap between clips", () => {
    const first = makeBRoll({ id: "a", timelineStartSec: 0, durationSec: 2 });
    const second = makeBRoll({ id: "b", timelineStartSec: 5, durationSec: 2 });
    expect(activeBRollAt([first, second], 1)).toBe(first);
    expect(activeBRollAt([first, second], 3)).toBeNull();
    expect(activeBRollAt([first, second], 6)).toBe(second);
    expect(activeBRollAt([first, second], 7)).toBeNull();
  });

  it("lets the topmost (last in array) clip win on overlap", () => {
    const bottom = makeBRoll({ id: "bottom", timelineStartSec: 0, durationSec: 10 });
    const top = makeBRoll({ id: "top", timelineStartSec: 3, durationSec: 2 });
    expect(activeBRollAt([bottom, top], 4)).toBe(top);
    // Outside the top clip's window the bottom clip shows through.
    expect(activeBRollAt([bottom, top], 1)).toBe(bottom);
    expect(activeBRollAt([bottom, top], 6)).toBe(bottom);
  });

  it("lets the topmost clip win at shared boundaries", () => {
    const bottom = makeBRoll({ id: "bottom", timelineStartSec: 0, durationSec: 10 });
    const top = makeBRoll({ id: "top", timelineStartSec: 2, durationSec: 2 });
    // t=4 is the top clip's exclusive end but still inside the bottom clip.
    expect(activeBRollAt([bottom, top], 3.999)).toBe(top);
    expect(activeBRollAt([bottom, top], 4)).toBe(bottom);
    expect(activeBRollAt([bottom, top], 2)).toBe(top);
  });

  it("skips zero-duration clips", () => {
    const ghost = makeBRoll({ id: "ghost", timelineStartSec: 1, durationSec: 0 });
    expect(activeBRollAt([ghost], 1)).toBeNull();
  });
});

describe("activeTextsAt", () => {
  it("returns no overlays for an empty track", () => {
    expect(activeTextsAt([], 1)).toEqual([]);
  });

  it("includes overlays where startSec <= t < endSec", () => {
    const overlay = makeText({ startSec: 2, endSec: 4 });
    expect(activeTextsAt([overlay], 2)).toEqual([overlay]); // start inclusive
    expect(activeTextsAt([overlay], 3.5)).toEqual([overlay]);
    expect(activeTextsAt([overlay], 4)).toEqual([]); // end exclusive
    expect(activeTextsAt([overlay], 1.999)).toEqual([]);
  });

  it("returns every visible overlay in array order", () => {
    const first = makeText({ id: "first", startSec: 0, endSec: 10 });
    const second = makeText({ id: "second", startSec: 5, endSec: 6 });
    const third = makeText({ id: "third", startSec: 5.5, endSec: 20 });
    expect(activeTextsAt([first, second, third], 5.7)).toEqual([first, second, third]);
    expect(activeTextsAt([first, second, third], 6)).toEqual([first, third]);
    expect(activeTextsAt([first, second, third], 11)).toEqual([third]);
    expect(activeTextsAt([first, second, third], 25)).toEqual([]);
  });

  it("excludes zero-length overlays", () => {
    const ghost = makeText({ startSec: 3, endSec: 3 });
    expect(activeTextsAt([ghost], 3)).toEqual([]);
  });
});

describe("bRollSourceTime", () => {
  it("maps the window start to sourceStartSec", () => {
    const clip = makeBRoll({ sourceStartSec: 7, timelineStartSec: 4, durationSec: 3 });
    expect(bRollSourceTime(clip, 4)).toBe(7);
  });

  it("adds the offset from the clip's timeline start", () => {
    const clip = makeBRoll({ sourceStartSec: 7, timelineStartSec: 4, durationSec: 3 });
    expect(bRollSourceTime(clip, 5.5)).toBeCloseTo(8.5, 10);
    expect(bRollSourceTime(clip, 7)).toBeCloseTo(10, 10);
  });

  it("maps a source that starts at zero 1:1 with the offset", () => {
    const clip = makeBRoll({ sourceStartSec: 0, timelineStartSec: 10, durationSec: 5 });
    expect(bRollSourceTime(clip, 12)).toBe(2);
  });
});

describe("isTrimOnly", () => {
  it("requires a real bake when a trimmed clip has custom A-roll geometry", () => {
    expect(isTrimOnly(makeTimeline({
      aRoll: { trim: { startSec: 1, endSec: 4 }, x: 0.5, y: 0.5, width: 0.8, height: 0.5 },
    }))).toBe(false);
  });

  it("is false for an untouched timeline", () => {
    expect(isTrimOnly(emptyTimeline)).toBe(false);
    expect(isTrimOnly(makeTimeline())).toBe(false);
  });

  it("is true with a trim and empty b-roll/text tracks", () => {
    const timeline = makeTimeline({ aRoll: { trim: { startSec: 1, endSec: 9 } } });
    expect(isTrimOnly(timeline)).toBe(true);
  });

  it("is false without a trim even when the other tracks are empty", () => {
    expect(isTrimOnly(makeTimeline({ aRoll: { trim: null } }))).toBe(false);
  });

  it("is false when b-roll is present", () => {
    const timeline = makeTimeline({
      aRoll: { trim: { startSec: 1, endSec: 9 } },
      bRoll: [makeBRoll()],
    });
    expect(isTrimOnly(timeline)).toBe(false);
  });

  it("is false when text overlays are present", () => {
    const timeline = makeTimeline({
      aRoll: { trim: { startSec: 1, endSec: 9 } },
      texts: [makeText()],
    });
    expect(isTrimOnly(timeline)).toBe(false);
  });

  it("is false with overlays but no trim", () => {
    const timeline = makeTimeline({ bRoll: [makeBRoll()], texts: [makeText()] });
    expect(isTrimOnly(timeline)).toBe(false);
  });

  it("is false with placed avatar clips or image clips (bake-only edits)", () => {
    const trim = { startSec: 1, endSec: 9 };
    expect(
      isTrimOnly(
        makeTimeline({
          aRoll: { trim },
          avatarClips: [
            { id: "a1", sourceStartSec: 0, timelineStartSec: 5, durationSec: 4 },
          ],
        }),
      ),
    ).toBe(false);
    expect(
      isTrimOnly(
        makeTimeline({
          aRoll: { trim },
          images: [
            {
              id: "i1",
              file: new File(["x"], "s.jpg", { type: "image/jpeg" }),
              previewUrl: "blob:s",
              startSec: 0,
              durationSec: 3,
              role: "overlay" as const,
            },
          ],
        }),
      ),
    ).toBe(false);
  });
});

describe("outer segment trims", () => {
  const segmented = {
    trim: null,
    x: 0.4,
    segments: [
      { id: "a", startSec: 0, endSec: 10 },
      { id: "b", startSec: 20, endSec: 30 },
    ],
  };

  it("adjustFirstSegmentStart moves only the first segment and keeps the rest", () => {
    const next = adjustFirstSegmentStart(segmented, 5, 40);
    expect(next.segments).toEqual([
      { id: "a", startSec: 5, endSec: 10 },
      { id: "b", startSec: 20, endSec: 30 },
    ]);
    expect(next.trim).toBeNull();
    expect(next.x).toBe(0.4);
  });

  it("adjustLastSegmentEnd moves only the last segment and keeps the rest", () => {
    const next = adjustLastSegmentEnd(segmented, 35, 40);
    expect(next.segments).toEqual([
      { id: "a", startSec: 0, endSec: 10 },
      { id: "b", startSec: 20, endSec: 35 },
    ]);
  });

  it("clamps outer trims to a minimum segment length and the source bounds", () => {
    expect(adjustFirstSegmentStart(segmented, 15, 40).segments?.[0].startSec).toBeCloseTo(9.9, 1);
    expect(adjustFirstSegmentStart(segmented, -5, 40).segments?.[0].startSec).toBe(0);
    expect(adjustLastSegmentEnd(segmented, 15, 40).segments?.[1].endSec).toBeCloseTo(20.1, 1);
    expect(adjustLastSegmentEnd(segmented, 99, 40).segments?.[1].endSec).toBe(40);
  });

  it("applies outer trims to a legacy single trim as one segment", () => {
    const legacy = { trim: { startSec: 10, endSec: 20 } };
    expect(adjustFirstSegmentStart(legacy, 5, 40).segments).toEqual([
      { id: expect.any(String), startSec: 5, endSec: 20 },
    ]);
    expect(adjustLastSegmentEnd(legacy, 25, 40).segments).toEqual([
      { id: expect.any(String), startSec: 10, endSec: 25 },
    ]);
  });

  it("returns the same clip object when the bound does not move", () => {
    expect(adjustFirstSegmentStart(segmented, 0, 40)).toBe(segmented);
    expect(adjustLastSegmentEnd(segmented, 30, 40)).toBe(segmented);
  });

  it("adjustSegmentStart/End move one segment's edges only", () => {
    const withStart = adjustSegmentStart(segmented, "b", 18, 40);
    expect(withStart.segments).toEqual([
      { id: "a", startSec: 0, endSec: 10 },
      { id: "b", startSec: 18, endSec: 30 },
    ]);
    const withEnd = adjustSegmentEnd(segmented, "a", 12, 40);
    expect(withEnd.segments).toEqual([
      { id: "a", startSec: 0, endSec: 12 },
      { id: "b", startSec: 20, endSec: 30 },
    ]);
    expect(withStart.x).toBe(0.4);
  });

  it("clamps segment edges to source bounds and minimum length", () => {
    expect(adjustSegmentStart(segmented, "b", -5, 40).segments?.[1].startSec).toBe(0);
    expect(adjustSegmentStart(segmented, "b", 99, 40).segments?.[1].startSec).toBeCloseTo(29.9, 1);
    expect(adjustSegmentEnd(segmented, "a", 99, 40).segments?.[0].endSec).toBe(40);
    expect(adjustSegmentEnd(segmented, "b", 1, 40).segments?.[1].endSec).toBeCloseTo(20.1, 1);
  });

  it("returns the same clip for unknown ids or unmoved edges", () => {
    expect(adjustSegmentStart(segmented, "nope", 5, 40)).toBe(segmented);
    expect(adjustSegmentEnd(segmented, "a", 10, 40)).toBe(segmented);
  });
});

describe("track order and image windows", () => {
  it("resolveTrackOrder defaults bottom-to-top and normalizes stored orders", () => {
    expect(resolveTrackOrder({})).toEqual(["broll", "image", "text", "avatar"]);
    expect(resolveTrackOrder({ trackOrder: ["text", "broll"] })).toEqual([
      "text",
      "broll",
      "image",
      "avatar",
    ]);
    expect(
      resolveTrackOrder({
        trackOrder: ["avatar", "avatar", "bogus" as never, "broll"],
      }),
    ).toEqual(["avatar", "broll", "image", "text"]);
  });

  it("activeImagesAt returns clips whose half-open window contains t, in array order", () => {
    const images = [
      { id: "bg", startSec: 0, durationSec: 10 },
      { id: "ov", startSec: 5, durationSec: 3 },
      { id: "late", startSec: 20, durationSec: 2 },
    ] as never[];
    expect(activeImagesAt(images, 6).map((i) => i.id)).toEqual(["bg", "ov"]);
    expect(activeImagesAt(images, 8).map((i) => i.id)).toEqual(["bg"]);
    expect(activeImagesAt(images, 20).map((i) => i.id)).toEqual(["late"]);
  });
});

describe("avatar clips", () => {
  const timelineWithClips = (avatarClips?: AvatarClip[]): EditorTimeline => ({
    ...emptyTimeline,
    ...(avatarClips ? { avatarClips } : {}),
  });

  it("resolves the implicit full-length clip when none are stored", () => {
    expect(resolveAvatarClips(timelineWithClips(), 30)).toEqual([
      { id: "avatar-full", sourceStartSec: 0, timelineStartSec: 0, durationSec: 30 },
    ]);
    expect(resolveAvatarClips(timelineWithClips(), 0)).toEqual([]);
  });

  it("keeps explicit clips and clamps them to the source duration", () => {
    const clips = resolveAvatarClips(
      timelineWithClips([
        { id: "a", sourceStartSec: 25, timelineStartSec: 15, durationSec: 20 },
        { id: "b", sourceStartSec: -5, timelineStartSec: -2, durationSec: 10 },
        { id: "gone", sourceStartSec: 40, timelineStartSec: 0, durationSec: 5 },
      ]),
      30,
    );

    expect(clips).toEqual([
      { id: "a", sourceStartSec: 25, timelineStartSec: 15, durationSec: 5 },
      { id: "b", sourceStartSec: 0, timelineStartSec: 0, durationSec: 10 },
    ]);
  });

  it("never clamps file-backed clips to the avatar source duration", () => {
    const file = new File(["x"], "piece.mp4", { type: "video/mp4" });
    const clips = resolveAvatarClips(
      timelineWithClips([
        { id: "file", file, previewUrl: "blob:piece", sourceStartSec: 50, timelineStartSec: 5, durationSec: 30 },
        { id: "shared", sourceStartSec: 50, timelineStartSec: 0, durationSec: 10 },
      ]),
      30,
    );
    // The file clip's own media is 60s+ long; the shared-source clip at the
    // same offset is past the 30s avatar and drops.
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ id: "file", sourceStartSec: 50, durationSec: 30 });
    expect(clips[0].file).toBe(file);
  });

  it("does not clamp an explicit empty list (avatar deleted)", () => {
    expect(resolveAvatarClips(timelineWithClips([]), 30)).toEqual([]);
  });

  it("finds the active clip and its source time, with gaps returning null", () => {
    const clips: AvatarClip[] = [
      { id: "a", sourceStartSec: 10, timelineStartSec: 5, durationSec: 10 },
      { id: "b", sourceStartSec: 0, timelineStartSec: 20, durationSec: 5 },
    ];

    expect(activeAvatarClipAt(clips, 4)).toBeNull();
    expect(activeAvatarClipAt(clips, 5)?.id).toBe("a");
    expect(activeAvatarClipAt(clips, 15)).toBeNull();
    expect(avatarSourceTimeAt(clips, 7)).toBe(12);
    expect(avatarSourceTimeAt(clips, 17)).toBeNull();
    expect(avatarSourceTimeAt(clips, 22)).toBe(2);
  });

  it("splits the clip containing the playhead, leaving others untouched", () => {
    const clips: AvatarClip[] = [
      { id: "a", sourceStartSec: 10, timelineStartSec: 5, durationSec: 10 },
      { id: "b", sourceStartSec: 0, timelineStartSec: 20, durationSec: 5 },
    ];

    const split = splitAvatarClipsAt(clips, 9);
    expect(split).toHaveLength(3);
    expect(split[0]).toEqual({ id: "a", sourceStartSec: 10, timelineStartSec: 5, durationSec: 4 });
    expect(split[1].sourceStartSec).toBe(14);
    expect(split[1].timelineStartSec).toBe(9);
    expect(split[1].durationSec).toBe(6);
    expect(split[2]).toEqual(clips[1]);

    // Outside every clip (or at its edges) nothing splits.
    expect(splitAvatarClipsAt(clips, 17)).toEqual(clips);
    expect(splitAvatarClipsAt(clips, 5)).toEqual(clips);
    expect(splitAvatarClipsAt([], 3)).toEqual([]);
  });
});

describe("segment mute and timeline extent", () => {
  it("preserves segment mute through resolution and splitting", () => {
    const aRoll: ARollClip = {
      trim: null,
      segments: [{ id: "s1", startSec: 0, endSec: 10, muted: true }],
    };
    expect(resolveSegments(aRoll, 30)).toEqual([
      { id: "s1", startSec: 0, endSec: 10, muted: true },
    ]);
    const split = splitSegmentAt(aRoll, 4, 30);
    expect(split.segments).toHaveLength(2);
    expect(split.segments!.every((s) => s.muted)).toBe(true);
  });

  it("isTrimOnly is false for a muted segment", () => {
    const timeline = makeTimeline({
      aRoll: {
        trim: null,
        segments: [{ id: "s1", startSec: 1, endSec: 9, muted: true }],
      },
    });
    expect(isTrimOnly(timeline)).toBe(false);
  });

  it("extends past the A-roll end for clips placed in the tail", () => {
    const timeline = makeTimeline({
      bRoll: [makeBRoll({ timelineStartSec: 75, durationSec: 20 })],
      texts: [makeText({ startSec: 0, endSec: 95 })],
      avatarClips: [
        { id: "a1", sourceStartSec: 0, timelineStartSec: 80, durationSec: 30 },
      ],
    });
    // A-roll untouched: 30s source -> extent driven by the avatar tail.
    expect(timelineExtent(timeline, 30)).toBe(110);
    expect(timelineExtent(makeTimeline(), 30)).toBe(30);
  });
});

describe("per-track split helpers", () => {
  it("splits a B-roll clip at the playhead, carrying offset and placement", () => {
    const clip = makeBRoll({
      id: "b1",
      sourceStartSec: 4,
      timelineStartSec: 10,
      durationSec: 8,
      x: 0.25,
      muted: true,
    });
    const split = splitBRollClipsAt([clip], 13);
    expect(split).toHaveLength(2);
    expect(split[0]).toEqual({ ...clip, durationSec: 3 });
    expect(split[1]).toMatchObject({
      sourceStartSec: 7,
      timelineStartSec: 13,
      durationSec: 5,
      x: 0.25,
      muted: true,
    });
    expect(split[1].id).not.toBe("b1");
    expect(splitBRollClipsAt([clip], 10)).toEqual([clip]);
    expect(splitBRollClipsAt([clip], 99)).toEqual([clip]);
  });

  it("splits an image clip at the playhead", () => {
    const clip: ImageClip = {
      id: "i1",
      file: new File(["x"], "still.jpg", { type: "image/jpeg" }),
      previewUrl: "blob:still",
      startSec: 2,
      durationSec: 10,
      role: "overlay",
    };
    const split = splitImageClipsAt([clip], 5);
    expect(split).toHaveLength(2);
    expect(split[0]).toEqual({ ...clip, durationSec: 3 });
    expect(split[1]).toMatchObject({ startSec: 5, durationSec: 7, role: "overlay" });
    expect(splitImageClipsAt([clip], 2)).toEqual([clip]);
  });

  it("splits a text overlay at the playhead", () => {
    const overlay = makeText({ id: "t1", startSec: 2, endSec: 12 });
    const split = splitTextOverlaysAt([overlay], 5);
    expect(split).toHaveLength(2);
    expect(split[0]).toEqual({ ...overlay, endSec: 5 });
    expect(split[1]).toMatchObject({ startSec: 5, endSec: 12, text: "Headline" });
    expect(split[1].id).not.toBe("t1");
    expect(splitTextOverlaysAt([overlay], 12)).toEqual([overlay]);
  });
});

describe("cross-lane clip conversion", () => {
  it("converts a B-roll clip to an avatar clip carrying its file and placement", () => {
    const clip = makeBRoll({
      id: "b1",
      sourceStartSec: 3,
      timelineStartSec: 9,
      durationSec: 6,
      muted: true,
      x: 0.3,
      y: 0.4,
      width: 0.5,
      height: 0.4,
    });
    const converted = bRollClipToAvatarClip(clip);
    expect(converted.id).not.toBe("b1");
    expect(converted).toMatchObject({
      sourceStartSec: 3,
      timelineStartSec: 9,
      durationSec: 6,
      muted: true,
      x: 0.3,
      y: 0.4,
      width: 0.5,
      height: 0.4,
    });
    expect(converted.file).toBe(clip.file);
    expect(converted.previewUrl).toBe(clip.previewUrl);
  });

  it("converts an avatar clip to a B-roll clip at its placement rect", () => {
    const file = new File(["avatar"], "avatar-clip.mp4", { type: "video/mp4" });
    const clip: AvatarClip = {
      id: "a1",
      sourceStartSec: 10,
      timelineStartSec: 15,
      durationSec: 8,
    };
    const converted = avatarClipToBRollClip(clip, file, "blob:converted", {
      x: 0.63,
      y: 0.63,
      width: 0.34,
    });
    expect(converted.id).not.toBe("a1");
    expect(converted.file).toBe(file);
    expect(converted.previewUrl).toBe("blob:converted");
    expect(converted).toMatchObject({
      sourceStartSec: 10,
      timelineStartSec: 15,
      durationSec: 8,
    });
    // Center-anchored rect derived from the avatar placement (16:9 assumed):
    // width 0.34 at left 0.63 -> center 0.8; height = 0.34*1920/(16/9)/1080.
    expect(converted.x).toBeCloseTo(0.8, 5);
    expect(converted.width).toBeCloseTo(0.34, 5);
    expect(converted.height).toBeCloseTo(0.34, 5);
    expect(converted.y).toBeCloseTo(0.63 + 0.17, 5);
  });
});
