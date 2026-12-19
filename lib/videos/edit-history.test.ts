import { describe, expect, it } from "vitest";
import type { BRollClip, EditorTimeline, TextOverlay } from "./edits";
import {
  MAX_HISTORY,
  canRedo,
  canUndo,
  commitHistory,
  commitPosition,
  createHistory,
  isPositionOnlyChange,
  redoHistory,
  timelinesEqual,
  undoHistory,
} from "./edit-history";

let clipCounter = 0;
let textCounter = 0;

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

function timelineWithText(label: string): EditorTimeline {
  return makeTimeline({ texts: [makeText({ text: label })] });
}

describe("createHistory", () => {
  it("starts with the current timeline and no past or future", () => {
    const timeline = makeTimeline();
    const history = createHistory(timeline);

    expect(history.present).toBe(timeline);
    expect(history.past).toEqual([]);
    expect(history.future).toEqual([]);
    expect(canUndo(history)).toBe(false);
    expect(canRedo(history)).toBe(false);
  });
});

describe("commitHistory", () => {
  it("pushes the previous timeline onto the past and adopts the next one", () => {
    const first = makeTimeline();
    const second = timelineWithText("First edit");
    const history = commitHistory(createHistory(first), second);

    expect(history.present).toBe(second);
    expect(history.past).toEqual([first]);
    expect(history.future).toEqual([]);
    expect(canUndo(history)).toBe(true);
    expect(canRedo(history)).toBe(false);
  });

  it("is a no-op when the next timeline equals the present", () => {
    const first = makeTimeline();
    const history = createHistory(first);
    const same = commitHistory(history, makeTimeline());

    expect(same).toBe(history);
    expect(canUndo(same)).toBe(false);
  });

  it("treats a structurally equal timeline with fresh objects as unchanged", () => {
    const first = makeTimeline({
      aRoll: { trim: { startSec: 1, endSec: 9 } },
      bRoll: [makeBRoll({ id: "b1", timelineStartSec: 2, durationSec: 3 })],
      texts: [makeText({ id: "t1", text: "Hello", startSec: 1, endSec: 4 })],
    });
    const history = createHistory(first);
    // Rebuild every object/array by hand: same content, different references.
    const rebuilt = makeTimeline({
      aRoll: { trim: { startSec: 1, endSec: 9 } },
      bRoll: [
        {
          id: "b1",
          file: new File(["b-roll"], "copy.mp4", { type: "video/mp4" }),
          previewUrl: "blob:preview-1",
          sourceStartSec: 0,
          timelineStartSec: 2,
          durationSec: 3,
        },
      ],
      texts: [
        {
          id: "t1",
          text: "Hello",
          startSec: 1,
          endSec: 4,
          x: 0.5,
          y: 0.8,
          fontScale: 0.05,
          color: "#ffffff",
        },
      ],
    });

    expect(commitHistory(history, rebuilt)).toBe(history);
  });

  it("drops the redo stack when a new edit is committed after undo", () => {
    let history = createHistory(makeTimeline());
    history = commitHistory(history, timelineWithText("One"));
    history = commitHistory(history, timelineWithText("Two"));
    history = undoHistory(history);

    expect(canRedo(history)).toBe(true);
    history = commitHistory(history, timelineWithText("Three"));

    expect(canRedo(history)).toBe(false);
    expect(history.present.texts[0].text).toBe("Three");
  });

  it("caps the past at MAX_HISTORY, dropping the oldest entries", () => {
    let history = createHistory(makeTimeline());
    for (let i = 0; i < MAX_HISTORY + 5; i += 1) {
      history = commitHistory(history, timelineWithText(`Edit ${i}`));
    }

    expect(history.past).toHaveLength(MAX_HISTORY);
    // The oldest snapshot was dropped, so undoing all the way back can never
    // reach the untouched timeline again.
    expect(history.past[0].texts[0].text).toBe(`Edit 4`);
  });

  it("does not mutate the history it was given", () => {
    const history = createHistory(makeTimeline());
    const snapshot = { past: history.past, present: history.present, future: history.future };

    commitHistory(history, timelineWithText("Edit"));

    expect(history.past).toBe(snapshot.past);
    expect(history.present).toBe(snapshot.present);
    expect(history.future).toBe(snapshot.future);
    expect(history.past).toHaveLength(0);
  });
});

describe("undoHistory", () => {
  it("moves the present onto the future and restores the previous timeline", () => {
    const first = makeTimeline();
    const second = timelineWithText("Edit");
    const history = undoHistory(commitHistory(createHistory(first), second));

    expect(history.present).toBe(first);
    expect(history.past).toEqual([]);
    expect(history.future).toEqual([second]);
    expect(canRedo(history)).toBe(true);
  });

  it("is a no-op with nothing to undo", () => {
    const history = createHistory(makeTimeline());
    expect(undoHistory(history)).toBe(history);
  });

  it("supports multiple undo steps", () => {
    let history = createHistory(makeTimeline());
    const one = timelineWithText("One");
    const two = timelineWithText("Two");
    history = commitHistory(history, one);
    history = commitHistory(history, two);

    history = undoHistory(history);
    expect(history.present).toBe(one);
    history = undoHistory(history);
    expect(history.present.texts).toHaveLength(0);
    expect(canUndo(history)).toBe(false);
  });
});

describe("redoHistory", () => {
  it("moves the present back and restores the undone timeline", () => {
    const first = makeTimeline();
    const second = timelineWithText("Edit");
    let history = commitHistory(createHistory(first), second);
    history = undoHistory(history);
    history = redoHistory(history);

    expect(history.present).toBe(second);
    expect(history.future).toEqual([]);
    expect(canRedo(history)).toBe(false);
  });

  it("is a no-op with nothing to redo", () => {
    const history = createHistory(makeTimeline());
    expect(redoHistory(history)).toBe(history);
  });
});

describe("timelinesEqual", () => {
  it("treats the same reference as equal", () => {
    const timeline = makeTimeline();
    expect(timelinesEqual(timeline, timeline)).toBe(true);
  });

  it("detects A-roll mute, image, and track-order differences", () => {
    const muted = makeTimeline({ aRoll: { trim: null, muted: true } });
    expect(timelinesEqual(muted, makeTimeline())).toBe(false);
    expect(
      timelinesEqual(muted, makeTimeline({ aRoll: { trim: null, muted: true } })),
    ).toBe(true);

    const image = {
      id: "img1",
      file: new File(["x"], "still.jpg", { type: "image/jpeg" }),
      previewUrl: "blob:still",
      startSec: 1,
      durationSec: 4,
      role: "overlay" as const,
    };
    const withImage = makeTimeline({ images: [image] } as never);
    expect(timelinesEqual(withImage, makeTimeline())).toBe(false);
    expect(
      timelinesEqual(
        withImage,
        makeTimeline({
          images: [{ ...image, role: "background" as const }],
        } as never),
      ),
    ).toBe(false);
    expect(
      timelinesEqual(
        withImage,
        makeTimeline({ trackOrder: ["text", "broll", "image", "avatar"] } as never),
      ),
    ).toBe(false);
  });

  it("detects trim differences", () => {
    const a = makeTimeline({ aRoll: { trim: { startSec: 1, endSec: 5 } } });
    const b = makeTimeline({ aRoll: { trim: { startSec: 1, endSec: 6 } } });
    const c = makeTimeline({ aRoll: { trim: null } });
    expect(timelinesEqual(a, b)).toBe(false);
    expect(timelinesEqual(a, c)).toBe(false);
    expect(timelinesEqual(c, makeTimeline())).toBe(true);
  });

  it("detects B-roll membership, order, and window changes", () => {
    const clip = makeBRoll({ id: "b1", timelineStartSec: 2, durationSec: 3 });
    const other = makeBRoll({ id: "b2", timelineStartSec: 8, durationSec: 2 });
    const base = makeTimeline({ bRoll: [clip, other] });

    expect(timelinesEqual(base, makeTimeline({ bRoll: [clip, other] }))).toBe(true);
    expect(timelinesEqual(base, makeTimeline({ bRoll: [other, clip] }))).toBe(false);
    expect(timelinesEqual(base, makeTimeline({ bRoll: [clip] }))).toBe(false);
    expect(
      timelinesEqual(base, makeTimeline({ bRoll: [{ ...clip, timelineStartSec: 4 }, other] })),
    ).toBe(false);
    expect(
      timelinesEqual(base, makeTimeline({ bRoll: [{ ...clip, durationSec: 2 }, other] })),
    ).toBe(false);
    expect(
      timelinesEqual(base, makeTimeline({ bRoll: [{ ...clip, sourceStartSec: 1 }, other] })),
    ).toBe(false);
    expect(
      timelinesEqual(base, makeTimeline({ bRoll: [{ ...clip, previewUrl: "blob:new" }, other] })),
    ).toBe(false);
  });

  it("detects A-roll and B-roll placement changes", () => {
    const a = makeTimeline({ aRoll: { trim: null, x: 0.5, y: 0.5, width: 0.8, height: 0.8 } });
    const b = makeTimeline({ aRoll: { trim: null, x: 0.4, y: 0.5, width: 0.8, height: 0.8 } });
    expect(timelinesEqual(a, b)).toBe(false);

    const clip = makeBRoll({ x: 0.5, y: 0.5, width: 0.4, height: 0.3 });
    const base = makeTimeline({ bRoll: [clip] });
    for (const patch of [{ x: 0.6 }, { y: 0.6 }, { width: 0.5 }, { height: 0.4 }]) {
      expect(timelinesEqual(base, makeTimeline({ bRoll: [{ ...clip, ...patch }] }))).toBe(false);
    }
  });

  it("coalesces repeated video placement gestures into one undo step", () => {
    const clip = makeBRoll({ x: 0.5, y: 0.5 });
    const initial = makeTimeline({ bRoll: [clip] });
    let history = createHistory(initial);
    history = commitPosition(history, makeTimeline({ bRoll: [{ ...clip, x: 0.6 }] }));
    history = commitPosition(history, makeTimeline({ bRoll: [{ ...clip, x: 0.7 }] }));
    expect(history.past).toHaveLength(1);
    expect(undoHistory(history).present.bRoll[0].x).toBe(0.5);
  });

  it("does not merge separate pointer gestures into one undo step", () => {
    const clip = makeBRoll({ x: 0.5, y: 0.5 });
    let history = createHistory(makeTimeline({ bRoll: [clip] }));
    history = commitPosition(history, makeTimeline({ bRoll: [{ ...clip, x: 0.6 }] }), "first-drag");
    history = commitPosition(history, makeTimeline({ bRoll: [{ ...clip, x: 0.7 }] }), "first-drag");
    history = commitPosition(history, makeTimeline({ bRoll: [{ ...clip, x: 0.8 }] }), "second-drag");
    expect(history.past).toHaveLength(2);
    expect(undoHistory(history).present.bRoll[0].x).toBe(0.7);
  });

  it("tracks avatar placement in the timeline document", () => {
    const initial = makeTimeline();
    const next = makeTimeline({ avatarPlacement: { x: 0, y: 0.1, width: 1 } });
    expect(timelinesEqual(initial, next)).toBe(false);
    expect(isPositionOnlyChange(initial, next)).toBe(true);
    expect(undoHistory(commitHistory(createHistory(initial), next)).present.avatarPlacement).toBeUndefined();
  });

  it("detects text overlay content, timing, position, and style changes", () => {
    const base = makeTimeline({ texts: [makeText({ id: "t1", text: "Hello" })] });
    const same = makeTimeline({ texts: [makeText({ id: "t1", text: "Hello" })] });
    expect(timelinesEqual(base, same)).toBe(true);

    const changes = [
      { text: "Changed" },
      { startSec: 1 },
      { endSec: 9 },
      { x: 0.2 },
      { y: 0.3 },
      { fontScale: 0.09 },
      { color: "#ff0000" },
    ];
    for (const patch of changes) {
      const changed = makeTimeline({ texts: [makeText({ id: "t1", text: "Hello", ...patch })] });
      expect(timelinesEqual(base, changed)).toBe(false);
    }
  });
});

describe("timelinesEqual avatar clips", () => {
  it("distinguishes avatar clip placement, trim, and deletion", () => {
    const clip = { id: "a", sourceStartSec: 5, timelineStartSec: 15, durationSec: 8 };
    const withClip = makeTimeline({ avatarClips: [clip] } as never);
    expect(timelinesEqual(withClip, makeTimeline())).toBe(false);
    expect(
      timelinesEqual(withClip, makeTimeline({ avatarClips: [{ ...clip }] } as never)),
    ).toBe(true);
    expect(
      timelinesEqual(
        withClip,
        makeTimeline({
          avatarClips: [{ ...clip, timelineStartSec: 16 }],
        } as never),
      ),
    ).toBe(false);
    expect(
      timelinesEqual(withClip, makeTimeline({ avatarClips: [] } as never)),
    ).toBe(false);
  });
});

describe("isPositionOnlyChange", () => {
  it("is false for identical timelines", () => {
    const timeline = makeTimeline({ texts: [makeText({ id: "t1" })] });
    expect(isPositionOnlyChange(timeline, makeTimeline({ texts: [makeText({ id: "t1" })] }))).toBe(
      false,
    );
  });

  it("is true when only an overlay's x, y, or both moved", () => {
    const base = makeTimeline({ texts: [makeText({ id: "t1", x: 0.5, y: 0.5 })] });

    expect(
      isPositionOnlyChange(base, makeTimeline({ texts: [makeText({ id: "t1", x: 0.7, y: 0.5 })] })),
    ).toBe(true);
    expect(
      isPositionOnlyChange(base, makeTimeline({ texts: [makeText({ id: "t1", x: 0.5, y: 0.2 })] })),
    ).toBe(true);
    expect(
      isPositionOnlyChange(base, makeTimeline({ texts: [makeText({ id: "t1", x: 0.1, y: 0.9 })] })),
    ).toBe(true);
  });

  it("is false when the moved overlay also changed content, timing, or style", () => {
    const base = makeTimeline({ texts: [makeText({ id: "t1", x: 0.5, y: 0.5 })] });

    for (const patch of [
      { text: "New" },
      { startSec: 1 },
      { endSec: 9 },
      { fontScale: 0.1 },
      { color: "#ff0000" },
    ]) {
      const moved = makeTimeline({
        texts: [makeText({ id: "t1", x: 0.9, y: 0.1, ...patch })],
      });
      expect(isPositionOnlyChange(base, moved)).toBe(false);
    }
  });

  it("is false when overlays are added, removed, or reordered", () => {
    const one = makeTimeline({ texts: [makeText({ id: "t1" })] });
    const two = makeTimeline({
      texts: [makeText({ id: "t1", x: 0.1 }), makeText({ id: "t2", x: 0.1 })],
    });

    expect(isPositionOnlyChange(one, two)).toBe(false);
    expect(isPositionOnlyChange(two, one)).toBe(false);
    expect(
      isPositionOnlyChange(two, makeTimeline({ texts: [makeText({ id: "t2", x: 0.2 }), makeText({ id: "t1", x: 0.2 })] })),
    ).toBe(false);
  });

  it("is false when the trim or B-roll track changed alongside the move", () => {
    const base = makeTimeline({
      aRoll: { trim: { startSec: 1, endSec: 5 } },
      bRoll: [makeBRoll({ id: "b1", timelineStartSec: 1, durationSec: 2 })],
      texts: [makeText({ id: "t1", x: 0.5, y: 0.5 })],
    });

    expect(
      isPositionOnlyChange(
        base,
        makeTimeline({
          aRoll: { trim: { startSec: 1, endSec: 6 } },
          bRoll: [makeBRoll({ id: "b1", timelineStartSec: 1, durationSec: 2 })],
          texts: [makeText({ id: "t1", x: 0.9, y: 0.5 })],
        }),
      ),
    ).toBe(false);
  });
});

describe("isPositionOnlyChange edge cases", () => {
  it("short-circuits on the same reference", () => {
    const timeline = makeTimeline({ texts: [makeText({ id: "t1" })] });
    expect(isPositionOnlyChange(timeline, timeline)).toBe(false);
  });
});

describe("timelinesEqual edge cases", () => {
  it("compares a shared B-roll array by value when the texts differ", () => {
    const bRoll = [makeBRoll({ id: "b1" })];
    const a = makeTimeline({ bRoll, texts: [makeText({ id: "t1", text: "One" })] });
    const b = makeTimeline({ bRoll, texts: [makeText({ id: "t1", text: "Two" })] });

    expect(timelinesEqual(a, b)).toBe(false);
    expect(timelinesEqual(a, makeTimeline({ bRoll, texts: [makeText({ id: "t1", text: "One" })] }))).toBe(
      true,
    );
  });

  it("detects text style changes (font family, background, alignment)", () => {
    const base = makeTimeline({
      texts: [makeText({ id: "t1", text: "Hello", fontFamily: "Georgia", backgroundColor: "#ff0000", align: "left" })],
    });
    const changed = makeTimeline({
      texts: [makeText({ id: "t1", text: "Hello", fontFamily: "Arial", backgroundColor: "#ff0000", align: "left" })],
    });
    expect(timelinesEqual(base, changed)).toBe(false);
  });

  it("treats identical segment lists as equal", () => {
    const a = makeTimeline({
      aRoll: { trim: null, segments: [{ id: "a", startSec: 0, endSec: 4 }] },
    });
    const b = makeTimeline({
      aRoll: { trim: null, segments: [{ id: "a", startSec: 0, endSec: 4 }] },
    });
    expect(timelinesEqual(a, b)).toBe(true);
  });

  it("detects a split (one segment becomes two)", () => {
    const before = makeTimeline({
      aRoll: { trim: null, segments: [{ id: "a", startSec: 0, endSec: 20 }] },
    });
    const after = makeTimeline({
      aRoll: {
        trim: null,
        segments: [
          { id: "a", startSec: 0, endSec: 8 },
          { id: "b", startSec: 8, endSec: 20 },
        ],
      },
    });
    expect(timelinesEqual(before, after)).toBe(false);
  });

  it("detects a reorder of the same segments", () => {
    const before = makeTimeline({
      aRoll: {
        trim: null,
        segments: [
          { id: "a", startSec: 0, endSec: 4 },
          { id: "b", startSec: 10, endSec: 16 },
        ],
      },
    });
    const after = makeTimeline({
      aRoll: {
        trim: null,
        segments: [
          { id: "b", startSec: 10, endSec: 16 },
          { id: "a", startSec: 0, endSec: 4 },
        ],
      },
    });
    expect(timelinesEqual(before, after)).toBe(false);
  });

  it("makes a segment split undoable", () => {
    const before = makeTimeline({
      aRoll: { trim: null, segments: [{ id: "a", startSec: 0, endSec: 20 }] },
    });
    const after = makeTimeline({
      aRoll: {
        trim: null,
        segments: [
          { id: "a", startSec: 0, endSec: 8 },
          { id: "b", startSec: 8, endSec: 20 },
        ],
      },
    });
    const history = commitHistory(createHistory(before), after);
    expect(canUndo(history)).toBe(true);
    expect(undoHistory(history).present).toEqual(before);
  });
});

describe("commitPosition", () => {
  it("pushes a history entry for the first move so a drag is undoable", () => {
    const before = makeTimeline({ texts: [makeText({ id: "t1", x: 0.5 })] });
    const after = makeTimeline({ texts: [makeText({ id: "t1", x: 0.6 })] });
    const history = commitPosition(createHistory(before), after);

    expect(history.present).toBe(after);
    expect(history.past).toEqual([before]);
    expect(canUndo(history)).toBe(true);
  });

  it("coalesces a run of moves inside one drag into a single undo step", () => {
    const start = makeTimeline({ texts: [makeText({ id: "t1", x: 0.5, y: 0.5 })] });
    let history = createHistory(start);

    for (const [x, y] of [
      [0.55, 0.5],
      [0.6, 0.45],
      [0.7, 0.4],
    ]) {
      history = commitPosition(
        history,
        makeTimeline({ texts: [makeText({ id: "t1", x, y })] }),
      );
    }

    expect(history.past).toHaveLength(1);
    expect(undoHistory(history).present).toBe(start);
  });

  it("starts a new undo step once a non-position edit lands in between", () => {
    const start = makeTimeline({ texts: [makeText({ id: "t1", x: 0.5 })] });
    let history = commitPosition(
      createHistory(start),
      makeTimeline({ texts: [makeText({ id: "t1", x: 0.6 })] }),
    );
    history = commitHistory(
      history,
      makeTimeline({ texts: [makeText({ id: "t1", x: 0.6, text: "Edited" })] }),
    );
    history = commitPosition(
      history,
      makeTimeline({ texts: [makeText({ id: "t1", x: 0.2, text: "Edited" })] }),
    );

    // drag, text edit, drag -> three entries, so two undos reach the first drag.
    expect(history.past).toHaveLength(3);
    expect(undoHistory(undoHistory(undoHistory(history))).present).toBe(start);
  });

  it("is a no-op when the position did not change", () => {
    const start = makeTimeline({ texts: [makeText({ id: "t1", x: 0.5 })] });
    const history = createHistory(start);
    expect(
      commitPosition(history, makeTimeline({ texts: [makeText({ id: "t1", x: 0.5 })] })),
    ).toBe(history);
  });

  it("drops the redo stack when a drag follows an undo", () => {
    const start = makeTimeline({ texts: [makeText({ id: "t1", x: 0.5 })] });
    let history = commitHistory(createHistory(start), timelineWithText("Edit"));
    history = undoHistory(history);
    expect(canRedo(history)).toBe(true);

    history = commitPosition(
      history,
      makeTimeline({ texts: [makeText({ id: "t1", x: 0.1 })] }),
    );
    expect(canRedo(history)).toBe(false);
  });

  it("does not mutate the history it was given", () => {
    const start = makeTimeline({ texts: [makeText({ id: "t1", x: 0.5 })] });
    const history = commitPosition(
      createHistory(start),
      makeTimeline({ texts: [makeText({ id: "t1", x: 0.6 })] }),
    );
    const pastBefore = history.past;
    const presentBefore = history.present;

    commitPosition(history, makeTimeline({ texts: [makeText({ id: "t1", x: 0.8 })] }));

    expect(history.past).toBe(pastBefore);
    expect(history.present).toBe(presentBefore);
  });
});
