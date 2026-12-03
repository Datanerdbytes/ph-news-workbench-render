import { describe, expect, it, vi } from "vitest";
import {
  deleteNormalizeJob,
  getNormalizeJob,
  isValidNormalizeJobId,
  setNormalizeJob,
} from "./normalize-progress";

describe("isValidNormalizeJobId", () => {
  it("accepts uuid-shaped ids and rejects junk", () => {
    expect(isValidNormalizeJobId("a1b2c3d4-e5f6-7890-abcd-ef0123456789")).toBe(
      true
    );
    expect(isValidNormalizeJobId("job-abc123")).toBe(true);
    expect(isValidNormalizeJobId("short")).toBe(false);
    expect(isValidNormalizeJobId("has space")).toBe(false);
    expect(isValidNormalizeJobId("../escape")).toBe(false);
    expect(isValidNormalizeJobId("x".repeat(65))).toBe(false);
  });
});

describe("normalize job registry", () => {
  it("stores, reads, and deletes job state", () => {
    const id = "job-registry-test-1";
    expect(getNormalizeJob(id)).toBeNull();
    setNormalizeJob(id, { phase: "probing", pct: null });
    expect(getNormalizeJob(id)).toEqual({ phase: "probing", pct: null });
    setNormalizeJob(id, { phase: "transcoding", pct: 0.5 });
    expect(getNormalizeJob(id)).toEqual({ phase: "transcoding", pct: 0.5 });
    deleteNormalizeJob(id);
    expect(getNormalizeJob(id)).toBeNull();
  });

  it("reports null for expired jobs without touching other entries", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const stale = "job-stale-entry-aaaa";
      const fresh = "job-fresh-entry-aaaa";
      setNormalizeJob(stale, { phase: "transcoding", pct: 0.1 });
      vi.setSystemTime(new Date("2026-01-01T00:11:00Z"));
      setNormalizeJob(fresh, { phase: "probing", pct: null });
      expect(getNormalizeJob(stale)).toBeNull();
      expect(getNormalizeJob(fresh)).toEqual({ phase: "probing", pct: null });
    } finally {
      vi.useRealTimers();
      deleteNormalizeJob("job-stale-entry-aaaa");
      deleteNormalizeJob("job-fresh-entry-aaaa");
    }
  });
});
