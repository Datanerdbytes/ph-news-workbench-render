"use client";

import { useState } from "react";
import { toast } from "sonner";
import {
  buildInstagramEditorPayload,
  buildYouTubeEditorPayload,
} from "@/lib/publishing/editor-targets";

export type EditorPublishPlatform = "youtube" | "instagram";

export type EditorPublishDeps = {
  draft: string;
  storyTitle: string | null;
  hasVideo: boolean;
  firstImageUrl: string | null;
  narrationUnavailableReason: string | null;
  /** Output frame dimensions + edited duration, for YouTube format derivation. */
  frameWidth?: number;
  frameHeight?: number;
  durationSeconds?: number;
  /** Resolves the final edited video's staged URL (the page's postMediaUrl). */
  resolveVideoUrl: () => Promise<string | null>;
  /** Page-owned editor lock (shared with Facebook publish); false = busy. */
  tryLock: () => boolean;
  unlock: () => void;
};

/**
 * Immediate cross-posting from the Compose editor to YouTube/Instagram,
 * reusing the dedicated platform routes unchanged. Each platform posts
 * independently behind a confirmation that surfaces the derived payload
 * (YouTube title + private visibility) before anything is sent; a failed
 * platform never rolls back or blocks the other. The page supplies the
 * editor lock so a cross-post cannot race a Facebook publish/schedule.
 */
export function useEditorPublish(deps: EditorPublishDeps) {
  const [busyPlatform, setBusyPlatform] = useState<EditorPublishPlatform | null>(
    null,
  );

  function blockedByNarration(): boolean {
    if (!deps.draft.trim()) {
      toast.error("Write or generate a draft before publishing.");
      return true;
    }
    if (deps.narrationUnavailableReason) {
      toast.error("Narration is not ready", {
        description: deps.narrationUnavailableReason,
      });
      return true;
    }
    return false;
  }

  async function publishYouTube(): Promise<void> {
    if (busyPlatform) return;
    if (blockedByNarration()) return;
    if (!deps.tryLock()) return;
    setBusyPlatform("youtube");
    try {
      const videoUrl = await deps.resolveVideoUrl();
      const built = buildYouTubeEditorPayload({
        draft: deps.draft,
        storyTitle: deps.storyTitle,
        videoUrl,
        frameWidth: deps.frameWidth,
        frameHeight: deps.frameHeight,
        durationSeconds: deps.durationSeconds,
      });
      if (!built.eligible) {
        toast.error("Can't publish to YouTube yet", { description: built.reason });
        return;
      }
      const confirmed = window.confirm(
        `Publish to YouTube as private?\n\nTitle: ${built.payload.title}\nVisibility: Private\nFormat: ${built.payload.format === "short" ? "Short" : "Long-form"}\n\nThis uploads the final edited video to your YouTube channel.`,
      );
      if (!confirmed) return;

      const res = await fetch("/api/youtube/videos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(built.payload),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: unknown;
        permalink?: unknown;
      } | null;
      if (!res.ok) {
        throw new Error(
          typeof data?.error === "string" ? data.error : "YouTube rejected the video.",
        );
      }
      toast.success("Published to YouTube", {
        description: "Your video is on YouTube (private).",
        action:
          typeof data?.permalink === "string"
            ? {
                label: "View post",
                onClick: () =>
                  window.open(data.permalink as string, "_blank", "noopener,noreferrer"),
              }
            : undefined,
      });
    } catch (error) {
      toast.error("Publish failed", {
        description:
          error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setBusyPlatform(null);
      deps.unlock();
    }
  }

  async function publishInstagram(): Promise<void> {
    if (busyPlatform) return;
    if (blockedByNarration()) return;
    if (!deps.tryLock()) return;
    setBusyPlatform("instagram");
    try {
      const built = buildInstagramEditorPayload({
        draft: deps.draft,
        imageUrl: deps.firstImageUrl,
        hasVideo: deps.hasVideo,
      });
      if (!built.eligible) {
        toast.error("Can't publish to Instagram yet", {
          description: built.reason,
        });
        return;
      }
      const captionPreview =
        built.payload.message.length > 140
          ? `${built.payload.message.slice(0, 140)}…`
          : built.payload.message || "(no caption)";
      const confirmed = window.confirm(
        `Publish to Instagram?\n\nCaption: ${captionPreview}\n\nThis posts the first attached photo to your Instagram account.`,
      );
      if (!confirmed) return;

      const res = await fetch("/api/instagram/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(built.payload),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: unknown;
        permalink?: unknown;
      } | null;
      if (!res.ok) {
        throw new Error(
          typeof data?.error === "string" ? data.error : "Instagram rejected the post.",
        );
      }
      toast.success("Published to Instagram", {
        description: "Your photo post is live on Instagram.",
        action:
          typeof data?.permalink === "string"
            ? {
                label: "View post",
                onClick: () =>
                  window.open(data.permalink as string, "_blank", "noopener,noreferrer"),
              }
            : undefined,
      });
    } catch (error) {
      toast.error("Publish failed", {
        description:
          error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setBusyPlatform(null);
      deps.unlock();
    }
  }

  return { busyPlatform, publishYouTube, publishInstagram };
}
