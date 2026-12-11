import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, getAvatarUsageMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  getAvatarUsageMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () =>
    new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
}));
vi.mock("@/lib/avatar/usage", () => ({
  getAvatarUsage: getAvatarUsageMock,
}));

import { GET } from "./route";

const access = { user: { id: "user-1" }, workspace: { id: "ws-1" } };

const snapshot = {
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
};

function request() {
  return new Request("http://localhost/api/avatar/usage");
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  getAvatarUsageMock.mockResolvedValue(snapshot);
});

describe("GET /api/avatar/usage", () => {
  it("returns the workspace allowance and forbids caching", async () => {
    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual(snapshot);
    expect(getAvatarUsageMock).toHaveBeenCalledWith("ws-1");
  });

  it("returns 401 without a workspace session", async () => {
    requireWorkspaceMock.mockResolvedValue(null);

    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(getAvatarUsageMock).not.toHaveBeenCalled();
  });
});
