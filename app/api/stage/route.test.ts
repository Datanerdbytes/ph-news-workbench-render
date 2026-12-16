import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  requireUserMock,
  publicOriginMock,
  getStorageDriverMock,
  stageLocalFileMock,
  stageFileToRepoMock,
  trackStagedUploadMock,
} = vi.hoisted(() => ({
  requireUserMock: vi.fn(),
  publicOriginMock: vi.fn(),
  getStorageDriverMock: vi.fn(),
  stageLocalFileMock: vi.fn(),
  stageFileToRepoMock: vi.fn(),
  trackStagedUploadMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireUser: requireUserMock,
  unauthorized: vi.fn(() => new Response(null, { status: 401 })),
}));
vi.mock("@/lib/storage", () => ({
  getManagedStoragePublicOrigin: publicOriginMock,
  getStorageDriver: getStorageDriverMock,
  presignStagedUpload: vi.fn(),
  stageFileToRepo: stageFileToRepoMock,
  stageLocalFile: stageLocalFileMock,
  trackStagedUpload: trackStagedUploadMock,
}));

import { GET, POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  requireUserMock.mockResolvedValue({ id: "user-1" });
});

describe("GET /api/stage", () => {
  it("requires an authenticated user", async () => {
    requireUserMock.mockResolvedValue(null);

    const response = await GET(
      new Request("http://localhost/api/stage", { method: "GET" }),
    );

    expect(response.status).toBe(401);
    expect(publicOriginMock).not.toHaveBeenCalled();
  });

  it("returns only the managed public origin without caching", async () => {
    publicOriginMock.mockReturnValue("https://media.example.com");

    const response = await GET(
      new Request("http://localhost/api/stage", { method: "GET" }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      publicOrigin: "https://media.example.com",
    });
  });

  it("returns null when the active driver has no managed s3 origin", async () => {
    publicOriginMock.mockReturnValue(null);

    const response = await GET(
      new Request("http://localhost/api/stage", { method: "GET" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ publicOrigin: null });
  });
});

describe("POST /api/stage (local driver)", () => {
  function stageRequest(file: File, pathname = "photos/photo.jpg"): Request {
    const form = new FormData();
    form.append("pathname", pathname);
    form.append("file", file);
    return new Request("http://localhost/api/stage", {
      method: "POST",
      body: form,
    });
  }

  it("streams the upload to local disk and tracks it", async () => {
    getStorageDriverMock.mockReturnValue("local");
    stageLocalFileMock.mockResolvedValue(
      "local-staged://photos/photo.jpg-1234abcd",
    );
    trackStagedUploadMock.mockResolvedValue(undefined);

    const response = await POST(
      stageRequest(new File(["img"], "photo.jpg", { type: "image/jpeg" })),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      url: "local-staged://photos/photo.jpg-1234abcd",
    });
    expect(stageLocalFileMock).toHaveBeenCalledWith(
      "photos/photo.jpg",
      expect.any(File),
    );
    expect(stageFileToRepoMock).not.toHaveBeenCalled();
    expect(trackStagedUploadMock).toHaveBeenCalledWith(
      "local-staged://photos/photo.jpg-1234abcd",
      "user-1",
    );
  });

  it("rejects unsupported media before touching local disk", async () => {
    getStorageDriverMock.mockReturnValue("local");

    const response = await POST(
      stageRequest(new File(["x"], "x.txt", { type: "text/plain" })),
    );

    expect(response.status).toBe(400);
    expect(stageLocalFileMock).not.toHaveBeenCalled();
  });

  it("rejects traversal pathnames with 400 before touching disk", async () => {
    getStorageDriverMock.mockReturnValue("local");

    const response = await POST(
      stageRequest(
        new File(["img"], "evil.jpg", { type: "image/jpeg" }),
        "../evil.jpg",
      ),
    );

    expect(response.status).toBe(400);
    expect(stageLocalFileMock).not.toHaveBeenCalled();
  });

  it("requires an authenticated user", async () => {
    requireUserMock.mockResolvedValue(null);
    getStorageDriverMock.mockReturnValue("local");

    const response = await POST(
      stageRequest(new File(["img"], "photo.jpg", { type: "image/jpeg" })),
    );

    expect(response.status).toBe(401);
    expect(stageLocalFileMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/stage (misconfigured)", () => {
  it("fails closed when storage is misconfigured", async () => {
    publicOriginMock.mockImplementation(() => {
      throw new Error("invalid storage driver");
    });

    const response = await GET(
      new Request("http://localhost/api/stage", { method: "GET" }),
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "Storage is misconfigured." });
  });
});
