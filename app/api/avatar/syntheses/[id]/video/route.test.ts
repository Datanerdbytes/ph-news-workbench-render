import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, getAvatarJobMock, openStagedBlobMock } = vi.hoisted(
  () => ({
    requireWorkspaceMock: vi.fn(),
    getAvatarJobMock: vi.fn(),
    openStagedBlobMock: vi.fn(),
  }),
);

vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () => new Response(null, { status: 401 }),
}));
vi.mock("@/lib/avatar/queue", () => ({ getAvatarJob: getAvatarJobMock }));
vi.mock("@/lib/storage", () => ({ openStagedBlob: openStagedBlobMock }));
vi.mock("@/lib/db", () => ({ sql: vi.fn() }));

import type { AvatarJobRow } from "@/lib/avatar/jobs";
import { GET } from "./route";

const access = { user: { id: "user-1" }, workspace: { id: "ws-1" } };
const BLOB_URL = "https://huggingface.co/datasets/owner/staging/resolve/main/avatar.mp4";
const MP4_HEADER = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);

function row(overrides: Partial<AvatarJobRow> = {}): AvatarJobRow {
  return {
    id: "job-1",
    workspace_id: "ws-1",
    user_id: "user-1",
    avatar_id: "max-business",
    avatar_kind: "video",
    avatar_style: "business",
    voice_id: "en-PH-RosaNeural",
    speed: 1,
    text: "Hello",
    characters: 5,
    estimated_seconds: 3,
    provider_synthesis_id: null,
    status: "completed",
    progress: 1,
    status_message: "Avatar video is ready.",
    blob_url: BLOB_URL,
    output_format: "mp4",
    has_alpha: false,
    file_size: MP4_HEADER.byteLength,
    duration_seconds: 3,
    error: null,
    worker_id: null,
    attempts: 1,
    cancel_requested: false,
    publish_state: "ready",
    created_at: "2026-11-17T10:00:00.000Z",
    updated_at: "2026-11-17T10:01:00.000Z",
    ...overrides,
  };
}

function get(id = "job-1") {
  return GET(
    new Request(`http://localhost/api/avatar/syntheses/${id}/video`),
    { params: Promise.resolve({ id }) },
  );
}

function getWithRange(range: string, id = "job-1") {
  return GET(
    new Request(`http://localhost/api/avatar/syntheses/${id}/video`, {
      headers: { Range: range },
    }),
    { params: Promise.resolve({ id }) },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  getAvatarJobMock.mockResolvedValue(row());
  openStagedBlobMock.mockResolvedValue(new Response(MP4_HEADER));
});

describe("GET /api/avatar/syntheses/[id]/video", () => {
  it("requires a workspace session before looking up the job", async () => {
    requireWorkspaceMock.mockResolvedValue(null);

    expect((await get()).status).toBe(401);
    expect(getAvatarJobMock).not.toHaveBeenCalled();
    expect(openStagedBlobMock).not.toHaveBeenCalled();
  });

  it.each([
    null,
    row({ status: "running", blob_url: null }),
    row({ blob_url: null }),
  ])("does not expose media without a completed workspace-owned job", async (job) => {
    getAvatarJobMock.mockResolvedValue(job);

    expect((await get()).status).toBe(404);
    expect(openStagedBlobMock).not.toHaveBeenCalled();
  });

  it("streams the stored private URL through an authenticated route", async () => {
    const response = await get();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(response.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(getAvatarJobMock).toHaveBeenCalledWith("job-1", "ws-1");
    expect(openStagedBlobMock).toHaveBeenCalledWith(BLOB_URL, {});
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(MP4_HEADER);
  });

  it("forwards a byte range and serves the store's 206 response", async () => {
    const range = "bytes=0-";
    const upstream = new Response(MP4_HEADER, {
      status: 206,
      headers: {
        "content-range": `bytes 0-${MP4_HEADER.byteLength - 1}/${MP4_HEADER.byteLength}`,
        "content-length": String(MP4_HEADER.byteLength),
      },
    });
    openStagedBlobMock.mockResolvedValue(upstream);

    const response = await getWithRange(range);

    expect(response.status).toBe(206);
    expect(openStagedBlobMock).toHaveBeenCalledWith(BLOB_URL, { range });
    expect(response.headers.get("content-range")).toBe(
      `bytes 0-${MP4_HEADER.byteLength - 1}/${MP4_HEADER.byteLength}`,
    );
    expect(response.headers.get("content-length")).toBe(String(MP4_HEADER.byteLength));
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-type")).toBe("video/mp4");
    // The range starts at byte 0, so the container header is still checked.
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(MP4_HEADER);
  });

  it("serves a mid-file range without expecting the container header", async () => {
    getAvatarJobMock.mockResolvedValue(row({ file_size: 1000 }));
    const slice = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    openStagedBlobMock.mockResolvedValue(
      new Response(slice, {
        status: 206,
        headers: { "content-range": "bytes 100-109/1000", "content-length": "10" },
      }),
    );

    const response = await getWithRange("bytes=100-109");

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 100-109/1000");
    // No magic bytes at this offset — the body must still stream through.
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(slice);
  });

  it("answers 416 for a range past the end of the stored object", async () => {
    const response = await getWithRange("bytes=100-");

    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe(`bytes */${MP4_HEADER.byteLength}`);
    expect(openStagedBlobMock).not.toHaveBeenCalled();
  });

  it.each(["bytes=0-1,5-9", "items=0-", "bytes=abc-", "bytes=-"])(
    "ignores an unsupported range header (%s) and serves the full file",
    async (range) => {
      const response = await getWithRange(range);

      expect(response.status).toBe(200);
      expect(openStagedBlobMock).toHaveBeenCalledWith(BLOB_URL, {});
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(MP4_HEADER);
    },
  );

  it("falls back to a full response when storage ignores the range", async () => {
    getAvatarJobMock.mockResolvedValue(row({ file_size: 1000 }));
    // A store that does not honour Range answers 200 with the whole file.
    openStagedBlobMock.mockResolvedValue(new Response(MP4_HEADER));

    const response = await getWithRange("bytes=100-");

    expect(response.status).toBe(200);
    expect(openStagedBlobMock).toHaveBeenCalledWith(BLOB_URL, { range: "bytes=100-" });
    expect(response.headers.get("content-range")).toBeNull();
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(MP4_HEADER);
  });

  it("streams an alpha WebM with the persisted format metadata", async () => {
    const header = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
    getAvatarJobMock.mockResolvedValue(
      row({
        blob_url: BLOB_URL.replace(".mp4", ".webm"),
        output_format: "webm",
        has_alpha: true,
        file_size: header.byteLength,
      }),
    );
    openStagedBlobMock.mockResolvedValue(new Response(header));

    const response = await get();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("video/webm");
    expect(response.headers.get("content-disposition")).toContain("avatar.webm");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(header);
  });

  it("rejects an oversized object before streaming it", async () => {
    const upstream = new Response(MP4_HEADER, {
      headers: { "content-length": String(257 * 1024 * 1024) },
    });
    const cancel = vi.spyOn(upstream.body!, "cancel");
    openStagedBlobMock.mockResolvedValue(upstream);

    expect((await get()).status).toBe(413);
    expect(cancel).toHaveBeenCalled();
  });

  it("rejects a body that is not an MP4", async () => {
    openStagedBlobMock.mockResolvedValue(new Response("not a video"));

    const response = await get();
    await expect(response.arrayBuffer()).rejects.toThrow(
      "The avatar source is not a valid MP4 video.",
    );
  });

  it("enforces the size limit even when storage omits content-length", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 257) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(chunk);
      },
    });
    openStagedBlobMock.mockResolvedValue(new Response(body));

    const response = await get();
    await expect(response.arrayBuffer()).rejects.toThrow(
      "The avatar video is too large.",
    );
  });

  it("returns a generic error when private storage cannot be read", async () => {
    openStagedBlobMock.mockRejectedValue(new Error(`failed ${BLOB_URL}`));

    const response = await get();

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(BLOB_URL);
  });

  it("maps a missing stored blob to 404 with a regenerate hint", async () => {
    openStagedBlobMock.mockRejectedValue(
      new Error("Vercel Blob: The requested blob does not exist"),
    );

    const response = await get();

    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: string };
    expect(body.error).toMatch(/regenerate/i);
  });
});
