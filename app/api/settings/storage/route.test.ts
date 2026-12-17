import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, reportMock, sweepMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  reportMock: vi.fn(),
  sweepMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () =>
    new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    }),
}));
vi.mock("@/lib/storage", () => ({
  getStagedStorageReport: reportMock,
  sweepOrphanedUploads: sweepMock,
}));

import { GET, POST } from "./route";

const owner = { user: { id: "u1" }, workspace: { id: "ws-1", role: "owner" } };
const editor = { user: { id: "u2" }, workspace: { id: "ws-1", role: "editor" } };

const sampleReport = {
  driver: "local",
  totalBytes: 175,
  areas: [{ name: "compose", bytes: 150 }],
  trackedUploads: 3,
  reclaimable: { count: 1, bytes: 100 },
};

function get() {
  return GET(new Request("http://localhost/api/settings/storage"));
}

function post(body: unknown = {}) {
  return POST(
    new Request("http://localhost/api/settings/storage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(owner);
  reportMock.mockResolvedValue(sampleReport);
  sweepMock.mockResolvedValue(2);
});

describe("GET /api/settings/storage", () => {
  it("returns the storage report for owners", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(sampleReport);
    expect(reportMock).toHaveBeenCalledTimes(1);
  });

  it("rejects editors and unauthenticated requests", async () => {
    requireWorkspaceMock.mockResolvedValue(editor);
    const res = await get();
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("owner_only");
    expect(reportMock).not.toHaveBeenCalled();

    requireWorkspaceMock.mockResolvedValue(null);
    const unauthenticated = await get();
    expect(unauthenticated.status).toBe(401);
  });
});

describe("POST /api/settings/storage", () => {
  it("sweeps with a zero minimum age by default", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 2 });
    expect(sweepMock).toHaveBeenCalledWith(0);
  });

  it("converts minAgeHours to the sweep TTL", async () => {
    const res = await post({ minAgeHours: 48 });
    expect(res.status).toBe(200);
    expect(sweepMock).toHaveBeenCalledWith(48 * 3_600_000);
  });

  it("clamps out-of-range ages", async () => {
    await post({ minAgeHours: -5 });
    expect(sweepMock).toHaveBeenLastCalledWith(0);
    await post({ minAgeHours: 10_000 });
    expect(sweepMock).toHaveBeenLastCalledWith(720 * 3_600_000);
  });

  it("rejects a non-numeric minimum age", async () => {
    const res = await post({ minAgeHours: "soon" });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_min_age_hours");
    expect(sweepMock).not.toHaveBeenCalled();
  });

  it("rejects editors without sweeping", async () => {
    requireWorkspaceMock.mockResolvedValue(editor);
    const res = await post();
    expect(res.status).toBe(403);
    expect(sweepMock).not.toHaveBeenCalled();
  });
});
