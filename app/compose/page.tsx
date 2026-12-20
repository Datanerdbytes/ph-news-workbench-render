'use client';

import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarClock,
  ChevronDown,
  Copy,
  ImagePlus,
  Loader2,
  Newspaper,
  PenLine,
  Pencil,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  VolumeX,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { AppFrame } from '@/components/app-frame';
import { aspectPreset, DEFAULT_FRAME, type VideoFrame } from '@/lib/videos/frame';
import { loadStoredFrame, saveStoredFrame } from '@/lib/videos/frame-storage';
import { exportFormatLabel } from '@/lib/videos/export-format';
import { useVideoProjectDraft, type VideoDraftData } from '@/lib/videos/use-video-project-draft';
import { parseTimelineSnapshot, sameVideoFile } from '@/lib/videos/project-storage';
import {
  readScriptAutosave,
  shouldPreferScriptAutosave,
  writeScriptAutosave,
} from '@/lib/compose/script-autosave';
import { pickMimeType } from '@/lib/reels/bake';
import { AssistantChat } from '@/components/assistant-chat';
import {
  VoiceOverPanel,
  type VoiceOverAudio,
} from '@/components/compose/voice-over-panel';
import { NarrationCaptionControls } from '@/components/compose/narration-caption-controls';
import {
  NarrationModeSelector,
  type NarrationMode,
} from '@/components/compose/narration-mode-selector';
import { TalkingAvatarPanel } from '@/components/compose/talking-avatar-panel';
import { AvatarOverlayEditor } from '@/components/compose/avatar-overlay-editor';
import { SlideshowStylePicker } from '@/components/compose/slideshow-style-picker';
import {
  SlideshowCanvasFrame,
  useNarrationPeaks,
} from '@/components/compose/slideshow-post-preview';
import { FacebookMark } from '@/components/facebook-mark';
import { useFacebookConnection } from '@/components/facebook-connection';
import { useYouTubeConnection } from '@/components/youtube-connection';
import { useInstagramConnection } from '@/components/instagram-connection';
import { EditorPublishTargets } from '@/components/compose/editor-publish-targets';
import { useEditorPublish } from '@/components/compose/use-editor-publish';
import { FacebookPreview } from '@/components/facebook-preview';
import {
  FilePicker,
  PageSelector,
  defaultScheduleValue,
  mediaFileError,
  scheduleBounds,
  useManagedPages,
  useScheduleClock,
} from '@/components/publishing/publish-page';
import { resolveScheduledFor } from '@/lib/publishing/schedule';
import { useScheduleRetry } from '@/components/publishing/schedule-retry-dialog';
import { StatusPill } from '@/components/status-pill';
import { Button } from '@/components/ui/button';
import { ConfirmIconButton } from '@/components/ui/confirm-button';
import { ErrorState } from '@/components/ui/error-state';
import {
  formatCost,
  detectDraftLanguage,
  imageSrc,
  stripMarkdown,
  wordCount,
} from '@/lib/format';
import { stageUpload } from '@/lib/stage-client';
import { deleteStagedBlob } from '@/lib/blob-cleanup';
import { pauseOtherAudio } from '@/lib/media-playback';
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
import { shouldDeleteAvatarCompositeAfterPublishFailure } from '@/lib/avatar/publish-cleanup';
import { deriveFacebookVideoFormat } from '@/lib/publishing/facebook-format';
import { supportsTransparentAvatarPreview } from '@/lib/avatar/output';
import { normalizeSpeechText } from '@/lib/tts/text';
import {
  defaultVoiceForLanguage,
  type TtsVoiceId,
} from '@/lib/tts/voices';
import {
  DEFAULT_TTS_PROVIDER,
  defaultVoiceForProvider,
  isTtsProviderId,
  isVoiceForProvider,
  providerSupportsLanguage,
  providerSupportsSpeed,
  providerSupportsWordBoundaries,
  readAssemblyAiVoiceIds,
  readElevenLabsVoiceIds,
  type TtsProviderId,
} from '@/lib/tts/providers';
import { fetchQueueItem, fetchQueuePage, type QueueItem } from '@/lib/story-queue';
import {
  MediaPreviewCard,
  MediaPreviewMedia,
} from '@/components/publishing/media-preview-card';
import { VideoAnimationPicker } from '@/components/videos/video-animation-picker';
import { VideoAnimationOverlay } from '@/components/videos/video-animation-overlay';
import { bakeAndFinalizeVideo } from '@/lib/videos/bake';
import {
  stripAudioInBrowser,
  trimVideoInBrowser,
} from '@/lib/reels/browser-normalize';
import { MAX_BROWSER_AUDIO_STRIP_BYTES } from '@/lib/reels/limits';
import { isTrimOnly, timelineDuration, type EditorTimeline } from '@/lib/videos/edits';
import VideoEditor from '@/components/compose/video-editor/video-editor';
import {
  fetchValidatedAvatarBlob,
  flattenTransparentAvatar,
} from '@/lib/videos/avatar-video';
import {
  alignWordBoundariesToSilences,
  detectSilences,
} from '@/lib/avatar/caption-alignment';
import { bakeAndFinalizeNarratedSlideshow } from '@/lib/videos/slideshow';
import { downloadVideoFile } from '@/lib/videos/download';
import { DEFAULT_SLIDESHOW_PRESET_ID } from '@/lib/videos/slideshow-presets';
import {
  DEFAULT_AVATAR_PLACEMENT,
  type AvatarPlacement,
} from '@/lib/videos/composition';
import {
  attachmentsFromSlots,
  presetDefaultValues,
  type PresetSlot,
  type PresetValues,
} from '@/lib/videos/presets';
import {
  DEFAULT_CAPTION_FONT_SCALE,
  buildNarrationCaptionCues,
  type NarrationCaptionCue,
  type NarrationCaptionStyleId,
} from '@/lib/narration-captions';
import {
  normalizeTtsWordBoundaries,
  type TtsWordBoundary,
} from '@/lib/tts/boundaries';
import type {
  VideoSlotLoops,
  VideoSlotSelection,
} from '@/components/videos/video-animation-picker';

// Stable identity: a fresh `[]` each render would re-run the preview overlay
// and slideshow paint effects on every keystroke while subtitles are off.
const NO_CAPTION_CUES: NarrationCaptionCue[] = [];

const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
// A bake records the clip in real time and the API cannot cancel one, so a
// cancelled schedule leaves its render draining in the background. Two cover
// that render plus the composer's active one; a third attempt falls back to
// the original clip until one drains instead of stacking recorders.
const MAX_CONCURRENT_BAKES = 2;
// Stripping audio is an ffmpeg.wasm job with no recorder, so it gets its own
// budget: an abandoned conversion must not occupy a slot a real-time bake
// needs (and vice versa).
const MAX_CONCURRENT_STRIPS = 2;
const MUTED_PREVIEW_ERROR =
  'The muted video preview is unavailable. Reattach the clip or remove the overlay before publishing.';
const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

function isAvatarJobActive(job: PublicAvatarJob | null): boolean {
  return Boolean(job && ACTIVE_AVATAR_STATUSES.includes(job.status));
}

function publishButtonLabel(
  baking: boolean,
  bakePct: number | null,
  publishing: boolean,
  mutingAudioOnly = false
): string {
  if (baking) {
    const pct = `${Math.round((bakePct ?? 0) * 100)}%`;
    return mutingAudioOnly ? `Muting audio ${pct}…` : `Rendering ${pct}…`;
  }
  if (publishing) return 'Publishing…';
  return 'Publish';
}

type DraftStats = {
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
};

function WorkspaceSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading the Compose workspace"
      className="animate-pulse space-y-5"
    >
      <div className="h-44 rounded-[18px] bg-ink/90" />
      <div className="rounded-[18px] border border-border bg-card p-5">
        <div className="h-3 w-16 rounded bg-muted" />
        <div className="mt-4 h-[220px] w-full rounded bg-muted/60" />
      </div>
    </div>
  );
}

function EmptyWorkspace({ onOpenSources }: { onOpenSources: () => void }) {
  return (
    <div className="compose-empty p-8 text-center">
      <div className="max-w-sm">
        <span className="mx-auto grid size-12 place-items-center rounded-xl bg-[var(--compose-accent-soft)] text-[var(--compose-accent)]">
          <Newspaper className="size-5" aria-hidden />
        </span>
        <h2 className="mt-5 font-display text-3xl font-semibold tracking-[-0.04em]">
          The desk is quiet
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[var(--compose-muted)]">
          Pick a story from Sources to start drafting.
        </p>
        <Button
          variant="brand"
          size="sm"
          className="mt-5"
          onClick={onOpenSources}
        >
          <Newspaper className="size-3.5" aria-hidden />
          Open Sources
        </Button>
      </div>
    </div>
  );
}

function ComposeWorkspace() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const facebook = useFacebookConnection();
  const youtubeConnection = useYouTubeConnection();
  const instagramConnection = useInstagramConnection();
  const pages = useManagedPages();
  const selectedPage = pages.pages.find((page) => page.id === pages.selected[0]);
  const [, setItems] = useState<QueueItem[]>([]);
  const [selected, setSelected] = useState<QueueItem | null>(null);
  const [draft, setDraft] = useState('');
  // Collapsible Compose sections (Variant B): script/narration and media
  // start open; the tall avatar overlay editor starts collapsed behind a
  // status summary so the page stays short without hiding blockers.
  const [openSections, setOpenSections] = useState({
    script: true,
    avatar: false,
    media: true,
  });
  const [stats, setStats] = useState<DraftStats | null>(null);
  const [language, setLanguage] = useState<'en' | 'tl'>('en');
  const [images, setImages] = useState<string[]>([]);
  const [imagesBusy, setImagesBusy] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  // Optional video attachment — one media type per post: attaching a video
  // clears the images, attaching an image clears the video. The file stages
  // straight from the browser to storage; publish/schedule reference the URL.
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoStaging, setVideoStaging] = useState(false);
  const [videoStagingFailed, setVideoStagingFailed] = useState(false);
  const [videoPct, setVideoPct] = useState<number | null>(null);
  const [videoPreviewFailed, setVideoPreviewFailed] = useState(false);
  // Mutes the attached clip's own audio in the published post. Voice-over and
  // avatar speech stay audible — only the footage's track is removed.
  const [muteOriginalAudio, setMuteOriginalAudio] = useState(false);
  // CapCut-style multi-track edits (A-roll trim + B-roll + timed text). Kept
  // in ComposeWorkspace state so opening/closing the editor and the publish
  // pipeline share one source of truth; reset when the clip changes.
  const [editorOpen, setEditorOpen] = useState(false);
  const [timeline, setTimeline] = useState<EditorTimeline>({
    aRoll: { trim: null },
    bRoll: [],
    texts: [],
  });
  // Source duration of the attached clip, needed to bound trims/windows. Read
  // from the preview element once its metadata loads.
  const [aRollDuration, setARollDuration] = useState(0);
  // Output frame (aspect preset + fit), owned here so the editor preview and
  // every publish/download bake share the same dimensions. Restored from
  // localStorage on mount so the choice survives a reload (Phase 4).
  const [videoFrame, setVideoFrame] = useState<VideoFrame>(DEFAULT_FRAME);
  useEffect(() => {
    setVideoFrame(loadStoredFrame(window.localStorage));
     
  }, []);
  const handleVideoFrameChange = useCallback((next: VideoFrame) => {
    setVideoFrame(next);
    saveStoredFrame(next, window.localStorage);
  }, []);
  const hasEdits = Boolean(
    timeline.aRoll.trim ||
    timeline.aRoll.segments?.length ||
    timeline.bRoll.length ||
    timeline.texts.length ||
    timeline.aRoll.width !== undefined ||
    // Image clips and placed avatar clips are bake-only edits: without
    // counting them here, avatar/image-only edits would silently drop out
    // of the publish/export bake (timeline is only passed when hasEdits).
    (timeline.images?.length ?? 0) > 0 ||
    timeline.avatarClips !== undefined
  );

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
  const [baking, setBaking] = useState(false);
  const [bakePct, setBakePct] = useState<number | null>(null);
  const [avatarDownloading, setAvatarDownloading] = useState(false);
  const [avatarDownloadPct, setAvatarDownloadPct] = useState<number | null>(null);
  const [avatarDownloadError, setAvatarDownloadError] = useState('');
  // In-editor video export (Phase 3): bakes the current timeline+frame and
  // downloads the MP4/WebM without staging or publishing.
  const [videoExporting, setVideoExporting] = useState(false);
  const [videoExportPct, setVideoExportPct] = useState<number | null>(null);
  const [videoExportError, setVideoExportError] = useState('');
  // Elapsed seconds during a realtime render, for the progress hint.
  const [videoExportElapsedSec, setVideoExportElapsedSec] = useState(0);
  const videoExportSequence = useRef(0);
  useEffect(() => {
    if (!videoExporting) return;
    setVideoExportElapsedSec(0);
    const started = performance.now();
    const timer = setInterval(() => {
      setVideoExportElapsedSec((performance.now() - started) / 1000);
    }, 1000);
    return () => clearInterval(timer);
  }, [videoExporting]);
  const imagesBusyRef = useRef(false);
  const imagesRef = useRef(images);
  const videoPreviewUrlRef = useRef(videoPreviewUrl);
  useLayoutEffect(() => {
    imagesRef.current = images;
    videoPreviewUrlRef.current = videoPreviewUrl;
  }, [images, videoPreviewUrl]);
  // State disables the controls, while these refs close the gap before React
  // commits and let an abandoned render discard its result.
  const avatarDownloadingRef = useRef(false);
  const schedulingRef = useRef(false);
  const avatarDownloadSequence = useRef(0);
  const editorLockSequence = useRef(0);
  const animations = attachmentsFromSlots(animSlots, animLoops);
  const [narrationMode, setNarrationMode] = useState<NarrationMode>('off');
  const voiceOverEnabled = narrationMode === 'voice';
  const [showWaveform, setShowWaveform] = useState(true);
  // Photo-motion preset for the narrated slideshow (straight cuts by default).
  const [slideshowPresetId, setSlideshowPresetId] = useState<string>(
    DEFAULT_SLIDESHOW_PRESET_ID
  );
  // Repeat the photos when the narration outlasts them, instead of stretching.
  const [loopPhotos, setLoopPhotos] = useState(false);
  const [ttsProvider, setTtsProvider] = useState<TtsProviderId>(DEFAULT_TTS_PROVIDER);
  const [ttsConfigured, setTtsConfigured] = useState(false);
  const [ttsSettingsLoading, setTtsSettingsLoading] = useState(true);
  const [ttsSettingsRefreshing, setTtsSettingsRefreshing] = useState(false);
  const [ttsSettingsLoaded, setTtsSettingsLoaded] = useState(false);
  const ttsSettingsLoadedRef = useRef(false);
  const ttsSettingsRequestId = useRef(0);
  const [ttsSettingsError, setTtsSettingsError] = useState('');
  const [assemblyAiVoiceIds, setAssemblyAiVoiceIds] = useState<string[]>([]);
  const [elevenLabsVoiceIds, setElevenLabsVoiceIds] = useState<string[]>([]);
  const [voiceOverVoiceId, setVoiceOverVoiceId] = useState(() =>
    defaultVoiceForProvider(DEFAULT_TTS_PROVIDER, 'en')
  );
  const [avatarVoiceId, setAvatarVoiceId] = useState<TtsVoiceId>('en-PH-RosaNeural');
  const [speechSpeed, setSpeechSpeed] = useState(1);
  const [originalVolume, setOriginalVolume] = useState(0.25);
  const [narration, setNarration] = useState<VoiceOverAudio | null>(null);
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(true);
  const [captionStyleId, setCaptionStyleId] =
    useState<NarrationCaptionStyleId>('bounce');
  const [captionFontScale, setCaptionFontScale] = useState(
    DEFAULT_CAPTION_FONT_SCALE,
  );
  const [ttsGenerating, setTtsGenerating] = useState(false);
  const [ttsError, setTtsError] = useState('');
  const ttsSequence = useRef(0);
  const videoStageSequence = useRef(0);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const narrationUrlRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadTtsSettings() {
      const requestId = ++ttsSettingsRequestId.current;
      if (!ttsSettingsLoadedRef.current) setTtsSettingsLoading(true);
      else setTtsSettingsRefreshing(true);
      setTtsSettingsError('');
      try {
        const response = await fetch('/api/workspace', { cache: 'no-store' });
        if (!response.ok) throw new Error('Could not load the saved voice-over provider.');
        const data = await response.json();
        if (!active || requestId !== ttsSettingsRequestId.current) return;
        const nextProvider = isTtsProviderId(data.ttsProvider)
          ? data.ttsProvider
          : DEFAULT_TTS_PROVIDER;
        const nextVoiceIds = readAssemblyAiVoiceIds(data.assemblyAiVoiceIds);
        const nextElevenLabsVoiceIds = readElevenLabsVoiceIds(data.elevenLabsVoiceIds);
        setTtsProvider(nextProvider);
        setTtsConfigured(data.ttsConfigured === true);
        setAssemblyAiVoiceIds(nextVoiceIds);
        setElevenLabsVoiceIds(nextElevenLabsVoiceIds);
        setVoiceOverVoiceId((current) =>
          isVoiceForProvider(current, nextProvider, nextVoiceIds, nextElevenLabsVoiceIds)
            ? current
            : defaultVoiceForProvider(nextProvider, language)
        );
        ttsSettingsLoadedRef.current = true;
        setTtsSettingsLoaded(true);
      } catch {
        if (active && requestId === ttsSettingsRequestId.current) {
          setTtsSettingsError(
            'Could not load the saved voice-over provider. Reopen Settings and try again.'
          );
        }
      } finally {
        if (active && requestId === ttsSettingsRequestId.current) {
          setTtsSettingsLoading(false);
          setTtsSettingsRefreshing(false);
        }
      }
    }
    const refreshOnFocus = () => void loadTtsSettings();
    void loadTtsSettings();
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      active = false;
      window.removeEventListener('focus', refreshOnFocus);
    };
  }, [language]);
  const [avatarId, setAvatarId] = useState<AvatarId>(DEFAULT_AVATAR_ID);
  const [avatarTransparent, setAvatarTransparent] = useState(false);
  const [transparencySupported, setTransparencySupported] = useState(true);
  const [avatarPlacement, setAvatarPlacement] = useState<AvatarPlacement>(
    DEFAULT_AVATAR_PLACEMENT,
  );
  const handleTimelineChange = useCallback((next: EditorTimeline) => {
    setTimeline(next);
    if (next.avatarPlacement) setAvatarPlacement(next.avatarPlacement);
  }, []);
  // Phase 4 project recovery: persist the video, timeline, and avatar layout.
  const composerHasMediaRef = useRef(false);
  // Set when a draft was applied this mount; the initial story-selection
  // reset must not wipe a just-restored project (see story effect below).
  const draftRestoredRef = useRef(false);
  // Drafts saved before avatar sessions were persisted carry no session to
  // re-apply; when one is restored this flags a one-shot attempt to adopt
  // the matching ready job once it (and the story text) have loaded.
  const legacyAvatarCandidateRef = useRef(false);
  // Set when Avatar mode is entered (manually or via legacy restore): the
  // next ready job whose script matches the composer text lends its
  // selections (avatar/voice/speed/transparency) so the job is not
  // instantly "stale" against post-refresh defaults. Cleared on sync or
  // when leaving Avatar mode, so later manual selection changes stand.
  const avatarSelectionSyncPendingRef = useRef(false);
  const avatarRetryTextRef = useRef('');
  useLayoutEffect(() => {
    composerHasMediaRef.current = Boolean(videoFile || hasEdits);
  }, [videoFile, hasEdits]);
  const restoreVideoProject = useCallback((draft: VideoDraftData) => {
    if (draft.videoFile) {
      draftRestoredRef.current = true;
      setVideoFile(draft.videoFile);
      setVideoPreviewUrl(URL.createObjectURL(draft.videoFile));
      // Re-stage like a fresh attach so publish paths that require the
      // staged URL (and the proof card's Ready state) work after refresh
      // without forcing a manual re-attach.
      void stageVideo(draft.videoFile);
    }
    const restoredTimeline = parseTimelineSnapshot({ ...draft.timeline, version: draft.version });
    if (restoredTimeline) setTimeline(restoredTimeline);
    if (restoredTimeline?.avatarPlacement ?? draft.avatarPlacement) {
      setAvatarPlacement((restoredTimeline?.avatarPlacement ?? draft.avatarPlacement)!);
    }
    applyDraftAvatarSession(draft);
    beginLegacyAvatarRestore(draft);
    toast.info('Restored your video edits', {
      description: 'Recovered the last saved draft of your video project.',
    });
  }, []);
  const {
    savedDraft,
    restoreSettled: draftRestoreSettled,
    applySavedDraft,
  } = useVideoProjectDraft({
    videoFile,
    timeline,
    avatarPlacement,
    avatarSession:
      narrationMode === 'avatar'
        ? {
            avatarId,
            voiceId: avatarVoiceId,
            speed: speechSpeed,
            transparent: avatarTransparent,
          }
        : undefined,
    hasEdits,
    onRestore: restoreVideoProject,
    // Only auto-restore when the composer is empty — never clobber a loaded
    // story. A blocked draft stays available via the resume banner below.
    canRestore: () => !composerHasMediaRef.current,
  });
  // A saved draft for a different (or no) attached clip can be resumed by
  // hand; once the matching clip is attached its edits are already live.
  const resumableDraft =
    draftRestoreSettled &&
    savedDraft?.videoFile &&
    !(videoFile && sameVideoFile(videoFile, savedDraft.videoFile))
      ? savedDraft
      : null;
  const [avatarJob, setAvatarJob] = useState<PublicAvatarJob | null>(null);
  const [avatarAction, setAvatarAction] = useState<
    'creating' | 'canceling' | 'removing' | null
  >(null);
  const [avatarError, setAvatarError] = useState('');
  // Word boundaries for the avatar voice — fetched once per completed job so
  // the caption canvas has timing data even though the audio lives inside the
  // avatar video and not in a separate narration blob.
  const [avatarWordBoundaries, setAvatarWordBoundaries] = useState<
    TtsWordBoundary[] | null
  >(null);
  const avatarSequence = useRef(0);
  const avatarAbortRef = useRef<AbortController | null>(null);
  const avatarJobRef = useRef<PublicAvatarJob | null>(null);
  useEffect(() => {
    avatarJobRef.current = avatarJob;
  }, [avatarJob]);
  // Latest draft text for callbacks captured by stable useCallbacks (the
  // draft-restore path calls refreshAvatarJobs from a []-deps closure
  // whose `draft` state would still be the initial empty render).
  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    setTransparencySupported(supportsTransparentAvatarPreview());
  }, []);

  // Fetch word boundaries for the avatar voice whenever the completed job
  // changes. These drive the caption canvas for Talking Avatar mode.
  // The TTS call is intentionally lightweight: it uses the Azure neural voice
  // that the avatar already synthesised, so the timing aligns with the video.
  useEffect(() => {
    const shouldFetch =
      subtitlesEnabled &&
      narrationMode === 'avatar' &&
      avatarJob?.status === 'completed' &&
      (avatarJob.publishState === 'ready' || avatarJob.publishState === 'published');

    if (!shouldFetch) {
      // Schedule the reset asynchronously so React Compiler can memoize safely.
      const id = setTimeout(() => setAvatarWordBoundaries(null), 0);
      return () => clearTimeout(id);
    }

    const jobId = avatarJob.id;
    const text = avatarJob.text;
    const voiceId = avatarJob.voiceId;
    const speed = avatarJob.speed;
    let cancelled = false;
    const controller = new AbortController();
    // A failed fetch must not leave the previous job's timings in place:
    // stale boundaries from another voice/job would otherwise pass the
    // previewSubtitles gate and burn mismatched captions onto this job.
    const clearIfCurrent = () => {
      if (!cancelled && avatarJobRef.current?.id === jobId) {
        setAvatarWordBoundaries(null);
      }
    };
    void (async () => {
      try {
        const response = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text,
            voiceId,
            speed,
            includeWordBoundaries: true,
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          clearIfCurrent();
          return;
        }
        if (cancelled) return;
        let boundaries: TtsWordBoundary[] | undefined;
        let referenceAudio: Blob | null = null;
        if (response.headers.get('Content-Type')?.includes('multipart/form-data')) {
          const formData = await response.formData();
          const audioPart = formData.get('audio');
          if (audioPart instanceof Blob) referenceAudio = audioPart;
          const metadata = formData.get('metadata');
          if (typeof metadata === 'string') {
            let parsed: { wordBoundaries?: unknown };
            try { parsed = JSON.parse(metadata) as { wordBoundaries?: unknown }; }
            catch { clearIfCurrent(); return; }
            boundaries = normalizeTtsWordBoundaries(parsed.wordBoundaries);
          }
        }
        // The provider's take runs ~2% faster than this reference TTS
        // (plus a small intro offset), so raw timings drift seconds out
        // of sync by the end. Warp them onto the avatar audio clock via
        // matched pause landmarks; fall back to raw timings on failure.
        if (!cancelled && boundaries?.length && referenceAudio) {
          try {
            const audioCtx = new AudioContext();
            try {
              const synthBuffer = await audioCtx.decodeAudioData(
                await referenceAudio.arrayBuffer(),
              );
              const synthSilences = detectSilences(
                synthBuffer.getChannelData(0),
                synthBuffer.sampleRate,
              );
              const avatarBlob = await fetchValidatedAvatarBlob(
                avatarMediaUrl(jobId),
              );
              const avatarBuffer = await audioCtx.decodeAudioData(
                await avatarBlob.arrayBuffer(),
              );
              boundaries = alignWordBoundariesToSilences(
                boundaries,
                synthSilences,
                detectSilences(
                  avatarBuffer.getChannelData(0),
                  avatarBuffer.sampleRate,
                ),
                synthBuffer.duration,
                avatarBuffer.duration,
              );
            } finally {
              await audioCtx.close().catch(() => {});
            }
          } catch {
            // Keep the raw reference timings.
          }
        }
        if (!cancelled && avatarJobRef.current?.id === jobId) {
          setAvatarWordBoundaries(boundaries?.length ? boundaries : null);
        }
      } catch {
        // Caption timing is best-effort, but never keep another job's.
        clearIfCurrent();
      }
    })();
    return () => { cancelled = true; controller.abort(); };
  }, [
    subtitlesEnabled,
    narrationMode,
    avatarJob,
  ]);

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
  const selectionRef = useRef<number | null>(null);
  const [itemsLoading, setItemsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [draftLoadFailed, setDraftLoadFailed] = useState(false);
  const [drafting, setDrafting] = useState(false);
  // Bumped when the composer switches stories or drops the draft, so an
  // assistant reply for the old draft cannot refill the new one.
  const [composerRevision, setComposerRevision] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const scheduleButtonRef = useRef<HTMLButtonElement>(null);
  const scheduleInputRef = useRef<HTMLInputElement>(null);
  const [scheduleError, setScheduleError] = useState('');
  const [scheduledFor, setScheduledFor] = useState(defaultScheduleValue);
  const [scheduling, setScheduling] = useState(false);
  // The draft editor lock is separate from `scheduling`: cancelling a long
  // bake hands editing back immediately while the abandoned attempt unwinds.
  const [editorLocked, setEditorLocked] = useState(false);
  // The attempt whose schedule request is on the wire: past that point Cancel
  // cannot abort it, so the button becomes a non-cancellable waiting state.
  // Scoping it to the attempt stops an abandoned bake's finally from releasing
  // a newer attempt's dispatch lock.
  const [dispatchingAttempt, setDispatchingAttempt] = useState<number | null>(
    null
  );
  const dispatching = dispatchingAttempt !== null;
  // The picker stays editable while the bake runs, so the submit-time value is
  // read from a ref instead of the closure that started schedulePost().
  const scheduledForRef = useRef(scheduledFor);
  useEffect(() => {
    scheduledForRef.current = scheduledFor;
  }, [scheduledFor]);
  useEffect(() => {
    if (!scheduleOpen) return;
    const frame = requestAnimationFrame(() => scheduleInputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [scheduleOpen]);
  // Closing the picker bumps this so a bake in progress stops before it
  // prompts for a new time or posts against an abandoned schedule.
  const scheduleAttempt = useRef(0);
  // Increments for every bake; an abandoned bake must not move the progress
  // of the one that replaced it. Cancelling bumps it too, which detaches the
  // running bake: its progress and finally stop touching the composer, and
  // the controls come back while the render drains.
  const bakeSequence = useRef(0);
  const rendersInFlight = useRef(0);
  const stripsInFlight = useRef(0);
  // Read by the assistant's reply handler, which can fire long after the
  // render that started the request. Layout effects publish the lock during
  // the commit itself — before the browser can hand another task the reply
  // continuation that reads it — and the dispatch claim also writes its ref
  // directly at the moment the request goes out.
  const editorLockedRef = useRef(false);
  useLayoutEffect(() => {
    editorLockedRef.current = editorLocked;
  }, [editorLocked]);
  const dispatchingRef = useRef(false);
  useLayoutEffect(() => {
    dispatchingRef.current = dispatching;
  }, [dispatching]);
  // The publish flow holds the same editor lock as scheduling, but a reply
  // meeting it must be dropped, not applied — the POST already carries the
  // captured draft and there is no schedule attempt to hand back to.
  const publishingRef = useRef(false);
  useLayoutEffect(() => {
    publishingRef.current = publishing;
  }, [publishing]);
  // Leaving the page abandons a bake in flight: the attempt check makes it
  // stop before staging a blob for a post nobody can submit. The upload that
  // already started is cleaned up by the caller's generation check.
  useEffect(
    () => () => {
      scheduleAttempt.current += 1;
      avatarDownloadSequence.current += 1;
      avatarDownloadingRef.current = false;
      ttsSequence.current += 1;
      ttsAbortRef.current?.abort();
      avatarSequence.current += 1;
      avatarAbortRef.current?.abort();
      if (narrationUrlRef.current) {
        URL.revokeObjectURL(narrationUrlRef.current);
        narrationUrlRef.current = null;
      }
    },
    []
  );

  function abandonAvatarDownload() {
    if (!avatarDownloadingRef.current) return;
    avatarDownloadSequence.current += 1;
    avatarDownloadingRef.current = false;
    setAvatarDownloading(false);
    setAvatarDownloadPct(null);
    setAvatarDownloadError('');
    editorLockSequence.current += 1;
    editorLockedRef.current = false;
    setEditorLocked(false);
  }

  function clearVoiceOver() {
    ttsSequence.current += 1;
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    setTtsGenerating(false);
    setTtsError('');
    if (narrationUrlRef.current) {
      URL.revokeObjectURL(narrationUrlRef.current);
      narrationUrlRef.current = null;
    }
    setNarration(null);
  }

  function changeNarrationMode(mode: NarrationMode) {
    setNarrationMode(mode);
    avatarSelectionSyncPendingRef.current = mode === 'avatar';
    if (mode !== 'voice') clearVoiceOver();
    if (mode === 'avatar') void refreshAvatarJobs();
  }

  function changeLanguage(value: 'en' | 'tl') {
    setLanguage(value);
    setVoiceOverVoiceId(defaultVoiceForProvider(ttsProvider, value));
    setAvatarVoiceId(defaultVoiceForLanguage(value));
  }

  async function generateVoiceOver() {
    const text = normalizeSpeechText(draft);
    if (
      !text ||
      !voiceOverEnabled ||
      (!videoFile && !images.length) ||
      !ttsSettingsLoaded ||
      ttsSettingsLoading ||
      ttsSettingsRefreshing ||
      Boolean(ttsSettingsError) ||
      !ttsConfigured ||
      !providerSupportsLanguage(ttsProvider, language) ||
      ttsGenerating ||
      editorLockedRef.current ||
      drafting ||
      publishingRef.current ||
      schedulingRef.current ||
      deleting
    ) {
      return;
    }
    const requestProvider = ttsProvider;
    const requestVoiceId = voiceOverVoiceId;
    const requestSpeed = providerSupportsSpeed(ttsProvider, voiceOverVoiceId)
      ? speechSpeed
      : 1;
    const requestId = ++ttsSequence.current;
    ttsAbortRef.current?.abort();
    const controller = new AbortController();
    ttsAbortRef.current = controller;
    setTtsGenerating(true);
    setTtsError('');
    try {
      const response = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          voiceId: requestVoiceId,
          speed: requestSpeed,
          language,
          includeWordBoundaries:
            subtitlesEnabled &&
            providerSupportsWordBoundaries(requestProvider, requestVoiceId),
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(
          data?.error ?? 'The voice-over could not be generated. Please try again.'
        );
      }
      if (requestId !== ttsSequence.current) return;
      const responseProvider = response.headers?.get('X-TTS-Provider');
      const responseVoice = response.headers?.get('X-TTS-Voice');
      if (
        (responseProvider && responseProvider !== requestProvider) ||
        (responseVoice && responseVoice !== requestVoiceId)
      ) {
        throw new Error(
          'Voice-over settings changed while generating. Regenerate the voice-over.'
        );
      }
      let blob: Blob;
      let wordBoundaries: TtsWordBoundary[] | undefined;
      if (response.headers.get('Content-Type')?.includes('multipart/form-data')) {
        const formData = await response.formData();
        const audio = formData.get('audio');
        const metadata = formData.get('metadata');
        if (!(audio instanceof Blob) || typeof metadata !== 'string') {
          throw new Error('The speech service returned an invalid audio response.');
        }
        let parsed: { wordBoundaries?: unknown };
        try {
          parsed = JSON.parse(metadata) as { wordBoundaries?: unknown };
        } catch {
          throw new Error('The speech service returned invalid audio metadata.');
        }
        wordBoundaries = normalizeTtsWordBoundaries(parsed.wordBoundaries);
        blob = audio;
      } else {
        blob = await response.blob();
      }
      if (!blob.size) {
        throw new Error('The speech service returned no audio. Please try again.');
      }
      if (requestId !== ttsSequence.current) return;
      if (narrationUrlRef.current) URL.revokeObjectURL(narrationUrlRef.current);
      const url = URL.createObjectURL(blob);
      narrationUrlRef.current = url;
      setNarration({
        blob,
        url,
        text,
        voiceId: requestVoiceId,
        provider: requestProvider,
        language,
        speed: requestSpeed,
        duration: 0,
        wordBoundaries,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      if (requestId === ttsSequence.current) {
        setTtsError(
          error instanceof Error
            ? error.message
            : 'The voice-over could not be generated. Please try again.'
        );
      }
    } finally {
      if (requestId === ttsSequence.current) {
        ttsAbortRef.current = null;
        setTtsGenerating(false);
      }
    }
  }

  const updateAvatarJob = useCallback((job: PublicAvatarJob | null) => {
    avatarJobRef.current = job;
    setAvatarJob(job);
    if (!job) setAvatarWordBoundaries(null);
  }, []);

  const clearAvatar = useCallback((removeRemote = false) => {
    abandonAvatarDownload();
    const previous = avatarJobRef.current;
    avatarSequence.current += 1;
    avatarAbortRef.current?.abort();
    avatarAbortRef.current = null;
    updateAvatarJob(null);
    setAvatarPlacement(DEFAULT_AVATAR_PLACEMENT);
    setAvatarAction(null);
    setAvatarError('');
    if (
      !removeRemote ||
      !previous ||
      (!isAvatarJobActive(previous) && previous.publishState !== 'ready')
    ) {
      return;
    }
    void fetch(`/api/avatar/syntheses/${encodeURIComponent(previous.id)}`, {
      method: 'DELETE',
      keepalive: true,
    }).catch(() => undefined);
  }, [updateAvatarJob]);

  async function refreshAvatarJobs(): Promise<PublicAvatarJob | null> {
    if (avatarAction || avatarAbortRef.current) return null;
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
      if (requestId !== avatarSequence.current) return null;
      const jobs = data as PublicAvatarJob[];
      let preferred = preferredAvatarJob(jobs);
      if (!preferred) {
        // preferredAvatarJob only keeps active/ready jobs, which excludes
        // the job an earlier publish already used — exactly the one a
        // re-edit of the same story needs back after a refresh. Adopt a
        // completed+published job whose script is the current draft text.
        const currentText = normalizeSpeechText(draftRef.current);
        preferred =
          jobs.find(
            (job) =>
              job.status === 'completed' &&
              job.publishState === 'published' &&
              job.text === currentText,
          ) ?? null;
      }
      updateAvatarJob(preferred);
      if (preferred) setAvatarTransparent(preferred.hasAlpha);
      setAvatarError('');
      return preferred;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return null;
      if (requestId === avatarSequence.current && !avatarJobRef.current) {
        setAvatarError(
          error instanceof Error ? error.message : 'Avatar jobs could not be loaded.',
        );
      }
      return null;
    } finally {
      if (requestId === avatarSequence.current) avatarAbortRef.current = null;
    }
  }

  // Re-apply the talking-avatar session saved with a draft: narration mode
  // and the avatar/voice/speed selections reset to defaults on refresh,
  // which flips avatarReady off and drops the avatar from the editor even
  // though the server-side job still exists. Restoring the selections and
  // re-fetching the job list puts the exact ready state back.
  function applyDraftAvatarSession(draft: VideoDraftData) {
    const session = draft.avatarSession;
    if (!session) return;
    setNarrationMode('avatar');
    setAvatarId(session.avatarId as AvatarId);
    setAvatarVoiceId(session.voiceId as TtsVoiceId);
    setSpeechSpeed(session.speed);
    setAvatarTransparent(session.transparent);
    void refreshAvatarJobs();
  }

  // Legacy drafts (saved before avatar sessions were persisted) have no
  // session to re-apply. Re-fetch the job list and let the effect below
  // adopt a ready job whose script matches the composer text; without
  // this, the avatar layer stays missing after every refresh.
  function beginLegacyAvatarRestore(draft: VideoDraftData) {
    if (draft.avatarSession) return;
    legacyAvatarCandidateRef.current = true;
    avatarSelectionSyncPendingRef.current = true;
    void refreshAvatarJobs();
  }

  function changeAvatar(nextAvatarId: AvatarId) {
    setAvatarId(nextAvatarId);
    if (!supportsAvatarTransparency(getAvatar(nextAvatarId))) {
      setAvatarTransparent(false);
    }
  }

  async function generateAvatar() {
    const text = normalizeSpeechText(draft);
    const previous = avatarJobRef.current;
    if (
      narrationMode !== 'avatar' ||
      !text ||
      isAvatarJobActive(previous) ||
      (previous !== null &&
        !(
          previous.text === text &&
          previous.avatarId === avatarId &&
          previous.voiceId === avatarVoiceId &&
          previous.speed === speechSpeed &&
          previous.hasAlpha === avatarTransparent
        )) ||
      avatarAction ||
      avatarAbortRef.current ||
      editorLockedRef.current ||
      drafting ||
      publishingRef.current ||
      schedulingRef.current ||
      deleting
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
          { method: 'DELETE', signal: controller.signal },
        );
        if (!removal.ok) {
          const data = await removal.json().catch(() => null);
          throw new Error(data?.error ?? 'The previous avatar could not be removed.');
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
          speed: speechSpeed,
          transparent: avatarTransparent,
        }),
        signal: controller.signal,
      });
      const job = await readAvatarJobResponse(
        response,
        'The avatar job could not be created.',
      );
      if (requestId !== avatarSequence.current) return;
      updateAvatarJob(job);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      if (requestId === avatarSequence.current) {
        setAvatarError(
          error instanceof Error ? error.message : 'The avatar could not be generated.',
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
      !isAvatarJobActive(job) ||
      avatarAction ||
      avatarAbortRef.current ||
      editorLockedRef.current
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
        { method: 'DELETE', signal: controller.signal },
      );
      const cancelled = await readAvatarJobResponse(
        response,
        'The avatar job could not be canceled.',
      );
      if (requestId !== avatarSequence.current) return;
      updateAvatarJob(cancelled);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      if (requestId === avatarSequence.current) {
        setAvatarError(
          error instanceof Error ? error.message : 'The avatar job could not be canceled.',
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
      isAvatarJobActive(job) ||
      job.publishState === 'scheduled' ||
      avatarAction ||
      avatarAbortRef.current ||
      editorLockedRef.current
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
        { method: 'DELETE', signal: controller.signal },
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
          error instanceof Error ? error.message : 'The avatar could not be removed.',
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

  const scheduleRetry = useScheduleRetry();
  const scheduleNow = useScheduleClock();
  const scheduleProblem = resolveScheduledFor(scheduledFor, scheduleNow).error;

  // Deep link: /compose?item=<id> opens that story. Applied once — later
  // reloads (after publish, schedule, delete) keep whatever is selected.
  const wantedId = Number(searchParams.get('item')) || null;
  const wantedAppliedRef = useRef(false);

  const applyWanted = useCallback((list: QueueItem[]): QueueItem | null => {
    if (!wantedAppliedRef.current && wantedId) {
      const wanted = list.find((item) => item.id === wantedId);
      if (wanted) {
        wantedAppliedRef.current = true;
        return wanted;
      }
    }
    return null;
  }, [wantedId]);

  const load = useCallback(async () => {
    try {
      const page = await fetchQueuePage();
      let rows = page.rows;
      const wanted = applyWanted(rows);
      if (!wanted && !wantedAppliedRef.current && wantedId) {
        // The deep-linked story may sit beyond the first list page — resolve
        // it directly so the editor opens the linked story, not the first.
        const single = await fetchQueueItem(wantedId);
        if (single) {
          rows = [single, ...rows.filter((item) => item.id !== single.id)];
          wantedAppliedRef.current = true;
        }
      }
      setItems(rows);
      setLoadError(false);
      setSelected((prev) => {
        if (wanted) return wanted;
        if (prev) {
          // Keep the user's selection even when it fell off the refreshed
          // first page — deep-linked stories can live beyond it.
          const next = rows.find((item) => item.id === prev.id);
          return next ?? prev;
        }
        return rows[0] ?? null;
      });
    } catch {
      setLoadError(true);
    } finally {
      setItemsLoading(false);
    }
  }, [applyWanted, wantedId]);

  useEffect(() => {
    load();
  }, [load]);

  // Selecting a story resets the editor and picks up its saved draft.
  const selectedId = selected?.id;
  const lastLoadedIdRef = useRef<number | null>(null);
  const [draftLoadedForId, setDraftLoadedForId] = useState<number | null>(null);

  // A locally autosaved script newer than the server draft wins over it:
  // the server draft only changes on Draft-post generation, so anything
  // typed/pasted afterwards exists only here and in this browser.
  function applyScriptAutosave(
    item: QueueItem,
    serverText: string | null,
    serverCreatedAtMs: number,
  ): boolean {
    if (typeof window === 'undefined') return false;
    const local = readScriptAutosave(window.localStorage, item.id);
    if (!local || !shouldPreferScriptAutosave(local, serverCreatedAtMs)) return false;
    if (local.text === serverText) return false;
    setDraft(local.text);
    if (local.text.trim()) setLanguage(detectDraftLanguage(local.text));
    return true;
  }

  const loadSavedDraft = useCallback(async (item: QueueItem) => {
    setDraftLoadFailed(false);
    let serverText: string | null = null;
    let serverCreatedAtMs = Number.NaN;
    try {
      const res = await fetch(`/api/drafts/${item.draft_id}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        setDraftLoadFailed(true);
        return;
      }
      const data = await res.json();
      if (selectionRef.current !== item.id) return;
      if (typeof data.text === 'string') serverText = data.text;
      if (typeof data.created_at === 'string') {
        serverCreatedAtMs = Date.parse(data.created_at);
      }
      if (typeof data.input_tokens === 'number') {
        setStats({
          inputTokens: data.input_tokens,
          outputTokens: data.output_tokens ?? 0,
          estimatedCost: Number(data.estimated_cost) || 0,
        });
      }
    } catch {
      // Selection still works; flag it so the editor isn't mistaken for "no draft yet".
      setDraftLoadFailed(true);
    } finally {
      if (selectionRef.current === item.id) {
        setDraftLoadedForId(item.id);
        if (applyScriptAutosave(item, serverText, serverCreatedAtMs)) {
          setDraftLoadFailed(false);
        } else if (serverText !== null) {
          setDraft(serverText);
          // The drafts table doesn't store which language a draft was written
          // in. Infer it from the text so Regenerate keeps the draft's language
          // instead of falling back to the page default.
          if (serverText.trim()) setLanguage(detectDraftLanguage(serverText));
        }
      }
    }
     
  }, []);

  // Autosave the script text per story (debounced) so a refresh does not
  // lose pasted/typed text that was never saved as a server draft. Gated
  // on the story's initial load having settled (draftLoadedForId) so the
  // mount-time empty state cannot overwrite a stored script.
  useEffect(() => {
    if (selectedId == null || draftLoadedForId !== selectedId) return;
    const timer = setTimeout(() => {
      try {
        writeScriptAutosave(window.localStorage, selectedId, draft);
      } catch {
        // Storage full/blocked: the script simply stays unsaved locally.
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [draft, selectedId, draftLoadedForId]);

  /**
   * User-initiated video removal/clear (Phase 4 polish). Guard the explicit
   * Remove/Clear actions — NOT the programmatic reset after publishing — so a
   * user who spent effort on edits is warned before they are discarded.
   */
  function confirmDiscardEdits(): boolean {
    if (!hasEdits) return true;
    if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true;
    return window.confirm(
      'This video has edits. Removing it will discard your video edits. Continue?',
    );
  }

  // One media type per post: a video attachment replaces the images, and
  // picking an image drops the video. The staged blob is NOT deleted on
  // removal — a scheduled post may still reference it; the scheduler cleans
  // it up after publishing.
  function applyVideoFile(next: File | null) {
    abandonAvatarDownload();
    // The clip a pending schedule was baking no longer exists: abandon that
    // attempt so its prompt cannot schedule the removed video. Once the
    // request is on the wire Cancel cannot abort it, so leave the lock alone —
    // otherwise a removal would open the composer for a second dispatch while
    // the first POST is still pending.
    if (!dispatching) {
      scheduleAttempt.current += 1;
      scheduleRetry.cancel();
      // A bake/strip still running belongs to the clip being replaced. Detach
      // it so its progress and finally cannot write into the next attachment.
      bakeSequence.current += 1;
      setBaking(false);
      setBakePct(null);
      // An abandoned attempt no longer owns the controls; its own finally will
      // skip the reset because the attempt id moved on.
      schedulingRef.current = false;
      setScheduling(false);
      editorLockedRef.current = false;
      setEditorLocked(false);
    }
    if (videoPreviewUrl) URL.revokeObjectURL(videoPreviewUrl);
    // Invalidate any in-flight stage upload for the previous clip: its late
    // result must never overwrite the next clip's staged URL.
    videoStageSequence.current += 1;
    setVideoFile(next);
    setVideoPreviewUrl(next ? URL.createObjectURL(next) : null);
    setVideoUrl(null);
    setVideoPct(null);
    setVideoStagingFailed(false);
    setVideoPreviewFailed(false);
    setMuteOriginalAudio(false);
    // Multi-track edits belong to the attached clip — never carry them over
    // to a different clip. Re-attaching the SAME file as the saved draft
    // (the refresh flow: draft survived, composer came up empty) resumes
    // its edits instead of overwriting them with a blank timeline.
    // B-roll object URLs are owned by the editor's controls, which revoke
    // them; dropping the timeline here releases the reference.
    const matchingDraft =
      next && savedDraft?.videoFile && sameVideoFile(next, savedDraft.videoFile)
        ? savedDraft
        : null;
    const restoredTimeline = matchingDraft
      ? parseTimelineSnapshot({
          ...matchingDraft.timeline,
          version: matchingDraft.version,
        })
      : null;
    if (matchingDraft && restoredTimeline) {
      setTimeline(restoredTimeline);
      if (restoredTimeline.avatarPlacement ?? matchingDraft.avatarPlacement) {
        setAvatarPlacement(
          (restoredTimeline.avatarPlacement ?? matchingDraft.avatarPlacement)!,
        );
      }
      applyDraftAvatarSession(matchingDraft);
      beginLegacyAvatarRestore(matchingDraft);
    } else {
      setTimeline({ aRoll: { trim: null }, bRoll: [], texts: [] });
    }
    setARollDuration(0);
    setEditorOpen(false);
    // Animations belong to the attached clip — never carry them to the next.
    setAnimSlots({ start: null, middle: null, end: null });
    setAnimLoops({ start: false, middle: false, end: false });
    setAnimValues({});
    if (next) {
      setImages([]);
      void stageVideo(next);
    }
  }

  /** Remove the footage's audio without re-encoding when no overlays require
   * a real-time bake. Muting must never fall back to the audible original. */
  async function mutedVideoUrl(isCurrent?: () => boolean): Promise<string | null> {
    if (!videoUrl || !videoFile || !muteOriginalAudio) return videoUrl;
    if (videoFile.size > MAX_BROWSER_AUDIO_STRIP_BYTES) {
      throw new Error(
        'Browser audio stripping supports clips up to 256 MB. Use a smaller clip, or add an animation, voice-over, or avatar to render the muted footage.'
      );
    }
    // Count abandoned conversions too, so retries cannot stack unlimited
    // ffmpeg work — but on a separate budget from the recorder bakes.
    if (stripsInFlight.current >= MAX_CONCURRENT_STRIPS) {
      throw new Error(
        'The previous media render is still finishing — try again in a moment.'
      );
    }
    const bakeId = ++bakeSequence.current;
    const ownsBake = () => bakeId === bakeSequence.current;
    setBaking(true);
    setBakePct(0);
    stripsInFlight.current += 1;
    try {
      let finalized: File;
      try {
        finalized = await stripAudioInBrowser(
          videoFile,
          videoFile.name,
          (pct) => {
            if (ownsBake()) setBakePct(pct);
          },
          { preserveAspect: true }
        );
      } finally {
        stripsInFlight.current -= 1;
      }
      if (isCurrent && !isCurrent()) return null;
      // The caller surfaces upload failures; muting never falls back to the
      // audible original, so a throw here simply ends the attempt.
      const staged = await stageUpload(
        `compose/${Date.now()}-${finalized.name.replace(/[^\w.-]+/g, '_')}`,
        finalized,
        { contentType: 'video/mp4' }
      );
      return staged.url;
    } finally {
      // A failed conversion must release the composer too, or Publish stays
      // disabled on "media render is still finishing" until the clip changes.
      if (ownsBake()) {
        setBaking(false);
        setBakePct(null);
      }
    }
  }

  /** Trim the attached clip with ffmpeg.wasm (stream-copy, no re-encode) and
   * stage the result. Used only for trim-only edits — anything on a second
   * track (B-roll/text) or an animation/narration goes through the bake. A
   * trim failure never silently posts the untrimmed original. */
  async function trimmedVideoUrl(isCurrent?: () => boolean): Promise<string | null> {
    if (!videoUrl || !videoFile || !timeline.aRoll.trim) return videoUrl;
    const trim = timeline.aRoll.trim;
    if (videoFile.size > MAX_BROWSER_AUDIO_STRIP_BYTES) {
      throw new Error(
        'Browser trimming supports clips up to 256 MB. Use a smaller clip, or add an animation, voice-over, or avatar to render the trimmed footage.'
      );
    }
    if (stripsInFlight.current >= MAX_CONCURRENT_STRIPS) {
      throw new Error(
        'The previous media render is still finishing — try again in a moment.'
      );
    }
    const bakeId = ++bakeSequence.current;
    const ownsBake = () => bakeId === bakeSequence.current;
    setBaking(true);
    setBakePct(0);
    stripsInFlight.current += 1;
    try {
      let finalized: File;
      try {
        finalized = await trimVideoInBrowser(videoFile, videoFile.name, trim, (pct) => {
          if (ownsBake()) setBakePct(pct);
        });
      } finally {
        stripsInFlight.current -= 1;
      }
      if (isCurrent && !isCurrent()) return null;
      const staged = await stageUpload(
        `compose/${Date.now()}-${finalized.name.replace(/[^\w.-]+/g, '_')}`,
        finalized,
        { contentType: 'video/mp4' }
      );
      return staged.url;
    } finally {
      if (ownsBake()) {
        setBaking(false);
        setBakePct(null);
      }
    }
  }

  /**
   * Staged URL of the video that should actually be posted. With animations
   * attached the browser bakes them into the footage first (real-time
   * playback), finalizes the recording to MP4, then re-stages the result;
   * an animation-only failure falls back to posting the original clip.
   */
  async function animatedVideoUrl(isCurrent?: () => boolean): Promise<string | null> {
    if (!videoUrl) return videoUrl;
    // Trim-only edits take the fast ffmpeg.wasm path (no real-time bake).
    if (isTrimOnly(timeline) && !animations.length && !muteOriginalAudio && videoFile) {
      return trimmedVideoUrl(isCurrent);
    }
    if (!animations.length && !hasEdits) return mutedVideoUrl(isCurrent);
    if (!videoPreviewUrl || videoPreviewFailed) {
      // Fail closed on this early path too: with B-roll/text (or trim +
      // animation) edits but no preview to bake from, posting videoUrl would
      // silently publish the ORIGINAL unedited video.
      if (hasEdits) {
        throw new Error(
          'Your video edits could not be rendered because the video preview is unavailable. Reattach the clip or remove the edits before publishing.'
        );
      }
      if (muteOriginalAudio) throw new Error(MUTED_PREVIEW_ERROR);
      return videoUrl;
    }
    // A detached render from a cancelled attempt may still be recording.
    // Refuse a third rather than stacking recorders the compositor cannot
    // serve: the throw surfaces in the caller's catch and fails the attempt
    // with a clear message instead of queueing behind an unbounded pile.
    if (rendersInFlight.current >= MAX_CONCURRENT_BAKES) {
      throw new Error(
        'The previous animation render is still finishing — try again in a moment.'
      );
    }
    // A cancelled attempt can leave its bake running while a newer one starts;
    // only the newest bake may move progress, warn, or clear the flags.
    const bakeId = ++bakeSequence.current;
    const ownsBake = () => bakeId === bakeSequence.current;
    setBaking(true);
    setBakePct(0);
    const fallBackToOriginal = (error: unknown) => {
      if (ownsBake()) {
        toast.warning('Posting without the animation', {
          description:
            error instanceof Error
              ? error.message
              : 'The animation could not be rendered in this browser.',
        });
      }
      return videoUrl;
    };
    try {
      let finalized: File;
      rendersInFlight.current += 1;
      try {
        finalized = await bakeAndFinalizeVideo({
          videoUrl: videoPreviewUrl,
          attachments: animations,
          values: animValues,
          frame: videoFrame,
          timeline: hasEdits ? timeline : undefined,
          originalAudioVolume: muteOriginalAudio ? 0 : undefined,
          onProgress: (pct) => {
            if (ownsBake()) setBakePct(pct);
          },
        });
      } catch (error) {
        // Fail closed when the render carries user intent: a mute must never
        // fall back to the audible clip, and real edits (trim/B-roll/text)
        // must never be silently dropped by posting the untouched original.
        // Only a decorative animation failure may fall back to the original.
        if (muteOriginalAudio || hasEdits) throw error;
        return fallBackToOriginal(error);
      } finally {
        rendersInFlight.current -= 1;
      }
      // A cancelled schedule must not pay for staging a blob nobody will post.
      if (isCurrent && !isCurrent()) return null;
      try {
        const staged = await stageUpload(
          `compose/${Date.now()}-${finalized.name.replace(/[^\w.-]+/g, '_')}`,
          finalized,
          { contentType: 'video/mp4' }
        );
        return staged.url;
      } catch (error) {
        // The render succeeded; only the upload failed. Retrying the publish
        // renders again, so surface it as a retryable failure instead of
        // discarding the edited result or posting the untouched original.
        if (muteOriginalAudio || hasEdits) {
          throw new Error(
            hasEdits
              ? 'Your edited video rendered, but uploading it failed. Try publishing again.'
              : 'The muted video rendered, but uploading it failed. Try publishing again.'
          );
        }
        return fallBackToOriginal(error);
      }
    } finally {
      // An abandoned bake still clears its own flags when no newer bake owns
      // them; when one does, its state belongs to the newer bake.
      if (ownsBake()) {
        setBaking(false);
        setBakePct(null);
      }
    }
  }

  async function narratedMediaUrl(isCurrent?: () => boolean): Promise<string | null> {
    if (!voiceOverReady || !narration) {
      throw new Error('Generate the voice-over before publishing.');
    }
    // Muting must fail closed: a clip the browser cannot preview cannot be
    // baked, so refuse instead of publishing the audible original.
    if (muteOriginalAudio && videoFile && (!videoPreviewUrl || videoPreviewFailed)) {
      throw new Error(MUTED_PREVIEW_ERROR);
    }
    if (rendersInFlight.current >= MAX_CONCURRENT_BAKES) {
      throw new Error(
        'The previous media render is still finishing — try again in a moment.'
      );
    }
    const bakeId = ++bakeSequence.current;
    const ownsBake = () => bakeId === bakeSequence.current;
    const captionCues =
      subtitlesEnabled &&
      providerSupportsWordBoundaries(narration.provider, narration.voiceId) &&
      narration.wordBoundaries?.length
        ? buildNarrationCaptionCues(narration.wordBoundaries)
        : [];
    setBaking(true);
    setBakePct(0);
    try {
      let finalized: File;
      rendersInFlight.current += 1;
      try {
        // The bake reads the preview blob, so gate on the attached file —
        // not the staged-URL state, which a draft restore leaves null
        // until re-staging finishes and previously misrouted this branch.
        if (videoFile && videoPreviewUrl) {
          finalized = await bakeAndFinalizeVideo({
            videoUrl: videoPreviewUrl,
            attachments: animations,
            values: animValues,
            frame: videoFrame,
            timeline: hasEdits ? timeline : undefined,
            narration: narration.blob,
            captionCues,
            captionStyleId,
            captionFontScale,
            originalAudioVolume: muteOriginalAudio ? 0 : originalVolume,
            onProgress: (pct) => {
              if (ownsBake()) setBakePct(pct);
            },
          });
        } else if (images.length) {
          finalized = await bakeAndFinalizeNarratedSlideshow({
            images,
            narration: narration.blob,
            captionCues,
            captionStyleId,
            captionFontScale,
            showWaveform,
            presetId: slideshowPresetId,
            loopPhotos,
            frame: videoFrame,
            onProgress: (pct) => {
              if (ownsBake()) setBakePct(pct);
            },
          });
        } else {
          throw new Error('Attach a photo or video for the voice-over.');
        }
      } finally {
        rendersInFlight.current -= 1;
      }
      if (isCurrent && !isCurrent()) return null;
      const staged = await stageUpload(
        `compose/${Date.now()}-${finalized.name.replace(/[^\w.-]+/g, '_')}`,
        finalized,
        { contentType: 'video/mp4' }
      );
      return staged.url;
    } catch (error) {
      if (ownsBake()) {
        toast.error('Voice-over could not be attached', {
          description:
            error instanceof Error
              ? error.message
              : 'The narrated media could not be rendered in this browser.',
        });
      }
      throw error;
    } finally {
      if (ownsBake()) {
        setBaking(false);
        setBakePct(null);
      }
    }
  }

  async function avatarCompositeMediaUrl(isCurrent?: () => boolean): Promise<string | null> {
    if (!avatarReady || !avatarJob?.videoUrl) {
      throw new Error('Generate the avatar video before publishing.');
    }
    if (!videoFile && !images.length && !avatarJob.hasAlpha) {
      return avatarJob.videoUrl;
    }
    // Same fail-closed rule as narration: a muted clip without a usable
    // preview cannot be composited, so never publish its audible audio.
    if (muteOriginalAudio && videoFile && (!videoPreviewUrl || videoPreviewFailed)) {
      throw new Error(MUTED_PREVIEW_ERROR);
    }
    if (rendersInFlight.current >= MAX_CONCURRENT_BAKES) {
      throw new Error(
        'The previous media render is still finishing — try again in a moment.'
      );
    }
    const bakeId = ++bakeSequence.current;
    const ownsBake = () => bakeId === bakeSequence.current;
    setBaking(true);
    setBakePct(0);
    try {
      let finalized: File;
      rendersInFlight.current += 1;
      try {
        if (!videoFile && !images.length && avatarJob.hasAlpha) {
          finalized = await flattenTransparentAvatar(
            avatarMediaUrl(avatarJob.id),
            (pct) => {
              if (ownsBake()) setBakePct(pct);
            },
            videoFrame,
          );
        } else if (videoFile && videoPreviewUrl) {
          finalized = await bakeAndFinalizeVideo({
            videoUrl: videoPreviewUrl,
            attachments: animations,
            values: animValues,
            frame: videoFrame,
            timeline: hasEdits ? timeline : undefined,
            avatarUrl: avatarMediaUrl(avatarJob.id),
            avatarPlacement,
            captionCues: previewSubtitles ? captionCues : undefined,
            captionStyleId,
            captionFontScale,
            originalAudioVolume: muteOriginalAudio ? 0 : originalVolume,
            onProgress: (pct) => {
              if (ownsBake()) setBakePct(pct);
            },
          });
        } else if (images.length) {
          finalized = await bakeAndFinalizeNarratedSlideshow({
            images,
            avatarUrl: avatarMediaUrl(avatarJob.id),
            avatarPlacement,
            captionCues: previewSubtitles ? captionCues : undefined,
            captionStyleId,
            captionFontScale,
            presetId: slideshowPresetId,
            loopPhotos,
            frame: videoFrame,
            onProgress: (pct) => {
              if (ownsBake()) setBakePct(pct);
            },
          });
        } else {
          throw new Error('Attach a photo or video for the avatar overlay.');
        }
      } finally {
        rendersInFlight.current -= 1;
      }
      if (isCurrent && !isCurrent()) return null;
      const staged = await stageUpload(
        `compose/avatars/${avatarJob.id}/${Date.now()}-${finalized.name.replace(/[^\w.-]+/g, '_')}`,
        finalized,
        { contentType: 'video/mp4' }
      );
      return staged.url;
    } catch (error) {
      if (ownsBake()) {
        toast.error('Avatar overlay could not be attached', {
          description:
            error instanceof Error
              ? error.message
              : 'The avatar composite could not be rendered in this browser.',
        });
      }
      throw error;
    } finally {
      if (ownsBake()) {
        setBaking(false);
        setBakePct(null);
      }
    }
  }

  async function downloadAvatarOverlay() {
    if (
      !avatarReady ||
      !avatarJob?.videoUrl ||
      avatarDownloadingRef.current ||
      editorLockedRef.current ||
      baking ||
      publishingRef.current ||
      schedulingRef.current ||
      deleting
    ) {
      return;
    }
    if (!videoFile && !images.length) {
      toast.error('Attach a photo or video before downloading the avatar overlay.');
      return;
    }
    if (rendersInFlight.current >= MAX_CONCURRENT_BAKES) {
      setAvatarDownloadError(
        'The previous media render is still finishing — try again in a moment.'
      );
      return;
    }

    const downloadId = ++avatarDownloadSequence.current;
    const downloadStoryId = selectedId;
    const downloadAvatarJobId = avatarJob.id;
    const downloadImages = images;
    const downloadVideoPreviewUrl = videoPreviewUrl;
    const ownsDownload = () =>
      downloadId === avatarDownloadSequence.current &&
      selectionRef.current === downloadStoryId &&
      avatarJobRef.current?.id === downloadAvatarJobId &&
      imagesRef.current === downloadImages &&
      videoPreviewUrlRef.current === downloadVideoPreviewUrl;
    avatarDownloadingRef.current = true;
    rendersInFlight.current += 1;
    setAvatarDownloading(true);
    setAvatarDownloadPct(0);
    setAvatarDownloadError('');
    // Keep the source media, narration settings, and publish controls stable
    // until this real-time render has finished. The sequence id scopes the
    // release to this download so an abandoned attempt cannot unlock a
    // schedule or publish attempt that took the lock later.
    editorLockSequence.current += 1;
    const downloadLockId = editorLockSequence.current;
    editorLockedRef.current = true;
    setScheduleOpen(false);
    setEditorLocked(true);
    try {
      // Same render inputs as publishing, but the File is saved locally instead
      // of being staged — no cloud blob is created and nothing is published.
      const onProgress = (pct: number) => {
        if (ownsDownload()) setAvatarDownloadPct(pct);
      };
      const finalized =
        videoUrl && videoPreviewUrl
          ? await bakeAndFinalizeVideo({
              videoUrl: videoPreviewUrl,
              attachments: animations,
              values: animValues,
              frame: videoFrame,
              // Same timeline as publishing (splits/moves/mutes/B-roll), so
              // the downloaded overlay matches the edited preview — this
              // path previously dropped every timeline edit. Downloads
              // also record at a lower bitrate to keep the file usable.
              timeline: hasEdits ? timeline : undefined,
              videoBitrate: 2_500_000,
              avatarUrl: avatarMediaUrl(avatarJob.id),
              avatarPlacement,
              captionCues: previewSubtitles ? captionCues : undefined,
              captionStyleId,
              captionFontScale,
              originalAudioVolume: originalVolume,
              onProgress,
            })
          : await bakeAndFinalizeNarratedSlideshow({
              images,
              avatarUrl: avatarMediaUrl(avatarJob.id),
              avatarPlacement,
              captionCues: previewSubtitles ? captionCues : undefined,
              captionStyleId,
              captionFontScale,
              presetId: slideshowPresetId,
              loopPhotos,
              frame: videoFrame,
              onProgress,
            });
      // Switching stories or removing a source cannot stop MediaRecorder, but
      // it must never turn the abandoned render into a local file.
      if (!ownsDownload()) return;
      downloadVideoFile(finalized);
      toast.success('Avatar overlay downloaded', {
        description: finalized.name,
      });
    } catch (error) {
      if (!ownsDownload()) return;
      const message =
        error instanceof Error
          ? error.message
          : 'The avatar overlay could not be rendered in this browser.';
      setAvatarDownloadError(message);
      toast.error('Avatar overlay download failed', { description: message });
    } finally {
      rendersInFlight.current -= 1;
      if (ownsDownload()) {
        avatarDownloadingRef.current = false;
        setAvatarDownloading(false);
        setAvatarDownloadPct(null);
        if (editorLockSequence.current === downloadLockId) {
          editorLockedRef.current = false;
          setEditorLocked(false);
        }
      }
    }
  }

  /**
   * In-editor export (Phase 3): bake the edited timeline at the chosen frame
   * and download the file directly. Nothing is staged or published. Retry is
   * simply running the same handler again; each attempt gets a fresh sequence
   * id so an abandoned render can never write into a newer one.
   */
  async function downloadEditedVideo() {
    if (videoExporting || editorLockedRef.current || baking || publishingRef.current || schedulingRef.current) return;
    if (!videoPreviewUrl || !aRollDuration) {
      setVideoExportError('Open the editor with a video attached before exporting.');
      return;
    }
    if (rendersInFlight.current >= MAX_CONCURRENT_BAKES) {
      setVideoExportError('The previous media render is still finishing — try again in a moment.');
      return;
    }
    const exportId = ++videoExportSequence.current;
    const exportPreviewUrl = videoPreviewUrl;
    const ownsExport = () =>
      exportId === videoExportSequence.current &&
      videoPreviewUrlRef.current === exportPreviewUrl;
    setVideoExporting(true);
    setVideoExportPct(0);
    setVideoExportError('');
    rendersInFlight.current += 1;
    try {
      const finalized = await bakeAndFinalizeVideo({
        videoUrl: videoPreviewUrl,
        attachments: animations,
        values: animValues,
        frame: videoFrame,
        timeline: hasEdits ? timeline : undefined,
        // Export downloads are size-sensitive: ~19 MB/min at 2.5 Mbps
        // instead of ~60 MB/min at the publish-quality 8 Mbps.
        videoBitrate: 2_500_000,
        avatarUrl: avatarReady && avatarJob?.videoUrl ? avatarMediaUrl(avatarJob.id) : undefined,
        avatarPlacement,
        captionCues: previewSubtitles ? captionCues : undefined,
        captionStyleId,
        captionFontScale,
        originalAudioVolume: muteOriginalAudio ? 0 : originalVolume,
        onProgress: (pct) => {
          if (ownsExport()) setVideoExportPct(pct);
        },
      });
      if (!ownsExport()) return;
      downloadVideoFile(finalized);
      toast.success('Video exported', {
        description: `${finalized.name} — ${exportFormatLabel(finalized.type)}`,
      });
    } catch (error) {
      if (!ownsExport()) return;
      const message =
        error instanceof Error
          ? error.message
          : 'The video could not be rendered in this browser.';
      setVideoExportError(message);
    } finally {
      rendersInFlight.current -= 1;
      if (ownsExport()) {
        setVideoExporting(false);
        setVideoExportPct(null);
      }
    }
  }

  async function postMediaUrl(isCurrent?: () => boolean): Promise<string | null> {
    if (avatarReady && avatarJob?.videoUrl) {
      return avatarCompositeMediaUrl(isCurrent);
    }
    if (voiceOverReady) return narratedMediaUrl(isCurrent);
    return videoUrl ? animatedVideoUrl(isCurrent) : null;
  }

  async function stageVideo(file: File) {
    // A clip replaced or removed while this upload is still in flight must
    // not publish its URL over the newer clip's — same sequence-guard pattern
    // the voice-over and avatar requests use.
    const stageId = ++videoStageSequence.current;
    const ownsStage = () => stageId === videoStageSequence.current;
    setVideoStaging(true);
    try {
      const staged = await stageUpload(
        `compose/${Date.now()}-${file.name.replace(/[^\w.-]+/g, '_')}`,
        file,
        {
          contentType: file.type,
          onUploadProgress: ({ percentage }) => {
            if (ownsStage()) setVideoPct(Math.round(percentage));
          },
        },
      );
      if (ownsStage()) setVideoUrl(staged.url);
    } catch (error) {
      if (!ownsStage()) return;
      setVideoStagingFailed(true);
      toast.error('Video staging failed', {
        description:
          error instanceof Error ? error.message : 'The video could not be staged.',
      });
    } finally {
      if (ownsStage()) {
        setVideoStaging(false);
        setVideoPct(null);
      }
    }
  }

  useEffect(() => {
    if (selectedId === lastLoadedIdRef.current) return;
    const isInitialSelection =
      lastLoadedIdRef.current === null && selectedId != null;
    lastLoadedIdRef.current = selectedId ?? null;
    selectionRef.current = selectedId ?? null;
    // On the very first selection, a draft auto-restored this mount has
    // already populated the composer (video, timeline, avatar session):
    // running the reset here would wipe it — and the avatar clear could
    // even delete the just-refetched ready job remotely. Later story
    // switches keep the full reset. The saved story text still loads.
    if (!(isInitialSelection && draftRestoredRef.current)) {
      abandonAvatarDownload();
      setAvatarDownloadError('');
      setDraft('');
      setStats(null);
      setImages([]);
      setComposerRevision((revision) => revision + 1);
      applyVideoFile(null);
      clearVoiceOver();
      // Session-only clear: the avatar job is workspace-scoped server state.
      // Remote-deleting it here would destroy the job on every story switch,
      // and switching back could never re-fetch it. (Story deletion still
      // remote-deletes via clearAvatar(true) in deleteDraftFor.)
      clearAvatar();
      setScheduleOpen(false);
      schedulingRef.current = false;
      editorLockedRef.current = false;
      setEditorLocked(false);
      setDraftLoadFailed(false);
    }
    if (selected?.draft_id) void loadSavedDraft(selected);
    else if (selected) {
      setDraftLoadedForId(selected.id);
      applyScriptAutosave(selected, null, Number.NaN);
    }
    // applyVideoFile is part of this reset; the story and avatar callbacks are
    // stable, and this effect intentionally runs only for a new selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, selected, loadSavedDraft, clearAvatar]);

  async function generateDraft() {
    if (
      !selected ||
      drafting ||
      publishingRef.current ||
      schedulingRef.current ||
      deleting ||
      editorLockedRef.current
    ) {
      return;
    }
    setDrafting(true);
    try {
      const res = await fetch('/api/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newsItemId: selected.id, language }),
      });
      const data = await res.json();
      if (!res.ok || !data.text) {
        throw new Error(data.error ?? 'The draft could not be generated.');
      }
      setDraft(data.text);
      setStats({
        inputTokens: data.inputTokens,
        outputTokens: data.outputTokens,
        estimatedCost: data.estimatedCost,
      });
      toast.success('Draft ready', {
        description: 'Review and refine it before publishing.',
      });
      await load();
    } catch (error) {
      toast.error('Draft failed', {
        description:
          error instanceof Error ? error.message : 'Please try again.',
      });
    } finally {
      setDrafting(false);
    }
  }

  function readAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
      reader.readAsDataURL(file);
    });
  }

  async function compressImage(file: File): Promise<string> {
    const dataUrl = await readAsDataUrl(file);

    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new window.Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error(`Could not read ${file.name}.`));
      element.src = dataUrl;
    });

    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    const scale = longest > 1600 ? 1600 / longest : 1;
    if (scale === 1 && file.size < 900 * 1024) return dataUrl;

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return dataUrl;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  }

  async function addImages(files: FileList | File[]) {
    const picked = Array.from(files);
    if (!picked.length || imagesBusyRef.current || editorLockedRef.current) return;
    imagesBusyRef.current = true;
    setImagesBusy(true);
    try {
      await processImages(picked);
    } finally {
      imagesBusyRef.current = false;
      setImagesBusy(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  }

  async function processImages(picked: File[]) {
    if (editorLockedRef.current) return;
    // One media type per post — picking images drops an attached video.
    if (videoFile || videoUrl) applyVideoFile(null);
    abandonAvatarDownload();

    const room = MAX_IMAGES - images.length;
    if (room <= 0) {
      toast.error(`You can attach up to ${MAX_IMAGES} images.`);
      return;
    }

    const accepted: string[] = [];
    let skipped = 0;
    for (const file of picked) {
      if (
        accepted.length >= room ||
        !ALLOWED_IMAGE_TYPES.has(file.type) ||
        file.size > MAX_IMAGE_BYTES
      ) {
        skipped += 1;
        continue;
      }
      try {
        const compressed = await compressImage(file);
        if (editorLockedRef.current) return;
        accepted.push(compressed);
      } catch {
        skipped += 1;
      }
    }

    if (editorLockedRef.current) return;
    if (accepted.length) {
      setImages((prev) => [...prev, ...accepted].slice(0, MAX_IMAGES));
      toast.success(
        accepted.length === 1
          ? 'Image attached'
          : `${accepted.length} images attached`
      );
    }
    if (skipped) {
      toast.error('Some files were skipped', {
        description: `Use JPEG, PNG, or WebP under 20 MB — up to ${MAX_IMAGES} images.`,
      });
    }
  }

  function removeImage(index: number) {
    abandonAvatarDownload();
    setImages((prev) => prev.filter((_, position) => position !== index));
  }

  async function schedulePost() {
    if (!selected || !draft.trim()) return;
    if (narrationUnavailableReason) {
      setScheduleError(narrationUnavailableReason);
      return;
    }
    // Regeneration will replace the draft this request would capture, so wait
    // for it to land instead of scheduling text the editor is about to drop.
    // A delete or a publish already in flight will clear or post this draft;
    // an image still processing would miss the attachments array entirely.
    if (
      drafting ||
      deleting ||
      publishingRef.current ||
      schedulingRef.current ||
      avatarDownloadingRef.current ||
      editorLockedRef.current ||
      imagesBusy
    ) {
      return;
    }
    // A video must finish staging before the post can be scheduled.
    if (videoFile && !videoUrl) return;
    const schedule = resolveScheduledFor(scheduledFor);
    if (schedule.iso === null) {
      setScheduleError(schedule.error);
      return;
    }
    setScheduleError('');
    schedulingRef.current = true;
    setScheduling(true);
    editorLockSequence.current += 1;
    editorLockedRef.current = true;
    setEditorLocked(true);
    const attempt = ++scheduleAttempt.current;
    try {
      const finalVideoUrl = await postMediaUrl(
        () => attempt === scheduleAttempt.current
      );
      // The animated bake re-stages a fresh blob; with the schedule abandoned,
      // no request will consume it — remove it instead of leaving it orphaned
      // in the store.
      const discardBake = () => {
        if (
          finalVideoUrl &&
          finalVideoUrl !== videoUrl &&
          finalVideoUrl !== avatarJob?.videoUrl
        ) {
          deleteStagedBlob(finalVideoUrl);
        }
      };
      // Cancelled while the bake ran: no prompt, no post, and the abandoned
      // bake blob is cleaned up.
      if (attempt !== scheduleAttempt.current) {
        discardBake();
        return;
      }
      // The bake can run for the clip's full length; re-check against the
      // submit-time clock so the slot is still valid when the request lands.
      // On a miss, ask for a new time here — the staged/baked video is reused,
      // so nothing is rendered or uploaded twice.
      const submit = await scheduleRetry.resolveSubmit(
        scheduledForRef.current,
        'post'
      );
      if (submit.kind === 'cancelled') {
        discardBake();
        return;
      }
      if (attempt !== scheduleAttempt.current) {
        discardBake();
        return;
      }
      if (submit.picked) setScheduledFor(submit.picked);
      const when = new Date(submit.iso);
      // The request is on the wire now; Cancel can no longer abort it. The
      // ref moves synchronously so a reply landing before the re-render that
      // publishes the state already sees the dispatch lock held.
      setDispatchingAttempt(attempt);
      dispatchingRef.current = true;
      const res = await fetch('/api/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newsItemId: selected.id,
          draftId: selected.draft_id ?? undefined,
          text: draft,
          ...(finalVideoUrl ? { videoUrl: finalVideoUrl } : { imageUrls: images }),
          ...(avatarReady && avatarJob ? { avatarJobId: avatarJob.id } : {}),
          scheduledFor: submit.iso,
          pageId: pages.selected[0],
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        // 400/401/404 are pre-insert rejections: the schedule row does not
        // exist, so nothing will consume the freshly baked blob. An error or
        // an ambiguous network failure may still be inserting — keep it.
        if (
          res.status === 400 ||
          res.status === 401 ||
          res.status === 404 ||
          (res.status === 409 && data?.code === 'avatar_unavailable')
        ) {
          discardBake();
        }
        throw new Error(data.error ?? 'Could not schedule the post.');
      }
      if (avatarReady && avatarJob) {
        updateAvatarJob({ ...avatarJob, publishState: 'scheduled' });
      }
      toast.success('Post scheduled', {
        description: when.toLocaleString('en-PH', {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        }),
      });
      // A picker reopened while this request was pending belongs to a newer
      // attempt — its close must not shut that one.
      if (attempt === scheduleAttempt.current) setScheduleOpen(false);
      // Refresh the queue so the row's status stops showing its pre-schedule state.
      await load();
    } catch (error) {
      toast.error('Scheduling failed', {
        description:
          error instanceof Error ? error.message : 'Please try again.',
      });
    } finally {
      // This request is done either way; only its own attempt may release the
      // composer, so a cancelled attempt cannot unlock a newer one. The ref
      // tracks the same updater so the release is synchronous too.
      setDispatchingAttempt((current) => {
        const next = current === attempt ? null : current;
        dispatchingRef.current = next !== null;
        return next;
      });
      if (attempt === scheduleAttempt.current) {
        schedulingRef.current = false;
        editorLockedRef.current = false;
        setEditorLocked(false);
        setScheduling(false);
      }
    }
  }

  async function deleteDraftFor(item: QueueItem) {
    // A dispatch, a delete, or a pending draft generation owns the composer
    // until it settles; overlapping them would let the other clear the
    // first's locks — or delete the story the generation is writing for.
    if (
      schedulingRef.current ||
      deleting ||
      publishingRef.current ||
      drafting ||
      avatarDownloadingRef.current ||
      editorLockedRef.current
    ) {
      return;
    }
    setDeleting(true);
    try {
      const res = await fetch(`/api/drafts?newsItemId=${item.id}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error ?? 'The draft could not be deleted.');
      }
      if (selected?.id === item.id) {
        setDraft('');
        setComposerRevision((revision) => revision + 1);
        setStats(null);
        setImages([]);
        applyVideoFile(null);
        clearVoiceOver();
        clearAvatar(true);
      }
      await load();
      toast.success('Draft deleted', {
        description: 'The story is back in Pending.',
      });
    } catch (error) {
      toast.error('Could not delete the draft', {
        description:
          error instanceof Error ? error.message : 'Please try again.',
      });
    } finally {
      setDeleting(false);
    }
  }

  async function publish() {
    if (!selected || !draft.trim()) return;
    if (narrationUnavailableReason) {
      toast.error('Narration is not ready', {
        description: narrationUnavailableReason,
      });
      return;
    }
    // The draft captured below would be replaced under the request.
    if (
      drafting ||
      deleting ||
      publishingRef.current ||
      schedulingRef.current ||
      avatarDownloadingRef.current ||
      editorLockedRef.current
    ) {
      return;
    }
    // A video must finish staging before the post can go out.
    if (videoFile && !videoUrl) return;

    if (!facebook.scopes.includes('pages_manage_posts')) {
      toast.error('Publishing permission missing', {
        description: 'Reconnect the Page so it can publish on your behalf.',
        action: { label: 'Reconnect', onClick: () => facebook.connect() },
      });
      return;
    }

    // The schedule flow locks the editor for the same reason: the request
    // below carries the draft captured now, so a pending assistant rewrite
    // must not change the editor while the POST is out.
    setPublishing(true);
    publishingRef.current = true;
    editorLockSequence.current += 1;
    editorLockedRef.current = true;
    setEditorLocked(true);
    try {
      const finalVideoUrl = await postMediaUrl();
      const facebookFormat = finalVideoUrl
        ? deriveFacebookVideoFormat({
            frameWidth: aspectPreset(videoFrame.presetId).width,
            frameHeight: aspectPreset(videoFrame.presetId).height,
            durationSeconds: timelineDuration(timeline, aRollDuration),
          })
        : undefined;
      const res = await fetch('/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newsItemId: selected.id,
          message: draft,
          ...(finalVideoUrl
            ? { videoUrl: finalVideoUrl, format: facebookFormat }
            : { imageUrls: images }),
          ...(avatarReady && avatarJob ? { avatarJobId: avatarJob.id } : {}),
          pageId: pages.selected[0],
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (
          finalVideoUrl &&
          shouldDeleteAvatarCompositeAfterPublishFailure({
            status: res.status,
            code: data?.code,
            avatarJobId: avatarReady && avatarJob ? avatarJob.id : null,
            mediaUrl: finalVideoUrl,
            sourceAvatarUrl: avatarJob?.videoUrl ?? null,
          })
        ) {
          deleteStagedBlob(finalVideoUrl);
        }
        throw new Error(data?.error ?? 'The post could not be published.');
      }

      if (avatarReady && avatarJob) {
        updateAvatarJob({ ...avatarJob, publishState: 'published' });
      }
      toast.success(
        `Published to ${data.page?.name ?? facebook.page?.name ?? 'your Page'}`,
        {
          description: 'Your post is live on Facebook.',
          action: data.permalink
            ? {
                label: 'View post',
                onClick: () =>
                  window.open(data.permalink, '_blank', 'noopener,noreferrer'),
              }
            : undefined,
        }
      );
      await load();
    } catch (error) {
      toast.error('Publish failed', {
        description:
          error instanceof Error ? error.message : 'Please try again.',
      });
    } finally {
      setPublishing(false);
      publishingRef.current = false;
      // Publish holds the lock itself, so releasing it unconditionally here
      // cannot drop a schedule attempt's lock.
      editorLockedRef.current = false;
      setEditorLocked(false);
    }
  }

  async function copy() {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(stripMarkdown(draft));
      toast.success('Copied to clipboard');
    } catch {
      toast.error('Could not copy the draft');
    }
  }

  const words = wordCount(draft);
  const speechText = normalizeSpeechText(draft);
  const voiceOverSpeed = providerSupportsSpeed(ttsProvider, voiceOverVoiceId)
    ? speechSpeed
    : 1;
  const voiceOverAvailable =
    ttsSettingsLoaded &&
    !ttsSettingsLoading &&
    !ttsSettingsError &&
    ttsConfigured &&
    providerSupportsLanguage(ttsProvider, language);
  const narrationStale = Boolean(
    narration &&
      (narration.text !== speechText ||
        narration.provider !== ttsProvider ||
        narration.voiceId !== voiceOverVoiceId ||
        narration.language !== language ||
        narration.speed !== voiceOverSpeed)
  );
  const voiceOverReady = Boolean(
    voiceOverEnabled &&
    narration &&
    voiceOverAvailable &&
    !narrationStale &&
    !ttsGenerating
  );
  const hasMedia = Boolean(videoFile || images.length);
  const avatarActive = isAvatarJobActive(avatarJob);
  const avatarStale = Boolean(
    avatarJob &&
      (avatarJob.text !== speechText ||
        avatarJob.avatarId !== avatarId ||
        avatarJob.voiceId !== avatarVoiceId ||
        avatarJob.speed !== speechSpeed ||
        avatarJob.hasAlpha !== avatarTransparent),
  );
  const avatarReady = Boolean(
    narrationMode === 'avatar' &&
      avatarJob?.status === 'completed' &&
      (avatarJob.publishState === 'ready' || avatarJob.publishState === 'published') &&
      avatarJob.videoUrl &&
      !avatarStale &&
      !avatarAction,
  );
  const scriptSectionSummary =
    narrationMode === 'avatar'
      ? `Talking avatar · ${speechSpeed}×`
      : narrationMode === 'voice'
        ? `Voice-over · ${voiceOverSpeed}×`
        : 'Narration off';
  const avatarSectionSummary = !avatarJob
    ? 'Not generated yet'
    : avatarActive
      ? 'Generating…'
      : avatarStale
        ? 'Settings changed — regenerate'
        : avatarReady
          ? `Ready${avatarJob.durationSeconds ? ` · ${Math.round(avatarJob.durationSeconds)} sec` : ''}`
          : 'Not ready';
  const mediaSectionSummary = videoFile
    ? `1 video${hasEdits ? ' · edited' : ''}`
    : images.length
      ? `${images.length} photo${images.length === 1 ? '' : 's'} attached`
      : 'No media attached';
  // Legacy-draft avatar resurrection (see beginLegacyAvatarRestore): adopt
  // the fetched ready job once its script matches the composer text. The
  // text arrives asynchronously (story draft load), hence an effect rather
  // than checking inside the fetch. Any manual mode switch opts out.
  useEffect(() => {
    if (!legacyAvatarCandidateRef.current) return;
    if (narrationMode !== 'off') {
      legacyAvatarCandidateRef.current = false;
      return;
    }
    if (
      !avatarJob ||
      avatarJob.status !== 'completed' ||
      (avatarJob.publishState !== 'ready' && avatarJob.publishState !== 'published') ||
      avatarJob.text !== speechText
    ) {
      return;
    }
    legacyAvatarCandidateRef.current = false;
    setNarrationMode('avatar');
    setAvatarId(avatarJob.avatarId);
    setAvatarVoiceId(avatarJob.voiceId);
    setSpeechSpeed(avatarJob.speed);
    setAvatarTransparent(avatarJob.hasAlpha);
  }, [avatarJob, speechText, narrationMode]);

  // Selection sync on entering Avatar mode (see the pending ref): a ready
  // job whose script still matches the composer text lends its selections,
  // so post-refresh defaults don't instantly mark it stale. Script
  // mismatches stay stale on purpose — the avatar genuinely no longer
  // matches the draft and must be regenerated.
  useEffect(() => {
    if (!avatarSelectionSyncPendingRef.current) return;
    if (
      !avatarJob ||
      avatarJob.status !== 'completed' ||
      (avatarJob.publishState !== 'ready' && avatarJob.publishState !== 'published') ||
      avatarJob.text !== speechText
    ) {
      return;
    }
    avatarSelectionSyncPendingRef.current = false;
    setAvatarId(avatarJob.avatarId);
    setAvatarVoiceId(avatarJob.voiceId);
    setSpeechSpeed(avatarJob.speed);
    setAvatarTransparent(avatarJob.hasAlpha);
  }, [avatarJob, speechText]);

  // The story text arrives asynchronously (draft load) and can land AFTER
  // the restore-time job fetch already evaluated its text match against
  // empty text, missing a text-matched published job forever (session
  // restores set no legacy candidate). While an avatar session is expected
  // (legacy candidate or Avatar mode) and no job is loaded, retry the
  // fetch once per settled script text (debounced for typing).
  useEffect(() => {
    if (!speechText || avatarJob) return;
    if (!legacyAvatarCandidateRef.current && narrationMode !== 'avatar') return;
    if (avatarRetryTextRef.current === speechText) return;
    avatarRetryTextRef.current = speechText;
    const timer = setTimeout(() => {
      void refreshAvatarJobs();
    }, 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speechText, avatarJob, narrationMode]);

  // The rail swaps the photo grid for the live slideshow when publish would
  // bake one — the same branch postMediaUrl takes (photos + narration, no
  // attached video).
  // Cross-posting (YouTube/Instagram) shares the Facebook publish lock:
  // one in-flight publish at a time, whatever platform it targets.
  function tryLockEditorPublish(): boolean {
    if (
      drafting ||
      deleting ||
      publishingRef.current ||
      schedulingRef.current ||
      avatarDownloadingRef.current ||
      editorLockedRef.current
    ) {
      return false;
    }
    publishingRef.current = true;
    editorLockSequence.current += 1;
    editorLockedRef.current = true;
    setEditorLocked(true);
    setPublishing(true);
    return true;
  }

  function unlockEditorPublish() {
    setPublishing(false);
    publishingRef.current = false;
    editorLockedRef.current = false;
    setEditorLocked(false);
  }


  const bakesSlideshow = Boolean(
    images.length && !videoFile && (voiceOverReady || avatarReady)
  );
  // A muted clip with no overlay is published by a quick audio strip; with an
  // overlay the mute is folded into the real-time bake instead.
  const stripsAudioOnly = Boolean(
    muteOriginalAudio &&
      videoFile &&
      !animations.length &&
      !voiceOverReady &&
      !avatarReady
  );
  const slideshowPeaks = useNarrationPeaks(
    bakesSlideshow && voiceOverReady && narration ? narration.blob : null
  );
  const captionBoundaries = narration?.wordBoundaries?.length
    ? narration.wordBoundaries
    : avatarWordBoundaries?.length
    ? avatarWordBoundaries
    : null;
  const captionCues = captionBoundaries
    ? buildNarrationCaptionCues(captionBoundaries)
    : NO_CAPTION_CUES;
  const previewSubtitles = Boolean(
    subtitlesEnabled &&
      (
        (voiceOverReady &&
          providerSupportsWordBoundaries(ttsProvider, voiceOverVoiceId)) ||
        (avatarReady && avatarWordBoundaries?.length)
      ) &&
      captionCues.length
  );
  const previewNarrationRef = useRef<HTMLAudioElement | null>(null);
  const [previewNarration, setPreviewNarration] =
    useState<HTMLAudioElement | null>(null);
  const previewNarrationUrl = voiceOverReady ? narration?.url : null;
  // Stable ref callback: an inline one is re-created every render, so React
  // detaches and reattaches it each time — a null pass through the
  // sync-effect cleanup pauses the narration while the video keeps playing
  // and the captions freeze mid-playback.
  const handlePreviewNarrationRef = useCallback(
    (audio: HTMLAudioElement | null) => {
      previewNarrationRef.current = audio;
      setPreviewNarration(audio);
    },
    []
  );

  useEffect(() => {
    const video = previewVideoRef.current;
    if (!video || !videoPreviewUrl) return;
    video.volume = voiceOverReady ? originalVolume : 1;
  }, [videoPreviewUrl, voiceOverReady, originalVolume, previewNarration]);

  useEffect(() => {
    const video = previewVideoRef.current;
    const audio = previewNarration;
    if (!video || !audio || !videoPreviewUrl) return;
    // Volume lives in the effect above: rebinding this one on an
    // `originalVolume` change would pause the narration mid-playback while the
    // video keeps playing, freezing the captions at the slider's frame.
    const syncPlay = () => {
      if (Number.isFinite(audio.duration) && video.currentTime >= audio.duration) {
        return;
      }
      // VoiceOverPanel's visible player and the slideshow frame play this same
      // narration URL: pause them so only one element speaks at once.
      pauseOtherAudio(audio);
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
    return () => {
      video.removeEventListener('play', syncPlay);
      video.removeEventListener('pause', pauseNarration);
      video.removeEventListener('seeked', syncSeek);
      video.removeEventListener('ended', syncSeek);
      audio.pause();
    };
  }, [previewNarration, videoPreviewUrl]);

  let narrationUnavailableReason: string | undefined;
  if (narrationMode === 'avatar') {
    if (!speechText) narrationUnavailableReason = 'Write a draft for the avatar';
    else if (avatarAction)
      narrationUnavailableReason = 'Wait for the avatar action to finish';
    else if (avatarActive)
      narrationUnavailableReason = 'Wait for the avatar video to finish generating';
    else if (avatarStale)
      narrationUnavailableReason =
        'Regenerate the avatar for the updated draft or settings';
    else if (!avatarJob)
      narrationUnavailableReason = 'Generate the avatar video before publishing';
    else if (
      avatarJob.publishState !== 'ready' &&
      avatarJob.publishState !== 'published'
    )
      narrationUnavailableReason =
        avatarJob.publishState === 'scheduled'
          ? 'This avatar is already attached to a scheduled post'
          : 'This avatar video is already being published or has been published';
    else if (avatarJob.status !== 'completed' || !avatarJob.videoUrl)
      narrationUnavailableReason = 'Generate a ready avatar video before publishing';
  } else if (voiceOverEnabled && !ttsSettingsLoaded) {
    narrationUnavailableReason = 'Loading the saved voice-over provider';
  } else if (voiceOverEnabled && ttsSettingsError) {
    narrationUnavailableReason = ttsSettingsError;
  } else if (voiceOverEnabled && !ttsConfigured) {
    narrationUnavailableReason = 'Configure the voice-over provider in Settings';
  } else if (
    voiceOverEnabled &&
    !providerSupportsLanguage(ttsProvider, language)
  ) {
    narrationUnavailableReason =
      'AssemblyAI supports English only; choose Azure Speech for Filipino or Tagalog';
  } else if (voiceOverEnabled && !hasMedia) {
    narrationUnavailableReason = 'Attach a photo or video for the voice-over';
  } else if (voiceOverEnabled && ttsGenerating) {
    narrationUnavailableReason = 'Wait for the voice-over to finish generating';
  } else if (voiceOverEnabled && !narration) {
    narrationUnavailableReason = 'Generate the voice-over before publishing';
  } else if (voiceOverEnabled && narrationStale) {
    narrationUnavailableReason =
      'Regenerate the voice-over for the updated draft or settings';
  }

  const editorPublish = useEditorPublish({
    draft,
    storyTitle: selected?.title ?? null,
    hasVideo: Boolean(videoFile),
    firstImageUrl: images[0] ?? null,
    narrationUnavailableReason: narrationUnavailableReason ?? null,
    frameWidth: aspectPreset(videoFrame.presetId).width,
    frameHeight: aspectPreset(videoFrame.presetId).height,
    durationSeconds: timelineDuration(timeline, aRollDuration),
    resolveVideoUrl: () => postMediaUrl(),
    tryLock: tryLockEditorPublish,
    unlock: unlockEditorPublish,
  });

  const youtubePublishConnection = {
    connected: youtubeConnection.connected,
    loading: youtubeConnection.loading,
    connecting: youtubeConnection.connecting,
    configured: youtubeConnection.configured,
    accountName: youtubeConnection.account?.name ?? null,
    onConnect: youtubeConnection.connect,
  };
  const instagramPublishConnection = {
    connected: instagramConnection.connected,
    loading: instagramConnection.loading,
    connecting: instagramConnection.connecting,
    configured: instagramConnection.configured,
    accountName: instagramConnection.ig
      ? `@${instagramConnection.ig.username}`
      : null,
    onConnect: instagramConnection.connect,
  };

  const facebookPublishConnection = {
    connected: facebook.connected,
    loading: facebook.loading,
    connecting: facebook.connecting,
    configured: facebook.configured,
    accountName: facebook.page?.name ?? null,
    onConnect: facebook.connect,
  };

  const canPublish = facebook.scopes.includes('pages_manage_posts');
  const publishHint = facebook.loading
    ? 'Checking Facebook connection…'
    : !facebook.configured
      ? 'Add Facebook app credentials to enable publishing'
      : 'Connect your Facebook Page to publish';

  let publishUnavailableReason: string | undefined;
  if (!facebook.connected) publishUnavailableReason = publishHint;
  else if (selected?.status === 'published')
    publishUnavailableReason = 'This story is already published';
  else if (publishing) publishUnavailableReason = 'Publishing is in progress';
  else if (scheduling) publishUnavailableReason = 'Scheduling is in progress';
  else if (drafting)
    publishUnavailableReason = 'Wait for the draft to finish generating';
  else if (deleting)
    publishUnavailableReason = 'Wait for the draft to finish deleting';
  else if (!draft)
    publishUnavailableReason = 'Write or generate a draft to publish';
  else if (!pages.selected.length)
    publishUnavailableReason = 'Select a Facebook Page to publish';
  else if (narrationUnavailableReason)
    publishUnavailableReason = narrationUnavailableReason;
  else if (baking)
    publishUnavailableReason = 'Wait for the media render to finish';
  else if (avatarDownloading)
    publishUnavailableReason = 'Wait for the overlay download to finish';
  else if (imagesBusy)
    publishUnavailableReason = 'Wait for the images to finish uploading';
  else if (videoStaging || (videoFile && !videoUrl)) {
    publishUnavailableReason = videoStagingFailed
      ? 'Remove or replace the video that failed to upload'
      : 'Wait for the video to finish uploading';
  }

  function closeSchedulePanel() {
    if (
      dispatchingRef.current ||
      publishingRef.current ||
      avatarDownloadingRef.current
    ) {
      return;
    }
    scheduleAttempt.current += 1;
    schedulingRef.current = false;
    scheduleRetry.cancel();
    // The render API cannot be cancelled, so detach its progress and release
    // the composer while the abandoned bake drains in the background.
    bakeSequence.current += 1;
    setBaking(false);
    setBakePct(null);
    setScheduleOpen(false);
    editorLockedRef.current = false;
    setEditorLocked(false);
    setScheduling(false);
    scheduleButtonRef.current?.focus();
  }

  return (
    <AppFrame fill>
      <div className="compose-page flex min-h-0 flex-1 flex-col">
        <header className="compose-header flex shrink-0 items-center gap-3 px-4 py-3 sm:px-6">
          <Link
            href="/sources"
            aria-label="Back to Sources"
            className="compose-back shrink-0"
          >
            <ArrowLeft className="size-4" aria-hidden />
            <span className="hidden sm:inline">Sources</span>
          </Link>
          <div className="min-w-0">
            <h1 className="compose-title">Compose</h1>
            <p className="compose-subtitle">
              {selected ? selected.title : 'Select a story to begin'}
            </p>
          </div>
          {selected ? (
            <StatusPill status={selected.status} className="ml-auto shrink-0" />
          ) : null}
        </header>

        <div className="compose-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto w-full max-w-[1280px] p-4 sm:p-6 xl:p-8">
            {itemsLoading ? (
              <WorkspaceSkeleton />
            ) : loadError ? (
              <ErrorState
                title="Couldn't load the news feed"
                description="Your stories are safe — the feed just couldn't be fetched right now."
                onRetry={load}
              />
            ) : !selected ? (
              <EmptyWorkspace onOpenSources={() => router.push('/sources')} />
            ) : (
              <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start">
                <section
                  className="compose-proof xl:col-start-1 xl:row-start-1"
                  aria-labelledby="draft-heading"
                >
                  <div className="compose-proof__header">
                    <h2 id="draft-heading" className="compose-proof__heading">
                      <span className="compose-proof__mark">
                        <PenLine className="size-4" aria-hidden />
                      </span>
                      Draft
                    </h2>
                    {selected.link && (
                      <a
                        href={selected.link}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                      >
                        Read original
                        <ArrowUpRight className="size-3.5" aria-hidden />
                      </a>
                    )}
                    <div
                      className="compose-language"
                      role="group"
                      aria-label="Draft language"
                    >
                      {(['en', 'tl'] as const).map((value) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => changeLanguage(value)}
                          aria-pressed={language === value}
                          disabled={
                            editorLocked ||
                            drafting ||
                            publishing ||
                            scheduling ||
                            deleting
                          }
                        >
                          {value === 'en' ? 'English' : 'Tagalog'}
                        </button>
                      ))}
                    </div>
                    <div
                      id="draft-count"
                      className="compose-counts flex items-center gap-3"
                    >
                      <span>{words} words</span>
                      <span>{draft.length} chars</span>
                    </div>
                  </div>

                  {drafting && (
                    <div className="compose-proof__progress" aria-hidden>
                      <span />
                    </div>
                  )}

                  <div className="compose-proof__body">
                    {draftLoadFailed && !draft && (
                      <p
                        role="status"
                        className="mb-3 flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                      >
                        Couldn&apos;t load your saved draft — the editor
                        started empty. Select the story again to retry.
                      </p>
                    )}
                    <section aria-label="Script and narration" className="border-t border-border/60 pt-1 first:border-t-0 first:pt-0">
                      <h3>
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 py-2.5 text-left"
                          aria-expanded={openSections.script}
                          aria-controls="compose-section-script-body"
                          onClick={() => setOpenSections((prev) => ({ ...prev, script: !prev.script }))}
                        >
                          <span className="text-[13px] font-semibold">Script &amp; narration</span>
                          <span className="min-w-0 flex-1 truncate text-[11px] font-normal text-muted-foreground">
                            {scriptSectionSummary}
                          </span>
                          <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', !openSections.script && '-rotate-90')} aria-hidden="true" />
                        </button>
                      </h3>
                      <div id="compose-section-script-body" hidden={!openSections.script}>
                    <div className="compose-proof__writing">
                      <textarea
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        readOnly={editorLocked}
                        aria-busy={editorLocked}
                        aria-labelledby="draft-heading"
                        aria-describedby="draft-count"
                        placeholder="Generate a draft from the source story, or start writing here…"
                        className="min-h-[300px] w-full resize-y bg-transparent text-base leading-7 text-foreground outline-none placeholder:text-muted-foreground sm:min-h-[340px]"
                      />
                    </div>
                    <div className="compose-production">
                      <h3 className="compose-production__label">Narration & voice</h3>
                      <div className="space-y-3">
                      <NarrationModeSelector
                        mode={narrationMode}
                        onModeChange={changeNarrationMode}
                        disabled={
                          editorLocked ||
                          drafting ||
                          publishing ||
                          scheduling ||
                          deleting
                        }
                      />
                      {voiceOverEnabled ? (
                        <VoiceOverPanel
                          enabled
                          showToggle={false}
                          onEnabledChange={(enabled) =>
                            changeNarrationMode(enabled ? 'voice' : 'off')
                          }
                          provider={ttsProvider}
                          providerConfigured={ttsConfigured}
                          providerLoading={ttsSettingsLoading}
                          providerRefreshing={ttsSettingsRefreshing}
                          providerLoadError={ttsSettingsError}
                          clonedVoiceIds={assemblyAiVoiceIds}
                          elevenLabsVoiceIds={elevenLabsVoiceIds}
                          language={language}
                          voiceId={voiceOverVoiceId}
                          onVoiceChange={setVoiceOverVoiceId}
                          speed={voiceOverSpeed}
                          onSpeedChange={setSpeechSpeed}
                          originalVolume={originalVolume}
                          onOriginalVolumeChange={setOriginalVolume}
                          showOriginalVolume={Boolean(videoFile) && !muteOriginalAudio}
                          audio={narration}
                          generating={ttsGenerating}
                          error={ttsError}
                          stale={narrationStale}
                          hasMedia={hasMedia}
                          hasText={Boolean(speechText)}
                          hasPhotos={images.length > 0}
                          showWaveform={showWaveform}
                          onShowWaveformChange={setShowWaveform}
                          disabled={
                            editorLocked ||
                            drafting ||
                            publishing ||
                            scheduling ||
                            deleting
                          }
                          onGenerate={() => void generateVoiceOver()}
                          onRemove={clearVoiceOver}
                          onDurationChange={(duration) =>
                            setNarration((current) =>
                              current ? { ...current, duration } : current
                            )
                          }
                          onPlay={() => previewVideoRef.current?.pause()}
                        >
                          {providerSupportsWordBoundaries(
                            ttsProvider,
                            voiceOverVoiceId
                          ) ? (
                            <NarrationCaptionControls
                              enabled={subtitlesEnabled}
                              onEnabledChange={setSubtitlesEnabled}
                              styleId={captionStyleId}
                              onStyleChange={setCaptionStyleId}
                              fontScale={captionFontScale}
                              onFontScaleChange={setCaptionFontScale}
                              mediaLabel={
                                images.length && !videoFile
                                  ? 'photo slideshow'
                                  : 'video'
                              }
                              disabled={
                                editorLocked ||
                                drafting ||
                                publishing ||
                                scheduling ||
                                deleting ||
                                ttsGenerating
                              }
                            />
                          ) : null}
                        </VoiceOverPanel>
                      ) : null}
                      {narrationMode === 'avatar' ? (
                        <TalkingAvatarPanel
                          avatarId={avatarId}
                          onAvatarChange={changeAvatar}
                          voiceId={avatarVoiceId}
                          onVoiceChange={setAvatarVoiceId}
                          speed={speechSpeed}
                          onSpeedChange={setSpeechSpeed}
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
                          hasMedia={hasMedia}
                          disabled={
                            editorLocked ||
                            drafting ||
                            publishing ||
                            scheduling ||
                            deleting
                          }
                          onGenerate={() => void generateAvatar()}
                          onCancel={() => void cancelAvatar()}
                          onRemove={() => void removeAvatar()}
                          captionStyleId={captionStyleId}
                          captionFontScale={captionFontScale}
                          subtitlesEnabled={subtitlesEnabled}
                        />
                      ) : null}
                      {narrationMode === 'avatar' && avatarReady ? (
                        <NarrationCaptionControls
                          enabled={subtitlesEnabled}
                          onEnabledChange={setSubtitlesEnabled}
                          styleId={captionStyleId}
                          onStyleChange={setCaptionStyleId}
                          fontScale={captionFontScale}
                          onFontScaleChange={setCaptionFontScale}
                          mediaLabel={
                            images.length && !videoFile
                              ? 'photo slideshow'
                              : 'video'
                          }
                          disabled={
                            editorLocked ||
                            drafting ||
                            publishing ||
                            scheduling ||
                            deleting
                          }
                        />
                      ) : null}
                      </div>
                    </div>
                      </div>
                    </section>
                    {narrationMode === 'avatar' ? (
                      <section aria-label="Talking avatar overlay" className="mt-2 border-t border-border/60 pt-1">
                        <h3>
                          <button
                            type="button"
                            className="flex w-full items-center gap-2 py-2.5 text-left"
                            aria-expanded={openSections.avatar}
                            aria-controls="compose-section-avatar-body"
                            onClick={() => setOpenSections((prev) => ({ ...prev, avatar: !prev.avatar }))}
                          >
                            <span className="text-[13px] font-semibold">Avatar overlay</span>
                            <span className="min-w-0 flex-1 truncate text-[11px] font-normal text-muted-foreground">
                              {avatarSectionSummary}
                            </span>
                            <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', !openSections.avatar && '-rotate-90')} aria-hidden="true" />
                          </button>
                        </h3>
                        <div id="compose-section-avatar-body" hidden={!openSections.avatar}>
                          {!(avatarReady && hasMedia && avatarJob?.videoUrl) ? (
                            <p className="pb-3 text-[11px] leading-relaxed text-muted-foreground">
                              Generate the avatar video in Script &amp; narration, then place it over your footage here.
                            </p>
                          ) : null}
                      {avatarReady && hasMedia && avatarJob?.videoUrl ? (
                        <AvatarOverlayEditor
                          avatarUrl={avatarMediaUrl(avatarJob.id)}
                          baseVideoUrl={videoPreviewUrl}
                          images={images}
                          placement={avatarPlacement}
                          onPlacementChange={setAvatarPlacement}
                          originalAudioVolume={originalVolume}
                          onOriginalAudioVolumeChange={setOriginalVolume}
                          muteOriginalAudio={muteOriginalAudio}
                          transparent={avatarJob.hasAlpha}
                          disabled={
                            editorLocked ||
                            drafting ||
                            publishing ||
                            scheduling ||
                            deleting
                          }
                          onDownload={downloadAvatarOverlay}
                          downloading={avatarDownloading}
                          downloadProgress={avatarDownloadPct}
                          downloadError={avatarDownloadError || null}
                        />
                      ) : null}
                        </div>
                      </section>
                    ) : null}
                  </div>

                  <section aria-label="Media and animations" className="mt-2 border-t border-border/60 pt-1">
                    <h3>
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 px-[clamp(1rem,3vw,1.5rem)] py-2.5 text-left"
                        aria-expanded={openSections.media}
                        aria-controls="compose-section-media-body"
                        onClick={() => setOpenSections((prev) => ({ ...prev, media: !prev.media }))}
                      >
                        <span className="text-[13px] font-semibold">Media &amp; animations</span>
                        <span className="min-w-0 flex-1 truncate text-[11px] font-normal text-muted-foreground">
                          {mediaSectionSummary}
                        </span>
                        <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', !openSections.media && '-rotate-90')} aria-hidden="true" />
                      </button>
                    </h3>
                    <div id="compose-section-media-body" hidden={!openSections.media}>
                  <div className="compose-media">
                    <div className="compose-media__header">
                      <h3>Attachments</h3>
                      <span>
                        {videoFile ? '1 video' : `${images.length}/${MAX_IMAGES} images`}
                      </span>
                    </div>
                    {videoFile ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background/60 px-2 py-1 text-[11px] font-medium">
                          <Play className="size-3 text-brand" aria-hidden />
                          <span className="max-w-[260px] truncate">
                            {videoFile.name}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (confirmDiscardEdits()) applyVideoFile(null);
                          }}
                          disabled={editorLocked}
                          aria-label="Remove video"
                          className="compose-remove tap-target grid size-6 place-items-center rounded-full border border-border bg-card text-faint shadow-sm transition-colors hover:border-destructive/40 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <X className="size-3" aria-hidden />
                        </button>
                        <span
                          role="status"
                          aria-live="polite"
                          className="compose-hint ml-auto inline-flex items-center gap-1.5 tabular-nums"
                        >
                          {videoStaging ? (
                            <>
                              <Loader2
                                className="size-3 animate-spin"
                                aria-hidden
                              />
                              {videoPct != null
                                ? `Staging ${videoPct}%…`
                                : 'Staging video…'}
                            </>
                          ) : videoStagingFailed ? (
                            <span className="text-destructive">
                              Staging failed
                            </span>
                          ) : baking ? (
                            <>
                              <Loader2
                                className="size-3 animate-spin"
                                aria-hidden
                              />
                              {`${voiceOverEnabled
                                ? 'Baking voice-over'
                                : avatarReady
                                  ? 'Baking avatar'
                                  : muteOriginalAudio && !animations.length
                                    ? 'Muting audio'
                                    : isTrimOnly(timeline) && !animations.length
                                      ? 'Trimming'
                                      : hasEdits
                                        ? 'Rendering edits'
                                        : 'Baking animation'}${bakePct != null
                                ? ` ${Math.round(bakePct * 100)}%`
                                : ''}…`}
                            </>
                          ) : videoUrl ? (
                            'Video ready'
                          ) : (
                            'Staging…'
                          )}
                        </span>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        {images.map((source, index) => (
                          <div
                            key={`${index}-${source.slice(-24)}`}
                            className="group relative"
                          >
                            <img
                              src={imageSrc(source)}
                              alt={`Attachment ${index + 1}`}
                              className="size-16 rounded-md border border-border object-cover"
                            />
                            <button
                              type="button"
                              onClick={() => removeImage(index)}
                              disabled={editorLocked}
                              aria-label={`Remove attachment ${index + 1}`}
                              className="compose-remove tap-target absolute -right-1.5 -top-1.5 grid size-6 place-items-center rounded-full border border-border bg-card text-faint shadow-sm transition-colors hover:border-destructive/40 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <X className="size-3" aria-hidden />
                            </button>
                          </div>
                        ))}
                        <button
                          type="button"
                          onClick={() => imageInputRef.current?.click()}
                          disabled={
                            imagesBusy || editorLocked || images.length >= MAX_IMAGES
                          }
                          aria-label="Add images to the post"
                          title={`Attach up to ${MAX_IMAGES} images`}
                          className="grid size-16 place-items-center rounded-md border border-dashed border-border text-faint transition-colors hover:border-brand/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {imagesBusy ? (
                            <RefreshCw
                              className="size-4 animate-spin"
                              aria-hidden
                            />
                          ) : (
                            <ImagePlus className="size-4" aria-hidden />
                          )}
                        </button>
                        <input
                          ref={imageInputRef}
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          multiple
                          tabIndex={-1}
                          className="sr-only"
                          onChange={(event) =>
                            void addImages(event.target.files ?? [])
                          }
                        />
                        <span className="ml-auto text-[10px] tabular-nums text-muted-foreground">
                          {images.length}/{MAX_IMAGES} images
                        </span>
                      </div>
                    )}
                    {videoFile ? (
                      <div className="mt-3 rounded-lg border border-border/80 bg-muted/20 p-3">
                        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-xs font-semibold">
                          <span className="flex items-center gap-2">
                            <VolumeX className="size-4 text-muted-foreground" aria-hidden />
                            Mute audio
                          </span>
                          <input
                            type="checkbox"
                            role="switch"
                            checked={muteOriginalAudio}
                            onChange={(event) => setMuteOriginalAudio(event.target.checked)}
                            disabled={videoStaging || editorLocked || baking}
                            className="size-4 accent-[var(--brand)]"
                          />
                        </label>
                        <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
                          Removes the attached video’s audio from the published post. Voice-over narration and avatar speech stay audible.
                        </p>
                        {stripsAudioOnly &&
                        videoFile.size > MAX_BROWSER_AUDIO_STRIP_BYTES ? (
                          <p role="alert" className="mt-2 text-[11px] leading-4 text-amber-700 dark:text-amber-300">
                            Muting this video without an overlay requires a clip up to 256 MB. Add an animation, voice-over, or avatar to render larger footage muted.
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                    {resumableDraft ? (
                      <div
                        role="status"
                        className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-primary/5 px-3 py-3"
                      >
                        <p className="text-xs leading-5 text-foreground">
                          You have saved video edits for{' '}
                          <span className="font-semibold">
                            {resumableDraft.videoFile!.name}
                          </span>{' '}
                          from your last session. Resume them without
                          re-attaching the video.
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          disabled={editorLocked}
                          onClick={() => {
                            if (videoFile && !confirmDiscardEdits()) return;
                            applySavedDraft();
                          }}
                        >
                          Resume saved edit
                        </Button>
                      </div>
                    ) : null}
                    {!videoFile && !images.length && (
                      <div className="mt-2">
                        <FilePicker
                          id="compose-video"
                          accept="video/mp4,video/quicktime"
                          label="Attach a video — optional"
                          hint="MP4/MOV · 1 GB max"
                          file={videoFile}
                          disabled={editorLocked}
                          onPick={applyVideoFile}
                          onClear={() => {
                            if (confirmDiscardEdits()) applyVideoFile(null);
                          }}
                          icon={<Upload className="size-3.5" />}
                          validate={(picked) =>
                            mediaFileError(picked, {
                              types: ['video/mp4', 'video/quicktime'],
                              extensions: ['.mp4', '.mov'],
                              typeLabel: 'an MP4 or MOV file',
                              maxBytes: MAX_VIDEO_BYTES,
                              maxLabel: '1 GB',
                            })
                          }
                        />
                      </div>
                    )}
                    {!videoFile && images.length >= 2 && narrationMode !== 'off' && (
                      <SlideshowStylePicker
                        className="mt-3"
                        presetId={slideshowPresetId}
                        images={images}
                        loopPhotos={loopPhotos}
                        disabled={imagesBusy || baking || editorLocked}
                        onSelect={setSlideshowPresetId}
                        onLoopChange={setLoopPhotos}
                      />
                    )}
                    {videoFile && videoPreviewUrl && !videoPreviewFailed && (
                      <VideoAnimationPicker
                        className="mt-3"
                        slots={animSlots}
                        loops={animLoops}
                        values={animValues}
                        disabled={videoStaging || baking || editorLocked}
                        onSelect={selectAnimation}
                        onLoopChange={(slot, loop) =>
                          setAnimLoops((current) => ({
                            ...current,
                            [slot]: loop,
                          }))
                        }
                        onFieldChange={setAnimationField}
                      />
                    )}
                  </div>

                    </div>
                  </section>
                  <div className="compose-actions">
                    <div className="w-full">
                      <PageSelector
                        pages={pages.pages}
                        selected={pages.selected}
                        onSelect={pages.selectOne}
                        loading={pages.loading}
                        disabled={editorLocked}
                      />
                    </div>
                    <div className="compose-hint mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums">
                      {stats ? (
                        <>
                          <span>Input {stats.inputTokens} tokens</span>
                          <span>Output {stats.outputTokens} tokens</span>
                          <span className="font-medium text-foreground/70">
                            ~{formatCost(stats.estimatedCost)}
                          </span>
                        </>
                      ) : null}
                    </div>

                    <div className="flex w-full flex-col items-end gap-2">
                      <div className="compose-actions__buttons w-full">
                        {draft ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={generateDraft}
                            disabled={
                              drafting ||
                              scheduling ||
                              publishing ||
                              deleting ||
                              avatarDownloading ||
                              editorLocked ||
                              !selected
                            }
                          >
                            <RefreshCw
                              className={cn(
                                'size-3.5',
                                drafting && 'animate-spin'
                              )}
                              aria-hidden
                            />
                            {drafting ? 'Regenerating…' : 'Regenerate'}
                          </Button>
                        ) : (
                          <Button
                            variant="brand"
                            size="sm"
                            onClick={generateDraft}
                            disabled={
                              drafting ||
                              scheduling ||
                              publishing ||
                              deleting ||
                              avatarDownloading ||
                              editorLocked ||
                              !selected
                            }
                          >
                            <Sparkles className="size-3.5" aria-hidden />
                            {drafting ? 'Drafting…' : 'Draft post'}
                          </Button>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={copy}
                          disabled={!draft}
                        >
                          <Copy className="size-3.5" aria-hidden />
                          Copy
                        </Button>
                        <Button
                          variant="brand"
                          size="sm"
                          onClick={publish}
                          disabled={Boolean(publishUnavailableReason)}
                          title={
                            publishUnavailableReason ??
                            (canPublish
                              ? 'Posts to your Page immediately'
                              : 'Reconnect the Page to grant publishing permission')
                          }
                          aria-describedby={
                            publishUnavailableReason ? 'publish-hint' : undefined
                          }
                        >
                          <FacebookMark className="size-4" />
                          {publishButtonLabel(
                            baking,
                            bakePct,
                            publishing,
                            stripsAudioOnly
                          )}
                        </Button>
                        <Button
                          ref={scheduleButtonRef}
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            scheduleOpen
                              ? closeSchedulePanel()
                              : setScheduleOpen(true)
                          }
                          disabled={
                            avatarDownloading ||
                            !draft ||
                            !facebook.connected ||
                            !pages.selected.length ||
                            scheduling ||
                            publishing ||
                            baking ||
                            imagesBusy ||
                            videoStaging ||
                            Boolean(videoFile && !videoUrl) ||
                            Boolean(narrationUnavailableReason) ||
                            selected?.status === 'published'
                          }
                          title={
                            publishUnavailableReason ??
                            'Choose when this post should be published'
                          }
                          aria-describedby={
                            publishUnavailableReason ? 'publish-hint' : undefined
                          }
                          aria-expanded={scheduleOpen}
                          aria-controls={scheduleOpen ? 'schedule-panel' : undefined}
                        >
                          <CalendarClock className="size-3.5" aria-hidden />
                          Schedule
                        </Button>
                        {selected?.draft_id ? (
                          <ConfirmIconButton
                            // Remounts (and disarms) when the story changes, so an
                            // armed delete can never carry over to another draft.
                            key={selected.id}
                            onConfirm={() => {
                              // Return the promise so the button stays pending
                              // (spinner + disabled) until the delete settles.
                              if (selected) return deleteDraftFor(selected);
                            }}
                            idleLabel="Delete draft"
                            armedLabel="Click again to delete this draft"
                            title="Delete draft"
                            busyIcon={
                              <Loader2
                                className="size-3.5 animate-spin"
                                aria-hidden="true"
                              />
                            }
                            disabled={scheduling || publishing || drafting}
                            className="tap-target grid size-7 shrink-0 place-items-center rounded-md text-faint transition-colors hover:bg-surface-3 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40"
                            icon={<Trash2 className="size-3.5" aria-hidden="true" />}
                          />
                        ) : null}
                      </div>
                      {scheduleOpen && (
                        <div
                          id="schedule-panel"
                          role="group"
                          aria-label="Schedule post"
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                              event.preventDefault();
                              closeSchedulePanel();
                            }
                          }}
                          className="compose-schedule flex flex-wrap items-center justify-end gap-2"
                        >
                          <label
                            htmlFor="scheduled-for"
                            className="compose-hint font-semibold"
                          >
                            Publish at
                          </label>
                          <input
                            ref={scheduleInputRef}
                            id="scheduled-for"
                            type="datetime-local"
                            aria-label="Publish date and time"
                            aria-invalid={Boolean(scheduleError || scheduleProblem)}
                            aria-describedby={
                              scheduleError || scheduleProblem
                                ? 'schedule-error'
                                : undefined
                            }
                            min={scheduleBounds(scheduleNow).min}
                            max={scheduleBounds(scheduleNow).max}
                            value={scheduledFor}
                            onChange={(event) => {
                              setScheduledFor(event.target.value);
                              setScheduleError('');
                            }}
                            className="h-11 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                          />
                          {(scheduleError || scheduleProblem) && (
                            <p
                              id="schedule-error"
                              role="alert"
                              className="w-full text-left text-xs text-destructive"
                            >
                              {scheduleError ?? scheduleProblem}
                            </p>
                          )}
                          {scheduleProblem && (
                            <button
                              type="button"
                              onClick={() => {
                                setScheduledFor(defaultScheduleValue());
                                setScheduleError('');
                              }}
                              className="text-[11px] font-medium text-brand underline underline-offset-2"
                            >
                              Reset to tomorrow 9:00
                            </button>
                          )}
                          <Button
                            size="sm"
                            variant="brand"
                            onClick={schedulePost}
                            disabled={
                              scheduling ||
                              drafting ||
                              deleting ||
                              publishing ||
                              avatarDownloading ||
                              imagesBusy ||
                              Boolean(narrationUnavailableReason)
                            }
                          >
                            {scheduling ? 'Scheduling…' : 'Confirm schedule'}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={closeSchedulePanel}
                            disabled={dispatching || publishing}
                          >
                            {dispatching ? 'Sending…' : 'Cancel'}
                          </Button>
                        </div>
                      )}
                      <p
                        id="publish-hint"
                        role="status"
                        className="compose-hint text-right empty:sr-only"
                      >
                        {publishUnavailableReason}
                      </p>
                    </div>
                  </div>
                </section>

                <aside
                  className="compose-preview xl:col-start-2"
                  aria-label="Publication preview"
                >
                  <div className="compose-preview__heading">
                    <h2>Publication proof</h2>
                    <span>Facebook</span>
                  </div>
                  {videoFile && videoPreviewUrl && !videoPreviewFailed ? (
                    <MediaPreviewCard
                      statusLabel={videoUrl ? 'Ready to publish' : 'Staging…'}
                      ready={Boolean(videoUrl)}
                      label="Video"
                      footer={
                        <>
                          <p className="truncate text-[12px] font-semibold">
                            {videoFile.name}
                          </p>
                          <button
                            type="button"
                            onClick={() => setEditorOpen(true)}
                            disabled={editorLocked || baking || videoStaging}
                            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-[11px] font-semibold text-foreground transition-colors hover:border-brand/50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Pencil className="size-3" aria-hidden />
                            Edit video
                            {hasEdits ? ' (edited)' : ''}
                          </button>
                        </>
                      }
                    >
                      <MediaPreviewMedia className="aspect-video">
                        <video
                          key={videoPreviewUrl}
                          ref={previewVideoRef}
                          src={videoPreviewUrl}
                          muted={muteOriginalAudio}
                          controls
                          playsInline
                          preload="metadata"
                          onLoadedMetadata={(event) => {
                            const duration = event.currentTarget.duration;
                            if (Number.isFinite(duration) && duration > 0) {
                              setARollDuration(duration);
                            }
                          }}
                          onError={() => setVideoPreviewFailed(true)}
                          className="h-full w-full object-contain"
                        />
                        <VideoAnimationOverlay
                          videoRef={previewVideoRef}
                          slots={animSlots}
                          loops={animLoops}
                          values={animValues}
                          audioRef={
                            previewSubtitles ? previewNarrationRef : undefined
                          }
                          captionCues={
                            previewSubtitles ? captionCues : NO_CAPTION_CUES
                          }
                          captionStyleId={captionStyleId}
                          captionFontScale={captionFontScale}
                        />
                        {previewNarrationUrl ? (
                          <audio
                            key={previewNarrationUrl}
                            ref={handlePreviewNarrationRef}
                            src={previewNarrationUrl}
                            preload="metadata"
                            className="sr-only"
                            aria-label="Narration preview audio"
                          />
                        ) : null}
                      </MediaPreviewMedia>
                    </MediaPreviewCard>
                  ) : (
                    <FacebookPreview
                      text={stripMarkdown(draft)}
                      imageUrls={images}
                      connected={facebook.connected}
                      pageName={
                        selectedPage?.name ?? facebook.page?.name
                      }
                      pagePicture={selectedPage?.picture}
                      media={
                        bakesSlideshow ? (
                          <SlideshowCanvasFrame
                            images={images}
                            presetId={slideshowPresetId}
                            peaks={slideshowPeaks}
                            showWaveform={voiceOverReady && showWaveform}
                            loopPhotos={loopPhotos}
                            narrationUrl={
                              voiceOverReady ? narration?.url : null
                            }
                            narrationDuration={
                              voiceOverReady ? narration?.duration : 0
                            }
                            avatarUrl={
                              avatarReady && avatarJob?.videoUrl
                                ? avatarMediaUrl(avatarJob.id)
                                : null
                            }
                            avatarDuration={
                              avatarReady ? avatarJob?.durationSeconds ?? 0 : 0
                            }
                            frame={videoFrame}
                            captionCues={
                              previewSubtitles ? captionCues : NO_CAPTION_CUES
                            }
                            captionStyleId={captionStyleId}
                            captionFontScale={captionFontScale}
                          />
                        ) : undefined
                      }
                    />
                  )}
                </aside>

              </div>
            )}
          </div>
        </div>
      </div>

      {scheduleRetry.dialog}
      <VideoEditor
        open={editorOpen && Boolean(videoPreviewUrl) && aRollDuration > 0}
        aRollUrl={videoPreviewUrl ?? ''}
        aRollDuration={aRollDuration}
        timeline={timeline}
        onChange={handleTimelineChange}
        onClose={() => setEditorOpen(false)}
        frame={videoFrame}
        onFrameChange={handleVideoFrameChange}
        onExport={downloadEditedVideo}
        exportProgress={videoExportPct}
        exportElapsedSec={videoExportElapsedSec}
        exportError={videoExportError}
        exportFormat={exportFormatLabel(pickMimeType())}
        disabled={editorLocked || baking || videoStaging || videoExporting}
        avatarUrl={avatarReady && avatarJob?.videoUrl ? avatarMediaUrl(avatarJob.id) : undefined}
        avatarPlacement={avatarPlacement}
        onAvatarPlacementChange={setAvatarPlacement}
        avatarTransparent={avatarTransparent}
        captionCues={previewSubtitles ? captionCues : NO_CAPTION_CUES}
        captionStyleId={captionStyleId}
        captionFontScale={captionFontScale}
        onCaptionFontScaleChange={setCaptionFontScale}
        publishDraft={draft}
        publishStoryTitle={selected?.title ?? null}
        publishBusyPlatform={editorPublish.busyPlatform}
        publishDisabled={
          editorLocked || publishing || drafting || scheduling || deleting
        }
        youtubeConnection={youtubePublishConnection}
        instagramConnection={instagramPublishConnection}
        onPublishYouTube={() => void editorPublish.publishYouTube()}
        onPublishInstagram={() => void editorPublish.publishInstagram()}
        facebookConnection={facebookPublishConnection}
        onPublishFacebook={() => void publish()}
      />
      <AssistantChat
        draft={draft}
        storyId={selected?.id}
        disabled={scheduling || publishing}
        revision={composerRevision}
        // A reply can land after the attempt started; read the live lock from
        // the ref, not the render that sent the request. Before dispatch the
        // attempt is abandoned so the new text is what gets scheduled; after
        // dispatch the request already carries the old text, so the reply is
        // dropped rather than showing a draft that was not published.
        onDraftChange={(text) => {
          if (dispatchingRef.current) return false;
          if (publishingRef.current || avatarDownloadingRef.current) return false;
          if (editorLockedRef.current) {
            scheduleAttempt.current += 1;
            schedulingRef.current = false;
            scheduleRetry.cancel();
            editorLockedRef.current = false;
            setEditorLocked(false);
            setScheduling(false);
          }
          setDraft(text);
          return true;
        }}
        contextLabel="story draft"
      />
    </AppFrame>
  );
}

export default function ComposePage() {
  return (
    // useSearchParams opts the page out of prerendering without a boundary.
    <Suspense fallback={null}>
      <ComposeWorkspace />
    </Suspense>
  );
}
