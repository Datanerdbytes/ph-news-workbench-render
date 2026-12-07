import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, assertStagedBlobMock, createVoiceoverMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  assertStagedBlobMock: vi.fn(),
  createVoiceoverMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () =>
    new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
}));
vi.mock("@/lib/storage", () => ({
  assertStagedBlob: assertStagedBlobMock,
}));
vi.mock("@/lib/voiceovers/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/voiceovers/store")>()),
  createVoiceover: createVoiceoverMock,
}));

import { POST } from "./route";

const access = { user: { id: "u1" }, workspace: { id: "ws1" } };
const BLOB_URL = "https://blob.public.blob.vercel-storage.com/voiceovers/x.mp3";

function body(overrides: Record<string, unknown> = {}) {
  return {
    scriptText: "Hello from the newsroom",
    provider: "azure",
    voiceId: "en-PH-RosaNeural",
    language: "en",
    speed: 1,
    durationSeconds: 4.2,
    blobUrl: BLOB_URL,
    fileName: "voiceover.mp3",
    fileSize: 12_345,
    ...overrides,
  };
}

function request(payload: unknown) {
  return new Request("http://localhost/api/voiceovers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  assertStagedBlobMock.mockResolvedValue(undefined);
  createVoiceoverMock.mockImplementation(async (input: Record<string, unknown>) => ({
    id: "v1",
    kind: "voiceover",
    title: input.title ?? "Hello from the newsroom",
    provider: input.provider,
    voiceId: input.voiceId,
    language: input.language,
    durationSeconds: input.durationSeconds,
    status: "done",
    fileName: input.fileName,
    error: null,
    createdAt: 1_000,
  }));
});

describe("POST /api/voiceovers", () => {
  it("requires a workspace session", async () => {
    requireWorkspaceMock.mockResolvedValue(null);
    const response = await POST(request(body()));
    expect(response.status).toBe(401);
    expect(createVoiceoverMock).not.toHaveBeenCalled();
  });

  it("verifies the staged blob and records a done voiceover", async () => {
    const response = await POST(request(body({ title: "My intro" })));
    expect(response.status).toBe(201);
    expect(assertStagedBlobMock).toHaveBeenCalledWith(BLOB_URL);
    expect(createVoiceoverMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws1",
        userId: "u1",
        title: "My intro",
        scriptText: "Hello from the newsroom",
        provider: "azure",
        voiceId: "en-PH-RosaNeural",
        language: "en",
        speed: 1,
        durationSeconds: 4.2,
        blobUrl: BLOB_URL,
        fileName: "voiceover.mp3",
        fileSize: 12_345,
      }),
    );
    const data = await response.json();
    expect(data.voiceover).toMatchObject({ kind: "voiceover", status: "done" });
  });

  it("derives a title from the script when none is given", async () => {
    await POST(request(body({ title: undefined })));
    expect(createVoiceoverMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: null }),
    );
  });

  it("defaults the file name to voiceover.mp3", async () => {
    await POST(request(body({ fileName: "" })));
    expect(createVoiceoverMock).toHaveBeenCalledWith(
      expect.objectContaining({ fileName: "voiceover.mp3" }),
    );
  });

  it("rejects a blob URL that is not ours", async () => {
    assertStagedBlobMock.mockRejectedValue(new Error("not staged"));
    const response = await POST(request(body()));
    expect(response.status).toBe(400);
    expect(createVoiceoverMock).not.toHaveBeenCalled();
  });

  it.each([
    ["scriptText", ""],
    ["provider", ""],
    ["voiceId", ""],
    ["language", ""],
    ["blobUrl", ""],
  ])("rejects a missing %s", async (field, value) => {
    const response = await POST(request(body({ [field]: value })));
    expect(response.status).toBe(400);
    expect(createVoiceoverMock).not.toHaveBeenCalled();
  });

  it("rejects an invalid file size", async () => {
    for (const fileSize of [0, -1, 30 * 1024 * 1024, null]) {
      const response = await POST(request(body({ fileSize })));
      expect(response.status).toBe(400);
    }
    expect(createVoiceoverMock).not.toHaveBeenCalled();
  });
});
