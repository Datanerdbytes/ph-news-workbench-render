"use client";

import { useLayoutEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Download,
  Info,
  Loader2,
  PersonStanding,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmIconButton } from "@/components/ui/confirm-button";
import {
  AVATARS,
  supportsAvatarTransparency,
  type AvatarId,
} from "@/lib/avatar/avatars";
import {
  ACTIVE_AVATAR_STATUSES,
  avatarMediaUrl,
  type PublicAvatarJob,
} from "@/lib/avatar/jobs";
import {
  MAX_TTS_SPEED,
  MIN_TTS_SPEED,
  TTS_VOICES,
  ttsVoiceSupportsSpeed,
  type TtsVoiceId,
} from "@/lib/tts/voices";
import { useAvatarPreview } from "@/lib/videos/use-avatar-preview";
import { fetchValidatedAvatarBlob } from "@/lib/videos/avatar-video";
import { downloadVideoFile } from "@/lib/videos/download";
import {
  formatAllowanceReset,
  useAvatarUsage,
} from "@/lib/avatar/use-avatar-usage";
import { TransparentVideoPreview } from "@/components/compose/transparent-video-preview";
import { cn } from "@/lib/utils";

type TalkingAvatarPanelProps = {
  avatarId: AvatarId;
  onAvatarChange: (avatarId: AvatarId) => void;
  voiceId: TtsVoiceId;
  onVoiceChange: (voiceId: TtsVoiceId) => void;
  speed: number;
  onSpeedChange: (speed: number) => void;
  transparent: boolean;
  onTransparentChange: (transparent: boolean) => void;
  transparencySupported: boolean;
  job: PublicAvatarJob | null;
  busy: boolean;
  error: string;
  stale: boolean;
  hasText: boolean;
  hasMedia: boolean;
  disabled: boolean;
  onGenerate: () => void;
  onCancel: () => void;
  onRemove: () => void;
};

function formatAllowanceTime(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${String(safe % 60).padStart(2, "0")}`;
}

export function TalkingAvatarPanel({
  avatarId,
  onAvatarChange,
  voiceId,
  onVoiceChange,
  speed,
  onSpeedChange,
  transparent,
  onTransparentChange,
  transparencySupported,
  job,
  busy,
  error,
  stale,
  hasText,
  hasMedia,
  disabled,
  onGenerate,
  onCancel,
  onRemove,
}: TalkingAvatarPanelProps) {
  const preview = useAvatarPreview(
    job?.status === "completed" && job.videoUrl
      ? avatarMediaUrl(job.id)
      : null,
  );
  const { usage } = useAvatarUsage(job ? `${job.id}:${job.status}` : "idle");
  const active = Boolean(job && ACTIVE_AVATAR_STATUSES.includes(job.status));
  const terminal = Boolean(job && !active);
  const reusable = !job || job.publishState === "ready";
  const controlsDisabled = disabled || busy || active;
  const allowanceExhausted = Boolean(usage && usage.jobsRemaining <= 0);
  const blockedByAllowance = allowanceExhausted && !active;
  const selectedAvatar = AVATARS.find((avatar) => avatar.id === avatarId);
  const fullBodyAvatars = AVATARS.filter((avatar) => avatar.kind === "video");
  const photoAvatars = AVATARS.filter((avatar) => avatar.kind === "photo");
  const fullBodyAvatarId = selectedAvatar?.kind === "video" ? avatarId : "";
  const photoAvatarId = selectedAvatar?.kind === "photo" ? avatarId : "";
  const canRemoveBackground = supportsAvatarTransparency(selectedAvatar);
  const transparentPreview = Boolean(job?.hasAlpha);
  const jobId = job?.id ?? null;
  const downloadSequence = useRef(0);
  const downloadingRef = useRef(false);
  const mountedRef = useRef(false);
  const [downloadState, setDownloadState] = useState<{
    jobId: string;
    downloading: boolean;
    error: string | null;
  } | null>(null);
  const downloading = Boolean(
    jobId && downloadState?.jobId === jobId && downloadState.downloading,
  );
  const downloadError =
    jobId && downloadState?.jobId === jobId ? downloadState.error : null;

  // Publish the current job before a fetch continuation can run. State keyed
  // by job id hides the previous download's progress and error immediately.
  useLayoutEffect(() => {
    mountedRef.current = true;
    downloadSequence.current += 1;
    downloadingRef.current = false;
    return () => {
      mountedRef.current = false;
      downloadSequence.current += 1;
      downloadingRef.current = false;
    };
  }, [jobId]);

  async function downloadAvatar() {
    if (!job?.videoUrl || downloadingRef.current) return;
    const downloadId = ++downloadSequence.current;
    const downloadJobId = job.id;
    const isCurrent = () =>
      mountedRef.current &&
      jobId === downloadJobId &&
      downloadId === downloadSequence.current;
    downloadingRef.current = true;
    let downloadError: string | null = null;
    setDownloadState({ jobId: downloadJobId, downloading: true, error: null });
    try {
      // Download the stored source bytes, not a canvas or media recording.
      // Transparent jobs are stored as VP9 WebM with an alpha channel, so the
      // file keeps the same transparency the preview shows. Players without
      // alpha support (e.g. QuickTime) render that alpha as solid black; an
      // editor such as Premiere, After Effects, or DaVinci Resolve shows it.
      const blob = await fetchValidatedAvatarBlob(avatarMediaUrl(job.id));
      if (!isCurrent()) return;
      const format = job.outputFormat === "webm" ? "webm" : "mp4";
      downloadVideoFile(
        new File([blob], `avatar-${job.id}.${format}`, { type: blob.type }),
      );
    } catch (error) {
      if (!isCurrent()) return;
      downloadError =
        error instanceof Error
          ? error.message
          : "The avatar video could not be downloaded.";
    } finally {
      if (isCurrent()) {
        downloadingRef.current = false;
        setDownloadState({
          jobId: downloadJobId,
          downloading: false,
          error: downloadError,
        });
      }
    }
  }
  const status = busy
    ? "Starting the avatar job…"
    : error
      ? error
      : active
        ? job?.statusMessage || "Azure is generating the avatar video…"
        : stale
          ? "The draft or avatar settings changed. Regenerate before publishing."
          : job?.status === "cancelled"
            ? "Avatar generation canceled."
            : job?.publishState === "scheduled"
              ? "This avatar video is attached to a scheduled post."
              : job?.publishState === "published"
                ? "This avatar video has been published."
                : job?.publishState === "publishing"
                  ? "This avatar video is being published."
                  : job?.status === "completed" && job.videoUrl
                    ? "Avatar video ready."
                    : "Generate a talking avatar from the current draft.";

  return (
    <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 sm:p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex min-h-11 items-center gap-2 text-sm font-semibold">
            <PersonStanding className="h-4 w-4 text-primary" aria-hidden="true" />
            Talking avatar
          </div>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            Turn the current draft into a narrated H.264 video for publishing or scheduling.
          </p>
        </div>
        {terminal && reusable && !busy ? (
          <ConfirmIconButton
            onConfirm={onRemove}
            idleLabel="Remove avatar video"
            armedLabel="Click again to remove this avatar video"
            title="Remove avatar video"
            busyIcon={<Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            disabled={disabled}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-40"
            icon={<Trash2 className="h-4 w-4" aria-hidden="true" />}
          />
        ) : null}
      </div>

      <div className="mt-3 space-y-4 border-t border-border/60 pt-3">
        <details className="rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-800 dark:text-amber-200">
          <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
            Paid Azure service — review avatar billing
          </summary>
          <p className="mt-1">
            Avatar video seconds and narration characters are billed separately. Eligible
            charges may use a new Azure Free Account&apos;s introductory $200 credit, which
            expires after 30 days; avatars are not permanently free. App limits reduce
            accidental usage but are not an Azure spending cap.
          </p>
        </details>

        {usage ? (
          <div
            data-testid="avatar-allowance"
            className={cn(
              "flex items-start gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs leading-5",
              blockedByAllowance ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {blockedByAllowance ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : null}
            <p>
              <strong className="font-semibold tabular-nums text-foreground">
                {usage.jobsRemaining} of {usage.dailyJobs}
              </strong>{" "}
              avatar generations left today
              <span className="tabular-nums">
                {" · "}
                {formatAllowanceTime(usage.secondsRemaining)} of video left · resets{" "}
                {formatAllowanceReset(usage.resetsAt)}
              </span>
              {usage.activeJobs > 0
                ? ` · ${usage.activeJobs} of ${usage.maxActive} running`
                : ""}
              {blockedByAllowance ? " · daily limit reached" : ""}
            </p>
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1.5 text-xs font-medium">
            Full-body avatar
            <select
              value={fullBodyAvatarId}
              onChange={(event) => onAvatarChange(event.target.value as AvatarId)}
              disabled={controlsDisabled}
              className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="" disabled>
                Choose a full-body avatar
              </option>
              {fullBodyAvatars.map((avatar) => (
                <option key={avatar.id} value={avatar.id}>
                  {avatar.name}
                  {avatar.style ? ` · ${avatar.style}` : ""}
                  {avatar.preview ? " · preview" : ""}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1.5 text-xs font-medium">
            Photo avatar
            <select
              value={photoAvatarId}
              onChange={(event) => onAvatarChange(event.target.value as AvatarId)}
              disabled={controlsDisabled}
              className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="" disabled>
                Choose a photo avatar
              </option>
              {photoAvatars.map((avatar) => (
                <option key={avatar.id} value={avatar.id} disabled={avatar.preview}>
                  {avatar.name}
                  {avatar.preview ? " · preview (real-time only)" : ""}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="block space-y-1.5 text-xs font-medium">
          Voice
          <select
            value={voiceId}
            onChange={(event) => onVoiceChange(event.target.value as TtsVoiceId)}
            disabled={controlsDisabled}
            className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {TTS_VOICES.map((voice) => (
              <option key={voice.id} value={voice.id}>
                {voice.label} · {voice.name} ({voice.gender})
              </option>
            ))}
          </select>
        </label>

        <p className="-mt-1 text-xs leading-5 text-muted-foreground">
          Preview photo avatars are listed for reference, but currently require Azure
          real-time synthesis and can&apos;t be used for generated videos. Preview full-body
          avatars can be generated with batch synthesis.
        </p>

        {canRemoveBackground ? (
          <div className="space-y-1.5">
            <label className="flex min-h-11 items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={transparent}
                onChange={(event) => onTransparentChange(event.target.checked)}
                disabled={
                  controlsDisabled ||
                  (!transparencySupported && !transparent)
                }
                className="h-4 w-4 accent-primary"
              />
              Transparent background
            </label>
            <p className="text-xs leading-5 text-muted-foreground">
              {transparencySupported
                ? "Full-body and photo avatars can be generated with a native alpha channel for seamless overlays. Publishing without an attachment flattens the video onto black."
                : "This browser cannot preserve WebM alpha in video previews. Use a current Chrome, Edge, or Firefox to generate a transparent avatar."}
            </p>
          </div>
        ) : null}

        <label className="block space-y-1.5 text-xs font-medium">
          {!ttsVoiceSupportsSpeed(voiceId) ? (
            <>
              Speaking speed
              <div className="flex h-11 items-center rounded-md border border-input bg-muted/30 px-3 text-sm font-normal">
                Natural (1.00×)
              </div>
            </>
          ) : (
            <>
              <span className="flex items-center justify-between gap-2">
                Speaking speed
                <span className="font-normal text-muted-foreground">{speed.toFixed(2)}×</span>
              </span>
              <input
                type="range"
                min={MIN_TTS_SPEED}
                max={MAX_TTS_SPEED}
                step={0.05}
                value={speed}
                onChange={(event) => onSpeedChange(Number(event.target.value))}
                disabled={controlsDisabled}
                className="mt-4 h-2 w-full cursor-pointer accent-primary"
              />
            </>
          )}
        </label>
        {!ttsVoiceSupportsSpeed(voiceId) ? (
          <p className="-mt-3 text-xs leading-5 text-muted-foreground">
            This Azure HD voice uses a fixed natural speaking speed.
          </p>
        ) : null}

        {!hasText ? (
          <p className="rounded-md bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground">
            Write or generate a draft before creating an avatar.
          </p>
        ) : null}
        {hasMedia ? (
          <p className="text-xs leading-5 text-muted-foreground">
            When this avatar is ready, position it over attached photos or clips and
            bake both into one 16:9 video.
          </p>
        ) : null}

        {active ? (
          <div className="space-y-2">
            <div
              role="progressbar"
              aria-label="Avatar generation progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round((job?.progress ?? 0) * 100)}
              className="h-2 overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-500 motion-reduce:transition-none"
                style={{ width: `${Math.round((job?.progress ?? 0.05) * 100)}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={busy || disabled} className="min-h-11">
                <X className="mr-2 h-4 w-4" aria-hidden="true" />
                Cancel generation
              </Button>
              <span className="text-xs tabular-nums text-muted-foreground">
                {Math.round((job?.progress ?? 0) * 100)}%
              </span>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            size="sm"
            onClick={onGenerate}
            disabled={disabled || busy || !hasText || !reusable || blockedByAllowance}
            className="min-h-11"
          >
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : job?.status === "completed" ? (
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
            ) : (
              <PersonStanding className="mr-2 h-4 w-4" aria-hidden="true" />
            )}
            {busy ? "Starting…" : job?.status === "completed" ? "Regenerate avatar" : "Generate avatar"}
          </Button>
        )}

        {job?.status === "completed" && job.videoUrl ? (
          preview.url ? (
            <div
              className="overflow-hidden rounded-lg border border-border"
              style={{
                backgroundColor: transparentPreview ? "transparent" : "#000",
                backgroundImage: transparentPreview
                  ? "linear-gradient(45deg, #d4d4d4 25%, transparent 25%), linear-gradient(-45deg, #d4d4d4 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #d4d4d4 75%), linear-gradient(-45deg, transparent 75%, #d4d4d4 75%)"
                  : undefined,
                backgroundSize: transparentPreview ? "16px 16px" : undefined,
                backgroundPosition: transparentPreview ? "0 0, 0 8px, 8px -8px, -8px 0" : undefined,
              }}
            >
              {transparentPreview ? (
                <TransparentVideoPreview
                  src={preview.url}
                  className="rounded-lg"
                  aria-label={hasMedia ? "Source talking avatar preview" : "Talking avatar preview"}
                />
              ) : (
                <video
                  controls
                  preload="metadata"
                  src={preview.url}
                  className="aspect-video w-full"
                  aria-label={hasMedia ? "Source talking avatar preview" : "Talking avatar preview"}
                />
              )}
            </div>
          ) : preview.error ? (
            <p
              role="alert"
              className="rounded-md bg-destructive/10 px-3 py-2 text-xs leading-5 text-destructive"
            >
              {preview.error}
            </p>
          ) : (
            <div className="flex aspect-video w-full items-center justify-center gap-2 rounded-lg border border-border bg-black text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              Loading avatar preview…
            </div>
          )
        ) : null}
        {job?.status === "completed" && job.videoUrl ? (
          <div className="space-y-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void downloadAvatar()}
              disabled={disabled || busy || downloading}
              className="min-h-11"
            >
              {downloading ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Download className="mr-2 h-4 w-4" aria-hidden="true" />
              )}
              {downloading
                ? "Preparing download…"
                : `Download avatar (.${job.outputFormat === "webm" ? "webm" : "mp4"})`}
            </Button>
            {transparentPreview ? (
              <p className="text-xs leading-5 text-muted-foreground">
                WebM keeps the transparent background. Some players show its alpha
                channel as black; open it in a video editor to see the transparency.
              </p>
            ) : null}
            {downloadError && !preview.error ? (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {downloadError}
              </p>
            ) : null}
          </div>
        ) : null}
        {job?.durationSeconds ? (
          <p className="text-xs tabular-nums text-muted-foreground">
            {job.durationSeconds.toFixed(1)} sec
          </p>
        ) : null}

        <p
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className={cn(
            "flex items-start gap-2 text-xs leading-5",
            error || stale ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {error || stale ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : null}
          {status}
        </p>
      </div>
    </div>
  );
}
