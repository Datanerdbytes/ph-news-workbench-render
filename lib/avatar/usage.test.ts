import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { sqlMock } = vi.hoisted(() => ({ sqlMock: vi.fn() }));

vi.mock("@/lib/db", () => ({ sql: sqlMock }));

import { ACTIVE_AVATAR_STATUSES } from "./jobs";
import { getAvatarUsage } from "./usage";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("AVATAR_DAILY_JOB_CAP", "20");
  vi.stubEnv("AVATAR_DAILY_SECONDS_CAP", "3600");
  vi.stubEnv("AVATAR_MAX_ACTIVE_JOBS", "3");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getAvatarUsage", () => {
  it("reports what is left against the configured caps", async () => {
    sqlMock.mockResolvedValue([
      {
        day: "2026-12-11",
        jobs: 7,
        seconds: 900,
        active: 1,
        resets_at: "2026-12-12T00:00:00.000Z",
      },
    ]);

    await expect(getAvatarUsage("ws-1")).resolves.toEqual({
      day: "2026-12-11",
      dailyJobs: 20,
      jobsUsed: 7,
      jobsRemaining: 13,
      dailySeconds: 3_600,
      secondsUsed: 900,
      secondsRemaining: 2_700,
      maxActive: 3,
      activeJobs: 1,
      resetsAt: "2026-12-12T00:00:00.000Z",
    });

    const call = sqlMock.mock.calls[0];
    expect(call.slice(1)).toEqual([
      "ws-1",
      ACTIVE_AVATAR_STATUSES,
      "ws-1",
    ]);
  });

  it("treats a workspace with no usage row today as untouched", async () => {
    sqlMock.mockResolvedValue([
      {
        day: "2026-12-11",
        jobs: 0,
        seconds: 0,
        active: 0,
        resets_at: "2026-12-12T00:00:00.000Z",
      },
    ]);

    await expect(getAvatarUsage("ws-1")).resolves.toMatchObject({
      jobsUsed: 0,
      jobsRemaining: 20,
      secondsUsed: 0,
      secondsRemaining: 3_600,
      activeJobs: 0,
    });
  });

  it("never reports a negative remainder when usage overshoots the caps", async () => {
    sqlMock.mockResolvedValue([
      {
        day: "2026-12-11",
        jobs: 25,
        seconds: 4_000,
        active: 4,
        resets_at: "2026-12-12T00:00:00.000Z",
      },
    ]);

    await expect(getAvatarUsage("ws-1")).resolves.toMatchObject({
      jobsUsed: 25,
      jobsRemaining: 0,
      secondsUsed: 4_000,
      secondsRemaining: 0,
      activeJobs: 4,
    });
  });
});
