'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Images, RotateCw, TriangleAlert, Video, VolumeX } from 'lucide-react';
import { toast } from 'sonner';
import { stageUpload } from '@/lib/stage-client';
import { deleteStagedBlob } from '@/lib/blob-cleanup';
import { AnimationPicker } from '@/components/reels/animation-picker';
import { ReelNarrationPanel } from '@/components/reels/reel-narration-panel';
import { ReelPhotoPicker } from '@/components/reels/reel-photo-picker';
import { SlideshowStylePicker } from '@/components/compose/slideshow-style-picker';
import { useTtsNarration } from '@/components/tts/use-tts-narration';
import { useNarrationPeaks } from '@/components/tts/use-narration-peaks';
import { FinalReelPreview } from '@/components/publishing/final-reel-preview';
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
  mediaFileError,
  textareaClass,
  useManagedPages,
  type PublishResult,
} from '@/components/publishing/publish-page';
import { useScheduleRetry } from '@/components/publishing/schedule-retry-dialog';
import { resolveScheduledFor } from '@/lib/publishing/schedule';
import { cn } from '@/lib/utils';
import { bakeReelAnimation } from '@/lib/reels/bake';
import { getReelEffect } from '@/lib/reels/effects';
import { providerSupportsWordBoundaries } from '@/lib/tts/providers';
import { bakeReelPhotoSlideshow } from '@/lib/reels/photo-slideshow';
import {
  finalizeBakedVideo,
  normalizeVideo,
  stripAudioInBrowser,
  type NormalizeProgress,
} from '@/lib/reels/browser-normalize';
import { parseVideoParam } from '@/lib/reels/import-download';
import { openDownloadedVideoForReel } from '@/lib/reels/download-handoff';
import {
  DEFAULT_REEL_PHOTO_SECONDS,
  MAX_BROWSER_AUDIO_STRIP_BYTES,
  MAX_REEL_BYTES,
  MAX_REEL_PHOTOS,
  MIN_REEL_SECONDS,
} from '@/lib/reels/limits';
import {
  prepareReelPhoto,
  revokeReelPhoto,
  type ReelPhoto,
} from '@/lib/reels/photos';
import { DEFAULT_SLIDESHOW_PRESET_ID } from '@/lib/videos/slideshow-presets';
import {
  buildNarrationCaptionCues,
  type NarrationCaptionCue,
  type NarrationCaptionStyleId,
} from '@/lib/narration-captions';
import {
  attachmentsFromSlots,
  defaultPresetValues,
  getPreset,
  type PresetValues,
} from '@/lib/reels/presets';
import type { SlotLoops, SlotSelection } from '@/components/reels/animation-picker';
import { useReelsDraft, type ReelsDraftData } from '@/lib/reels/use-reels-draft';

const MAX_BYTES = MAX_REEL_BYTES;

/** Connection-guard responses that return before the request body is read. */
const PRE_BODY_REJECTION_CODES = new Set([
  'not_connected',
  'scope_missing',
  'connection_failed',
]);

function videoFileError(file: File): string | null {
  return mediaFileError(file, {
    types: ['video/mp4', 'video/quicktime'],
    extensions: ['.mp4', '.mov'],
    typeLabel: 'an MP4 or MOV file',
    maxBytes: MAX_BYTES,
    maxLabel: '1 GB',
  });
}

function subscribeToLocationChange(callback: () => void) {
  window.addEventListener('popstate', callback);
  return () => window.removeEventListener('popstate', callback);
}

function getDownloadHandoffJobId() {
  return parseVideoParam(window.location.search);
}

function getServerDownloadHandoffJobId() {
  return null;
}

export default function ReelsPage() {
  const pages = useManagedPages();
  const [file, setFile] = useState<File | null>(null);
  const downloadJobId = useSyncExternalStore(
    subscribeToLocationChange,
    getDownloadHandoffJobId,
    getServerDownloadHandoffJobId,
  );
  const [failedHandoffJobId, setFailedHandoffJobId] = useState<string | null>(null);
  const handoffPreviewUrl =
    downloadJobId && failedHandoffJobId !== downloadJobId
      ? `/api/downloads/${encodeURIComponent(downloadJobId)}/file`
      : null;
  const [normalizing, setNormalizing] = useState(false);
  const [sourceMode, setSourceMode] = useState<'video' | 'photos'>('video');
  const [photos, setPhotos] = useState<ReelPhoto[]>([]);
  const photosRef = useRef<ReelPhoto[]>([]);
  const [photosBusy, setPhotosBusy] = useState(false);
  const photoBatch = useRef(0);
  const photoAbortRef = useRef<AbortController | null>(null);
  const [showWaveform, setShowWaveform] = useState(true);
  const [slideshowPresetId, setSlideshowPresetId] = useState(
    DEFAULT_SLIDESHOW_PRESET_ID,
  );
  const [loopPhotos, setLoopPhotos] = useState(false);
  const [effectId, setEffectId] = useState<string | null>(null);
  const [muteOriginalAudio, setMuteOriginalAudio] = useState(false);
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(true);
  const [captionStyleId, setCaptionStyleId] =
    useState<NarrationCaptionStyleId>('bounce');
  const [caption, setCaption] = useState('');
  const [scheduleOn, setScheduleOn] = useState(false);
  const [scheduledFor, setScheduledFor] = useState(defaultScheduleValue);
  const [scheduleError, setScheduleError] = useState('');
  // The picker stays editable while the bake runs, so the submit-time value is
  // read from a ref instead of the closure that started post().
  const scheduledForRef = useRef(scheduledFor);
  useEffect(() => {
    scheduledForRef.current = scheduledFor;
  }, [scheduledFor]);
  const scheduleRetry = useScheduleRetry();
  // Stable across renders, so handlePick can cancel an obsolete prompt without
  // re-triggering the Downloads handover effect that depends on it.
  const cancelRetry = scheduleRetry.cancel;
  const [busy, setBusy] = useState(false);
  const narration = useTtsNarration({
    hasMedia: sourceMode === 'video' ? Boolean(file) : photos.length > 0,
    mediaKind: sourceMode,
    disabled: busy || normalizing || photosBusy,
  });
  const cancelNarration = narration.cancel;
  // Stable setter handles, so the draft-restore callback doesn't churn identity
  // (the narration object itself is recreated every render).
  const {
    setEnabled: setNarrationEnabled,
    setText: setNarrationText,
    setLanguage: setNarrationLanguage,
    setVoiceId: setNarrationVoiceId,
    setSpeed: setNarrationSpeed,
    setOriginalVolume: setNarrationOriginalVolume,
  } = narration;
  const narrationPeaks = useNarrationPeaks(
    sourceMode === 'photos' && narration.ready ? narration.audio?.blob ?? null : null,
  );
  // Read by the assistant's reply handler, which can outlive the render that
  // sent the request.
  const busyRef = useRef(false);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);
  // Bumped when the reel is replaced or the composer resets after publishing,
  // so an assistant reply for the old clip cannot refill the new caption.
  const [composerRevision, setComposerRevision] = useState(0);
  const [results, setResults] = useState<PublishResult[] | null>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  // Each pick/clear bumps this; an in-flight normalization whose generation
  // is stale must not touch state (previously a cleared file "resurrected"
  // when its async normalize completed).
  const pickGeneration = useRef(0);

  const [slots, setSlots] = useState<SlotSelection>({
    start: null,
    middle: null,
    end: null,
  });
  const [loops, setLoops] = useState<SlotLoops>({
    start: false,
    middle: false,
    end: false,
  });
  const [presetValues, setPresetValues] = useState<Record<string, PresetValues>>(
    () => defaultPresetValues()
  );
  const [renderPct, setRenderPct] = useState<number | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [publishPhase, setPublishPhase] = useState<string | null>(null);
  const [publishPct, setPublishPct] = useState<number | null>(null);
  const [publishFailure, setPublishFailure] = useState<{
    detail: string;
  } | null>(null);
  const [normalizePct, setNormalizePct] = useState<number | null>(null);
  const [normalizePhase, setNormalizePhase] = useState<
    NormalizeProgress['phase'] | null
  >(null);

  const commitPhotos = useCallback((next: ReelPhoto[]) => {
    photosRef.current = next;
    setPhotos(next);
  }, []);

  /**
   * Handle draft restoration - populates state from the saved IndexedDB draft
   */
  const handleDraftRestore = useCallback(
    (draft: ReelsDraftData) => {
      // Restore source mode
      setSourceMode(draft.sourceMode);

      // Restore video file if present
      if (draft.sourceMode === 'video' && draft.videoFile) {
        setFile(draft.videoFile);
        toast.success('Draft restored', {
          description: 'Your reel video and settings have been restored.',
        });
      }

      // Restore photos if present
      if (draft.sourceMode === 'photos' && draft.photos.length > 0) {
        try {
          const restoredPhotos: ReelPhoto[] = draft.photos.map((photoData) => ({
            id: crypto.randomUUID(),
            file: photoData.file,
            url: URL.createObjectURL(photoData.file),
            name: photoData.name,
            width: photoData.width,
            height: photoData.height,
          }));
          commitPhotos(restoredPhotos);
          toast.success('Draft restored', {
            description: `${restoredPhotos.length} photo${restoredPhotos.length > 1 ? 's' : ''} and settings have been restored.`,
          });
        } catch (error) {
          console.warn('Could not restore photos from draft:', error);
        }
      }

      // Restore animation slots and presets
      setSlots(draft.slots);
      setLoops(draft.loops);
      setPresetValues(draft.presetValues);
      setEffectId(draft.effectId);

      // Restore video options
      setMuteOriginalAudio(draft.muteOriginalAudio);
      setSubtitlesEnabled(draft.subtitlesEnabled);
      setCaptionStyleId(draft.captionStyleId ?? 'bounce');
      setShowWaveform(draft.showWaveform);

      // Restore caption and slideshow
      setCaption(draft.caption);
      setSlideshowPresetId(draft.slideshowPresetId);
      setLoopPhotos(draft.loopPhotos);

      // Restore narration settings (the provider is app-managed and has no
      // setter, so it keeps its loaded default)
      if (draft.narration) {
        setNarrationEnabled(draft.narration.enabled);
        setNarrationText(draft.narration.text);
        setNarrationLanguage(draft.narration.language);
        setNarrationVoiceId(draft.narration.voiceId);
        setNarrationSpeed(draft.narration.speed);
        setNarrationOriginalVolume(draft.narration.originalVolume);
      }

      // Restore schedule state
      setScheduleOn(draft.scheduleOn);
      setScheduledFor(draft.scheduledFor);
    },
    [
      commitPhotos,
      setNarrationEnabled,
      setNarrationText,
      setNarrationLanguage,
      setNarrationVoiceId,
      setNarrationSpeed,
      setNarrationOriginalVolume,
    ],
  );
  
  /**
   * Check if restoration should be offered (not during download handoff)
   */
  const canRestoreDraft = useCallback(() => {
    // Don't restore if there's a video param in the URL (download handoff)
    const jobId = parseVideoParam(window.location.search);
    return !jobId;
  }, []);
  
  // Auto-save hook
  const reelsDraft = useReelsDraft({
    sourceMode,
    videoFile: file,
    photos,
    slots,
    loops,
    presetValues,
    effectId,
    muteOriginalAudio,
    subtitlesEnabled,
    captionStyleId,
    showWaveform,
    caption,
    slideshowPresetId,
    loopPhotos,
    narrationEnabled: narration.enabled,
    narrationText: narration.text,
    narrationLanguage: narration.language,
    narrationProvider: narration.provider,
    narrationVoiceId: narration.voiceId,
    narrationSpeed: narration.speed,
    narrationOriginalVolume: narration.originalVolume,
    scheduleOn,
    scheduledFor,
    onRestore: handleDraftRestore,
    canRestore: canRestoreDraft,
  });
  
  function publishButtonLabel(): string {
    if (!busy) return scheduleOn ? 'Schedule reel' : 'Publish reel';
    if (publishPhase === 'download')
      return publishPct != null ? `Downloading ${Math.round(publishPct * 100)}%…` : 'Downloading…';
    if (publishPhase === 'upload')
      return publishPct != null ? `Uploading ${Math.round(publishPct * 100)}%…` : 'Uploading…';
    if (publishPhase === 'analyzing') return 'Analyzing…';
    if (publishPhase === 'finalizing') return 'Finalizing…';
    return 'Publishing…';
  }
  // Attachments in overlay draw order (start → middle → end).
  const attachments = attachmentsFromSlots(slots, loops);
  const attachmentPresets = attachments
    .map((attachment) => getPreset(attachment.presetId))
    .filter((preset) => preset !== null);
  const attachmentLabel = attachmentPresets
    .map((preset) => `“${preset.name}”`)
    .join(' + ');
  const narrationPreviewState = !narration.enabled
    ? 'off'
    : narration.generating
      ? 'generating'
      : narration.stale
        ? 'stale'
        : narration.error || narration.validationError
          ? 'error'
          : narration.ready
            ? 'ready'
            : 'off';
  const renderLabel = [
    narration.enabled ? 'narration' : null,
    narration.enabled && providerSupportsWordBoundaries(narration.provider) && subtitlesEnabled
      ? 'subtitles'
      : null,
    attachments.length ? 'animations' : null,
    sourceMode === 'photos' ? 'photos' : null,
    getReelEffect(effectId)?.name ?? null,
    sourceMode === 'video' && muteOriginalAudio ? 'muted audio' : null,
  ]
    .filter(Boolean)
    .join(' + ') || attachmentLabel;
  const effectiveLoopPhotos = Boolean(
    sourceMode === 'photos' &&
      narration.enabled &&
      narration.ready &&
      photos.length > 1 &&
      loopPhotos,
  );
  const photoDuration = photos.length
    ? Math.max(
        MIN_REEL_SECONDS,
        narration.ready && narration.audio?.duration
          ? narration.audio.duration
          : photos.length * DEFAULT_REEL_PHOTO_SECONDS,
      )
    : 0;

  const clearPhotos = useCallback(() => {
    photoBatch.current += 1;
    photoAbortRef.current?.abort();
    photoAbortRef.current = null;
    for (const photo of photosRef.current) revokeReelPhoto(photo);
    photosRef.current = [];
    setPhotos([]);
    setPhotosBusy(false);
  }, []);

  useEffect(
    () => () => {
      pickGeneration.current += 1;
      photoBatch.current += 1;
      photoAbortRef.current?.abort();
      for (const photo of photosRef.current) revokeReelPhoto(photo);
      photosRef.current = [];
      cancelRetry();
    },
    [cancelRetry],
  );

  /**
   * Picked videos are normalized to H.264 1080×1920 before anything else:
   * Safari cannot preview AV1/HEVC downloads, and Facebook prefers standard
   * encodings. Server-side when available, otherwise in-browser (ffmpeg.wasm)
   * for clips the browser cannot play; playable originals pass through as-is.
   */
  const handlePick = useCallback(async (picked: File | null) => {
    // Reject wrong-type/oversized picks before touching state, so an invalid
    // pick never interrupts an in-flight normalization of the current file.
    if (picked) {
      const reason = videoFileError(picked);
      if (reason) {
        toast.error(reason);
        return;
      }
    }
    const generation = ++pickGeneration.current;
    clearPhotos();
    // A reply in flight belongs to the previous clip's composer.
    setComposerRevision((revision) => revision + 1);
    // A retry prompt opened for the previous reel is obsolete now: settle it
    // as cancelled so that attempt releases its staged upload and stops.
    cancelRetry();
    cancelNarration();
    setFile(picked);
    if (!picked) return;
    setNormalizing(true);
    setNormalizePct(null);
    setNormalizePhase(null);
    try {
      const {
        file: normalized,
        normalized: didNormalize,
        error,
      } = await normalizeVideo(picked, picked.name, (progress) => {
        setNormalizePhase(progress.phase);
        setNormalizePct(progress.pct);
      });
      if (generation !== pickGeneration.current) return;
      setFile(normalized);
      if (error) throw new Error(error);
      if (didNormalize) {
        toast.success('Video normalized', {
          description: 'Converted to H.264 1080×1920 — previews everywhere and uploads cleanly.',
        });
      }
    } catch (error) {
      if (generation !== pickGeneration.current) return;
      toast.warning('Using the original video', {
        description:
          error instanceof Error ? error.message : 'Normalization failed.',
      });
    } finally {
      if (generation === pickGeneration.current) {
        setNormalizing(false);
        setNormalizePct(null);
        setNormalizePhase(null);
      }
    }
  }, [cancelRetry, cancelNarration, clearPhotos]);

  function clearFile() {
    // Invalidates any in-flight normalization so the cleared file can't
    // come back when the async work settles.
    pickGeneration.current += 1;
    setComposerRevision((revision) => revision + 1);
    cancelRetry();
    cancelNarration();
    setFile(null);
    setNormalizing(false);
    setNormalizePct(null);
    setNormalizePhase(null);
  }

  function changeSource(next: 'video' | 'photos') {
    if (next === sourceMode) return;
    pickGeneration.current += 1;
    setComposerRevision((revision) => revision + 1);
    cancelRetry();
    cancelNarration();
    setFile(null);
    setFileUrl(null);
    setNormalizing(false);
    setNormalizePct(null);
    setNormalizePhase(null);
    clearPhotos();
    setSourceMode(next);
  }

  async function addPhotos(files: File[]) {
    if (sourceMode !== 'photos' || photosBusy || !files.length) return;
    const batch = ++photoBatch.current;
    const generation = ++pickGeneration.current;
    photoAbortRef.current?.abort();
    const controller = new AbortController();
    photoAbortRef.current = controller;
    setComposerRevision((revision) => revision + 1);
    cancelRetry();
    cancelNarration();
    setPhotosBusy(true);
    const accepted: ReelPhoto[] = [];
    const errors: string[] = [];
    try {
      for (const file of files) {
        if (photosRef.current.length + accepted.length >= MAX_REEL_PHOTOS) {
          errors.push(`Only ${MAX_REEL_PHOTOS} photos can be added`);
          continue;
        }
        try {
          const photo = await prepareReelPhoto(file, controller.signal);
          if (batch !== photoBatch.current || generation !== pickGeneration.current) {
            revokeReelPhoto(photo);
            return;
          }
          accepted.push(photo);
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') return;
          errors.push(`${file.name}: ${error instanceof Error ? error.message : 'could not be processed'}`);
        }
      }
      if (batch !== photoBatch.current || generation !== pickGeneration.current) {
        for (const photo of accepted) revokeReelPhoto(photo);
        return;
      }
      if (accepted.length) {
        commitPhotos([...photosRef.current, ...accepted]);
        toast.success(accepted.length === 1 ? 'Photo added' : `${accepted.length} photos added`);
      }
      if (errors.length) {
        toast.error('Some photos were skipped', {
          description: errors.slice(0, 3).join(' · '),
        });
      }
    } finally {
      if (batch === photoBatch.current) {
        photoAbortRef.current = null;
        setPhotosBusy(false);
      }
    }
  }

  function removePhoto(id: string) {
    const photo = photosRef.current.find((candidate) => candidate.id === id);
    if (!photo) return;
    pickGeneration.current += 1;
    setComposerRevision((revision) => revision + 1);
    cancelRetry();
    cancelNarration();
    photoAbortRef.current?.abort();
    revokeReelPhoto(photo);
    commitPhotos(photosRef.current.filter((candidate) => candidate.id !== id));
  }

  function movePhoto(id: string, direction: -1 | 1) {
    const index = photosRef.current.findIndex((candidate) => candidate.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= photosRef.current.length) return;
    pickGeneration.current += 1;
    setComposerRevision((revision) => revision + 1);
    cancelRetry();
    photoAbortRef.current?.abort();
    const next = [...photosRef.current];
    [next[index], next[target]] = [next[target], next[index]];
    commitPhotos(next);
  }

  // A download handed over from the Downloads page arrives as ?video=<jobId>.
  useEffect(() => {
    const jobId = downloadJobId;
    if (!jobId) return;

    let cancelled = false;

    void (async () => {
      try {
        await openDownloadedVideoForReel(
          jobId,
          videoFileError,
          async (downloaded) => {
            if (cancelled) return;
            clearPhotos();
            setSourceMode('video');
            await handlePick(downloaded);
          },
        );
      } catch (error) {
        if (cancelled) return;
        setFailedHandoffJobId(jobId);
        toast.error('Could not open the download', {
          description:
            error instanceof Error ? error.message : 'The download is unavailable.',
        });
      }
    })();

    return () => {
      cancelled = true;
    };
    // The callbacks are stable, so the effect reruns only for a different job.
    // Read browser location through the external store snapshot above, not
    // inline in the dependency list.
  }, [downloadJobId, cancelRetry, handlePick, clearPhotos]);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  // Loaded footage length from the preview <video>; feeds the pre-generation
  // narration over-run warning (photos stretch to the narration, so only the
  // video mode has a fixed length).
  const [videoDuration, setVideoDuration] = useState(0);

  useEffect(() => {
    if (!file) {
      setFileUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function post() {
    const photoMode = sourceMode === 'photos';
    if (photoMode ? !photos.length : !file) return;
    if (normalizing || photosBusy) return;
    if (!photoMode && !fileUrl) {
      toast.error('The reel preview is not ready yet.');
      return;
    }
    if (narration.enabled && !narration.ready) {
      toast.error('Narration is not ready', {
        description:
          narration.unavailableReason ?? 'Generate the voice-over before publishing.',
      });
      return;
    }
    if (!photoMode && file && file.size > MAX_BYTES) {
      toast.error('Reels must be 1 GB or smaller.');
      return;
    }
    let scheduledForIso: string | null = null;
    if (scheduleOn) {
      const schedule = resolveScheduledFor(scheduledFor);
      if (schedule.iso === null) {
        setScheduleError(schedule.error);
        return;
      }
      scheduledForIso = schedule.iso;
      setScheduleError('');
    }
    const submitFile = file;
    const submitFileUrl = fileUrl;
    const submitPhotoMode = photoMode;
    const submitPhotos = photos.map((photo) => photo.url);
    const submitSlideshowPresetId = slideshowPresetId;
    const submitLoopPhotos = effectiveLoopPhotos;
    const submitShowWaveform = showWaveform;
    const submitEffectId = effectId;
    const submitMuteOriginalAudio = muteOriginalAudio;
    const submitCaption = caption;
    const submitAttachments = attachments;
    const submitValues = presetValues;
    const submitNarration = narration.enabled ? narration.audio : null;
    const submitOriginalVolume = narration.originalVolume;
    const submitPages = [...pages.selected];
    const submitScheduleOn = scheduleOn;
    setBusy(true);
    setResults(null);
    setPublishFailure(null);
    setRenderPct(null);
    // The picker stays live during the bake and upload; a replacement must
    // abandon this attempt instead of posting the old clip and then clearing
    // the new one from the editor.
    const generation = pickGeneration.current;
    let failureStage:
      | 'rendering'
      | 'finalizing'
      | 'staging'
      | 'publishing' = 'rendering';
    let lastRenderProgress: number | null = null;
    let lastStagingProgress: number | null = null;
    const reportRenderProgress = (progress: number) => {
      lastRenderProgress = progress;
      setRenderPct(progress);
    };
    try {
      let submitCaptionCues: NarrationCaptionCue[] = [];
      if (
        submitNarration &&
        subtitlesEnabled &&
        providerSupportsWordBoundaries(submitNarration.provider)
      ) {
        submitCaptionCues = buildNarrationCaptionCues(
          submitNarration.wordBoundaries ?? [],
        );
      }
      let uploadFile: File | null = submitPhotoMode ? null : submitFile;
      if (submitPhotoMode) {
        photoAbortRef.current?.abort();
        const controller = new AbortController();
        photoAbortRef.current = controller;
        try {
          const baked = await bakeReelPhotoSlideshow({
            images: submitPhotos,
            narration: submitNarration?.blob,
            attachments: submitAttachments,
            values: submitValues,
            presetId: submitSlideshowPresetId,
            loopPhotos: submitLoopPhotos,
            showWaveform: submitShowWaveform,
            effectId: submitEffectId,
            captionCues: submitCaptionCues,
            captionStyleId,
            onProgress: reportRenderProgress,
            signal: controller.signal,
          });
          if (generation !== pickGeneration.current) {
            setRenderPct(null);
            return;
          }
          failureStage = 'finalizing';
          uploadFile = await finalizeBakedVideo(
            baked,
            reportRenderProgress,
            {
              aspectRatio: '9:16',
              name: baked.type.includes('mp4')
                ? 'photo-reel.mp4'
                : 'photo-reel.webm',
            },
          );
        } finally {
          if (photoAbortRef.current === controller) photoAbortRef.current = null;
        }
      } else {
        if (!submitFile || !submitFileUrl) {
          throw new Error('The reel preview is not ready yet.');
        }
        const needsBake =
          submitAttachments.length > 0 ||
          Boolean(submitNarration) ||
          Boolean(submitEffectId);
        if (needsBake) {
          failureStage = 'rendering';
          const bake = () =>
            bakeReelAnimation({
              videoUrl: submitFileUrl,
              attachments: submitAttachments,
              values: submitValues,
              narration: submitNarration?.blob,
              originalAudioVolume: submitMuteOriginalAudio
                ? 0
                : submitNarration
                  ? submitOriginalVolume
                  : undefined,
              captionCues: submitCaptionCues,
              captionStyleId,
              effectId: submitEffectId,
              onProgress: reportRenderProgress,
            });
          const baked = submitNarration || submitEffectId || submitMuteOriginalAudio
            ? await bake()
            : await bake().catch((error: unknown) => {
                toast.warning('Posting without the animation', {
                  description:
                    error instanceof Error
                      ? error.message
                      : 'The animation could not be rendered in this browser.',
                });
                return null;
              });
          if (generation !== pickGeneration.current) {
            setRenderPct(null);
            return;
          }
          if (baked) {
            failureStage = 'finalizing';
            try {
              uploadFile = await finalizeBakedVideo(
                baked,
                reportRenderProgress,
                submitNarration
                  ? {
                      name: baked.type.includes('mp4')
                        ? 'narrated-reel.mp4'
                        : 'narrated-reel.webm',
                    }
                  : undefined,
              );
            } catch (error) {
              if (submitNarration || submitEffectId || submitMuteOriginalAudio) {
                throw error;
              }
              toast.warning('Posting without the animation', {
                description:
                  error instanceof Error
                    ? error.message
                    : 'The baked reel could not be finalized.',
              });
            }
          }
        } else if (submitMuteOriginalAudio) {
          failureStage = 'finalizing';
          if (submitFile.size > MAX_BROWSER_AUDIO_STRIP_BYTES) {
            throw new Error(
              'Browser audio stripping supports clips up to 256 MB. Use a smaller clip or local processing.',
            );
          }
          uploadFile = await stripAudioInBrowser(
            submitFile,
            submitFile.name,
            reportRenderProgress,
          );
          if (generation !== pickGeneration.current) {
            setRenderPct(null);
            return;
          }
        }
      }
      setRenderPct(null);
      if (generation !== pickGeneration.current) return;
      if (!uploadFile) throw new Error('The reel could not be rendered.');
      if (uploadFile.size > MAX_BYTES) {
        throw new Error('The rendered reel exceeds the 1 GB upload limit.');
      }
      // The bake records the clip in real time, so the slot can lapse before
      // the GB-scale staging upload even starts. Check here so a stale slot
      // costs nothing; the check after staging still guards the upload window.
      if (submitScheduleOn) {
        const submit = await scheduleRetry.resolveSubmit(
          scheduledForRef.current,
          'reel'
        );
        if (submit.kind === 'cancelled') return;
        // A Downloads import can replace the reel while the prompt is open;
        // its picked time must not land in the new reel's composer.
        if (generation !== pickGeneration.current) return;
        scheduledForIso = submit.iso;
        if (submit.picked) {
          // Mirror into the ref too: the post-staging check below runs before
          // the state effect can sync it and must not re-prompt for the slot
          // the user just confirmed.
          scheduledForRef.current = submit.picked;
          setScheduledFor(submit.picked);
          setScheduleError('');
        }
      }
      // Stage the video straight to Blob from the browser — sidesteps the
      // serverless request-body limit so full-size reels post from production.
      // The server downloads it back and feeds the Facebook upload.
      failureStage = 'staging';
      const staged = await stageUpload(
        `reels/${Date.now()}-${uploadFile.name.replace(/[^\w.-]+/g, '_')}`,
        uploadFile,
        {
          contentType: uploadFile.type || 'video/mp4',
          onUploadProgress: (progress) => {
            lastStagingProgress = progress.percentage;
            setUploadPct(progress.percentage);
          },
        }
      );
      setUploadPct(null);
      // A replacement during the upload keeps its own draft: drop this
      // attempt's staged blob instead of prompting for a time and posting it.
      if (generation !== pickGeneration.current) {
        deleteStagedBlob(staged.url);
        return;
      }
      // The upload can take minutes, so the slot checked above can still fall
      // inside Facebook's 10-minute window by the time the reel is staged.
      // Re-check against the submit-time clock; on a miss, ask for a new time
      // right here so the staged reel is reused instead of baked and uploaded
      // again. Cancelling means no request will consume the staged blob, so
      // remove it rather than orphaning it in the store.
      if (submitScheduleOn) {
        const submit = await scheduleRetry.resolveSubmit(
          scheduledForRef.current,
          'reel'
        );
        if (submit.kind === 'cancelled') {
          deleteStagedBlob(staged.url);
          return;
        }
        // The prompt can outlive a replacement: the staged reel is abandoned,
        // so release it and never post it under the new caption or slot.
        if (generation !== pickGeneration.current) {
          deleteStagedBlob(staged.url);
          return;
        }
        scheduledForIso = submit.iso;
        if (submit.picked) {
          setScheduledFor(submit.picked);
          setScheduleError('');
        }
      }
      failureStage = 'publishing';
      setPublishPhase('download');
      setPublishPct(0);
      const res = await fetch('/api/reels', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          videoUrl: staged.url,
          filename: uploadFile.name,
          videoType: uploadFile.type || 'video/mp4',
          caption: submitCaption,
          pageIds: submitPages,
          ...(scheduledForIso
            ? { scheduledFor: scheduledForIso }
            : {}),
        }),
      });
      // Fast pre-body rejections (auth, validation) come back as normal JSON.
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        if (
          res.status === 400 ||
          res.status === 401 ||
          PRE_BODY_REJECTION_CODES.has(data?.code)
        ) {
          deleteStagedBlob(staged.url);
        }
        throw new Error(data?.error ?? 'The reel could not be posted.');
      }
      // Otherwise the body is an NDJSON stream of progress + a terminal event.
      let data: { results?: unknown; warning?: string } | null = null;
      let streamError: string | null = null;
      const reader = res.body?.getReader();
      if (!reader) {
        // Fallback for responses without a stream (e.g. mocked fetch in tests).
        const fallback = await res.json().catch(() => null);
        if (!fallback) throw new Error('The reel could not be posted.');
        data = { results: fallback.results, warning: fallback.warning };
      }
      const decoder = new TextDecoder();
      let buffer = '';
      if (reader) while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          let event: Record<string, unknown>;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          if (event.type === 'progress') {
            if (typeof event.phase === 'string') setPublishPhase(event.phase);
            if (typeof event.pct === 'number') setPublishPct(event.pct);
            else if (event.pct === null) setPublishPct(null);
          } else if (event.type === 'done') {
            data = { results: event.results, warning: event.warning as string | undefined };
          } else if (event.type === 'error') {
            streamError = (event.error as string) ?? 'The reel could not be posted.';
            // A pre-body-style rejection may have consumed nothing.
            if (event.status === 400 || event.status === 401) {
              deleteStagedBlob(staged.url);
            }
          }
        }
      }
      if (streamError) throw new Error(streamError);
      if (!data) throw new Error('The reel could not be posted.');
      setResults((data.results ?? []) as PublishResult[]);
      toast.success(
        submitScheduleOn ? 'Reel scheduled' : 'Reel published',
        { description: data.warning }
      );
      // Only clear the composer if it still holds the reel that was posted.
      if (generation === pickGeneration.current) {
        setFile(null);
        clearPhotos();
        setSourceMode('video');
        setSlideshowPresetId(DEFAULT_SLIDESHOW_PRESET_ID);
        setLoopPhotos(false);
        setEffectId(null);
        setMuteOriginalAudio(false);
        setSubtitlesEnabled(true);
        setCaption('');
        narration.reset();
        setScheduleOn(false);
        setComposerRevision((revision) => revision + 1);
        // Clear the saved draft after successful publish
        reelsDraft.clearDraft();
      }
    } catch (error) {
      if (generation !== pickGeneration.current) return;
      if (error instanceof Error && error.name === 'AbortError') return;
      const message =
        error instanceof Error ? error.message : 'The reel could not be posted.';
      const progress =
        failureStage === 'staging'
          ? lastStagingProgress == null
            ? ''
            : ` at ${Math.round(lastStagingProgress)}%`
          : lastRenderProgress == null
            ? ''
            : ` at ${Math.round(lastRenderProgress * 100)}%`;
      const detail = `${failureStage[0].toUpperCase()}${failureStage.slice(1)} failed${progress}: ${message}`;
      setPublishFailure({ detail });
      toast.error('Reel upload failed', {
        description: message,
      });
      if (failureStage !== 'publishing') {
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 5000);
        try {
          const response = await fetch('/api/reels/failure', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ stage: failureStage, detail }),
            signal: controller.signal,
          });
          if (!response.ok) {
            console.error(
              `Could not record reel ${failureStage} failure in the activity log (${response.status}).`,
            );
          }
        } catch (reportError) {
          console.error('Could not record reel failure in the activity log.', reportError);
        } finally {
          window.clearTimeout(timeout);
        }
      }
    } finally {
      setBusy(false);
      setRenderPct(null);
      setUploadPct(null);
      setPublishPhase(null);
      setPublishPct(null);
      window.setTimeout(
        () => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }),
        50
      );
    }
  }

  return (
    <PublishPage eyebrow="Publishing" title="Reels">
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0">
      <ComposerCard
        icon={<Video className="size-4" />}
        title="New reel"
        badge="3s–45min · 1 GB max"
      >
        <fieldset className="space-y-3 rounded-xl border border-border/80 bg-muted/20 p-3 sm:p-4" disabled={photosBusy || normalizing}>
          <legend className="px-1 text-xs font-semibold">Reel source</legend>
          <div className="flex flex-wrap gap-2">
            <label className={cn('inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-xs font-semibold transition-colors has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring', sourceMode === 'video' ? 'border-primary bg-primary/5' : 'border-border bg-background hover:bg-accent')}>
              <input
                type="radio"
                name="reel-source"
                value="video"
                checked={sourceMode === 'video'}
                onChange={() => changeSource('video')}
                className="sr-only"
              />
              <Video className="size-4" aria-hidden />
              Video
            </label>
            <label className={cn('inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-xs font-semibold transition-colors has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring', sourceMode === 'photos' ? 'border-primary bg-primary/5' : 'border-border bg-background hover:bg-accent')}>
              <input
                type="radio"
                name="reel-source"
                value="photos"
                checked={sourceMode === 'photos'}
                onChange={() => changeSource('photos')}
                className="sr-only"
              />
              <Images className="size-4" aria-hidden />
              Photos
            </label>
          </div>
          <p className="text-[11px] leading-4 text-muted-foreground">
            Switching source clears the inactive media but keeps your caption, narration, and settings.
          </p>
        </fieldset>
        {sourceMode === 'video' ? (
          <>
            <FilePicker
              id="reel-video"
              accept="video/mp4,video/quicktime"
              label="Choose an MP4 or MOV"
              hint="3s–45min"
              file={file}
              onPick={handlePick}
              onClear={clearFile}
              icon={<Video className="size-3.5" />}
            />
            {normalizing && (
              <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-3">
                <div className="flex items-center justify-between gap-2 text-xs font-medium">
                  <span className="text-muted-foreground">
                    {normalizePhase === 'uploading'
                      ? 'Uploading the video…'
                      : normalizePct != null
                        ? 'Converting to H.264…'
                        : 'Preparing video…'}
                  </span>
                  {normalizePct != null && (
                    <span className="tabular-nums text-foreground">
                      {Math.round(normalizePct * 100)}%
                    </span>
                  )}
                </div>
                <div
                  role="progressbar"
                  aria-valuenow={normalizePct != null ? Math.round(normalizePct * 100) : undefined}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Video normalization progress"
                  className="h-2 w-full overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className={
                      normalizePct != null
                        ? 'h-full rounded-full bg-primary transition-all duration-300'
                        : 'h-full w-full animate-pulse rounded-full bg-primary/40'
                    }
                    style={
                      normalizePct != null
                        ? { width: `${normalizePct * 100}%` }
                        : undefined
                    }
                  />
                </div>
                <p className="text-[10.5px] text-muted-foreground">
                  Normalizing to H.264 1080×1920 for consistent playback across all browsers and clean uploads.
                </p>
              </div>
            )}
            {file ? (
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
                    disabled={busy || normalizing}
                    className="size-4 accent-[var(--brand)]"
                  />
                </label>
                <p className="mt-1 text-[11px] leading-4 text-muted-foreground">
                  Removes the attached video’s audio from the published Reel. Voice-over narration stays audible.
                </p>
                {file.size > MAX_BROWSER_AUDIO_STRIP_BYTES ? (
                  <p role="alert" className="mt-2 text-[11px] leading-4 text-amber-700 dark:text-amber-300">
                    Browser audio stripping supports clips up to 256 MB. Muting this raw video requires a smaller clip or local processing.
                  </p>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <ReelPhotoPicker
            photos={photos}
            busy={photosBusy}
            disabled={photosBusy}
            onAdd={(files) => void addPhotos(files)}
            onRemove={removePhoto}
            onMove={movePhoto}
          />
        )}
        {sourceMode === 'photos' && photos.length ? (
          <p className="text-[11px] text-muted-foreground">
            Estimated duration: {photoDuration.toFixed(1)}s
            {!effectiveLoopPhotos && photoDuration > 0
              ? ` · about ${(photoDuration / photos.length).toFixed(1)}s per photo`
              : ''}
          </p>
        ) : null}

        <AnimationPicker
          slots={slots}
          loops={loops}
          values={presetValues}
          effectId={effectId}
          onEffectChange={setEffectId}
          onSelect={(slot, id) =>
            setSlots((current) => ({ ...current, [slot]: id }))
          }
          onLoopChange={(slot, loop) =>
            setLoops((current) => ({ ...current, [slot]: loop }))
          }
          onFieldChange={(id, key, text) =>
            setPresetValues((current) => ({
              ...current,
              [id]: { ...current[id], [key]: text },
            }))
          }
        />

        {sourceMode === 'photos' && photos.length ? (
          <SlideshowStylePicker
            presetId={slideshowPresetId}
            images={photos.map((photo) => photo.url)}
            loopPhotos={effectiveLoopPhotos}
            orientation="portrait"
            description="How the photos move in the vertical slideshow Reel."
            showLoop={narration.enabled && narration.ready && photos.length > 1}
            disabled={busy || photosBusy}
            onSelect={setSlideshowPresetId}
            onLoopChange={setLoopPhotos}
          />
        ) : null}

        <div>
          <FieldLabel htmlFor="reel-caption" hint={`${caption.length}/2200`}>
            Caption
          </FieldLabel>
          <textarea
            id="reel-caption"
            value={caption}
            onChange={(event) => setCaption(event.target.value)}
            disabled={busy}
            rows={4}
            maxLength={2200}
            placeholder="Write a caption for the reel…"
            className={textareaClass}
          />
        </div>

        <ReelNarrationPanel
          caption={caption}
          narration={narration}
          mediaKind={sourceMode}
          footageDuration={sourceMode === 'video' ? videoDuration : 0}
          originalAudioMuted={muteOriginalAudio}
          subtitlesEnabled={subtitlesEnabled}
          onSubtitlesEnabledChange={setSubtitlesEnabled}
          captionStyleId={captionStyleId}
          onCaptionStyleIdChange={setCaptionStyleId}
          showWaveform={showWaveform}
          onShowWaveformChange={setShowWaveform}
          disabled={busy || normalizing || photosBusy}
        />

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
            onClick={post}
            disabled={
              (sourceMode === 'video' ? !file || !fileUrl : !photos.length) ||
              photosBusy ||
              normalizing ||
              busy ||
              !pages.selected.length ||
              (narration.enabled && !narration.ready)
            }
          >
            <Video className="size-3.5" aria-hidden />
            {uploadPct != null
              ? `Staging ${Math.round(uploadPct)}%…`
              : renderPct != null
                ? `Rendering ${Math.round(renderPct * 100)}%…`
                : normalizing
                  ? normalizePhase === 'uploading' && normalizePct != null
                    ? `Uploading ${Math.round(normalizePct * 100)}%…`
                    : normalizePct != null
                      ? `Normalizing ${Math.round(normalizePct * 100)}%…`
                      : 'Normalizing…'
                  : busy
                    ? publishButtonLabel()
                    : scheduleOn
                      ? 'Schedule reel'
                      : 'Publish reel'}
          </Button>
          <span className="text-[10px] text-muted-foreground">
            {uploadPct != null
              ? 'Uploading the video to storage — do not close this tab.'
              : renderPct != null
              ? `Baking ${renderLabel} into the reel — keep this tab open.`
              : muteOriginalAudio
                ? 'Original audio is removed when you post; narration stays audible.'
                : effectId
                ? `${getReelEffect(effectId)?.name ?? 'The effect'} runs for the whole reel when you post.`
                : narration.enabled
                ? 'Narration is rendered into the reel when you post.'
                : attachments.length
                  ? `${attachmentLabel} ${attachments.length > 1 ? 'are' : 'is'} rendered into the reel when you post.`
                  : scheduleOn
                    ? 'Facebook queues the reel and publishes it at the chosen time.'
                    : 'Publishes straight to the selected Page(s).'}
          </span>
          {narration.enabled && !narration.ready ? (
            <p role="alert" className="w-full text-[11px] leading-4 text-destructive">
              {narration.unavailableReason}
            </p>
          ) : null}
          {publishFailure ? (
            <div
              role="alert"
              className="flex w-full flex-wrap items-center gap-2 rounded-md border border-warning/25 bg-warning/10 p-2.5 text-xs text-foreground"
            >
              <TriangleAlert
                className="size-4 shrink-0 text-warning"
                aria-hidden
              />
              <p className="min-w-0 flex-1">{publishFailure.detail}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={post}
                disabled={busy}
                aria-label="Retry reel publish"
              >
                <RotateCw className="size-3.5" aria-hidden />
                Retry
              </Button>
            </div>
          ) : null}
        </div>

        <div ref={resultsRef}>
          <ResultList results={results ?? []} />
        </div>
      </ComposerCard>
        </div>

        <div className="self-start xl:sticky xl:top-[70px]">
          <FinalReelPreview
            videoUrl={fileUrl ?? handoffPreviewUrl}
            caption={caption}
            pageName={
              pages.pages.find((page) => page.id === pages.selected[0])?.name
            }
            pagePicture={
              pages.pages.find((page) => page.id === pages.selected[0])?.picture
            }
            slots={slots}
            loops={loops}
            values={presetValues}
            narrationUrl={narration.ready ? narration.audio?.url : null}
            narrationDuration={narration.ready ? narration.audio?.duration : 0}
            originalAudioVolume={narration.originalVolume}
            narrationState={narrationPreviewState}
            muteOriginalAudio={muteOriginalAudio}
            wordBoundaries={
              narration.ready ? narration.audio?.wordBoundaries : undefined
            }
            subtitlesEnabled={
              subtitlesEnabled && providerSupportsWordBoundaries(narration.provider)
            }
            captionStyleId={captionStyleId}
            photoSources={sourceMode === 'photos' ? photos.map((photo) => photo.url) : null}
            photoPresetId={slideshowPresetId}
            photoLoop={effectiveLoopPhotos}
            photoDuration={photoDuration}
            photoWaveform={showWaveform}
            narrationPeaks={narrationPeaks}
            effectId={effectId}
            onVideoDurationChange={setVideoDuration}
          />
        </div>
      </div>
      {scheduleRetry.dialog}
      <AssistantChat
        draft={caption}
        disabled={busy}
        revision={composerRevision}
        // A reply that lands mid-attempt must not replace the caption the
        // request already captured (the textarea is locked for the same
        // reason); a ref avoids the stale closure from the rendering send.
        onDraftChange={(text) => {
          if (busyRef.current) return false;
          setCaption(text);
          return true;
        }}
        contextLabel="reel caption (2,200 character limit)"
      />
    </PublishPage>
  );
}
