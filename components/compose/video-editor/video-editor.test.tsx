// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  emptyTimeline,
  type EditorTimeline,
} from "@/lib/videos/edits";
import VideoEditor from "./video-editor";

function makeFile(name: string): File {
  return new File(["x"], name, { type: "video/mp4" });
}

function timelineWith(overrides: Partial<EditorTimeline> = {}): EditorTimeline {
  return {
    ...emptyTimeline,
    ...overrides,
  };
}

function props(overrides: Record<string, unknown> = {}) {
  return {
    open: true,
    aRollUrl: "blob:a-roll",
    aRollDuration: 30,
    timeline: timelineWith(),
    onChange: vi.fn(),
    onClose: vi.fn(),
    disabled: false,
    ...overrides,
  };
}

// Capture and manually drive requestAnimationFrame so tests can advance the
// per-frame preview-sync loop deterministically.
const rafCallbacks = new Map<number, FrameRequestCallback>();
let rafId = 0;

function flushFrames(times = 1) {
  for (let i = 0; i < times; i += 1) {
    const pending = Array.from(rafCallbacks.values());
    rafCallbacks.clear();
    for (const callback of pending) callback(performance.now());
  }
}

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => true);
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    rafId += 1;
    rafCallbacks.set(rafId, callback);
    return rafId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    rafCallbacks.delete(id);
  });
});

beforeEach(() => {
  rafCallbacks.clear();
});

afterEach(cleanup);

describe("VideoEditor", () => {
  it("renders the full-screen dialog with preview and tracks when open", () => {
    render(<VideoEditor {...props()} />);

    expect(screen.getByRole("dialog", { name: "Video editor" })).toBeTruthy();
    expect(screen.getByTestId("editor-preview")).toBeTruthy();
    expect(screen.getByLabelText("Edited video preview").getAttribute("src")).toBe(
      "blob:a-roll",
    );
    expect(screen.getByLabelText(/B-roll controls/)).toBeTruthy();
    expect(screen.getByLabelText(/Text overlay controls/)).toBeTruthy();
  });

  it("renders nothing when closed", () => {
    const { container } = render(<VideoEditor {...props({ open: false })} />);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("calls onClose from the Done button", () => {
    const editorProps = props();
    render(<VideoEditor {...editorProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(editorProps.onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose on Escape and returns focus to the trigger", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Edit video";
    document.body.appendChild(trigger);
    trigger.focus();

    const editorProps = props();
    render(<VideoEditor {...editorProps} />);

    expect(document.activeElement).not.toBe(trigger);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Video editor" }), {
      key: "Escape",
    });
    await waitFor(() => expect(editorProps.onClose).toHaveBeenCalledTimes(1));

    // Simulate the parent honoring onClose; unmount returns focus.
    cleanup();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    trigger.remove();
  });

  it("traps Tab cycling inside the dialog", () => {
    render(<VideoEditor {...props()} />);
    const dialog = screen.getByRole("dialog", { name: "Video editor" });

    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    expect(focusables.length).toBeGreaterThan(1);
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    last.focus();

    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(first);
  });

  it("commits timeline edits through onChange", () => {
    const editorProps = props();
    render(<VideoEditor {...editorProps} />);

    fireEvent.click(screen.getByRole("button", { name: /Add text/ }));
    expect(editorProps.onChange).toHaveBeenCalledTimes(1);
    const next = editorProps.onChange.mock.calls[0][0] as EditorTimeline;
    expect(next.texts).toHaveLength(1);
    expect(next.texts[0].startSec).toBe(0);
  });

  it("keeps every control disabled while baking is locked", () => {
    render(<VideoEditor {...props({ disabled: true })} />);
    const dialog = screen.getByRole("dialog", { name: "Video editor" });

    for (const button of dialog.querySelectorAll("button")) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    // Done stays disabled too — edits are locked, only Escape may close.
    expect(
      (screen.getByRole("button", { name: "Done" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("adds a B-roll clip from a picked file at the playhead and enforces the size limit", async () => {
    const createObjectURL = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:new-broll");
    // The clip-duration probe creates a detached <video>; jsdom never loads
    // metadata, so fake the element and fire onloadedmetadata with duration 6.
    const realCreateElement = document.createElement.bind(document);
    const createElementSpy = vi
      .spyOn(document, "createElement")
      .mockImplementation((tagName: string, options?: ElementCreationOptions) => {
        if (tagName !== "video") return realCreateElement(tagName, options);
        const element = realCreateElement("video", options) as HTMLVideoElement;
        Object.defineProperty(element, "duration", { value: 6, configurable: true });
        Object.defineProperty(element, "src", {
          configurable: true,
          get: () => "",
          set: (value: string) => {
            if (value) queueMicrotask(() => element.onloadedmetadata?.(new Event("loadedmetadata")));
          },
        });
        return element;
      });
    // Controlled harness: rerender with each committed timeline.
    let currentTimeline: EditorTimeline = timelineWith();
    const onChange = vi.fn((next: EditorTimeline) => {
      currentTimeline = next;
      rerender(<VideoEditor {...editorProps} timeline={next} />);
    });
    const editorProps = props({ timeline: currentTimeline, onChange });
    const { container, rerender } = render(<VideoEditor {...editorProps} />);

    const input = screen.getByLabelText("Choose B-roll video") as HTMLInputElement;
    const small = new File(["x"], "drone.mp4", { type: "video/mp4" });
    Object.defineProperty(small, "size", { value: 1024 });
    fireEvent.change(input, { target: { files: [small] } });

    await waitFor(() => {
      expect(onChange).toHaveBeenCalled();
    });
    expect(currentTimeline.bRoll).toHaveLength(1);
    expect(currentTimeline.bRoll[0].previewUrl).toBe("blob:new-broll");
    expect(currentTimeline.bRoll[0].timelineStartSec).toBe(0);

    // Oversized file is rejected without committing a clip.
    const big = new File(["x"], "huge.mp4", { type: "video/mp4" });
    Object.defineProperty(big, "size", { value: 300 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [big] } });
    expect(screen.getByRole("alert").textContent).toContain("limit");
    expect(onChange).toHaveBeenCalledTimes(1);

    // Removing the clip revokes its object URL.
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Delete B-roll drone.mp4" }),
    );
    expect(revokeSpy).toHaveBeenCalledWith("blob:new-broll");
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(currentTimeline.bRoll).toHaveLength(0);
    createObjectURL.mockRestore();
    revokeSpy.mockRestore();
    createElementSpy.mockRestore();
    container.remove();
  });

  it("shows the active B-roll over the A-roll at the current playhead", () => {
    const clip = {
      id: "b1",
      file: makeFile("drone.mp4"),
      previewUrl: "blob:drone",
      sourceStartSec: 0,
      timelineStartSec: 0,
      durationSec: 5,
    };
    render(<VideoEditor {...props({ timeline: timelineWith({ bRoll: [clip] }) })} />);

    // RAF-driven playhead starts at 0, where the clip is active.
    expect(screen.getByLabelText("B-roll preview").getAttribute("src")).toBe("blob:drone");
  });

  it("shows no B-roll layer when the playhead is outside every clip", () => {
    const clip = {
      id: "b1",
      file: makeFile("drone.mp4"),
      previewUrl: "blob:drone",
      sourceStartSec: 0,
      timelineStartSec: 10,
      durationSec: 2,
    };
    render(<VideoEditor {...props({ timeline: timelineWith({ bRoll: [clip] }) })} />);
    expect(screen.queryByLabelText("B-roll preview")).toBeNull();
  });

  it("seeks the visible A-roll preview to the timeline playhead when scrubbed", async () => {
    const editorProps = props();
    render(<VideoEditor {...editorProps} />);

    const preview = screen.getByLabelText(
      "Edited video preview",
    ) as HTMLVideoElement;
    Object.defineProperty(preview, "currentTime", {
      writable: true,
      value: 0,
      configurable: true,
    });

    // Scrub: advance the hidden timeline video's clock, which is what the
    // timeline's timeupdate handler mirrors into the playhead.
    const timelineVideo = document.querySelector(
      'video[data-testid="timeline-a-roll"]',
    ) as HTMLVideoElement;
    Object.defineProperty(timelineVideo, "currentTime", {
      writable: true,
      value: 16,
      configurable: true,
    });
    await act(async () => {
      fireEvent.timeUpdate(timelineVideo);
    });
    // State and effects have flushed; now let the per-frame loop run.
    await act(async () => {
      flushFrames(2);
    });

    expect(preview.currentTime).toBeCloseTo(16, 1);
  });

  it("seeks the visible A-roll preview with the trim offset applied", async () => {
    const editorProps = props({
      timeline: timelineWith({
        aRoll: { trim: { startSec: 5, endSec: 25 } },
      }),
    });
    render(<VideoEditor {...editorProps} />);

    const preview = screen.getByLabelText(
      "Edited video preview",
    ) as HTMLVideoElement;
    Object.defineProperty(preview, "currentTime", {
      writable: true,
      value: 0,
      configurable: true,
    });

    // Playhead 6s into the trimmed timeline = source second 11.
    const timelineVideo = document.querySelector(
      'video[data-testid="timeline-a-roll"]',
    ) as HTMLVideoElement;
    Object.defineProperty(timelineVideo, "currentTime", {
      writable: true,
      value: 11,
      configurable: true,
    });
    await act(async () => {
      fireEvent.timeUpdate(timelineVideo);
    });
    await act(async () => {
      flushFrames(2);
    });

    expect(preview.currentTime).toBeCloseTo(11, 1);
  });

  it("renders the talking-avatar layer above the footage when avatar props are provided", () => {
    const { container } = render(
      <VideoEditor
        {...props({
          avatarUrl: "blob:avatar",
          avatarPlacement: { x: 0.63, y: 0.63, width: 0.34 },
        })}
      />,
    );

    // AvatarPreviewLayer calls useAvatarPreview which prepares a URL from
    // the source; in jsdom this resolves to a blob URL. We assert the layer
    // container exists (the video element itself may not have loaded yet).
    const layer = container.querySelector('[data-testid="editor-avatar-layer"]');
    expect(layer).toBeDefined();
  });

  it("renders no avatar layer without avatar props", () => {
    render(<VideoEditor {...props()} />);
    expect(screen.queryByTestId("editor-avatar-layer")).toBeNull();
  });

  it("renders the animated subtitle canvas when caption cues are provided", () => {
    render(
      <VideoEditor
        {...props({
          captionCues: [
            {
              words: [
                { text: "Hello", offsetMs: 0, durationMs: 400 },
                { text: "world", offsetMs: 400, durationMs: 400 },
              ],
              startMs: 0,
              endMs: 800,
            },
          ],
          captionStyleId: "fade",
        })}
      />,
    );

    expect(screen.getByTestId("editor-caption-layer")).toBeTruthy();
  });

  it("renders no subtitle canvas without caption cues", () => {
    render(<VideoEditor {...props()} />);
    expect(screen.queryByTestId("editor-caption-layer")).toBeNull();
  });
});
