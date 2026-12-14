import { beforeEach, describe, expect, it } from "vitest";
import {
  loadStoredFrame,
  saveStoredFrame,
  FRAME_STORAGE_KEY,
} from "./frame-storage";
import { DEFAULT_FRAME } from "./frame";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe("frame-storage", () => {
  let storage: Storage;

  beforeEach(() => {
    storage = memoryStorage();
  });

  it("round-trips the frame", () => {
    saveStoredFrame({ presetId: "9:16", fit: "fill" }, storage);
    expect(storage.getItem(FRAME_STORAGE_KEY)).toBe('{"presetId":"9:16","fit":"fill"}');
    expect(loadStoredFrame(storage)).toEqual({ presetId: "9:16", fit: "fill" });
  });

  it("returns the default frame when nothing is stored", () => {
    expect(loadStoredFrame(storage)).toEqual(DEFAULT_FRAME);
  });

  it("returns the default for corrupt JSON", () => {
    storage.setItem(FRAME_STORAGE_KEY, "{not json");
    expect(loadStoredFrame(storage)).toEqual(DEFAULT_FRAME);
  });

  it("drops an unknown preset id", () => {
    storage.setItem(FRAME_STORAGE_KEY, '{"presetId":"2:3","fit":"fill"}');
    // Falls back to the default preset, keeps the valid fit.
    expect(loadStoredFrame(storage).fit).toBe("fill");
  });

  it("ignores a non-object payload", () => {
    storage.setItem(FRAME_STORAGE_KEY, '"9:16"');
    expect(loadStoredFrame(storage)).toEqual(DEFAULT_FRAME);
  });

  it("survives storage failures (quota/security)", () => {
    const throwing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    } as unknown as Storage;
    expect(loadStoredFrame(throwing)).toEqual(DEFAULT_FRAME);
    expect(() => saveStoredFrame({ presetId: "1:1", fit: "fit" }, throwing)).not.toThrow();
  });
});
