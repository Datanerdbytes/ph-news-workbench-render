import { describe, expect, it } from "vitest";
import {
  buildFacebookEditorPayload,
  buildInstagramEditorPayload,
  buildYouTubeEditorPayload,
} from "./editor-targets";

describe("buildYouTubeEditorPayload", () => {
  it("derives the title from the story headline and defaults to private", () => {
    const result = buildYouTubeEditorPayload({
      draft: "First line of the script.\nSecond paragraph.",
      storyTitle: "A very good headline",
      videoUrl: "local-staged://compose/clip.mp4-abc",
    });

    expect(result).toEqual({
      eligible: true,
      payload: {
        title: "A very good headline",
        description: "First line of the script.\nSecond paragraph.",
        privacyStatus: "private",
        madeForKids: false,
        format: "longform",
        videoUrl: "local-staged://compose/clip.mp4-abc",
      },
    });
  });

  it("falls back to the first draft line when there is no story title", () => {
    const result = buildYouTubeEditorPayload({
      draft: "\n\n  Opening line here  \nRest.",
      storyTitle: null,
      videoUrl: "https://staged.example/clip.mp4",
    });

    expect(result.eligible && result.payload.title).toBe("Opening line here");
  });

  it("falls back to the first line when the story title exceeds 100 chars", () => {
    const result = buildYouTubeEditorPayload({
      draft: "Short opening line.\nBody.",
      storyTitle: "x".repeat(101),
      videoUrl: "https://staged.example/clip.mp4",
    });

    expect(result.eligible && result.payload.title).toBe("Short opening line.");
  });

  it("derives Shorts format for vertical videos within the limit", () => {
    const result = buildYouTubeEditorPayload({
      draft: "Hook.",
      storyTitle: "Vertical clip",
      videoUrl: "local-staged://compose/clip.mp4-abc",
      frameWidth: 1080,
      frameHeight: 1920,
      durationSeconds: 60,
    });

    expect(result.eligible && result.payload.format).toBe("short");
  });

  it("keeps long-form for vertical videos over the Shorts limit", () => {
    const result = buildYouTubeEditorPayload({
      draft: "Hook.",
      storyTitle: "Long vertical clip",
      videoUrl: "local-staged://compose/clip.mp4-abc",
      frameWidth: 1080,
      frameHeight: 1920,
      durationSeconds: 181,
    });

    expect(result.eligible && result.payload.format).toBe("longform");
  });

  it("keeps long-form for horizontal videos", () => {
    const result = buildYouTubeEditorPayload({
      draft: "Hook.",
      storyTitle: "Wide clip",
      videoUrl: "local-staged://compose/clip.mp4-abc",
      frameWidth: 1920,
      frameHeight: 1080,
      durationSeconds: 60,
    });

    expect(result.eligible && result.payload.format).toBe("longform");
  });

  it("is ineligible without a video", () => {
    const result = buildYouTubeEditorPayload({
      draft: "Some text.",
      storyTitle: "Some title",
      videoUrl: null,
    });

    expect(result.eligible).toBe(false);
    if (!result.eligible) expect(result.reason).toMatch(/video/i);
  });

  it("is ineligible when no usable title exists", () => {
    const result = buildYouTubeEditorPayload({
      draft: "   \n  ",
      storyTitle: "x".repeat(140),
      videoUrl: "https://staged.example/clip.mp4",
    });

    expect(result.eligible).toBe(false);
    if (!result.eligible) expect(result.reason).toMatch(/100/);
  });

  it("is ineligible when the description exceeds YouTube's limit", () => {
    const result = buildYouTubeEditorPayload({
      draft: "d".repeat(5001),
      storyTitle: "Good title",
      videoUrl: "https://staged.example/clip.mp4",
    });

    expect(result.eligible).toBe(false);
    if (!result.eligible) expect(result.reason).toMatch(/5,000/);
  });
});

describe("buildInstagramEditorPayload", () => {
  it("builds a photo payload with the markdown-stripped caption", () => {
    const result = buildInstagramEditorPayload({
      draft: "Read [the story](https://example.com/a) today.",
      imageUrl: "local-staged://compose/photo.jpg-abc",
      hasVideo: false,
    });

    // Matches the Instagram route's own derivation: stripMarkdown keeps
    // links as "label (url)" rather than dropping the URL.
    expect(result).toEqual({
      eligible: true,
      payload: {
        message: "Read the story (https://example.com/a) today.",
        imageUrl: "local-staged://compose/photo.jpg-abc",
      },
    });
  });

  it("is ineligible for video drafts (image posts only for now)", () => {
    const result = buildInstagramEditorPayload({
      draft: "Caption text.",
      imageUrl: "local-staged://compose/photo.jpg-abc",
      hasVideo: true,
    });

    expect(result.eligible).toBe(false);
    if (!result.eligible) expect(result.reason).toMatch(/video|photo/i);
  });

  it("is ineligible without an attached photo", () => {
    const result = buildInstagramEditorPayload({
      draft: "Caption text.",
      imageUrl: null,
      hasVideo: false,
    });

    expect(result.eligible).toBe(false);
    if (!result.eligible) expect(result.reason).toMatch(/photo/i);
  });

  it("is ineligible when the stripped caption exceeds Instagram's limit", () => {
    const result = buildInstagramEditorPayload({
      draft: "c".repeat(2201),
      imageUrl: "local-staged://compose/photo.jpg-abc",
      hasVideo: false,
    });

    expect(result.eligible).toBe(false);
    if (!result.eligible) expect(result.reason).toMatch(/2,200/);
  });

  it("allows an empty caption (route accepts it)", () => {
    const result = buildInstagramEditorPayload({
      draft: "   ",
      imageUrl: "local-staged://compose/photo.jpg-abc",
      hasVideo: false,
    });

    expect(result.eligible).toBe(true);
  });
});

describe("buildFacebookEditorPayload", () => {
  it("derives a native Reel for vertical clips inside the Reels window", () => {
    const result = buildFacebookEditorPayload({
      draft: "Read [the story](https://example.com/a) today.",
      videoUrl: "local-staged://compose/clip.mp4-abc",
      frameWidth: 1080,
      frameHeight: 1920,
      durationSeconds: 45,
    });

    expect(result).toEqual({
      eligible: true,
      payload: {
        message: "Read the story (https://example.com/a) today.",
        format: "reel",
        videoUrl: "local-staged://compose/clip.mp4-abc",
      },
    });
  });

  it("derives a feed video for horizontal clips", () => {
    const result = buildFacebookEditorPayload({
      draft: "Wide clip.",
      videoUrl: "local-staged://compose/clip.mp4-abc",
      frameWidth: 1920,
      frameHeight: 1080,
      durationSeconds: 45,
    });

    expect(result.eligible && result.payload.format).toBe("video");
  });

  it("derives a feed video for vertical clips over the Reels window", () => {
    const result = buildFacebookEditorPayload({
      draft: "Long vertical clip.",
      videoUrl: "local-staged://compose/clip.mp4-abc",
      frameWidth: 1080,
      frameHeight: 1920,
      durationSeconds: 300,
    });

    expect(result.eligible && result.payload.format).toBe("video");
  });

  it("is ineligible without a video", () => {
    const result = buildFacebookEditorPayload({
      draft: "Some text.",
      videoUrl: null,
      frameWidth: 1080,
      frameHeight: 1920,
      durationSeconds: 45,
    });

    expect(result.eligible).toBe(false);
    if (!result.eligible) expect(result.reason).toMatch(/video/i);
  });

  it("is ineligible when a Reel caption exceeds the Reel limit", () => {
    const result = buildFacebookEditorPayload({
      draft: "c".repeat(2201),
      videoUrl: "local-staged://compose/clip.mp4-abc",
      frameWidth: 1080,
      frameHeight: 1920,
      durationSeconds: 45,
    });

    expect(result.eligible).toBe(false);
    if (!result.eligible) expect(result.reason).toMatch(/2,200/);
  });

  it("allows the same long caption as a feed video", () => {
    const result = buildFacebookEditorPayload({
      draft: "c".repeat(3000),
      videoUrl: "local-staged://compose/clip.mp4-abc",
      frameWidth: 1920,
      frameHeight: 1080,
      durationSeconds: 45,
    });

    expect(result.eligible && result.payload.format).toBe("video");
  });

  it("allows an empty caption (the publish route rejects it with its own guard)", () => {
    const result = buildFacebookEditorPayload({
      draft: "   ",
      videoUrl: "local-staged://compose/clip.mp4-abc",
      frameWidth: 1080,
      frameHeight: 1920,
      durationSeconds: 45,
    });

    expect(result.eligible).toBe(true);
  });
});
