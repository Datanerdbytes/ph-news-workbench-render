'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Film, Play, TriangleAlert, Upload, Video, VolumeX } from 'lucide-react';
import { toast } from 'sonner';
import { AssistantChat } from '@/components/assistant-chat';
import { Button } from '@/components/ui/button';
import {
  ComposerCard,
  FieldLabel,
  FilePicker,
  PageSelector,
  PublishPage,
  ResultList,
  ScheduleField,
  defaultScheduleValue,
  inputClass,
  mediaFileError,
  textareaClass,
  useManagedPages,
  type PublishResult,
} from '@/components/publishing/publish-page';
import {
  SCHEDULE_TOO_SOON_ERROR,
  resolveScheduledFor,
} from '@/lib/publishing/schedule';
import {
  SERVER_FLOOR_TRANSIT_MS,
  retryAfterMessage,
  slowUploadMessage,
  useScheduleRetry,
} from '@/components/publishing/schedule-retry-dialog';
import {
  MediaPreviewCard,
  MediaPreviewMedia,
} from '@/components/publishing/media-preview-card';
import { VideoAnimationPicker } from '@/components/videos/video-animation-picker';
import { VideoAnimationOverlay } from '@/components/videos/video-animation-overlay';
import {
  NarrationModeSelector,
  type NarrationMode,
} from '@/components/compose/narration-mode-selector';
import { TalkingAvatarPanel } from '@/components/compose/talking-avatar-panel';
import { AvatarOverlayEditor } from '@/components/compose/avatar-overlay-editor';
import {
  VideoNarrationPanel,
  VideoNarrationScript,
} from '@/components/videos/video-narration-panel';
import { useTtsNarration } from '@/components/tts/use-tts-narration';
import { normalizeSpeechText } from '@/lib/tts/text';
import { providerSupportsWordBoundaries } from '@/lib/tts/providers';
import {
  DEFAULT_CAPTION_FONT_SCALE,
  buildNarrationCaptionCues,
  type NarrationCaptionStyleId,
} from '@/lib/narration-captions';
import { defaultVoiceForLanguage, type TtsVoiceId } from '@/lib/tts/voices';
import {
  DEFAULT_AVATAR_ID,
  getAvatar,
  supportsAvatarTransparency,
  type AvatarId,
} from '@/lib/avatar/avatars';
import {
  ACTIVE_AVATAR_STATUSES,
  avatarMediaUrl,
  preferredAvatarJob,
  readAvatarJobResponse,
  type PublicAvatarJob,
} from '@/lib/avatar/jobs';
import { useAvatarJobPolling } from '@/lib/avatar/use-avatar-job-polling';
import { supportsTransparentAvatarPreview } from '@/lib/avatar/output';
import {
  DEFAULT_AVATAR_PLACEMENT,
  type AvatarPlacement,
} from '@/lib/videos/composition';
import { bakeAndFinalizeVideo } from '@/lib/videos/bake';
import {
  attachmentsFromSlots,
  getVideoPreset,
  presetDefaultValues,
  type PresetSlot,
  type PresetValues,
} from '@/lib/videos/presets';
import type {
  VideoSlotLoops,
  VideoSlotSelection,
} from '@/components/videos/video-animation-picker';

const MAX_BYTES = 1024 * 1024 * 1024;

type VideosPublishResponse = {
  results?: PublishResult[];
  warning?: string;
  error?: string;
  /** The server's earliest acceptable slot, on a too-soon rejection. */
  earliest?: string;
};

export default function VideosPage() {
  const pages = useManagedPages();
  const [file, setFile] = useState<File | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  // Bumped by every file pick/clear so an in-flight publish can tell its clip
  // from whatever the composer holds now.
  const fileGeneration = useRef(0);
  const [thumbnail, setThumbnail] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [targeting, setTargeting] = useState('');
  const [scheduleOn, setScheduleOn] = useState(false);
  const [scheduledFor, setScheduledFor] = useState(defaultScheduleValue);
  const [scheduleError, setScheduleError] = useState('');
  // The picker stays editable while the bake runs, so the submit-time value is
  // read from a ref instead of the closure that started publish().
  const scheduledForRef = useRef(scheduledFor);
  useEffect(() => {
    scheduledForRef.current = scheduledFor;
  }, [scheduledFor]);
  const scheduleRetry = useScheduleRetry();
  const [busy, setBusy] = useState(false);
  // Read by the assistant's reply handler, which can outlive the render that
  // sent the request.
  const busyRef = useRef(false);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);
  // Bumped whenever the composer is replaced or reset, so an assistant reply
  // that outlives its post cannot refill the next one.
  const [composerRevision, setComposerRevision] = useState(0);
  // The last slot the server refused. Cancelling the retry dialog must not
  // let the next attempt upload to the same refused time.
  const refusedSlotRef = useRef<{
    ms: number;
    label: string;
    /** Server-reported floor for the refused slot, if it sent one. */
    earliestMs: number;
    /** Monotonic reading when that floor was received. */
    observedMonoMs: number;
  } | null>(null);
  // How long the last transfer of this clip took. The retry prompt adds it as
  // the next upload's lead; it belongs to the clip, so a replacement drops it.
  const uploadEstimateRef = useRef<{ generation: number; ms: number } | null>(
    null
  );
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [results, setResults] = useState<PublishResult[] | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);

  const [animSlots, setAnimSlots] = useState<VideoSlotSelection>({
    start: null,
    middle: null,
    end: null,
  });
  const [animLoops, setAnimLoops] = useState<VideoSlotLoops>({
    start: false,
    middle: false,
    end: false,
  });
  const [animValues, setAnimValues] = useState<Record<string, PresetValues>>({});
  const [bakePct, setBakePct] = useState<number | null>(null);
  const animations = attachmentsFromSlots(animSlots, animLoops);
  const animationLabel = animations
    .map((attachment) => getVideoPreset(attachment.presetId)?.name)
    .filter(Boolean)
    .map((name) => `“${name}”`)
    .join(' + ');

  // Narration: a voice-over generated from a script, or a talking avatar
  // video overlaid on the footage — baked into the clip when publishing.
  const [narrationMode, setNarrationMode] = useState<NarrationMode>('off');
  const [muteOriginalAudio, setMuteOriginalAudio] = useState(false);
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(true);
  const [captionStyleId, setCaptionStyleId] =
    useState<NarrationCaptionStyleId>('bounce');
  const [captionFontScale, setCaptionFontScale] = useState(
    DEFAULT_CAPTION_FONT_SCALE,
  );
  const narration = useTtsNarration({
    hasMedia: Boolean(file),
    mediaKind: 'video',
    disabled: busy,
  });
  const [avatarId, setAvatarId] = useState<AvatarId>(DEFAULT_AVATAR_ID);
  const [avatarVoiceId, setAvatarVoiceId] = useState<TtsVoiceId>(() =>
    defaultVoiceForLanguage('en')
  );
  const [avatarTransparent, setAvatarTransparent] = useState(false);
  const [transparencySupported, setTransparencySupported] = useState(true);
  const [avatarPlacement, setAvatarPlacement] = useState<AvatarPlacement>(
    DEFAULT_AVATAR_PLACEMENT
  );
  const [avatarJob, setAvatarJob] = useState<PublicAvatarJob | null>(null);
  const [avatarAction, setAvatarAction] = useState<
    'creating' | 'canceling' | 'removing' | null
  >(null);
  const [avatarError, setAvatarError] = useState('');
  const avatarSequence = useRef(0);
  const avatarAbortRef = useRef<AbortController | null>(null);
  const avatarJobRef = useRef<PublicAvatarJob | null>(null);
  useEffect(() => {
    avatarJobRef.current = avatarJob;
  }, [avatarJob]);
  useEffect(() => {
    setTransparencySupported(supportsTransparentAvatarPreview());
  }, []);

  // Field values are keyed by slot: the same preset can open and close the
  // video with different text. Attaching seeds the slot with preset defaults.
  function selectAnimation(slot: PresetSlot, presetId: string | null) {
    setAnimSlots((current) => ({ ...current, [slot]: presetId }));
    if (!presetId) return;
    setAnimValues((current) => ({
      ...current,
      [slot]: presetDefaultValues(presetId),
    }));
  }

  function setAnimationField(slot: PresetSlot, key: string, text: string) {
    setAnimValues((current) => ({
      ...current,
      [slot]: { ...current[slot], [key]: text },
    }));
  }

  function resetAnimations() {
    setAnimSlots({ start: null, middle: null, end: null });
    setAnimLoops({ start: false, middle: false, end: false });
    setAnimValues({});
  }

  function changeNarrationMode(mode: NarrationMode) {
    setNarrationMode(mode);
    // Leaving voice-over drops its generated audio; the hook also clears it
    // when voice-over is re-enabled later, so stale audio never publishes.
    narration.setEnabled(mode === 'voice');
    if (mode === 'avatar') void refreshAvatarJobs();
  }

  function changeAvatar(nextAvatarId: AvatarId) {
    setAvatarId(nextAvatarId);
    if (!supportsAvatarTransparency(getAvatar(nextAvatarId))) {
      setAvatarTransparent(false);
    }
  }

  const updateAvatarJob = useCallback((job: PublicAvatarJob | null) => {
    avatarJobRef.current = job;
    setAvatarJob(job);
  }, []);

  async function refreshAvatarJobs() {
    if (avatarAction || avatarAbortRef.current) return;
    const requestId = ++avatarSequence.current;
    const controller = new AbortController();
    avatarAbortRef.current = controller;
    try {
      const response = await fetch('/api/avatar/syntheses', {
        cache: 'no-store',
        signal: controller.signal,
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data)) {
        throw new Error(data?.error ?? 'Avatar jobs could not be loaded.');
      }
      if (requestId !== avatarSequence.current) return;
      const preferred = preferredAvatarJob(data as PublicAvatarJob[]);
      updateAvatarJob(preferred);
      if (preferred) setAvatarTransparent(preferred.hasAlpha);
      setAvatarError('');
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      if (requestId === avatarSequence.current && !avatarJobRef.current) {
        setAvatarError(
          error instanceof Error
            ? error.message
            : 'Avatar jobs could not be loaded.'
        );
      }
    } finally {
      if (requestId === avatarSequence.current) avatarAbortRef.current = null;
    }
  }

  async function generateAvatar() {
    const text = normalizeSpeechText(narration.text);
    const previous = avatarJobRef.current;
    if (
      narrationMode !== 'avatar' ||
      !text ||
      Boolean(
        previous && ACTIVE_AVATAR_STATUSES.includes(previous.status)
      ) ||
      (previous !== null && previous.publishState !== 'ready') ||
      avatarAction ||
      avatarAbortRef.current ||
      busy
    ) {
      return;
    }
    const requestId = ++avatarSequence.current;
    const controller = new AbortController();
    avatarAbortRef.current = controller;
    setAvatarError('');
    try {
      if (previous) {
        setAvatarAction('removing');
        const removal = await fetch(
          `/api/avatar/syntheses/${encodeURIComponent(previous.id)}`,
          { method: 'DELETE', signal: controller.signal }
        );
        if (!removal.ok) {
          const data = await removal.json().catch(() => null);
          throw new Error(
            data?.error ?? 'The previous avatar could not be removed.'
          );
        }
        if (requestId !== avatarSequence.current) return;
        updateAvatarJob(null);
      }
      setAvatarAction('creating');
      const response = await fetch('/api/avatar/syntheses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          avatarId,
          voiceId: avatarVoiceId,
          speed: narration.speed,
          transparent: avatarTransparent,
        }),
        signal: controller.signal,
      });
      const job = await readAvatarJobResponse(
        response,
        'The avatar job could not be created.'
      );
      if (requestId !== avatarSequence.current) return;
      updateAvatarJob(job);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      if (requestId === avatarSequence.current) {
        setAvatarError(
          error instanceof Error
            ? error.message
            : 'The avatar could not be generated.'
        );
      }
    } finally {
      if (requestId === avatarSequence.current) {
        avatarAbortRef.current = null;
        setAvatarAction(null);
      }
    }
  }

  async function cancelAvatar() {
    const job = avatarJobRef.current;
    if (
      !job ||
      !ACTIVE_AVATAR_STATUSES.includes(job.status) ||
      avatarAction ||
      avatarAbortRef.current
    ) {
      return;
    }
    const requestId = ++avatarSequence.current;
    const controller = new AbortController();
    avatarAbortRef.current = controller;
    setAvatarAction('canceling');
    setAvatarError('');
    try {
      const response = await fetch(
        `/api/avatar/syntheses/${encodeURIComponent(job.id)}`,
        { method: 'DELETE', signal: controller.signal }
      );
      const cancelled = await readAvatarJobResponse(
        response,
        'The avatar job could not be canceled.'
      );
      if (requestId !== avatarSequence.current) return;
      updateAvatarJob(cancelled);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      if (requestId === avatarSequence.current) {
        setAvatarError(
          error instanceof Error
            ? error.message
            : 'The avatar job could not be canceled.'
        );
      }
    } finally {
      if (requestId === avatarSequence.current) {
        avatarAbortRef.current = null;
        setAvatarAction(null);
      }
    }
  }

  async function removeAvatar() {
    const job = avatarJobRef.current;
    if (
      !job ||
      ACTIVE_AVATAR_STATUSES.includes(job.status) ||
      job.publishState !== 'ready' ||
      avatarAction ||
      avatarAbortRef.current
    ) {
      return;
    }
    const requestId = ++avatarSequence.current;
    const controller = new AbortController();
    avatarAbortRef.current = controller;
    setAvatarAction('removing');
    setAvatarError('');
    try {
      const response = await fetch(
        `/api/avatar/syntheses/${encodeURIComponent(job.id)}`,
        { method: 'DELETE', signal: controller.signal }
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(data?.error ?? 'The avatar could not be removed.');
      }
      if (requestId !== avatarSequence.current) return;
      updateAvatarJob(null);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      if (requestId === avatarSequence.current) {
        setAvatarError(
          error instanceof Error
            ? error.message
            : 'The avatar could not be removed.'
        );
      }
    } finally {
      if (requestId === avatarSequence.current) {
        avatarAbortRef.current = null;
        setAvatarAction(null);
      }
    }
  }

  const handleAvatarPoll = useCallback(
    (next: PublicAvatarJob) => {
      if (avatarJobRef.current?.id !== next.id) return;
      updateAvatarJob(next);
    },
    [updateAvatarJob]
  );
  const handleAvatarPollError = useCallback((message: string) => {
    setAvatarError(message);
  }, []);
  useAvatarJobPolling({
    job: avatarJob,
    onJob: handleAvatarPoll,
    onError: handleAvatarPollError,
  });

  function clearPreviewNarration() {
    previewNarrationRef.current = null;
    setPreviewNarration(null);
    setPreviewFailed(false);
    narration.remove();
  }

  function applyVideoFile(next: File | null) {
    // Every pick or clear invalidates an in-flight publish: it must not retry
    // under a replaced clip, nor clear fields the user has since re-filled.
    fileGeneration.current += 1;
    // The measured upload time described the old transfer, not this clip's.
    uploadEstimateRef.current = null;
    // A new clip (or the reset after publishing) starts a new composer, so a
    // revision reply still in flight belongs to the old one.
    setComposerRevision((revision) => revision + 1);
    // Settles a retry prompt opened for the replaced clip as cancelled, so
    // the abandoned attempt stops instead of waiting on an answer.
    scheduleRetry.cancel();
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    setFile(next);
    setFileUrl(next ? URL.createObjectURL(next) : null);
    clearPreviewNarration();
    resetAnimations();
  }

  const previewNarrationRef = useRef<HTMLAudioElement | null>(null);
  const [previewNarration, setPreviewNarration] = useState<HTMLAudioElement | null>(
    null
  );
  const captionCues = useMemo(
    () =>
      narration.audio?.wordBoundaries?.length
        ? buildNarrationCaptionCues(narration.audio.wordBoundaries)
        : [],
    [narration.audio]
  );
  const previewSubtitles =
    subtitlesEnabled &&
    narrationMode === 'voice' &&
    narration.ready &&
    providerSupportsWordBoundaries(narration.provider) &&
    captionCues.length > 0;
  const previewNarrationUrl =
    narration.ready && narrationMode === 'voice' ? narration.audio?.url : null;

  useEffect(() => {
    const video = previewVideoRef.current;
    if (!video || !fileUrl) return;
    video.volume = muteOriginalAudio ? 0 : 1;
  }, [fileUrl, muteOriginalAudio, previewNarration]);

  useEffect(() => {
    const video = previewVideoRef.current;
    const audio = previewNarration;
    if (!video || !audio || !fileUrl) return;
    const syncPlay = () => {
      if (Number.isFinite(audio.duration) && video.currentTime >= audio.duration) {
        return;
      }
      audio.currentTime = video.currentTime;
      void audio.play().catch(() => {
        // VoiceOverPanel's visible audio player remains available when browser
        // autoplay policy blocks preview playback.
      });
    };
    const syncSeek = () => {
      audio.currentTime = Math.min(
        video.currentTime,
        Number.isFinite(audio.duration) ? audio.duration : Infinity
      );
      // Seeking while playing fires `seeked`, not another `play`: resume the
      // narration too, otherwise the video advances with frozen captions.
      if (!video.paused && !video.ended) syncPlay();
    };
    const pauseNarration = () => audio.pause();
    video.addEventListener('play', syncPlay);
    video.addEventListener('pause', pauseNarration);
    video.addEventListener('seeked', syncSeek);
    video.addEventListener('ended', syncSeek);
    video.volume = muteOriginalAudio ? 0 : narration.originalVolume;
    return () => {
      video.removeEventListener('play', syncPlay);
      video.removeEventListener('pause', pauseNarration);
      video.removeEventListener('seeked', syncSeek);
      video.removeEventListener('ended', syncSeek);
      audio.pause();
      video.volume = 1;
    };
  }, [previewNarration, fileUrl, narration.originalVolume, muteOriginalAudio]);

  const videoPreview = (
    <MediaPreviewCard
      statusLabel={file ? 'Ready to publish' : 'Upload preview'}
      ready={Boolean(file)}
      label="Video"
      footer={
        <>
          {file && (
            <div className="min-w-0">
              <p className="truncate text-[12px] font-semibold">{file.name}</p>
              <p className="mt-1 truncate font-mono text-[9px] text-muted-foreground">
                {(file.size / (1024 * 1024)).toFixed(1)} MB · ready to publish
              </p>
            </div>
          )}
          <div className="flex items-center gap-2.5 rounded-xl border border-border bg-surface-2 p-3">
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-surface-3 text-muted-foreground">
              <Upload className="size-3.5" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-[10px] font-semibold">Chunked upload</p>
              <p className="mt-0.5 text-[9px] leading-relaxed text-muted-foreground">
                Title, description &amp; thumbnail · up to 45 minutes · 1 GB.
              </p>
            </div>
          </div>
        </>
      }
    >
      <MediaPreviewMedia className="aspect-video">
        {file && fileUrl && !previewFailed ? (
          <>
            <video
              key={fileUrl}
              ref={previewVideoRef}
              src={fileUrl}
              controls
              playsInline
              preload="metadata"
              onError={() => setPreviewFailed(true)}
              className="h-full w-full object-contain"
            />
            <VideoAnimationOverlay
              videoRef={previewVideoRef}
              slots={animSlots}
              loops={animLoops}
              values={animValues}
              audioRef={previewSubtitles ? previewNarrationRef : undefined}
              captionCues={previewSubtitles ? captionCues : []}
              captionStyleId={captionStyleId}
              captionFontScale={captionFontScale}
            />
            {previewNarrationUrl ? (
              <audio
                key={previewNarrationUrl}
                ref={(audio) => {
                  previewNarrationRef.current = audio;
                  setPreviewNarration(audio);
                }}
                src={previewNarrationUrl}
                preload="metadata"
                className="sr-only"
                aria-label="Narration preview audio"
              />
            ) : null}
          </>
        ) : file && previewFailed ? (
          <div className="flex flex-col items-center gap-1.5 px-4 text-center">
            <TriangleAlert className="size-4 text-warning" aria-hidden />
            <p className="text-[10px] font-semibold text-white/75">
              Can’t preview this file
            </p>
            <p className="text-[9.5px] leading-relaxed text-white/60">
              Its format may not play here, but it can still be published as-is.
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-4 text-center text-white/60">
            <span className="grid size-9 place-items-center rounded-full border border-white/25 bg-white/10">
              <Play
                className="ml-0.5 size-3.5 fill-white/70 text-white/70"
                aria-hidden
              />
            </span>
            <p className="text-[9.5px] leading-relaxed">
              The video preview appears here
              <br />
              once you choose an MP4 or MOV.
            </p>
          </div>
        )}
      </MediaPreviewMedia>
    </MediaPreviewCard>
  );

  const speechText = normalizeSpeechText(narration.text);
  const avatarActive = Boolean(
    avatarJob && ACTIVE_AVATAR_STATUSES.includes(avatarJob.status)
  );
  const avatarStale = Boolean(
    avatarJob &&
      (avatarJob.text !== speechText ||
        avatarJob.avatarId !== avatarId ||
        avatarJob.voiceId !== avatarVoiceId ||
        avatarJob.speed !== narration.speed ||
        avatarJob.hasAlpha !== avatarTransparent)
  );
  const avatarReady = Boolean(
    narrationMode === 'avatar' &&
      avatarJob?.status === 'completed' &&
      avatarJob.publishState === 'ready' &&
      avatarJob.videoUrl &&
      !avatarStale &&
      !avatarAction
  );
  const narrating = narrationMode === 'voice' && narration.ready;
  let narrationBlockReason: string | undefined;
  if (narrationMode === 'avatar') {
    if (!speechText) narrationBlockReason = 'Write a narration script for the avatar';
    else if (avatarAction) narrationBlockReason = 'Wait for the avatar action to finish';
    else if (avatarActive)
      narrationBlockReason = 'Wait for the avatar video to finish generating';
    else if (avatarStale)
      narrationBlockReason = 'Regenerate the avatar for the updated script or settings';
    else if (!avatarJob)
      narrationBlockReason = 'Generate the avatar video before publishing';
    else if (avatarJob.publishState !== 'ready')
      narrationBlockReason =
        avatarJob.publishState === 'scheduled'
          ? 'This avatar is already attached to a scheduled post'
          : 'This avatar video is already being published or has been published';
    else if (avatarJob.status !== 'completed' || !avatarJob.videoUrl)
      narrationBlockReason = 'Generate a ready avatar video before publishing';
  } else if (narrationMode === 'voice') {
    narrationBlockReason = narration.unavailableReason;
  }

  async function publish() {
    if (!file) return;
    if (narrationBlockReason) {
      toast.error(narrationBlockReason);
      return;
    }
    if (file.size > MAX_BYTES) {
      toast.error('Videos must be 1 GB or smaller.');
      return;
    }
    if (targeting.trim()) {
      try {
        const parsed = JSON.parse(targeting);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('not an object');
        }
      } catch {
        toast.error('Audience targeting must be a JSON object.', {
          description: 'Example: {"geo_locations":{"countries":["PH"]}}',
        });
        return;
      }
    }
    let scheduledForIso: string | null = null;
    // The refused slot and the server's reported floor advance with the
    // monotonic clock. The pre-bake check and the post-bake recheck share one
    // projection so a long bake cannot leave a slot below the server's floor.
    // The stored floor is raw; each consumer applies the transit pad exactly
    // once at its own boundary — here for the pre-bake check, and inside the
    // retry hook for whatever the recheck passes it.
    const projectedServerFloor = () => {
      const refused = refusedSlotRef.current;
      if (!refused?.earliestMs) return 0;
      return refused.earliestMs + (performance.now() - refused.observedMonoMs);
    };
    const serverFloorNow = () => {
      const refused = refusedSlotRef.current;
      if (!refused) return 0;
      return Math.max(refused.ms, projectedServerFloor() + SERVER_FLOOR_TRANSIT_MS);
    };
    if (scheduleOn) {
      const schedule = resolveScheduledFor(scheduledFor);
      if (schedule.iso === null) {
        setScheduleError(schedule.error);
        return;
      }
      // A refused slot stays refused: cancelling the retry dialog returns to
      // the composer with that time still selected, so block it here instead
      // of uploading the same video to earn the same 400.
      const refused = refusedSlotRef.current;
      const floorMs = serverFloorNow();
      if (refused && new Date(schedule.iso).getTime() <= floorMs) {
        setScheduleError(retryAfterMessage(refused.label));
        return;
      }
      scheduledForIso = schedule.iso;
      setScheduleError('');
    }

    setBusy(true);
    setResults(null);
    setUploadPct(0);
    const generation = fileGeneration.current;
    try {
      // Bake the attached animations, and the requested voice-over or talking
      // avatar, into the footage first — the browser plays the video once,
      // records the composited canvas and the result is finalized to a
      // publishable MP4.
      const avatarBaking =
        narrationMode === 'avatar' && avatarReady && Boolean(avatarJob?.videoUrl);
      const narrationBlob = narrating ? narration.audio?.blob : undefined;
      const submitCaptionCues =
        narrating &&
        subtitlesEnabled &&
        providerSupportsWordBoundaries(narration.provider) &&
        narration.audio?.wordBoundaries?.length
          ? buildNarrationCaptionCues(narration.audio.wordBoundaries)
          : [];
      let uploadFile = file;
      if (
        (animations.length ||
          narrating ||
          avatarBaking ||
          muteOriginalAudio ||
          submitCaptionCues.length) &&
        fileUrl
      ) {
        setBakePct(0);
        try {
          const baked = await bakeAndFinalizeVideo({
            videoUrl: fileUrl,
            attachments: animations,
            values: animValues,
            narration: narrationBlob,
            captionCues: submitCaptionCues,
            captionStyleId,
            captionFontScale,
            avatarUrl:
              avatarBaking && avatarJob
                ? avatarMediaUrl(avatarJob.id)
                : undefined,
            avatarPlacement: avatarBaking ? avatarPlacement : undefined,
            originalAudioVolume: muteOriginalAudio
              ? 0
              : narrating || avatarBaking
                ? narration.originalVolume
                : undefined,
            onProgress: setBakePct,
          });
          // The route enforces the 1 GB cap after this fallback window; throw
          // here so an oversized bake still posts the original clip.
          if (baked.size > MAX_BYTES) {
            throw new Error(
              'The animated video would exceed the 1 GB upload limit.'
            );
          }
          uploadFile = baked;
        } catch (error) {
          // A replacement during the bake owns the composer now; the abandoned
          // render's failure is not this clip's business. When the generation
          // still matches, an explicitly requested voice-over or avatar fails
          // the attempt — posting the clip without it would publish something
          // the user never asked for — while a bare animation failure only
          // warns and falls back to the original clip.
          if (generation === fileGeneration.current) {
            if (
              narrating ||
              avatarBaking ||
              muteOriginalAudio ||
              submitCaptionCues.length
            ) {
              throw error;
            }
            toast.warning('Posting without the animation', {
              description:
                error instanceof Error
                  ? error.message
                  : 'The animation could not be rendered in this browser.',
            });
          }
        } finally {
          setBakePct(null);
        }
      }

      // A replacement picked during the bake makes this upload stale: the
      // fields now describe a different clip, so stop before prompting.
      if (generation !== fileGeneration.current) return;

      // The bake can run for the clip's full length; re-check against the
      // submit-time clock so the slot is still valid when the request lands.
      // On a miss, ask for a new time here — the baked file is reused, so
      // nothing is rendered or uploaded twice.
      if (scheduleOn) {
        const submit = await scheduleRetry.resolveSubmit(
          scheduledForRef.current,
          'video',
          {
            // The bake may have outlasted the slot's clearance of the server
            // floor, so the recheck must see the same advancing floor the
            // pre-bake check used — unpadded, because the hook applies the
            // transit pad itself. A previous transfer of this clip estimates
            // the next upload's lead; without it the suggestion can sit
            // inside the transfer it must survive.
            seedAfterMs:
              uploadEstimateRef.current?.generation === generation
                ? uploadEstimateRef.current.ms
                : undefined,
            serverEarliestMs: projectedServerFloor() || undefined,
            afterMs: refusedSlotRef.current?.ms,
            afterLabel: refusedSlotRef.current?.label,
          }
        );
        if (submit.kind === 'cancelled') return;
        // The dialog can sit open while the clip is replaced; the picked time
        // belongs to the abandoned attempt, so don't write it into the new one.
        if (generation !== fileGeneration.current) return;
        scheduledForIso = submit.iso;
        if (submit.picked) {
          scheduledForRef.current = submit.picked;
          setScheduledFor(submit.picked);
          setScheduleError('');
        }
      }

      const form = new FormData();
      form.append('video', uploadFile, uploadFile.name);
      form.append('title', title);
      form.append('description', description);
      if (thumbnail) form.append('thumbnail', thumbnail);
      if (targeting.trim()) form.append('feedTargeting', targeting.trim());
      form.append('pageIds', JSON.stringify(pages.selected));

      // Real progress for the browser→workbench leg (GB-scale transfers sit
      // on this path for minutes); the chunked server→Facebook leg that
      // follows is the "Publishing…" phase.
      const send = (body: FormData) =>
        new Promise<
          | { response: VideosPublishResponse }
          | { failure: { status: number; error: Error; earliest?: string } }
        >((resolve) => {
          const xhr = new XMLHttpRequest();
          xhr.open('POST', '/api/videos');
          xhr.upload.onprogress = (event) => {
            if (event.lengthComputable) {
              setUploadPct(Math.round((event.loaded / event.total) * 100));
            }
          };
          xhr.onload = () => {
            let response: VideosPublishResponse | null = null;
            try {
              response = JSON.parse(xhr.responseText) as VideosPublishResponse;
            } catch {
              response = null;
            }
            if (xhr.status >= 200 && xhr.status < 300) {
              resolve({ response: response ?? {} });
            } else {
              resolve({
                failure: {
                  status: xhr.status,
                  error: new Error(
                    response?.error ?? 'The video could not be published.'
                  ),
                  earliest:
                    typeof response?.earliest === 'string'
                      ? response.earliest
                      : undefined,
                },
              });
            }
          };
          xhr.onerror = () =>
            resolve({
              failure: {
                status: 0,
                error: new Error('The video could not be published.'),
              },
            });
          xhr.send(body);
        });

      // Unlike Reels/Compose this request carries the media itself, and the
      // server validates the slot only after the body arrives. A transfer
      // slower than the prompt's headroom would 400 the fresh time, so a
      // schedule rejection reopens the prompt with the measured upload time
      // added to the seed and resends — the bake and file in memory are
      // reused, only the transfer repeats.
      let data: VideosPublishResponse | null = null;
      let rejected = 0;
      // The picker value behind the slot in flight: a later edit must not
      // relabel the rejection message for a request already sent.
      let sentLabel = scheduledForRef.current;
      while (!data) {
        // Never resend a clip the user has already replaced.
        if (generation !== fileGeneration.current) return;
        if (scheduledForIso) form.set('scheduledFor', scheduledForIso);
        setUploadPct(0);
        const sentIso = scheduledForIso;
        const startedAt = performance.now();
        const result = await send(form);
        if ('response' in result) {
          data = result.response;
          break;
        }
        const { status, error, earliest } = result.failure;
        rejected += 1;
        const tooSoon =
          scheduleOn &&
          status === 400 &&
          error.message === SCHEDULE_TOO_SOON_ERROR;
        // The transfer clock is monotonic; wall-clock jumps must not fake a
        // longer (or shorter) upload than actually happened.
        const uploadMs = performance.now() - startedAt;
        // The next transfer of this clip will take about as long as this one.
        uploadEstimateRef.current = { generation, ms: uploadMs };
        // The server's own floor, kept as an absolute instant so the retry
        // hook can advance it with the monotonic clock while the dialog is
        // open — a browser clock correction must not shrink the lead.
        const serverEarliest = earliest ? new Date(earliest).getTime() : NaN;
        // Remember every matching refusal, even the one that spends the last
        // automatic retry: the composer would otherwise still hold that slot
        // and upload to it again from scratch.
        if (tooSoon && sentIso) {
          refusedSlotRef.current = {
            ms: new Date(sentIso).getTime(),
            label: sentLabel,
            // The received floor is stored raw: the transit pad is applied
            // once, by whichever consumer projects it — the pre-bake check
            // here, and the retry hook at its own boundary.
            earliestMs: Number.isNaN(serverEarliest) ? 0 : serverEarliest,
            observedMonoMs: performance.now(),
          };
        }
        if (!tooSoon || rejected > 2) {
          throw error;
        }
        // A replacement during the transfer makes this rejection stale: the
        // prompt and any picked time belong to the abandoned clip.
        if (generation !== fileGeneration.current) return;
        const submit = await scheduleRetry.resolveSubmit(
          scheduledForRef.current,
          'video',
          {
            seedAfterMs: uploadMs,
            serverEarliestMs: Number.isNaN(serverEarliest)
              ? undefined
              : serverEarliest,
            // The refused slot itself must not be offered again.
            afterMs: sentIso ? new Date(sentIso).getTime() : undefined,
            afterLabel: sentLabel,
            // The browser clock may still accept what the server refused.
            forcePrompt: true,
            message: slowUploadMessage(sentLabel),
          }
        );
        if (submit.kind === 'cancelled') return;
        if (generation !== fileGeneration.current) return;
        scheduledForIso = submit.iso;
        if (submit.picked) {
          sentLabel = submit.picked;
          scheduledForRef.current = submit.picked;
          setScheduledFor(submit.picked);
          setScheduleError('');
        }
      }
      refusedSlotRef.current = null;
      setResults(data.results ?? []);
      toast.success(scheduleOn ? 'Video scheduled' : 'Video published', {
        description: data.warning,
      });
      if (generation !== fileGeneration.current) return;
      applyVideoFile(null);
      setThumbnail(null);
      setTitle('');
      setDescription('');
      setMuteOriginalAudio(false);
      // Don't leak geo-targeting or the schedule toggle into the next video.
      setTargeting('');
      setScheduleOn(false);
      setScheduleError('');
    } catch (error) {
      toast.error('Video upload failed', {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
      setUploadPct(null);
    }
  }

  return (
    <PublishPage eyebrow="Publishing" title="Videos">
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start">
        <div className="min-w-0">
          <ComposerCard
            icon={<Film className="size-4" />}
            title="New video"
            badge="MP4/MOV · 1 GB max"
          >
            <FilePicker
            id="video-file"
            accept="video/mp4,video/quicktime"
            label="Choose an MP4 or MOV"
            hint="1 GB max"
            file={file}
            onPick={applyVideoFile}
            onClear={() => applyVideoFile(null)}
            icon={<Video className="size-3.5" />}
            validate={(picked) =>
              mediaFileError(picked, {
                types: ['video/mp4', 'video/quicktime'],
                extensions: ['.mp4', '.mov'],
                typeLabel: 'an MP4 or MOV file',
                maxBytes: MAX_BYTES,
                maxLabel: '1 GB',
              })
            }
          />

          {file && (
            <div className="rounded-lg border border-border/80 bg-muted/20 p-3">
              <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-xs font-semibold">
                <span className="flex items-center gap-2">
                  <VolumeX className="size-4 text-muted-foreground" aria-hidden />
                  Mute original audio
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={muteOriginalAudio}
                  onChange={(event) => setMuteOriginalAudio(event.target.checked)}
                  disabled={busy}
                  className="size-4 accent-[var(--brand)]"
                />
              </label>
              <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
                Removes the attached video’s audio from the published video. Voice-over narration stays audible.
              </p>
            </div>
          )}

          {file && (
            <VideoAnimationPicker
              slots={animSlots}
              loops={animLoops}
              values={animValues}
              disabled={busy}
              onSelect={selectAnimation}
              onLoopChange={(slot, loop) =>
                setAnimLoops((current) => ({ ...current, [slot]: loop }))
              }
              onFieldChange={setAnimationField}
            />
          )}

          {file && (
            <div className="space-y-3">
              <NarrationModeSelector
                mode={narrationMode}
                onModeChange={changeNarrationMode}
                disabled={busy}
              />
              {narrationMode === 'voice' ? (
                <>
                  <VideoNarrationScript
                    id="video-narration-script"
                    value={narration.text}
                    onChange={narration.setText}
                    sourceText={description}
                    disabled={busy}
                    generating={narration.generating}
                  />
                  <VideoNarrationPanel
                    narration={narration}
                    originalAudioMuted={muteOriginalAudio}
                    subtitlesEnabled={subtitlesEnabled}
                    onSubtitlesEnabledChange={setSubtitlesEnabled}
                    captionStyleId={captionStyleId}
                    onCaptionStyleIdChange={setCaptionStyleId}
                    captionFontScale={captionFontScale}
                    onCaptionFontScaleChange={setCaptionFontScale}
                    disabled={busy}
                  />
                </>
              ) : null}
              {narrationMode === 'avatar' ? (
                <>
                  <VideoNarrationScript
                    id="video-avatar-script"
                    value={narration.text}
                    onChange={narration.setText}
                    sourceText={description}
                    disabled={busy}
                    generating={narration.generating}
                  />
                  <TalkingAvatarPanel
                    avatarId={avatarId}
                    onAvatarChange={changeAvatar}
                    voiceId={avatarVoiceId}
                    onVoiceChange={setAvatarVoiceId}
                    speed={narration.speed}
                    onSpeedChange={narration.setSpeed}
                    transparent={avatarTransparent}
                    onTransparentChange={setAvatarTransparent}
                    transparencySupported={transparencySupported}
                    job={avatarJob}
                    busy={Boolean(avatarAction)}
                    error={
                      avatarError ||
                      (avatarJob?.status === 'failed'
                        ? avatarJob.error ?? ''
                        : '')
                    }
                    stale={avatarStale}
                    hasText={Boolean(speechText)}
                    hasMedia={Boolean(file)}
                    disabled={busy}
                    onGenerate={() => void generateAvatar()}
                    onCancel={() => void cancelAvatar()}
                    onRemove={() => void removeAvatar()}
                    captionFontScale={captionFontScale}
                  />
                  {avatarReady && avatarJob?.videoUrl ? (
                    <AvatarOverlayEditor
                      avatarUrl={avatarMediaUrl(avatarJob.id)}
                      baseVideoUrl={fileUrl}
                      images={[]}
                      placement={avatarPlacement}
                      onPlacementChange={setAvatarPlacement}
                      originalAudioVolume={narration.originalVolume}
                      onOriginalAudioVolumeChange={narration.setOriginalVolume}
                      transparent={avatarJob.hasAlpha}
                      disabled={busy}
                    />
                  ) : null}
                </>
              ) : null}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="video-title" hint={`${title.length}/200`}>
                Title
              </FieldLabel>
              <input
                id="video-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                disabled={busy}
                maxLength={200}
                placeholder="Headline for the video"
                className={inputClass}
              />
            </div>
            <div>
              <FieldLabel htmlFor="video-thumbnail" hint="JPEG/PNG/WebP · 20 MB">
                Thumbnail
              </FieldLabel>
              <input
                id="video-thumbnail"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={busy}
                onChange={(event) => {
                  const picked = event.target.files?.[0] ?? null;
                  event.target.value = '';
                  if (picked) {
                    const reason = mediaFileError(picked, {
                      types: ['image/jpeg', 'image/png', 'image/webp'],
                      typeLabel: 'a JPEG, PNG, or WebP image',
                      maxBytes: 20 * 1024 * 1024,
                      maxLabel: '20 MB',
                    });
                    if (reason) {
                      toast.error(reason);
                      return;
                    }
                  }
                  setThumbnail(picked);
                }}
                className="mt-1.5 block w-full text-xs text-muted-foreground file:mr-2 file:rounded-md file:border file:border-border file:bg-surface-2 file:px-2 file:py-1 file:text-[11px] file:font-semibold file:text-foreground"
              />
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="video-description" hint={`${description.length}/5000`}>
              Description
            </FieldLabel>
            <textarea
              id="video-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              disabled={busy}
              rows={4}
              maxLength={5000}
              placeholder="Describe the video…"
              className={textareaClass}
            />
          </div>

          <div>
            <FieldLabel htmlFor="video-targeting" hint="Optional JSON">
              Audience targeting
            </FieldLabel>
            <textarea
              id="video-targeting"
              value={targeting}
              onChange={(event) => setTargeting(event.target.value)}
              disabled={busy}
              rows={3}
              spellCheck={false}
              placeholder={'{"geo_locations":{"countries":["PH"]}}'}
              className={`${textareaClass} font-mono text-xs`}
            />
          </div>

          <PageSelector
            pages={pages.pages}
            selected={pages.selected}
            onSelect={pages.selectOne}
            loading={pages.loading}
            disabled={busy}
          />

          <ScheduleField
            enabled={scheduleOn}
            onEnabled={setScheduleOn}
            value={scheduledFor}
            onChange={(next) => {
              setScheduledFor(next);
              setScheduleError('');
            }}
            error={scheduleError}
            disabled={busy}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="brand"
              size="sm"
              onClick={publish}
              disabled={
                !file ||
                busy ||
                !pages.selected.length ||
                Boolean(narrationBlockReason)
              }
            >
              <Video className="size-3.5" aria-hidden />
              {bakePct != null
                ? `Rendering ${Math.round(bakePct * 100)}%…`
                : busy
                  ? uploadPct != null && uploadPct < 100
                    ? `Uploading ${uploadPct}%…`
                    : 'Publishing…'
                  : scheduleOn
                    ? 'Schedule video'
                    : 'Publish video'}
            </Button>
            {file && (
              <span className="text-[10px] text-muted-foreground">
                {animations.length
                  ? bakePct != null
                    ? `Baking ${animationLabel} into the footage — keep this tab open.`
                    : `${animationLabel} ${animations.length > 1 ? 'are' : 'is'} rendered into the video when you post.`
                  : `${(file.size / (1024 * 1024)).toFixed(1)} MB`}
              </span>
            )}
          </div>

            <ResultList results={results ?? []} />
          </ComposerCard>
        </div>
        <aside className="self-start xl:sticky xl:top-[70px]">{videoPreview}</aside>
      </div>
      {scheduleRetry.dialog}
      <AssistantChat
        draft={description}
        disabled={busy}
        revision={composerRevision}
        // A reply that lands mid-attempt must not rewrite the description the
        // retry already captured; a ref avoids the stale closure from the
        // render that sent the request.
        onDraftChange={(text) => {
          if (busyRef.current) return false;
          setDescription(text);
          return true;
        }}
        contextLabel="video description (5,000 character limit)"
      />
    </PublishPage>
  );
}
