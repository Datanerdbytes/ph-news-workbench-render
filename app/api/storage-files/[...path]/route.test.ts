// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, openStagedBlobMock, sqlMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  openStagedBlobMock: vi.fn(),
  sqlMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: vi.fn(() => new Response(null, { status: 401 })),
}));
vi.mock("@/lib/db", () => ({ sql: sqlMock }));
vi.mock("@/lib/storage", () => ({
  openStagedBlob: openStagedBlobMock,
}));

import { GET } from "./route";

function getRequest(path: string[], headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost/api/storage-files/${path.join("/")}`, {
    headers,
  });
}

const context = (path: string[]) => ({ params: Promise.resolve({ path }) });

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue({
    user: { id: "user-1" },
    workspace: { id: "ws-1" },
  });
  sqlMock.mockResolvedValue([
    { staged: true, avatar: false, caption: false, download: false },
  ]);
});

describe("GET /api/storage-files/[...path]", () => {
  it("requires an authenticated user", async () => {
    requireWorkspaceMock.mockResolvedValue(null);

    const response = await GET(getRequest(["photos", "a.jpg"]), context(["photos", "a.jpg"]));

    expect(response.status).toBe(401);
    expect(openStagedBlobMock).not.toHaveBeenCalled();
  });

  it("serves the local file and forwards the range header", async () => {
    openStagedBlobMock.mockResolvedValue(
      new Response("imgbytes", {
        status: 206,
        headers: {
          "content-type": "image/jpeg",
          "content-length": "8",
          "content-range": "bytes 0-7/8",
        },
      }),
    );

    const response = await GET(
      getRequest(["photos", "a b.jpg-1234abcd"], { range: "bytes=0-" }),
      context(["photos", "a b.jpg-1234abcd"]),
    );

    expect(openStagedBlobMock).toHaveBeenCalledWith(
      "local-staged://photos/a b.jpg-1234abcd",
      { range: "bytes=0-" },
    );
    expect(response.status).toBe(206);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe("imgbytes");
  });

  it("refuses files the user/workspace does not own", async () => {
    sqlMock.mockResolvedValue([
      { staged: false, avatar: false, caption: false, download: false },
    ]);

    const response = await GET(
      getRequest(["avatars", "ws-2", "job-9", "avatar-1234abcd.mp4"]),
      context(["avatars", "ws-2", "job-9", "avatar-1234abcd.mp4"]),
    );

    expect(response.status).toBe(404);
    expect(openStagedBlobMock).not.toHaveBeenCalled();
  });

  it("maps missing files to 404", async () => {
    openStagedBlobMock.mockRejectedValue(
      new Error("The staged file does not exist."),
    );

    const response = await GET(
      getRequest(["photos", "gone.jpg-1234abcd"]),
      context(["photos", "gone.jpg-1234abcd"]),
    );

    expect(response.status).toBe(404);
  });

  it("maps other storage failures to 502 without leaking details", async () => {
    openStagedBlobMock.mockRejectedValue(
      new Error("The staged file could not be read."),
    );

    const response = await GET(
      getRequest(["photos", "a.jpg-1234abcd"]),
      context(["photos", "a.jpg-1234abcd"]),
    );

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "The file could not be loaded.",
    });
  });
});
