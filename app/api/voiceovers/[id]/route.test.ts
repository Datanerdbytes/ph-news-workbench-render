import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, getMock, deleteMock, deleteStagedBlobsMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  getMock: vi.fn(),
  deleteMock: vi.fn(),
  deleteStagedBlobsMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () =>
    new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
}));
vi.mock("@/lib/storage", () => ({
  deleteStagedBlobs: deleteStagedBlobsMock,
}));
vi.mock("@/lib/voiceovers/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/voiceovers/store")>()),
  getVoiceover: getMock,
  deleteVoiceover: deleteMock,
}));

import { DELETE } from "./route";

const access = { user: { id: "u1" }, workspace: { id: "ws1" } };
const context = { params: Promise.resolve({ id: "v1" }) };
const BLOB_URL = "https://blob.public.blob.vercel-storage.com/voiceovers/x.mp3";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "v1",
    workspace_id: "ws1",
    user_id: "u1",
    title: "Hello from the newsroom",
    script_text: "Hello from the newsroom",
    provider: "azure",
    voice_id: "en-PH-RosaNeural",
    language: "en",
    speed: 1,
    duration_seconds: 4.2,
    status: "done",
    blob_url: BLOB_URL,
    file_name: "voiceover.mp3",
    file_size: 12_345,
    error: null,
    created_at: "2026-12-07T00:00:00.000Z",
    updated_at: "2026-12-07T00:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  getMock.mockResolvedValue(row());
  deleteMock.mockResolvedValue(true);
  deleteStagedBlobsMock.mockResolvedValue(undefined);
});

describe("DELETE /api/voiceovers/[id]", () => {
  it("requires a workspace session", async () => {
    requireWorkspaceMock.mockResolvedValue(null);
    const response = await DELETE(
      new Request("http://localhost/api/voiceovers/v1", { method: "DELETE" }),
      context,
    );
    expect(response.status).toBe(401);
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it("returns 404 for a missing voiceover", async () => {
    getMock.mockResolvedValue(null);
    const response = await DELETE(
      new Request("http://localhost/api/voiceovers/v1", { method: "DELETE" }),
      context,
    );
    expect(response.status).toBe(404);
    expect(deleteMock).not.toHaveBeenCalled();
    expect(deleteStagedBlobsMock).not.toHaveBeenCalled();
  });

  it("deletes the row and its staged blob in the current workspace", async () => {
    const response = await DELETE(
      new Request("http://localhost/api/voiceovers/v1", { method: "DELETE" }),
      context,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true });
    expect(getMock).toHaveBeenCalledWith("v1", "ws1");
    expect(deleteMock).toHaveBeenCalledWith("v1", "ws1");
    expect(deleteStagedBlobsMock).toHaveBeenCalledWith([BLOB_URL]);
  });

  it("skips blob cleanup when the row has no stored URL", async () => {
    getMock.mockResolvedValue(row({ blob_url: null }));
    const response = await DELETE(
      new Request("http://localhost/api/voiceovers/v1", { method: "DELETE" }),
      context,
    );
    expect(response.status).toBe(200);
    expect(deleteStagedBlobsMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the row disappeared before deletion", async () => {
    deleteMock.mockResolvedValue(false);
    const response = await DELETE(
      new Request("http://localhost/api/voiceovers/v1", { method: "DELETE" }),
      context,
    );
    expect(response.status).toBe(404);
    expect(deleteStagedBlobsMock).not.toHaveBeenCalled();
  });
});
