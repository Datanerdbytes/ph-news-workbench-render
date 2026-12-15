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
export type VideoDraftData = {
  version: number;
  videoFile: File | null;
  timeline: TimelineSnapshotPayload;
  avatarPlacement?: AvatarPlacement;
  savedAt: number;
};

export type VideoDraftOptions = {
  videoFile: File | null;
  timeline: EditorTimeline;
  avatarPlacement?: AvatarPlacement;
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
  const { videoFile, timeline, avatarPlacement, hasEdits, onRestore, canRestore } = options;

  const restoredRef = useRef(false);
  const [restoreSettled, setRestoreSettled] = useState(false);
  const clearedRef = useRef(false);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateRef = useRef({ videoFile, timeline, avatarPlacement, hasEdits });

  useEffect(() => {
    stateRef.current = { videoFile, timeline, avatarPlacement, hasEdits };
  }, [videoFile, timeline, avatarPlacement, hasEdits]);

  const saveNow = useCallback(() => {
    if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;
    const state = stateRef.current;

    if (isDraftEmpty(state.videoFile, state.hasEdits)) {
      clearedRef.current = false;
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
      savedAt: Date.now(),
    };
    void withStore('readwrite', (store) => store.put(draft, VIDEO_DRAFT_KEY)).catch(() => {
      // Tolerate storage failures.
    });
  }, []);

  const clearDraft = useCallback(() => {
    if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;
    clearedRef.current = true;
    void withStore('readwrite', (store) => store.delete(VIDEO_DRAFT_KEY)).catch(() => {});
  }, []);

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

  // Attempt restoration once on mount.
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
  }, [canRestore, restoreDraft, onRestore, avatarPlacement]);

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

  return { saveNow, clearDraft, restoreSettled };
}
