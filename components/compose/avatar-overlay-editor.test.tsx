// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AVATAR_PLACEMENT,
  avatarPlacementPreset,
} from "@/lib/videos/composition";
import { AvatarOverlayEditor } from "./avatar-overlay-editor";

const { previewState } = vi.hoisted(() => ({
  previewState: {
    url: "blob:validated-avatar" as string | null,
    error: null as string | null,
    loading: false,
  },
}));

vi.mock("@/lib/videos/use-avatar-preview", () => ({
  useAvatarPreview: () => previewState,
}));

function props(overrides: Record<string, unknown> = {}) {
  return {
    avatarUrl: "https://storage.example/avatar.mp4",
    baseVideoUrl: null,
    images: ["data:image/jpeg;base64,photo"],
    placement: DEFAULT_AVATAR_PLACEMENT,
    onPlacementChange: vi.fn(),
    originalAudioVolume: 0.25,
    onOriginalAudioVolumeChange: vi.fn(),
    transparent: false,
    disabled: false,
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

beforeEach(() => {
  previewState.url = "blob:validated-avatar";
  previewState.error = null;
  previewState.loading = false;
});

afterEach(cleanup);

describe("AvatarOverlayEditor", () => {
  it("shows the attached photo beneath the validated avatar in a 16:9 editor", () => {
    const { container } = render(<AvatarOverlayEditor {...props()} />);

    expect(
      screen.getByAltText("Attached photo beneath the avatar").getAttribute("src"),
    ).toBe("data:image/jpeg;base64,photo");
    expect(
      container.querySelector('video[aria-hidden="true"]')?.getAttribute("src"),
    ).toBe("blob:validated-avatar");
    expect(
      screen.getByRole("button", { name: /Avatar overlay\. Use arrow keys/ }),
    ).toBeTruthy();
    expect(screen.getByText(/Overlay edits do not regenerate/)).toBeTruthy();
  });

  it("keeps the overlay wrapper transparent for alpha avatars", () => {
    render(<AvatarOverlayEditor {...props({ transparent: true })} />);

    const overlay = screen.getByRole("button", {
      name: /Avatar overlay\. Use arrow keys/,
    });
    expect(overlay.classList.contains("bg-transparent")).toBe(true);
    expect(overlay.classList.contains("bg-black")).toBe(false);
  });

  it("downloads the rendered overlay and reports render progress", () => {
    const onDownload = vi.fn().mockResolvedValue(undefined);
    render(
      <AvatarOverlayEditor
        {...props({ onDownload, downloading: true, downloadProgress: 0.42 })}
      />,
    );

    const button = screen.getByRole("button", {
      name: "Download avatar overlay",
    }) as HTMLButtonElement;
    expect(button.textContent).toContain("Rendering 42%");
    expect(button.disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Play overlay preview" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("keep this tab open");
  });

  it("invokes the overlay download handler and shows failures", () => {
    const onDownload = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <AvatarOverlayEditor {...props({ onDownload })} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Download avatar overlay" }));
    expect(onDownload).toHaveBeenCalledTimes(1);

    rerender(
      <AvatarOverlayEditor
        {...props({ onDownload, downloadError: "render failed" })}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("render failed");
  });

  it("locks placement, volume, and playback while rendering a download", () => {
    const editorProps = props({
      onDownload: vi.fn(),
      downloading: true,
      baseVideoUrl: "blob:attached-video",
    });
    render(<AvatarOverlayEditor {...editorProps} />);

    for (const button of screen.getAllByRole("button")) {
      if (button.tagName === "BUTTON") {
        expect(button).toBeDisabled();
      } else {
        expect(button).toHaveAttribute("aria-disabled", "true");
        expect(button).toHaveAttribute("tabindex", "-1");
      }
    }
    for (const slider of screen.getAllByRole("slider")) {
      expect(slider).toBeDisabled();
    }

    fireEvent.click(screen.getByRole("button", { name: "Lower left" }));
    fireEvent.keyDown(
      screen.getByRole("button", { name: /Avatar overlay\. Use arrow keys/ }),
      { key: "ArrowRight" },
    );
    fireEvent.change(screen.getByRole("slider", { name: /Avatar size/ }), {
      target: { value: "0.5" },
    });
    fireEvent.change(
      screen.getByRole("slider", { name: /Original video volume/ }),
      { target: { value: "0.4" } },
    );
    expect(editorProps.onPlacementChange).not.toHaveBeenCalled();
    expect(editorProps.onOriginalAudioVolumeChange).not.toHaveBeenCalled();
  });

  it("cancels an active drag when rendering starts", () => {
    const editorProps = props({ onDownload: vi.fn() });
    const { rerender } = render(<AvatarOverlayEditor {...editorProps} />);
    const overlay = screen.getByRole("button", {
      name: /Avatar overlay\. Use arrow keys/,
    });
    const preview = overlay.parentElement?.parentElement;
    if (!preview) throw new Error("Missing preview");

    fireEvent.pointerDown(overlay, {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    rerender(<AvatarOverlayEditor {...editorProps} downloading />);

    expect(HTMLElement.prototype.releasePointerCapture).toHaveBeenCalledWith(1);
    fireEvent.pointerMove(preview, {
      pointerId: 1,
      clientX: 200,
      clientY: 150,
    });
    expect(editorProps.onPlacementChange).not.toHaveBeenCalled();
  });

  it("shows a single alert when preview and download errors coexist", () => {
    previewState.error = "The avatar preview could not be loaded.";
    render(
      <AvatarOverlayEditor {...props({ downloadError: "Download failed." })} />,
    );

    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The avatar preview could not be loaded.",
    );
  });

  it("plays avatar audio and ducks the attached video until the avatar ends", async () => {
    const { container } = render(
      <AvatarOverlayEditor {...props({ baseVideoUrl: "blob:attached-video" })} />,
    );
    const avatar = container.querySelector(
      'video[aria-hidden="true"]',
    ) as HTMLVideoElement;
    const base = screen.getByLabelText(
      "Attached video beneath the avatar",
    ) as HTMLVideoElement;
    if (!avatar) throw new Error("Missing avatar preview");

    fireEvent.click(screen.getByRole("button", { name: "Play overlay preview" }));

    await waitFor(() => {
      expect(avatar.muted).toBe(false);
      expect(base.muted).toBe(false);
      expect(base.volume).toBe(0.25);
    });

    Object.defineProperty(avatar, "ended", { configurable: true, value: true });
    fireEvent.ended(avatar);

    await waitFor(() => expect(base.volume).toBe(1));
  });

  it("keeps avatar speech audible when the attached video is muted", async () => {
    render(
      <AvatarOverlayEditor
        {...props({ baseVideoUrl: "blob:attached-video", muteOriginalAudio: true })}
      />,
    );
    const avatar = document.querySelector('video[aria-hidden="true"]') as HTMLVideoElement;
    const base = screen.getByLabelText("Attached video beneath the avatar") as HTMLVideoElement;

    fireEvent.click(screen.getByRole("button", { name: "Play overlay preview" }));

    await waitFor(() => {
      expect(base.volume).toBe(0);
      expect(avatar.muted).toBe(false);
    });
    Object.defineProperty(avatar, "ended", { configurable: true, value: true });
    fireEvent.ended(avatar);
    await waitFor(() => expect(base.volume).toBe(0));
    expect(screen.queryByLabelText(/Original video volume/)).toBeNull();
  });

  it("keeps avatar audio enabled for a photo attachment", () => {
    const { container } = render(<AvatarOverlayEditor {...props()} />);
    const avatar = container.querySelector(
      'video[aria-hidden="true"]',
    ) as HTMLVideoElement;

    expect(avatar.muted).toBe(false);
    expect(screen.getByText(/Preview includes the avatar's audio/)).toBeTruthy();
  });

  it("disables playback and surfaces an error when avatar validation fails", () => {
    previewState.url = null;
    previewState.error = "The avatar video source is not supported.";
    const { container } = render(<AvatarOverlayEditor {...props()} />);

    expect(screen.getByRole("alert").textContent).toContain(
      "The avatar video source is not supported.",
    );
    expect(container.querySelector('video[aria-hidden="true"]')).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Play overlay preview" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("applies presets and fine movement without requiring a drag", () => {
    const editorProps = props();
    render(<AvatarOverlayEditor {...editorProps} />);

    fireEvent.click(screen.getByRole("button", { name: "Lower left" }));
    expect(editorProps.onPlacementChange).toHaveBeenLastCalledWith(
      avatarPlacementPreset("lower-left", 16 / 9),
    );
    expect(
      screen.getByRole("button", { name: "Lower left" }).getAttribute("aria-pressed"),
    ).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Move avatar right" }));
    expect(editorProps.onPlacementChange).toHaveBeenLastCalledWith({
      ...DEFAULT_AVATAR_PLACEMENT,
      x: 0.65,
    });
  });

  it("supports keyboard movement, resizing, and reset", () => {
    const editorProps = props();
    render(<AvatarOverlayEditor {...editorProps} />);
    const overlay = screen.getByRole("button", {
      name: /Avatar overlay\. Use arrow keys/,
    });

    fireEvent.keyDown(overlay, { key: "ArrowRight" });
    expect(editorProps.onPlacementChange).toHaveBeenLastCalledWith({
      ...DEFAULT_AVATAR_PLACEMENT,
      x: 0.64,
    });

    fireEvent.keyDown(overlay, { key: "ArrowUp", shiftKey: true });
    expect(editorProps.onPlacementChange).toHaveBeenLastCalledWith({
      ...DEFAULT_AVATAR_PLACEMENT,
      y: 0.58,
    });

    fireEvent.keyDown(overlay, { key: "+" });
    const resized = editorProps.onPlacementChange.mock.calls.at(-1)?.[0];
    expect(resized?.width).toBeCloseTo(0.36);
    expect(resized?.x).toBe(DEFAULT_AVATAR_PLACEMENT.x);
    expect(resized?.y).toBe(DEFAULT_AVATAR_PLACEMENT.y);

    fireEvent.keyDown(overlay, { key: "Home" });
    expect(editorProps.onPlacementChange).toHaveBeenLastCalledWith(
      avatarPlacementPreset("lower-right", 16 / 9),
    );
  });

  it("moves and resizes from pointer input", () => {
    const editorProps = props();
    render(<AvatarOverlayEditor {...editorProps} />);
    const overlay = screen.getByRole("button", {
      name: /Avatar overlay\. Use arrow keys/,
    });
    const preview = overlay.parentElement?.parentElement;
    if (!preview) throw new Error("Missing preview");
    vi.spyOn(preview, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 1000,
      bottom: 500,
      width: 1000,
      height: 500,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(overlay, {
      button: 0,
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(preview, {
      pointerId: 1,
      clientX: 200,
      clientY: 150,
    });
    const moved = editorProps.onPlacementChange.mock.calls.at(-1)?.[0];
    expect(moved?.x).toBeCloseTo(0.66);
    expect(moved?.y).toBeCloseTo(0.66);
    expect(moved?.width).toBe(DEFAULT_AVATAR_PLACEMENT.width);
    fireEvent.pointerUp(preview, { pointerId: 1 });

    const resize = screen.getByRole("button", { name: "Resize avatar overlay" });
    fireEvent.pointerDown(resize, {
      button: 0,
      pointerId: 2,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(preview, {
      pointerId: 2,
      clientX: 200,
      clientY: 150,
    });
    const resized = editorProps.onPlacementChange.mock.calls.at(-1)?.[0];
    expect(resized?.x).toBeCloseTo(0.56);
    expect(resized?.y).toBeCloseTo(0.56);
    expect(resized?.width).toBeCloseTo(0.44);
  });

  it("wires size and original-audio controls", () => {
    const editorProps = props({ baseVideoUrl: "blob:attached-video" });
    render(<AvatarOverlayEditor {...editorProps} />);

    fireEvent.change(screen.getByRole("slider", { name: /Avatar size/ }), {
      target: { value: "0.5" },
    });
    expect(editorProps.onPlacementChange).toHaveBeenLastCalledWith({
      x: 0.5,
      y: 0.5,
      width: 0.5,
    });

    fireEvent.change(
      screen.getByRole("slider", { name: /Original video volume/ }),
      { target: { value: "0.4" } },
    );
    expect(editorProps.onOriginalAudioVolumeChange).toHaveBeenCalledWith(0.4);
    expect(
      screen.getByLabelText("Attached video beneath the avatar").getAttribute("src"),
    ).toBe("blob:attached-video");
  });

  it("disables every editing control while the composer is locked", () => {
    render(<AvatarOverlayEditor {...props({ disabled: true })} />);

    for (const button of screen.getAllByRole("button")) {
      if (button.tagName === "BUTTON") {
        expect((button as HTMLButtonElement).disabled).toBe(true);
      } else {
        expect(button.getAttribute("aria-disabled")).toBe("true");
      }
    }
    for (const slider of screen.getAllByRole("slider")) {
      expect((slider as HTMLInputElement).disabled).toBe(true);
    }
  });
});
