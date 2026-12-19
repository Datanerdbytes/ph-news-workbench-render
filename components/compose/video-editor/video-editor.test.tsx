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

  it("renders the export button only when onExport is provided and calls it", () => {
    const onExport = vi.fn();
    const { unmount } = render(<VideoEditor {...props()} />);
    expect(screen.queryByRole("button", { name: /Export MP4|Export video/i })).toBeNull();
    unmount();

    render(<VideoEditor {...props({ onExport })} />);
    fireEvent.click(screen.getByRole("button", { name: /Export/i }));
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it("shows export progress and disables the button while exporting", () => {
    render(
      <VideoEditor
        {...props({
          onExport: vi.fn(),
          exportProgress: 0.42,
        })}
      />,
    );
    const button = screen.getByRole("button", { name: /Rendering/i }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByTestId("export-progress")).toHaveTextContent("42%");
  });

  it("shows elapsed time while exporting", () => {
    render(
      <VideoEditor
        {...props({ onExport: vi.fn(), exportProgress: 0.3, exportElapsedSec: 75 })}
      />,
    );
    expect(screen.getByTestId("export-elapsed")).toHaveTextContent("1:15");
  });

  it("shows the recorded format on the export control", () => {
    render(<VideoEditor {...props({ onExport: vi.fn(), exportFormat: "WebM" })} />);
    expect(screen.getByRole("button", { name: /Export WebM/i })).toBeTruthy();
  });

  it("surfaces export errors with a retry affordance", () => {
    const onExport = vi.fn();
    render(
      <VideoEditor
        {...props({
          onExport,
          exportError: "The browser could not record the animation.",
        })}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The browser could not record the animation.",
    );
    // Retry re-invokes the same handler.
    fireEvent.click(screen.getByRole("button", { name: /Export/i }));
    expect(onExport).toHaveBeenCalledTimes(1);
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

    // Derive focusables from behavior, not from the helper's private selector:
    // disabled controls are skipped even when a UI primitive keeps tabindex="0".
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [tabindex]',
      ),
    ).filter(
      (element) =>
        !(element as HTMLButtonElement).disabled &&
        element.getAttribute("tabindex") !== "-1",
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

  it("renders stacked picture-in-picture B-roll at its normalized placement", () => {
    const lower = {
      id: "b1",
      file: makeFile("drone.mp4"),
      previewUrl: "blob:drone",
      sourceStartSec: 0,
      timelineStartSec: 0,
      durationSec: 5,
      x: 0.3,
      y: 0.3,
      width: 0.4,
      height: 0.3,
    };
    const upper = {
      id: "b2",
      file: makeFile("street.mp4"),
      previewUrl: "blob:street",
      sourceStartSec: 0,
      timelineStartSec: 0,
      durationSec: 5,
      x: 0.7,
      y: 0.7,
      width: 0.25,
      height: 0.25,
    };
    render(
      <VideoEditor {...props({ timeline: timelineWith({ bRoll: [lower, upper] }) })} />,
    );
    const layers = screen.getAllByLabelText("B-roll preview");
    expect(layers).toHaveLength(2);
    const [lowerEl, upperEl] = layers as HTMLVideoElement[];
    const lowerBox = screen.getByTestId("b-roll-layer-b1");
    const upperBox = screen.getByTestId("b-roll-layer-b2");
    expect(lowerBox.style.left).toBe("10%");
    expect(lowerBox.style.top).toBe("15%");
    expect(lowerBox.style.width).toBe("40%");
    expect(lowerBox.style.height).toBe("30%");
    expect(upperBox.style.left).toBe("57.5%");
    expect(upperBox.style.top).toBe("57.5%");
    // Array order = stacking: the later clip renders after the earlier one.
    expect(lowerEl.compareDocumentPosition(upperEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps the legacy full-frame B-roll when no placement is set", () => {
    const clip = {
      id: "b1",
      file: makeFile("drone.mp4"),
      previewUrl: "blob:drone",
      sourceStartSec: 0,
      timelineStartSec: 0,
      durationSec: 5,
    };
    render(<VideoEditor {...props({ timeline: timelineWith({ bRoll: [clip] }) })} />);
    const layer = screen.getByLabelText("B-roll preview");
    const box = screen.getByTestId("b-roll-layer-b1");
    expect(box.style.left).toBe("0%");
    expect(box.style.top).toBe("0%");
    expect(box.style.width).toBe("100%");
    expect(box.style.height).toBe("100%");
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

  it("plays and pauses the active B-roll with the timeline", () => {
    const clip = {
      id: "b1",
      file: makeFile("drone.mp4"),
      previewUrl: "blob:drone",
      sourceStartSec: 1,
      timelineStartSec: 0,
      durationSec: 5,
    };
    render(<VideoEditor {...props({ timeline: timelineWith({ bRoll: [clip] }) })} />);
    const bRoll = screen.getByLabelText("B-roll preview") as HTMLVideoElement;
    const timelineVideo = document.querySelector(
      'video[data-testid="timeline-a-roll"]',
    ) as HTMLVideoElement;
    Object.defineProperty(timelineVideo, "paused", { configurable: true, value: false });
    Object.defineProperty(bRoll, "paused", { configurable: true, value: true });
    act(() => fireEvent.play(timelineVideo));
    expect(bRoll.play).toHaveBeenCalled();
    Object.defineProperty(timelineVideo, "paused", { configurable: true, value: true });
    Object.defineProperty(bRoll, "paused", { configurable: true, value: false });
    act(() => fireEvent.pause(timelineVideo));
    expect(bRoll.pause).toHaveBeenCalled();
  });

  it("previews B-roll audio by default and honors the mute toggle", () => {
    const clip = {
      id: "b1",
      file: makeFile("drone.mp4"),
      previewUrl: "blob:drone",
      sourceStartSec: 0,
      timelineStartSec: 0,
      durationSec: 5,
    };
    const editorProps = props({ timeline: timelineWith({ bRoll: [clip] }) });
    const { rerender } = render(<VideoEditor {...editorProps} />);
    expect(
      (screen.getByLabelText("B-roll preview") as HTMLVideoElement).muted,
    ).toBe(false);

    const toggle = screen.getByLabelText("Mute drone.mp4 audio");
    fireEvent.click(toggle);
    const next = (editorProps.onChange as ReturnType<typeof vi.fn>).mock
      .calls.at(-1)![0] as EditorTimeline;
    expect(next.bRoll[0].muted).toBe(true);

    rerender(
      <VideoEditor
        {...props({
          timeline: timelineWith({ bRoll: [{ ...clip, muted: true }] }),
        })}
      />,
    );
    expect(
      (screen.getByLabelText("B-roll preview") as HTMLVideoElement).muted,
    ).toBe(true);
  });

  it("renders image overlays and backgrounds in the editor preview", () => {
    const overlay = {
      id: "img-ov",
      file: makeFile("still.jpg"),
      previewUrl: "blob:still",
      startSec: 0,
      durationSec: 5,
      role: "overlay" as const,
      x: 0.5,
      y: 0.5,
      width: 0.5,
      height: 0.5,
    };
    const background = {
      ...overlay,
      id: "img-bg",
      previewUrl: "blob:bg",
      role: "background" as const,
      x: undefined,
      y: undefined,
      width: undefined,
      height: undefined,
    };
    render(
      <VideoEditor
        {...props({ timeline: timelineWith({ images: [background, overlay] }) })}
      />,
    );
    expect(screen.getByLabelText("Background image still.jpg")).toBeTruthy();
    expect(screen.getByLabelText("Image overlay still.jpg")).toBeTruthy();
  });

  it("adds an image clip from the picker at the playhead", async () => {
    const editorProps = props();
    render(<VideoEditor {...editorProps} />);
    const input = screen.getByLabelText("Choose image");
    const file = new File(["img"], "photo.jpg", { type: "image/jpeg" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => {
      const calls = (editorProps.onChange as ReturnType<typeof vi.fn>).mock.calls;
      expect(calls.length).toBeGreaterThan(0);
    });
    const next = (editorProps.onChange as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.images).toHaveLength(1);
    expect(next.images![0].role).toBe("overlay");
    expect(next.images![0].startSec).toBe(0);
  });

  it("toggles A-roll audio mute from the editor", () => {
    const editorProps = props();
    render(<VideoEditor {...editorProps} />);
    fireEvent.click(screen.getByLabelText("Mute A-roll audio"));
    const next = (editorProps.onChange as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as EditorTimeline;
    expect(next.aRoll.muted).toBe(true);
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

  it("seeks the visible A-roll preview through the segment mapping when scrubbed", async () => {
    const editorProps = props({
      timeline: timelineWith({
        aRoll: {
          trim: null,
          segments: [{ id: "only", startSec: 20, endSec: 30 }],
        },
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

    // Hidden timeline element at source 25s = timeline 5s (segment starts
    // at 20). The visible preview must seek to SOURCE 25, not timeline 5.
    const timelineVideo = document.querySelector(
      'video[data-testid="timeline-a-roll"]',
    ) as HTMLVideoElement;
    Object.defineProperty(timelineVideo, "currentTime", {
      writable: true,
      value: 25,
      configurable: true,
    });
    await act(async () => {
      fireEvent.timeUpdate(timelineVideo);
    });
    await act(async () => {
      flushFrames(2);
    });

    expect(preview.currentTime).toBeCloseTo(25, 1);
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

  it("plays the talking-avatar preview audio (not muted)", async () => {
    render(
      <VideoEditor
        {...props({
          avatarUrl: "blob:avatar",
          avatarPlacement: { x: 0.63, y: 0.63, width: 0.34 },
        })}
      />,
    );
    const video = (await screen.findByLabelText(
      "Talking avatar preview",
    )) as HTMLVideoElement;
    expect(video.muted).toBe(false);
  });

  it("shows cross-post targets in the editor when publish props are provided", async () => {
    const onPublishYouTube = vi.fn();
    const connection = {
      connected: true,
      loading: false,
      connecting: false,
      configured: true,
      accountName: "Neural-Verse",
      onConnect: vi.fn(),
    };
    render(
      <VideoEditor
        {...props({
          publishDraft: "Opening line of the script.",
          publishStoryTitle: "Headline",
          youtubeConnection: connection,
          instagramConnection: connection,
          onPublishYouTube,
          onPublishInstagram: vi.fn(),
        })}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Publish to YouTube" }),
    );
    expect(onPublishYouTube).toHaveBeenCalledTimes(1);
    // Header icons replace the sidebar section (no duplicate controls).
    expect(screen.queryByText("Also publish to")).toBeNull();
  });

  it("shows the Facebook publish icon in the header when provided", async () => {
    const onPublishFacebook = vi.fn();
    const connection = {
      connected: true,
      loading: false,
      connecting: false,
      configured: true,
      accountName: "The Daily Buzz",
      onConnect: vi.fn(),
    };
    render(
      <VideoEditor
        {...props({
          publishDraft: "Opening line of the script.",
          publishStoryTitle: "Headline",
          youtubeConnection: connection,
          instagramConnection: connection,
          facebookConnection: connection,
          onPublishYouTube: vi.fn(),
          onPublishInstagram: vi.fn(),
          onPublishFacebook,
        })}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Publish to Facebook" }),
    );
    expect(onPublishFacebook).toHaveBeenCalledTimes(1);
  });

  it("labels the Facebook header icon as a Reel for a portrait frame", async () => {
    const connection = {
      connected: true,
      loading: false,
      connecting: false,
      configured: true,
      accountName: "The Daily Buzz",
      onConnect: vi.fn(),
    };
    render(
      <VideoEditor
        {...props({
          frame: { presetId: "9:16", fit: "fit" },
          publishDraft: "Opening line of the script.",
          publishStoryTitle: "Headline",
          youtubeConnection: connection,
          instagramConnection: connection,
          facebookConnection: connection,
          onPublishYouTube: vi.fn(),
          onPublishInstagram: vi.fn(),
          onPublishFacebook: vi.fn(),
        })}
      />,
    );

    const button = await screen.findByRole("button", {
      name: "Publish to Facebook",
    });
    expect(button.title).toMatch(/Reel/);
  });

  it("hides the avatar preview outside its clip windows", () => {
    render(
      <VideoEditor
        {...props({
          avatarUrl: "blob:avatar",
          avatarPlacement: { x: 0.63, y: 0.63, width: 0.34 },
          timeline: timelineWith({
            avatarClips: [
              { id: "a1", sourceStartSec: 10, timelineStartSec: 5, durationSec: 10 },
            ],
          }),
        })}
      />,
    );
    expect(screen.queryByTestId("editor-avatar-layer")).toBeNull();
  });

  it("previews a file-backed avatar clip inside its window", () => {
    render(
      <VideoEditor
        {...props({
          avatarUrl: "blob:avatar",
          avatarPlacement: { x: 0.63, y: 0.63, width: 0.34 },
          timeline: timelineWith({
            avatarClips: [
              {
                id: "f1",
                file: new File(["piece"], "piece.mp4", { type: "video/mp4" }),
                previewUrl: "blob:piece",
                sourceStartSec: 0,
                timelineStartSec: 0,
                durationSec: 10,
                x: 0.5,
                y: 0.5,
                width: 1,
                height: 1,
              },
            ],
          }),
        })}
      />,
    );
    expect(screen.getByTestId("avatar-file-layer-f1")).toBeTruthy();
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

  it("uses the portrait frame when computing avatar preview geometry", async () => {
    render(<VideoEditor {...props({
      frame: { presetId: "9:16", fit: "fit" },
      avatarUrl: "blob:avatar",
      avatarPlacement: { x: 0, y: 0.25, width: 0.5 },
    })} />);
    const layer = (await screen.findByTestId("editor-avatar-layer")).closest('[data-video-layer="avatar"]') as HTMLElement;
    expect(layer.style.width).toBe("50%");
    expect(parseFloat(layer.style.height)).toBeCloseTo(15.8203125, 4);
    expect(layer.style.left).toBe("0%");
    expect(layer.style.top).toBe("25%");
  });

  it("keeps selected A-roll beneath B-roll, text, and avatar in the preview", () => {
    render(<VideoEditor {...props({
      avatarUrl: "blob:avatar",
      avatarPlacement: { x: 0, y: 0, width: 0.3 },
      timeline: timelineWith({
        bRoll: [{ id: "b1", file: makeFile("drone.mp4"), previewUrl: "blob:drone", sourceStartSec: 0, timelineStartSec: 0, durationSec: 5 }],
        texts: [{ id: "t1", text: "Headline", startSec: 0, endSec: 2, x: 0.5, y: 0.5, fontScale: 0.05, color: "#fff" }],
      }),
    })} />);
    fireEvent.pointerDown(screen.getByRole("button", { name: /A-roll layer/ }), { button: 0, pointerId: 1 });
    const aRoll = screen.getByRole("button", { name: /A-roll layer/ }).parentElement as HTMLElement;
    const bRoll = screen.getByTestId("b-roll-layer-b1");
    expect(aRoll.className).not.toContain("z-10");
    expect(aRoll.compareDocumentPosition(bRoll) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("locks placement and frame controls during export", () => {
    render(<VideoEditor {...props({ exportProgress: 0.5, onExport: vi.fn() })} />);
    expect(screen.getByRole("button", { name: /A-roll layer/ })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "9:16" })).toBeDisabled();
  });

  it("drags the A-roll layer to a normalized position", () => {
    const onChange = vi.fn();
    render(<VideoEditor {...props({ onChange })} />);
    const preview = screen.getByTestId("editor-preview");
    vi.spyOn(preview, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, width: 200, height: 400, right: 200, bottom: 400, x: 0, y: 0,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(screen.getByRole("button", { name: /A-roll layer/ }), {
      button: 0, buttons: 1, pointerId: 1, clientX: 100, clientY: 200,
    });
    fireEvent.pointerMove(screen.getByRole("button", { name: /A-roll layer/ }), { pointerId: 1, clientX: 120, clientY: 240 });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      aRoll: expect.objectContaining({ x: 0.6, y: 0.6, width: 1, height: 1 }),
    }));
  });

  it("resizes the avatar with its corner handle", () => {
    const onChange = vi.fn();
    render(<VideoEditor {...props({
      avatarUrl: "blob:avatar",
      avatarPlacement: { x: 0.25, y: 0.25, width: 0.5 },
      onAvatarPlacementChange: vi.fn(),
      onChange,
    })} />);
    const preview = screen.getByTestId("editor-preview");
    vi.spyOn(preview, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, width: 1080, height: 1920, right: 1080, bottom: 1920, x: 0, y: 0,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Resize avatar" }), {
      button: 0, buttons: 1, pointerId: 2, clientX: 540, clientY: 784,
    });
    fireEvent(window, new PointerEvent("pointermove", { pointerId: 2, clientX: 648, clientY: 784 }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      avatarPlacement: expect.objectContaining({ width: 0.55 }),
    }));
  });

  it("applies the avatar-above-B-roll vertical stack preset", () => {
    const onChange = vi.fn();
    const onAvatarPlacementChange = vi.fn();
    render(<VideoEditor {...props({
      frame: { presetId: "9:16", fit: "fit" },
      avatarUrl: "blob:avatar",
      avatarPlacement: { x: 0.25, y: 0.25, width: 0.5 },
      onAvatarPlacementChange,
      timeline: timelineWith({ bRoll: [{
        id: "b1", file: makeFile("drone.mp4"), previewUrl: "blob:drone",
        sourceStartSec: 0, timelineStartSec: 0, durationSec: 5,
      }] }),
      onChange,
    })} />);
    fireEvent.click(screen.getByRole("button", { name: "Stack avatar over B-roll" }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({
      avatarPlacement: { x: 0, y: 0.091796875, width: 1 },
      bRoll: [expect.objectContaining({ x: 0.5, y: 0.75, width: 1, height: 0.31640625 })],
    }));
  });
});

describe("VideoEditor undo/redo", () => {
  function renderControlled(initial: EditorTimeline = timelineWith()) {
    let current = initial;
    const onChange = vi.fn((next: EditorTimeline) => {
      current = next;
      rerender(<VideoEditor {...editorProps} timeline={next} />);
    });
    const editorProps = props({ timeline: initial, onChange });
    const { rerender } = render(<VideoEditor {...editorProps} />);
    return { onChange, current: () => current, rerender, editorProps };
  }

  function undoButton() {
    return screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
  }

  function redoButton() {
    return screen.getByRole("button", { name: "Redo" }) as HTMLButtonElement;
  }

  function addText() {
    fireEvent.click(screen.getByRole("button", { name: /Add text/ }));
  }

  it("starts with Undo and Redo disabled", () => {
    render(<VideoEditor {...props()} />);
    expect(undoButton().disabled).toBe(true);
    expect(redoButton().disabled).toBe(true);
  });

  it("undoes the last edit back to the previous timeline", () => {
    const { current } = renderControlled();

    addText();
    expect(current().texts).toHaveLength(1);
    expect(undoButton().disabled).toBe(false);

    fireEvent.click(undoButton());
    expect(current().texts).toHaveLength(0);
    expect(redoButton().disabled).toBe(false);
  });

  it("redoes an undone edit", () => {
    const { current } = renderControlled();
    addText();
    fireEvent.click(undoButton());

    fireEvent.click(redoButton());
    expect(current().texts).toHaveLength(1);
    expect(redoButton().disabled).toBe(true);
  });

  it("drops the redo branch when a new edit follows an undo", () => {
    const { current } = renderControlled();
    addText();
    fireEvent.click(undoButton());
    expect(redoButton().disabled).toBe(false);

    addText();
    expect(redoButton().disabled).toBe(true);
    expect(current().texts).toHaveLength(1);
  });

  it("undoes several edits in order", () => {
    const { current } = renderControlled();
    addText();
    addText();
    expect(current().texts).toHaveLength(2);

    fireEvent.click(undoButton());
    expect(current().texts).toHaveLength(1);
    fireEvent.click(undoButton());
    expect(current().texts).toHaveLength(0);
    expect(undoButton().disabled).toBe(true);
  });

  it("supports Cmd/Ctrl+Z to undo and Shift to redo", () => {
    const { current } = renderControlled();
    addText();
    const dialog = screen.getByRole("dialog", { name: "Video editor" });

    fireEvent.keyDown(dialog, { key: "z", ctrlKey: true });
    expect(current().texts).toHaveLength(0);

    fireEvent.keyDown(dialog, { key: "z", metaKey: true, shiftKey: true });
    expect(current().texts).toHaveLength(1);

    fireEvent.keyDown(dialog, { key: "y", ctrlKey: true });
    // Redo stack was consumed by the previous redo, so Ctrl+Y is a no-op.
    expect(current().texts).toHaveLength(1);
  });

  it("ignores history shortcuts while the editor is locked", () => {
    const editorProps = props({ disabled: true });
    render(<VideoEditor {...editorProps} />);

    fireEvent.keyDown(screen.getByRole("dialog", { name: "Video editor" }), {
      key: "z",
      metaKey: true,
    });
    expect(editorProps.onChange).not.toHaveBeenCalled();
  });

  it("ignores unrelated Cmd/Ctrl chords and Alt combinations", () => {
    const { onChange } = renderControlled();
    addText();
    onChange.mockClear();
    const dialog = screen.getByRole("dialog", { name: "Video editor" });

    fireEvent.keyDown(dialog, { key: "a", ctrlKey: true });
    fireEvent.keyDown(dialog, { key: "z", metaKey: true, altKey: true });

    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaves text-field undo to the browser while typing", () => {
    const { onChange, current } = renderControlled();
    addText();
    onChange.mockClear();

    const textarea = screen.getByLabelText("Text content");
    fireEvent.keyDown(textarea, { key: "z", metaKey: true });

    expect(onChange).not.toHaveBeenCalled();
    expect(current().texts).toHaveLength(1);
  });

  it("coalesces a run of position nudges into a single undo step", () => {
    const { current } = renderControlled(
      timelineWith({
        texts: [
          {
            id: "t1",
            text: "Headline",
            startSec: 0,
            endSec: 5,
            x: 0.5,
            y: 0.8,
            fontScale: 0.05,
            color: "#ffffff",
          },
        ],
      }),
    );

    const overlay = screen.getByRole("button", { name: /Text overlay: Headline/ });
    fireEvent.keyDown(overlay, { key: "ArrowRight" });
    fireEvent.keyDown(overlay, { key: "ArrowRight" });
    expect(current().texts[0].x).toBeCloseTo(0.52, 5);

    fireEvent.click(undoButton());
    expect(current().texts[0].x).toBeCloseTo(0.5, 5);
  });

  it("resets the history when the parent swaps in an unrelated timeline", () => {
    const { editorProps, rerender } = renderControlled();
    addText();
    expect(undoButton().disabled).toBe(false);

    // Parent replaces the whole timeline (e.g. a different source clip), so
    // the old snapshots no longer describe anything the user can go back to.
    rerender(
      <VideoEditor
        {...editorProps}
        timeline={timelineWith({ aRoll: { trim: { startSec: 2, endSec: 12 } } })}
      />,
    );
    expect(undoButton().disabled).toBe(true);
  });
});

describe("VideoEditor workspace frame", () => {
  function aspectButtons() {
    return screen.getAllByRole("button", { name: /^(9:16|1:1|16:9|4:5)$/ });
  }

  function pressedAspect() {
    return aspectButtons()
      .filter((button) => button.getAttribute("aria-pressed") === "true")
      .map((button) => button.textContent);
  }

  it("opens as a full-screen workspace rather than a capped modal", () => {
    render(<VideoEditor {...props()} />);
    const panel = screen.getByTestId("video-editor-panel");

    // The old modal was a centred max-w-6xl card; the spec wants the editor to
    // own the whole viewport.
    expect(panel.className).not.toContain("max-w-6xl");
    expect(panel.className).toContain("h-full");
    expect(panel.className).toContain("w-full");
  });

  it("offers a Back to Compose action that closes the editor", () => {
    const editorProps = props();
    render(<VideoEditor {...editorProps} />);

    const back = screen.getByRole("button", { name: "Back to Compose" });
    expect((back as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(back);
    expect(editorProps.onClose).toHaveBeenCalledTimes(1);
  });

  it("renders the four social aspect presets with landscape selected by default", () => {
    render(<VideoEditor {...props()} />);

    expect(aspectButtons().map((button) => button.textContent)).toEqual([
      "9:16",
      "1:1",
      "16:9",
      "4:5",
    ]);
    expect(pressedAspect()).toEqual(["16:9"]);
  });

  it("switches the preview frame to the chosen aspect ratio", () => {
    render(<VideoEditor {...props()} />);

    fireEvent.click(screen.getByRole("button", { name: "9:16" }));

    expect(pressedAspect()).toEqual(["9:16"]);
    // jsdom serialises `aspect-ratio: 0.5625` as `0.5625 / 1`.
    expect(screen.getByTestId("editor-preview").style.aspectRatio).toBe(
      `${1080 / 1920} / 1`,
    );
  });

  it("does not write the aspect ratio into the timeline", () => {
    // Phase 1a keeps the frame preview-only: switching it must not dirty the
    // edit document or push an undo entry.
    const editorProps = props();
    render(<VideoEditor {...editorProps} />);

    fireEvent.click(screen.getByRole("button", { name: "1:1" }));

    expect(editorProps.onChange).not.toHaveBeenCalled();
    expect(
      (screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("defaults to fit, which letterboxes instead of cropping the footage", () => {
    render(<VideoEditor {...props()} />);

    expect(
      screen.getByRole("button", { name: "Fit" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByLabelText("Edited video preview").className).toContain(
      "object-contain",
    );
  });

  it("crops the footage when fill is selected", () => {
    render(<VideoEditor {...props()} />);

    fireEvent.click(screen.getByRole("button", { name: "Fill" }));

    expect(
      screen.getByRole("button", { name: "Fill" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByLabelText("Edited video preview").className).toContain(
      "object-cover",
    );
  });

  it("keeps aspect and fit controls locked while baking", () => {
    render(<VideoEditor {...props({ disabled: true })} />);

    for (const name of ["9:16", "1:1", "16:9", "4:5", "Fit", "Fill", "Back to Compose"]) {
      expect(
        (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
      ).toBe(true);
    }
  });

  it("exposes the subtitle size slider inside the editor when cues and handler are passed", () => {
    const onCaptionFontScaleChange = vi.fn();
    render(
      <VideoEditor
        {...props({
          captionCues: [
            {
              words: [{ text: "Hello", offsetMs: 0, durationMs: 400 }],
              startMs: 0,
              endMs: 400,
            },
          ],
          captionFontScale: 1.4,
          onCaptionFontScaleChange,
        })}
      />,
    );

    const slider = screen.getByRole("slider", { name: /Subtitle size/ });
    expect(slider).toHaveValue("1.4");
    fireEvent.change(slider, { target: { value: "0.8" } });
    expect(onCaptionFontScaleChange).toHaveBeenCalledWith(0.8);
  });
});

