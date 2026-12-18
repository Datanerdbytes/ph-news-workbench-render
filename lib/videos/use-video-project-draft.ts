'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  serializeTimeline,
  TIMELINE_SNAPSHOT_VERSION,
  type TimelineSnapshotPayload,
} from './project-storage';
import type { EditorTimeline } from './edits';
import type { AvatarPlacement } from './composition';

const DB_NAME = 'video-project-draft-db';
const DB_VERSION = 1;
const STORE_NAME = 'drafts';
export const VIDEO_DRAFT_KEY = 'video-project-draft-v1';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Serializable compose video-editor draft persisted to IndexedDB.
 * The video File and timeline B-roll Files are stored directly: IndexedDB
 * structured-clones Blobs without reading their bytes.
 */
/**
 * The talking-avatar session selections that were live when the draft was
 * saved. The avatar *job* itself lives server-side; restoring these lets
 * the composer re-fetch it and get the same ready state back after a
 * refresh instead of dropping to narration-off with default selections
 * (which made the editor lose its avatar layer entirely).
 */
export type AvatarSessionDraft = {
  avatarId: string;
  voiceId: string;
  speed: number;
  transparent: boolean;
};

export type VideoDraftData = {
  version: number;
  videoFile: File | null;
  timeline: TimelineSnapshotPayload;
  avatarPlacement?: AvatarPlacement;
  avatarSession?: AvatarSessionDraft;
  savedAt: number;
};

export type VideoDraftOptions = {
  videoFile: File | null;
  timeline: EditorTimeline;
  avatarPlacement?: AvatarPlacement;
  avatarSession?: AvatarSessionDraft;
  hasEdits: boolean;
  onRestore: (draft: VideoDraftData) => void;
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
        tx.oncomplete = () => db.close();
        tx.onabort = () => db.close();
      }),
  );
}

/** True when the editor holds nothing worth persisting. */
function isDraftEmpty(videoFile: File | null, hasEdits: boolean): boolean {
  return videoFile === null && !hasEdits;
}

/**
 * Auto-saves the compose video-editor state to IndexedDB and restores it on
 * mount. Storage failures (private mode, quota) are tolerated silently so the
 * editor keeps working without persistence.
 */
export function useVideoProjectDraft(options: VideoDraftOptions) {
  const { videoFile, timeline, avatarPlacement, avatarSession, hasEdits, onRestore, canRestore } = options;

  const restoredRef = useRef(false);
  const [restoreSettled, setRestoreSettled] = useState(false);
  // The draft as last loaded from / written to IndexedDB this session.
  // Exposed so the composer can offer a manual resume when auto-restore
  // was blocked (media already present) instead of leaving the saved
  // edits unreachable behind a re-attach that would overwrite them.
  const [savedDraft, setSavedDraft] = useState<VideoDraftData | null>(null);
  // A draft loaded at mount but not yet applied. While one is pending,
  // empty-state saves must not delete it from storage.
  const loadedDraftRef = useRef<VideoDraftData | null>(null);
  const clearedRef = useRef(false);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateRef = useRef({ videoFile, timeline, avatarPlacement, avatarSession, hasEdits });

  useEffect(() => {
    stateRef.current = { videoFile, timeline, avatarPlacement, avatarSession, hasEdits };
  }, [videoFile, timeline, avatarPlacement, avatarSession, hasEdits]);

  const saveNow = useCallback(() => {
    if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;
    const state = stateRef.current;

    if (isDraftEmpty(state.videoFile, state.hasEdits)) {
      clearedRef.current = false;
      // Preserve a loaded-but-unapplied draft: the composer may be empty
      // only because auto-restore was blocked, and deleting here would
      // destroy the edits before the user can resume them.
      if (loadedDraftRef.current) return;
      setSavedDraft(null);
      void withStore('readwrite', (store) => store.delete(VIDEO_DRAFT_KEY)).catch(() => {
        // Tolerate storage failures.
      });
      return;
    }

    if (clearedRef.current) return;
    clearedRef.current = false;

    const draft: VideoDraftData = {
      version: TIMELINE_SNAPSHOT_VERSION,
      videoFile: state.videoFile,
      timeline: serializeTimeline(state.timeline),
      avatarPlacement: state.avatarPlacement,
      avatarSession: state.avatarSession,
      savedAt: Date.now(),
    };
    loadedDraftRef.current = null;
    setSavedDraft(draft);
    void withStore('readwrite', (store) => store.put(draft, VIDEO_DRAFT_KEY)).catch(() => {
      // Tolerate storage failures.
    });
  }, []);

  const clearDraft = useCallback(() => {
    if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;
    clearedRef.current = true;
    loadedDraftRef.current = null;
    setSavedDraft(null);
    void withStore('readwrite', (store) => store.delete(VIDEO_DRAFT_KEY)).catch(() => {});
  }, []);

  /**
   * Apply the loaded-but-unapplied draft (manual resume from the UI). The
   * draft stays "loaded" until a non-empty save confirms the restored
   * state actually stuck, so a racing reset (e.g. story selection right
   * after mount) cannot delete the only copy before it lands.
   */
  const applySavedDraft = useCallback(() => {
    const draft = loadedDraftRef.current;
    if (!draft) return;
    onRestore(draft);
  }, [onRestore]);

  const restoreDraft = useCallback(async (): Promise<VideoDraftData | null> => {
    if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return null;
    try {
      const draft = await withStore<VideoDraftData | undefined>(
        'readonly',
        (store) => store.get(VIDEO_DRAFT_KEY) as IDBRequest<VideoDraftData | undefined>,
      );
      if (!draft) return null;
      if (Date.now() - draft.savedAt >= MAX_AGE_MS) {
        clearDraft();
        return null;
      }
      return draft;
    } catch {
      return null;
    }
  }, [clearDraft]);

  // Attempt restoration once on mount. The draft is always loaded and
  // exposed; it is only auto-applied when the composer is empty, so a
  // blocked restore stays resumable by hand instead of being lost.
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;

    void restoreDraft()
      .then((draft) => {
        if (!draft) return;
        loadedDraftRef.current = draft;
        setSavedDraft(draft);
        if (canRestore()) applySavedDraft();
      })
      .finally(() => {
        setRestoreSettled(true);
      });
  }, [canRestore, restoreDraft, applySavedDraft]);

  // Debounced auto-save on state changes.
  useEffect(() => {
    if (!restoreSettled) return;
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = setTimeout(saveNow, 500);
    return () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    };
  }, [restoreSettled, videoFile, timeline, avatarPlacement, hasEdits, saveNow]);

  // Flush on unmount so the newest state survives navigation.
  useEffect(() => {
    return () => {
      saveNow();
    };
  }, [saveNow]);

  return { saveNow, clearDraft, restoreSettled, savedDraft, applySavedDraft };
}
