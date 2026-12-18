import { describe, expect, it } from "vitest";
import {
  readScriptAutosave,
  scriptAutosaveKey,
  shouldPreferScriptAutosave,
  writeScriptAutosave,
} from "./script-autosave";

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
    dump: () => Object.fromEntries(map),
  };
}

describe("script autosave storage", () => {
  it("round-trips text per story under a prefixed key", () => {
    const storage = fakeStorage();
    writeScriptAutosave(storage, 7, "Para sa script.", 1_700_000_000_000);

    expect(scriptAutosaveKey(7)).toBe("ph-draft-text:7");
    expect(readScriptAutosave(storage, 7)).toEqual({
      text: "Para sa script.",
      savedAt: 1_700_000_000_000,
    });
    expect(readScriptAutosave(storage, 8)).toBeNull();
  });

  it("returns null for missing, corrupt, or malformed entries", () => {
    const storage = fakeStorage({
      "ph-draft-text:1": "not json",
      "ph-draft-text:2": JSON.stringify({ text: 42, savedAt: 5 }),
      "ph-draft-text:3": JSON.stringify({ text: "ok" }),
    });

    expect(readScriptAutosave(storage, 1)).toBeNull();
    expect(readScriptAutosave(storage, 2)).toBeNull();
    expect(readScriptAutosave(storage, 3)).toBeNull();
    expect(readScriptAutosave(storage, 4)).toBeNull();
  });

  it("prunes entries older than 30 days on write, keeping fresh ones", () => {
    const now = 1_800_000_000_000;
    const storage = fakeStorage({
      "ph-draft-text:1": JSON.stringify({ text: "stale", savedAt: now - 31 * 86_400_000 }),
      "ph-draft-text:2": JSON.stringify({ text: "fresh", savedAt: now - 86_400_000 }),
      "ph-draft-text:3": "corrupt",
      "unrelated-key": "keep me",
    });

    writeScriptAutosave(storage, 9, "new", now);

    expect(storage.dump()).toEqual({
      "ph-draft-text:2": JSON.stringify({ text: "fresh", savedAt: now - 86_400_000 }),
      "ph-draft-text:9": JSON.stringify({ text: "new", savedAt: now }),
      "unrelated-key": "keep me",
    });
  });
});

describe("shouldPreferScriptAutosave", () => {
  const local = { text: "typed", savedAt: 2000 };

  it("prefers local text saved after the server draft", () => {
    expect(shouldPreferScriptAutosave(local, 1000)).toBe(true);
  });

  it("prefers the server draft when it is newer", () => {
    expect(shouldPreferScriptAutosave(local, 3000)).toBe(false);
  });

  it("prefers local text when there is no server timestamp", () => {
    expect(shouldPreferScriptAutosave(local, Number.NaN)).toBe(true);
  });

  it("never prefers a missing entry", () => {
    expect(shouldPreferScriptAutosave(null, Number.NaN)).toBe(false);
  });
});
