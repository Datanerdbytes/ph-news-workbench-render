// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorPublishTargets } from "./editor-publish-targets";

afterEach(cleanup);

function connection(overrides: Record<string, unknown> = {}) {
  return {
    connected: true,
    loading: false,
    connecting: false,
    configured: true,
    accountName: "Neural-Verse",
    onConnect: vi.fn(),
    ...overrides,
  };
}

function props(overrides: Record<string, unknown> = {}) {
  return {
    draft: "Opening line of the script.",
    storyTitle: "Headline",
    youtubeVideoPresent: true,
    firstImageUrl: null,
    hasVideo: true,
    youtube: connection(),
    instagram: connection({ accountName: "dailybuzz" }),
    busyPlatform: null,
    disabled: false,
    onPublishYouTube: vi.fn(),
    onPublishInstagram: vi.fn(),
    ...overrides,
  };
}

describe("EditorPublishTargets", () => {
  it("shows the derived YouTube title and publishes on click", () => {
    const onPublishYouTube = vi.fn();
    render(<EditorPublishTargets {...props({ onPublishYouTube })} />);

    expect(screen.getByText(/Headline/)).toBeInTheDocument();
    expect(screen.getByText(/Private/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Publish to YouTube" }));
    expect(onPublishYouTube).toHaveBeenCalledTimes(1);
  });

  it("shows the gate hint and connect action when YouTube is not connected", () => {
    const onConnect = vi.fn();
    render(
      <EditorPublishTargets
        {...props({
          youtube: connection({ connected: false, onConnect }),
        })}
      />,
    );

    expect(screen.getByText(/YouTube channel has to be connected/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Connect YouTube" }));
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("button", { name: "Publish to YouTube" }),
    ).toBeNull();
  });

  it("explains ineligibility and disables publish when no video is attached", () => {
    render(
      <EditorPublishTargets {...props({ youtubeVideoPresent: false, hasVideo: false })} />,
    );

    expect(screen.getByText(/Attach a video first/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish to YouTube" })).toBeDisabled();
  });

  it("explains the Instagram photo-only limit for video drafts with a composer link", () => {
    render(<EditorPublishTargets {...props()} />);

    expect(screen.getByText(/photos only/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /Instagram composer/ }),
    ).toHaveAttribute("href", "/instagram");
  });

  it("renders header icon buttons that publish when eligible", () => {
    const onPublishYouTube = vi.fn();
    render(
      <EditorPublishTargets
        {...props({ layout: "header", onPublishYouTube })}
      />,
    );

    expect(screen.queryByText("Also publish to")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Publish to YouTube" }));
    expect(onPublishYouTube).toHaveBeenCalledTimes(1);
  });

  it("renders header icons as connect actions when not connected", () => {
    const onConnect = vi.fn();
    render(
      <EditorPublishTargets
        {...props({
          layout: "header",
          youtube: connection({ connected: false, onConnect }),
        })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Connect YouTube" }));
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("button", { name: "Publish to YouTube" }),
    ).toBeNull();
  });

  it("keeps ineligible header icons clickable so the reason surfaces", () => {
    const onPublishYouTube = vi.fn();
    render(
      <EditorPublishTargets
        {...props({
          layout: "header",
          youtubeVideoPresent: false,
          hasVideo: false,
          onPublishYouTube,
        })}
      />,
    );

    const button = screen.getByRole("button", { name: "Publish to YouTube" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button);
    expect(onPublishYouTube).toHaveBeenCalledTimes(1);
  });

  it("renders a Facebook header icon that publishes when connected", () => {
    const onPublishFacebook = vi.fn();
    render(
      <EditorPublishTargets
        {...props({
          layout: "header",
          facebook: connection({ accountName: "The Daily Buzz" }),
          onPublishFacebook,
        })}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Publish to Facebook" }),
    );
    expect(onPublishFacebook).toHaveBeenCalledTimes(1);
  });

  it("renders the Facebook header icon as Connect when not connected", () => {
    const onConnect = vi.fn();
    render(
      <EditorPublishTargets
        {...props({
          layout: "header",
          facebook: connection({ connected: false, onConnect }),
          onPublishFacebook: vi.fn(),
        })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Connect Facebook" }));
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it("labels the Facebook header icon as a Reel for vertical short clips", () => {
    render(
      <EditorPublishTargets
        {...props({
          layout: "header",
          facebook: connection({ accountName: "The Daily Buzz" }),
          onPublishFacebook: vi.fn(),
          frameWidth: 1080,
          frameHeight: 1920,
          durationSeconds: 45,
        })}
      />,
    );

    const button = screen.getByRole("button", { name: "Publish to Facebook" });
    expect(button.title).toMatch(/Reel/);
    expect(button.title).toMatch(/The Daily Buzz/);
  });

  it("labels the Facebook header icon as a feed video for horizontal clips", () => {
    render(
      <EditorPublishTargets
        {...props({
          layout: "header",
          facebook: connection({ accountName: "The Daily Buzz" }),
          onPublishFacebook: vi.fn(),
          frameWidth: 1920,
          frameHeight: 1080,
          durationSeconds: 45,
        })}
      />,
    );

    const button = screen.getByRole("button", { name: "Publish to Facebook" });
    expect(button.title).toMatch(/Video/);
    expect(button.title).not.toMatch(/Reel/);
  });

  it("marks the Facebook header icon aria-disabled when a Reel caption is too long", () => {
    render(
      <EditorPublishTargets
        {...props({
          layout: "header",
          draft: "c".repeat(2201),
          facebook: connection(),
          onPublishFacebook: vi.fn(),
          frameWidth: 1080,
          frameHeight: 1920,
          durationSeconds: 45,
        })}
      />,
    );

    const button = screen.getByRole("button", { name: "Publish to Facebook" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button.title).toMatch(/2,200/);
  });

  it("disables the platform button while that platform is publishing", () => {
    render(<EditorPublishTargets {...props({ busyPlatform: "youtube" })} />);

    expect(screen.getByRole("button", { name: /Publish to YouTube|Publishing/ })).toBeDisabled();
  });
});
