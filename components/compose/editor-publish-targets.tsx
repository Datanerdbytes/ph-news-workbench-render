"use client";

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "cn";
import { PlatformMark } from "@/components/platform-mark";
import { GATE_HINTS } from "@/components/publishing/gate-hints";
import { Button } from "@/components/ui/button";
import {
  buildFacebookEditorPayload,
  buildInstagramEditorPayload,
  buildYouTubeEditorPayload,
  type EditorTargetEligibility,
} from "@/lib/publishing/editor-targets";
import type { EditorPublishPlatform } from "./use-editor-publish";

export type EditorPublishConnectionState = {
  connected: boolean;
  loading: boolean;
  connecting: boolean;
  configured: boolean;
  accountName: string | null;
  onConnect: () => void;
};

/**
 * "Also publish to" rows for the Compose editor: YouTube (video) and
 * Instagram (photo). Eligibility is computed from the same pure builders
 * the publish hook uses, so the disabled reason shown here is the reason
 * the hook would refuse with. The dedicated platform composers remain
 * linked as the full-featured path.
 */
export function EditorPublishTargets({
  layout = "full",
  draft,
  storyTitle,
  youtubeVideoPresent,
  firstImageUrl,
  hasVideo,
  youtube,
  instagram,
  busyPlatform,
  disabled,
  facebook,
  onPublishFacebook,
  onPublishYouTube,
  onPublishInstagram,
  frameWidth,
  frameHeight,
  durationSeconds,
}: {
  /** "full" = labeled rows; "header" = compact icon buttons (editor header). */
  layout?: "full" | "header";
  draft: string;
  storyTitle: string | null;
  youtubeVideoPresent: boolean;
  firstImageUrl: string | null;
  hasVideo: boolean;
  youtube: EditorPublishConnectionState;
  instagram: EditorPublishConnectionState;
  busyPlatform: EditorPublishPlatform | null;
  disabled: boolean;
  /** Facebook publishing is composed by the parent (page publish flow). */
  facebook?: EditorPublishConnectionState;
  onPublishFacebook?: () => void;
  onPublishYouTube: () => void;
  onPublishInstagram: () => void;
  /** Output frame + edited duration; derives the Facebook Reel/video format. */
  frameWidth?: number;
  frameHeight?: number;
  durationSeconds?: number;
}) {
  // The hook rebuilds this payload with the resolved final URL at click
  // time; the sentinel here only drives the eligibility preview.
  const youtubeBuilt = buildYouTubeEditorPayload({
    draft,
    storyTitle,
    videoUrl: youtubeVideoPresent ? "staged:final-video" : null,
  });
  const instagramBuilt = buildInstagramEditorPayload({
    draft,
    imageUrl: firstImageUrl,
    hasVideo,
  });

  const youtubeNote = youtubeBuilt.eligible
    ? `Title: “${youtubeBuilt.payload.title}” · Private`
    : null;
  const instagramNote = instagramBuilt.eligible ? "First attached photo" : null;
  const facebookBuilt = buildFacebookEditorPayload({
    draft,
    videoUrl: youtubeVideoPresent ? "staged:final-video" : null,
    frameWidth,
    frameHeight,
    durationSeconds,
  });
  const facebookNote = facebookBuilt.eligible
    ? `${facebookBuilt.payload.format === "reel" ? "Reel" : "Video"}${
        facebook?.accountName ? ` · ${facebook.accountName}` : ""
      }`
    : null;

  if (layout === "header") {
    return (
      <div
        role="group"
        aria-label="Publish elsewhere"
        className="flex items-center gap-1"
      >
        {facebook && onPublishFacebook ? (
          <HeaderIconButton
            platform="facebook"
            name="Facebook"
            connection={facebook}
            busy={false}
            disabled={disabled}
            eligibility={facebookBuilt}
            eligibleNote={facebookNote}
            onPublish={onPublishFacebook}
          />
        ) : null}
        <HeaderIconButton
          platform="youtube"
          name="YouTube"
          connection={youtube}
          busy={busyPlatform === "youtube"}
          disabled={disabled || busyPlatform !== null}
          eligibility={youtubeBuilt}
          eligibleNote={youtubeNote}
          onPublish={onPublishYouTube}
        />
        <HeaderIconButton
          platform="instagram"
          name="Instagram"
          connection={instagram}
          busy={busyPlatform === "instagram"}
          disabled={disabled || busyPlatform !== null}
          eligibility={instagramBuilt}
          eligibleNote={instagramNote}
          onPublish={onPublishInstagram}
        />
      </div>
    );
  }

  return (
    <section
      aria-label="Publish elsewhere"
      className="mt-3 rounded-lg border border-border/70 bg-surface-2 p-3.5"
    >
      <h3 className="text-[12px] font-semibold">Also publish to</h3>
      <div className="mt-3 space-y-4">
        <TargetRow
          platform="youtube"
          name="YouTube"
          composerHref="/youtube"
          connection={youtube}
          busy={busyPlatform === "youtube"}
          disabled={disabled || busyPlatform !== null}
          eligibility={youtubeBuilt}
          eligibleNote={youtubeNote}
          onPublish={onPublishYouTube}
        />
        <TargetRow
          platform="instagram"
          name="Instagram"
          composerHref="/instagram"
          connection={instagram}
          busy={busyPlatform === "instagram"}
          disabled={disabled || busyPlatform !== null}
          eligibility={instagramBuilt}
          eligibleNote={instagramNote}
          onPublish={onPublishInstagram}
        />
      </div>
    </section>
  );
}

/**
 * Header icon variant: one button per platform beside the frame controls.
 * Connected-but-ineligible stays clickable (muted, aria-disabled) so the
 * reason surfaces via the publish handler's toast instead of dead UI;
 * not-connected acts as the Connect entry point.
 */
function HeaderIconButton({
  platform,
  name,
  connection,
  busy,
  disabled,
  eligibility,
  eligibleNote,
  onPublish,
}: {
  platform: "youtube" | "instagram" | "facebook";
  name: string;
  connection: EditorPublishConnectionState;
  busy: boolean;
  disabled: boolean;
  eligibility: EditorTargetEligibility<unknown>;
  eligibleNote: string | null;
  onPublish: () => void;
}) {
  const label = busy
    ? `Publishing to ${name}…`
    : connection.connected
      ? `Publish to ${name}`
      : `Connect ${name}`;
  const title = connection.loading
    ? "Checking connection…"
    : !connection.connected
      ? GATE_HINTS[platform]
      : eligibility.eligible
        ? (eligibleNote ?? undefined)
        : eligibility.reason;
  const muted = !connection.connected || !eligibility.eligible;

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className={cn("size-8", muted && "opacity-50")}
      aria-label={label}
      title={title}
      aria-disabled={
        connection.connected && !eligibility.eligible ? true : undefined
      }
      disabled={
        disabled ||
        busy ||
        connection.loading ||
        (!connection.connected &&
          (!connection.configured || connection.connecting))
      }
      onClick={() =>
        connection.connected ? onPublish() : connection.onConnect()
      }
    >
      {busy ? (
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      ) : (
        <PlatformMark platform={platform} className="size-4" />
      )}
    </Button>
  );
}

function TargetRow({
  platform,
  name,
  connection,
  composerHref,
  busy,
  disabled,
  eligibility,
  eligibleNote,
  onPublish,
}: {
  platform: "youtube" | "instagram";
  name: string;
  connection: EditorPublishConnectionState;
  composerHref: string;
  busy: boolean;
  disabled: boolean;
  eligibility: EditorTargetEligibility<unknown>;
  eligibleNote: string | null;
  onPublish: () => void;
}) {
  let body: ReactNode;
  if (connection.loading) {
    body = (
      <p className="text-[11px] text-muted-foreground">Checking connection…</p>
    );
  } else if (!connection.connected) {
    body = (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted-foreground">
          {GATE_HINTS[platform]}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!connection.configured || connection.connecting}
          onClick={connection.onConnect}
        >
          {connection.connecting ? "Redirecting…" : `Connect ${name}`}
        </Button>
      </div>
    );
  } else if (!eligibility.eligible) {
    body = (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted-foreground">
          {eligibility.reason}
        </p>
        <Button type="button" variant="outline" size="sm" disabled>
          {`Publish to ${name}`}
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted-foreground">
          {eligibleNote}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={onPublish}
        >
          {busy ? "Publishing…" : `Publish to ${name}`}
        </Button>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-2">
        <PlatformMark platform={platform} className="size-4" />
        <span className="text-[12px] font-medium">{name}</span>
        {connection.connected && connection.accountName ? (
          <span className="truncate text-[11px] text-muted-foreground">
            {connection.accountName}
          </span>
        ) : null}
        <a
          href={composerHref}
          className="ml-auto text-[11px] font-medium text-primary hover:underline"
        >
          {`Open ${name} composer ↗`}
        </a>
      </div>
      <div className="mt-1.5">{body}</div>
    </div>
  );
}
