"use client";

import { useCallback, useRef, useState } from "react";
import { Film, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PlatformMark } from "@/components/platform-mark";
import {
  PlatformPublishPage,
  ComposerCard,
  FieldLabel,
  ResultList,
  ScheduleField,
  defaultScheduleValue,
  textareaClass,
  inputClass,
  mediaFileError,
  type PublishResult,
} from "@/components/publishing/publish-page";
import { GATE_HINTS } from "@/components/publishing/gate-hints";
import { YouTubePreview } from "@/components/youtube-preview";
import { useYouTubeConnection } from "@/components/youtube-connection";
import { stageUpload } from "@/lib/stage-client";
import { deleteStagedBlob } from "@/lib/blob-cleanup";
import { resolveScheduledFor } from "@/lib/publishing/schedule";
import {
  browserVideoError,
  readBrowserVideoMetadata,
} from "@/lib/youtube-browser-metadata";
import type {
  YouTubeVideoFormat,
  YouTubeVideoMetadata,
} from "@/lib/youtube-shorts";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { ConfirmIconButton } from "@/components/ui/confirm-button";

const TITLE_MAX = 100;
const DESCRIPTION_MAX = 5000;

type Privacy = "public" | "unlisted" | "private";

export default function YouTubePage() {
  const connection = useYouTubeConnection();
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [privacy, setPrivacy] = useState<Privacy>("private");
  const [madeForKids, setMadeForKids] = useState(false);
  const [scheduleOn, setScheduleOn] = useState(false);
  const [scheduledFor, setScheduledFor] = useState(defaultScheduleValue);
  const [scheduleError, setScheduleError] = useState("");
  const [staging, setStaging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<PublishResult[]>([]);
  const stagingSeqRef = useRef(0);

  const pickVideo = useCallback(async (file: File | null) => {
    const stagingSeq = ++stagingSeqRef.current;
    if (!file) return;
    const reason = mediaFileError(file, {
      types: ["video/mp4", "video/quicktime"],
      extensions: [".mp4", ".mov"],
      typeLabel: "an MP4 or MOV file",
      maxBytes: 1024 * 1024 * 1024,
      maxLabel: "1 GB",
    });
    if (reason) {
      toast.error(reason);
      return;
    }
    setStaging(true);
    try {
      const blob = await stageUpload(
        `youtube/${Date.now()}-${file.name.replace(/[^\w.-]+/g, "_")}`,
        file,
        { contentType: file.type },
      );
      if (stagingSeq !== stagingSeqRef.current) return;
      setVideoUrl(blob.url);
    } catch {
      if (stagingSeq === stagingSeqRef.current) {
        toast.error("The video could not be staged.");
      }
    } finally {
      if (stagingSeq === stagingSeqRef.current) setStaging(false);
    }
  }, []);

  const publish = useCallback(async () => {
    if (!videoUrl) {
      toast.error("Choose a video file to upload.");
      return;
    }
    if (!title.trim()) {
      toast.error("Add a title for the video.");
      return;
    }
    let scheduleIso: string | null = null;
    if (scheduleOn) {
      const schedule = resolveScheduledFor(scheduledFor);
      if (schedule.iso === null) {
        setScheduleError(schedule.error);
        return;
      }
      scheduleIso = schedule.iso;
      setScheduleError("");
    }
    setBusy(true);
    try {
      const response = await fetch("/api/youtube/videos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title,
          description,
          privacyStatus: scheduleOn ? "private" : privacy,
          madeForKids,
          videoUrl,
          ...(scheduleIso ? { scheduledFor: scheduleIso } : {}),
        }),
      });
      const data = (await response.json().catch(() => null)) as {
        id?: string;
        permalink?: string | null;
        account?: { name?: string };
        scheduledFor?: string | null;
        error?: string;
        code?: string;
      } | null;
      if (!response.ok) {
        if (data?.code === "schedule") setScheduleError(data.error ?? "");
        toast.error(data?.error ?? "YouTube rejected the video.");
        setResults([
          {
            page: { id: "yt", name: data?.account?.name ?? "YouTube" },
            ok: false,
            error: data?.error,
          },
        ]);
        return;
      }
      toast.success(
        scheduleOn ? "YouTube video scheduled" : "YouTube upload started",
        {
          description: scheduleOn
            ? "YouTube will publish it at the chosen private-schedule time."
            : "YouTube is processing the upload in your channel studio.",
        },
      );
      setResults([
        {
          page: {
            id: data?.id ?? "yt",
            name: data?.account?.name ?? "YouTube",
          },
          ok: true,
          id: data?.id,
          permalink: data?.permalink ?? null,
        },
      ]);
      setVideoUrl(null);
      stagingSeqRef.current += 1;
      setTitle("");
      setDescription("");
      setScheduleOn(false);
    } catch {
      toast.error("The upload call could not be reached.");
    } finally {
      setBusy(false);
    }
  }, [
    videoUrl,
    title,
    description,
    privacy,
    madeForKids,
    scheduleOn,
    scheduledFor,
  ]);

  const canPublish =
    Boolean(videoUrl) && title.trim().length > 0 && !staging && !busy;

  return (
    <PlatformPublishPage
      eyebrow="Publishing"
      title="YouTube"
      mark={<PlatformMark platform="youtube" className="size-7" />}
      platformName="YouTube"
      gateHint={GATE_HINTS.youtube}
      connectLabel="Connect YouTube"
      connection={connection}
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start">
        <div className="min-w-0 space-y-5">
          <ComposerCard
            icon={<PlatformMark platform="youtube" className="size-4" />}
            title="YouTube video"
            badge="Upload"
          >
            <div>
              <FieldLabel htmlFor="yt-video" hint="MP4 · MOV · ≤1 GB staged">
                Video file
              </FieldLabel>
              <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-dashed border-border bg-background/60 px-2 py-1.5">
                <label
                  htmlFor="yt-video"
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  {staging ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  ) : (
                    <Film className="size-3.5" aria-hidden />
                  )}
                  <span className="truncate">
                    {staging
                      ? "Staging…"
                      : videoUrl
                        ? (videoUrl.split("/").pop()?.slice(0, 40) ??
                          "Video staged")
                        : "Choose a video"}
                  </span>
                </label>
                <input
                  id="yt-video"
                  type="file"
                  accept="video/mp4,video/quicktime"
                  disabled={busy || staging}
                  className="sr-only"
                  onChange={(event) => {
                    void pickVideo(event.target.files?.[0] ?? null);
                    event.target.value = "";
                  }}
                />
                {videoUrl && (
                  <ConfirmIconButton
                    onConfirm={() => {
                      if (busy || staging) return;
                      stagingSeqRef.current += 1;
                      void deleteStagedBlob(videoUrl);
                      setVideoUrl(null);
                    }}
                    disabled={busy || staging}
                    idleLabel="Remove selected video"
                    armedLabel="Click again to remove this video"
                    title="Remove selected video"
                    busyIcon={
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    }
                    className="tap-target grid size-7 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-surface-3 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
                    icon={<Trash2 className="size-3.5" aria-hidden />}
                  />
                )}
              </div>
            </div>

            <div>
              <FieldLabel
                htmlFor="yt-title"
                hint={`${title.length.toLocaleString()} / ${TITLE_MAX}`}
              >
                Title
              </FieldLabel>
              <input
                id="yt-title"
                value={title}
                maxLength={TITLE_MAX}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="A clear, specific video title"
                className={`${inputClass} mt-1.5 w-full`}
              />
            </div>

            <div>
              <FieldLabel
                htmlFor="yt-description"
                hint={`${description.length.toLocaleString()} / ${DESCRIPTION_MAX.toLocaleString()}`}
              >
                Description
              </FieldLabel>
              <textarea
                id="yt-description"
                value={description}
                maxLength={DESCRIPTION_MAX}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Context, source details, and links."
                className={`${textareaClass} min-h-[112px]`}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <FieldLabel htmlFor="yt-privacy">Visibility</FieldLabel>
                <select
                  id="yt-privacy"
                  value={privacy}
                  disabled={scheduleOn}
                  onChange={(event) =>
                    setPrivacy(event.target.value as Privacy)
                  }
                  className={`${inputClass} mt-1.5 w-full`}
                >
                  <option value="private">Private</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="public">Public</option>
                </select>
              </div>
              <label className="flex min-h-12 items-end gap-2 pb-1.5 text-[11.5px] font-medium text-secondary-foreground">
                <input
                  type="checkbox"
                  checked={madeForKids}
                  onChange={(event) => setMadeForKids(event.target.checked)}
                  className="size-4 accent-brand"
                />
                Made for kids
              </label>
            </div>

            <ScheduleField
              enabled={scheduleOn}
              onEnabled={(next) => {
                setScheduleOn(next);
                setScheduleError("");
                if (next) setPrivacy("private");
              }}
              value={scheduledFor}
              onChange={(value) => {
                setScheduledFor(value);
                setScheduleError("");
              }}
              error={scheduleError}
              label="Schedule on YouTube"
              hint="YouTube keeps the video private until the publish time."
            />

            <div className="flex flex-wrap items-center gap-3">
              <Button variant="brand" onClick={publish} disabled={!canPublish}>
                {busy ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                ) : (
                  <PlatformMark
                    platform="youtube"
                    className="size-4"
                    aria-hidden
                  />
                )}
                {scheduleOn ? "Schedule video" : "Upload to YouTube"}
              </Button>
            </div>

            <ResultList results={results} />
          </ComposerCard>
        </div>

        <aside className="self-start xl:sticky xl:top-[70px]">
          <YouTubePreview
            videoUrl={videoUrl}
            title={title}
            channelName={connection.account?.name ?? "Your channel"}
            privacy={scheduleOn ? "private" : privacy}
          />
        </aside>
      </div>
    </PlatformPublishPage>
  );
}
