"use client";

import type { ReactNode } from "react";
import { PlatformMark } from "@/components/platform-mark";
import { GATE_HINTS } from "@/components/publishing/gate-hints";
import { Button } from "@/components/ui/button";
import {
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
  draft,
  storyTitle,
  youtubeVideoPresent,
  firstImageUrl,
  hasVideo,
  youtube,
  instagram,
  busyPlatform,
  disabled,
  onPublishYouTube,
  onPublishInstagram,
}: {
  draft: string;
  storyTitle: string | null;
  youtubeVideoPresent: boolean;
  firstImageUrl: string | null;
  hasVideo: boolean;
  youtube: EditorPublishConnectionState;
  instagram: EditorPublishConnectionState;
  busyPlatform: EditorPublishPlatform | null;
  disabled: boolean;
  onPublishYouTube: () => void;
  onPublishInstagram: () => void;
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
          eligibleNote={
            youtubeBuilt.eligible
              ? `Title: “${youtubeBuilt.payload.title}” · Private`
              : null
          }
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
          eligibleNote={
            instagramBuilt.eligible ? "First attached photo" : null
          }
          onPublish={onPublishInstagram}
        />
      </div>
    </section>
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
