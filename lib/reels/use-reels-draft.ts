'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SlotLoops, SlotSelection } from '@/components/reels/animation-picker';
import type { NarrationCaptionStyleId } from '@/lib/narration-captions';
import type { PresetValues } from '@/lib/reels/presets';

const DB_NAME = 'reels-draft-db';
const DB_VERSION = 1;
const STORE_NAME = 'drafts';
const DRAFT_KEY = 'reels-draft-v1';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Serializable reels composer state persisted to IndexedDB.
 *
 * File objects (video, photos) are stored directly: IndexedDB structured-clones
 * Blobs without reading their bytes, so multi-hundred-MB reels persist without
 * the base64 blowup (or the ~5MB quota) that localStorage would hit.
 */
export type ReelsDraftData = {
  /** 'video' or 'photos' mode */
  sourceMode: 'video' | 'photos';
  /** Video file (null if none) */
  videoFile: File | null;
  /** Photos with their metadata */
  photos: Array<{
    file: File;
    name: string;
    width: number;
    height: number;
  }>;
  /** Animation slots */
  slots: SlotSelection;
  loops: SlotLoops;
  presetValues: Record<string, PresetValues>;
  effectId: string | null;
  /** Video options */
  muteOriginalAudio: boolean;
  subtitlesEnabled: boolean;
  /** Subtitle animation; absent in drafts saved before it existed. */
  captionStyleId?: NarrationCaptionStyleId;
  showWaveform: boolean;
  /** Caption and slideshow */
  caption: string;
  slideshowPresetId: string;
  loopPhotos: boolean;
  /** Narration state */
  narration: {
    enabled: boolean;
    text: string;
    language: 'en' | 'tl';
    provider: string;
    voiceId: string;
    speed: number;
    originalVolume: number;
  } | null;
  /** Schedule state */
  scheduleOn: boolean;
  scheduledFor: string;
  /** Timestamp for cleanup of old drafts */
  savedAt: number;
};

export type ReelsDraftOptions = {
  /** Current source mode */
  sourceMode: 'video' | 'photos';
  /** Video file (if in video mode) */
  videoFile: File | null;
  /** Photos (if in photos mode) */
  photos: Array<{
    id: string;
    file: File;
    url: string;
    name: string;
    width: number;
    height: number;
  }>;
  /** Animation slots */
  slots: SlotSelection;
  loops: SlotLoops;
  presetValues: Record<string, PresetValues>;
  effectId: string | null;
  /** Video options */
  muteOriginalAudio: boolean;
  subtitlesEnabled: boolean;
  /** Subtitle animation; absent in drafts saved before it existed. */
  captionStyleId?: NarrationCaptionStyleId;
  showWaveform: boolean;
  /** Caption and slideshow */
  caption: string;
  slideshowPresetId: string;
  loopPhotos: boolean;
  /** Narration state */
  narrationEnabled: boolean;
  narrationText: string;
  narrationLanguage: 'en' | 'tl';
  narrationProvider: string;
  narrationVoiceId: string;
  narrationSpeed: number;
  narrationOriginalVolume: number;
  /** Schedule state */
  scheduleOn: boolean;
  scheduledFor: string;
  /** Called when a draft is restored */
  onRestore: (draft: ReelsDraftData) => void;
  /** Called to check if restoration should be offered */
  canRestore: () => boolean;
};

function openDraftDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open draft database'));
  });
}

function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDraftDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, mode);
        const request = run(tx.objectStore(STORE_NAME));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Draft database request failed'));
        // An aborted transaction never fires oncomplete; close either way so
        // failed writes don't leak the connection.
        tx.oncomplete = () => db.close();
        tx.onabort = () => db.close();
      }),
  );
}

/**
 * True when the composer holds nothing worth persisting, so an untouched page
 * does not litter storage with (and later "restore") an empty draft.
 */
function isDraftEmpty(draft: Omit<ReelsDraftData, 'savedAt'>): boolean {
  return (
    draft.videoFile === null &&
    draft.photos.length === 0 &&
    draft.caption.trim() === '' &&
    !draft.scheduleOn
  );
}

/**
 * Auto-saves reels composer state to IndexedDB and provides restoration.
 */
export function useReelsDraft(options: ReelsDraftOptions) {
  const {
    sourceMode,
    videoFile,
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
    narrationEnabled,
    narrationText,
    narrationLanguage,
    narrationProvider,
    narrationVoiceId,
    narrationSpeed,
    narrationOriginalVolume,
    scheduleOn,
    scheduledFor,
    onRestore,
    canRestore,
  } = options;

  // Track if we've already attempted restoration
  const restoredRef = useRef(false);
  // Flips once the restoration attempt settles; auto-saves stay disabled until
  // then so an armed empty-state save can't delete a draft that is still being
  // restored.
  const [restoreSettled, setRestoreSettled] = useState(false);
  // Set by an explicit clearDraft; auto-saves stay suppressed until the
  // composer state passes through empty again.
  const clearedRef = useRef(false);
  // Debounce saves to avoid rewriting storage on every keystroke
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Latest state ref so a flush on unmount/pagehide saves the newest state
  const stateRef = useRef({
    sourceMode,
    videoFile,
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
    narrationEnabled,
    narrationText,
    narrationLanguage,
    narrationProvider,
    narrationVoiceId,
    narrationSpeed,
    narrationOriginalVolume,
    scheduleOn,
    scheduledFor,
  });

  // Keep the ref in sync
  useEffect(() => {
    stateRef.current = {
      sourceMode,
      videoFile,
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
      narrationEnabled,
      narrationText,
      narrationLanguage,
      narrationProvider,
      narrationVoiceId,
      narrationSpeed,
      narrationOriginalVolume,
      scheduleOn,
      scheduledFor,
    };
  }, [
    sourceMode,
    videoFile,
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
    narrationEnabled,
    narrationText,
    narrationLanguage,
    narrationProvider,
    narrationVoiceId,
    narrationSpeed,
    narrationOriginalVolume,
    scheduleOn,
    scheduledFor,
  ]);

  /**
   * Save current state to IndexedDB (or drop the draft when nothing is left).
   */
  const saveDraft = useCallback(() => {
    if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;

    const state = stateRef.current;
    const base = {
      sourceMode: state.sourceMode,
      videoFile: state.videoFile,
      photos: state.photos.map((photo) => ({
        file: photo.file,
        name: photo.name,
        width: photo.width,
        height: photo.height,
      })),
      slots: state.slots,
      loops: state.loops,
      presetValues: state.presetValues,
      effectId: state.effectId,
      muteOriginalAudio: state.muteOriginalAudio,
      subtitlesEnabled: state.subtitlesEnabled,
      captionStyleId: state.captionStyleId,
      showWaveform: state.showWaveform,
      caption: state.caption,
      slideshowPresetId: state.slideshowPresetId,
      loopPhotos: state.loopPhotos,
      narration: state.narrationEnabled
        ? {
            enabled: state.narrationEnabled,
            text: state.narrationText,
            language: state.narrationLanguage,
            provider: state.narrationProvider,
            voiceId: state.narrationVoiceId,
            speed: state.narrationSpeed,
            originalVolume: state.narrationOriginalVolume,
          }
        : null,
      scheduleOn: state.scheduleOn,
      scheduledFor: state.scheduledFor,
    };

    if (isDraftEmpty(base)) {
      clearedRef.current = false;
      void withStore('readwrite', (store) => store.delete(DRAFT_KEY)).catch((error) => {
        console.warn('Could not clear reels draft:', error);
      });
      return;
    }

    // An explicit clearDraft stays sticky: don't resurrect the draft from
    // stale non-empty state (e.g. the unmount flush right after a publish).
    if (clearedRef.current) return;
    clearedRef.current = false;

    const draft: ReelsDraftData = { ...base, savedAt: Date.now() };
    void withStore('readwrite', (store) => store.put(draft, DRAFT_KEY)).catch((error) => {
      // Silently tolerate private-mode/quota failures; the composer keeps working
      console.warn('Could not save reels draft:', error);
    });
  }, []);

  /**
   * Clear the saved draft
   */
  const clearDraft = useCallback(() => {
    if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;
    clearedRef.current = true;
    void withStore('readwrite', (store) => store.delete(DRAFT_KEY)).catch(() => {
      // Ignore storage errors
    });
  }, []);

  /**
   * Restore a draft from IndexedDB, or null when absent/expired
   */
  const restoreDraft = useCallback(async (): Promise<ReelsDraftData | null> => {
    if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return null;
    try {
      const draft = (await withStore<ReelsDraftData | undefined>(
        'readonly',
        (store) => store.get(DRAFT_KEY) as IDBRequest<ReelsDraftData | undefined>,
      )) as ReelsDraftData | undefined;
      if (!draft) return null;
      // Only restore drafts less than 24 hours old
      if (Date.now() - draft.savedAt >= MAX_AGE_MS) {
        clearDraft();
        return null;
      }
      return draft;
    } catch {
      return null;
    }
  }, [clearDraft]);

  // Attempt restoration once on mount
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;

    void (canRestore()
      ? restoreDraft().then((draft) => {
          if (draft) onRestore(draft);
        })
      : Promise.resolve()
    ).finally(() => {
      setRestoreSettled(true);
    });
  }, [canRestore, restoreDraft, onRestore]);

  // Debounced auto-save on state changes
  useEffect(() => {
    // Don't save until the initial restoration attempt has settled
    if (!restoreSettled) return;

    // Clear any pending save
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
    }

    // Debounce: save 500ms after the last change
    saveTimeoutRef.current = setTimeout(saveDraft, 500);

    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
    };
  }, [
    restoreSettled,
    sourceMode,
    videoFile,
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
    narrationEnabled,
    narrationText,
    narrationLanguage,
    narrationProvider,
    narrationVoiceId,
    narrationSpeed,
    narrationOriginalVolume,
    scheduleOn,
    scheduledFor,
    saveDraft,
  ]);

  // The debounced save is cancelled on unmount; navigating away (in-app or by
  // closing the tab) must not lose the last 500ms of edits.
  useEffect(() => {
    const flush = () => {
      if (restoreSettled) saveDraft();
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [saveDraft, restoreSettled]);

  return {
    clearDraft,
    restoreDraft,
    saveDraft,
  };
}
