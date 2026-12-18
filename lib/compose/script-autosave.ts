/**
 * Per-story autosave for the composer's script text.
 *
 * The server draft only changes when Draft post generates a new one, so
 * typed/pasted script edits lived purely in page state and a refresh lost
 * them. This persists the latest text per story in localStorage; on story
 * load a local entry newer than the server draft wins (it was typed after
 * the last generation), otherwise the server draft is authoritative.
 */

export type ScriptAutosaveEntry = {
  text: string;
  savedAt: number;
};

const KEY_PREFIX = "ph-draft-text:";
/** Entries older than this are pruned opportunistically on write. */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function scriptAutosaveKey(storyId: number): string {
  return `${KEY_PREFIX}${storyId}`;
}

type MinimalStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export function readScriptAutosave(
  storage: Pick<Storage, "getItem">,
  storyId: number,
): ScriptAutosaveEntry | null {
  try {
    const raw = storage.getItem(scriptAutosaveKey(storyId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { text?: unknown; savedAt?: unknown };
    if (typeof parsed.text !== "string" || typeof parsed.savedAt !== "number") {
      return null;
    }
    return { text: parsed.text, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

export function writeScriptAutosave(
  storage: MinimalStorage,
  storyId: number,
  text: string,
  now: number = Date.now(),
): void {
  storage.setItem(scriptAutosaveKey(storyId), JSON.stringify({ text, savedAt: now }));
  // Opportunistic prune so forgotten stories cannot grow storage forever.
  const staleKeys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith(KEY_PREFIX)) continue;
    try {
      const parsed = JSON.parse(storage.getItem(key) ?? "") as {
        savedAt?: unknown;
      };
      if (typeof parsed.savedAt !== "number" || now - parsed.savedAt > MAX_AGE_MS) {
        staleKeys.push(key);
      }
    } catch {
      staleKeys.push(key);
    }
  }
  for (const key of staleKeys) storage.removeItem(key);
}

/**
 * Local text wins when it was saved after the server draft was created.
 * A missing/invalid server timestamp (no server draft, older API) also
 * defers to local — the user typed something newer than nothing.
 */
export function shouldPreferScriptAutosave(
  local: ScriptAutosaveEntry | null,
  serverCreatedAtMs: number,
): boolean {
  if (!local) return false;
  return Number.isNaN(serverCreatedAtMs) || local.savedAt > serverCreatedAtMs;
}
