import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { listMock, delMock, uploaderMock, completeMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  delMock: vi.fn(),
  uploaderMock: vi.fn(),
  completeMock: vi.fn(),
}));

vi.mock("@vercel/blob", () => ({
  list: listMock,
  del: delMock,
  createMultipartUploader: uploaderMock,
}));

import { blobJobPrefix, removeSupersededBlobs, uploadJobVideo } from "./download-worker";

const STORE = "https://store.public.blob.vercel-storage.com";
const UPLOADED = `${STORE}/downloads/ws-1/job-1/new.mp4`;
const SUPERSEDED = `${STORE}/downloads/ws-1/job-1/old.mp4`;

function blob(url: string) {
  return { url, pathname: url.slice(STORE.length + 1) };
}

/** A stand-in for the SDK's uploader object: collects parts, then completes. */
function stubUploader() {
  const uploaded: Array<{ partNumber: number; etag: string }> = [];
  const uploadPart = vi.fn(async (partNumber: number) => {
    const etag = `etag-${partNumber}`;
    uploaded.push({ partNumber, etag });
    return { etag, partNumber };
  });
  const complete = vi.fn(async (parts: Array<{ partNumber: number; etag: string }>) => {
    completeMock(parts);
    return { url: UPLOADED, pathname: "downloads/ws-1/job-1/new.mp4" };
  });
  uploaderMock.mockResolvedValue({ key: "k", uploadId: "u", uploadPart, complete });
  return { uploadPart, complete, uploaded };
}

beforeEach(() => {
  vi.clearAllMocks();
  delMock.mockResolvedValue(undefined);
  listMock.mockResolvedValue({ blobs: [], hasMore: false });
  stubUploader();
});

describe("blobJobPrefix", () => {
  it("gives every job its own folder in the store", () => {
    expect(blobJobPrefix("ws-1", "job-1")).toBe("downloads/ws-1/job-1/");
  });
});

describe("removeSupersededBlobs", () => {
  it("keeps the file that was just uploaded and deletes the superseded ones", async () => {
    listMock.mockResolvedValue({
      blobs: [blob(UPLOADED), blob(SUPERSEDED)],
      hasMore: false,
    });

    await removeSupersededBlobs(blobJobPrefix("ws-1", "job-1"), UPLOADED, 2);

    expect(listMock).toHaveBeenCalledWith(
      expect.objectContaining({ prefix: "downloads/ws-1/job-1/" })
    );
    expect(delMock).toHaveBeenCalledWith([SUPERSEDED]);
  });

  it("deletes every file in the folder when nothing should be kept", async () => {
    listMock.mockResolvedValue({
      blobs: [blob(UPLOADED), blob(SUPERSEDED)],
      hasMore: false,
    });

    await removeSupersededBlobs(blobJobPrefix("ws-1", "job-1"), null, 2);

    expect(delMock).toHaveBeenCalledWith([UPLOADED, SUPERSEDED]);
  });

  it("walks every page of the folder", async () => {
    listMock
      .mockResolvedValueOnce({ blobs: [blob(UPLOADED)], hasMore: true, cursor: "page-2" })
      .mockResolvedValueOnce({ blobs: [blob(SUPERSEDED)], hasMore: false });

    await removeSupersededBlobs(blobJobPrefix("ws-1", "job-1"), null, 2);

    expect(listMock).toHaveBeenCalledTimes(2);
    expect(listMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "page-2" })
    );
    expect(delMock).toHaveBeenCalledWith([UPLOADED, SUPERSEDED]);
  });

  it("does not delete a newer attempt if it appears during cleanup", async () => {
    const newer = `${STORE}/downloads/ws-1/job-1/attempt-3/clip.mp4`;
    const older = `${STORE}/downloads/ws-1/job-1/attempt-1/clip.mp4`;
    listMock.mockResolvedValue({ blobs: [blob(newer), blob(older)], hasMore: false });
    await removeSupersededBlobs(blobJobPrefix("ws-1", "job-1"), null, 2);
    expect(delMock).toHaveBeenCalledWith([older]);
  });

  it("never throws when the store cannot be listed", async () => {
    listMock.mockRejectedValue(new Error("the store is unreachable"));

    await expect(
      removeSupersededBlobs(blobJobPrefix("ws-1", "job-1"), UPLOADED, 2)
    ).resolves.toBeUndefined();
    expect(delMock).not.toHaveBeenCalled();
  });
});

describe("local storage driver", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "ph-local-downloads-"));
    vi.stubEnv("STORAGE_DRIVER", "local");
    vi.stubEnv("LOCAL_STORAGE_DIR", root);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it("uploads into the local root instead of the Blob store", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ph-local-upload-"));
    const file = path.join(dir, "clip.mp4");
    await writeFile(file, "video-bytes");

    try {
      const result = await uploadJobVideo(
        blobJobPrefix("ws-1", "job-1"),
        file,
        "clip.mp4",
        2,
      );

      expect(result.url).toBe(
        "local-staged://downloads/ws-1/job-1/attempt-2/clip.mp4",
      );
      expect(result.pathname).toBe(
        "downloads/ws-1/job-1/attempt-2/clip.mp4",
      );
      expect(uploaderMock).not.toHaveBeenCalled();
      expect(
        await readFile(
          path.join(root, "downloads/ws-1/job-1/attempt-2/clip.mp4"),
          "utf8",
        ),
      ).toBe("video-bytes");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("prunes superseded local attempts and keeps newer ones", async () => {
    for (const name of ["attempt-1/old.mp4", "attempt-2/new.mp4", "attempt-3/future.mp4"]) {
      const target = path.join(root, "downloads/ws-1/job-1", name);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, "x");
    }
    const keepUrl = "local-staged://downloads/ws-1/job-1/attempt-2/new.mp4";

    await removeSupersededBlobs(blobJobPrefix("ws-1", "job-1"), keepUrl, 2);

    expect(listMock).not.toHaveBeenCalled();
    expect(delMock).not.toHaveBeenCalled();
    await expect(
      stat(path.join(root, "downloads/ws-1/job-1/attempt-1/old.mp4")),
    ).rejects.toThrow();
    expect(
      (await stat(path.join(root, "downloads/ws-1/job-1/attempt-2/new.mp4"))).isFile(),
    ).toBe(true);
    expect(
      (await stat(path.join(root, "downloads/ws-1/job-1/attempt-3/future.mp4"))).isFile(),
    ).toBe(true);
  });
});

describe("uploadJobVideo", () => {
  it("uploads into an attempt-specific folder without pruning before ownership is confirmed", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ph-blob-upload-"));
    const file = path.join(dir, "clip.mp4");
    await writeFile(file, "video");
    const { uploadPart, complete } = stubUploader();

    try {
      const result = await uploadJobVideo(blobJobPrefix("ws-1", "job-1"), file, "clip.mp4", 2);

      expect(result.url).toBe(UPLOADED);
      expect(uploaderMock).toHaveBeenCalledWith(
        "downloads/ws-1/job-1/attempt-2/clip.mp4",
        expect.objectContaining({ access: "public", allowOverwrite: true })
      );
      // A tiny file is one part, uploaded then completed.
      expect(uploadPart).toHaveBeenCalledTimes(1);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(completeMock).toHaveBeenCalledWith([
        expect.objectContaining({ partNumber: 1, etag: expect.any(String) }),
      ]);
      expect(delMock).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("splits a large file into sequential parts and completes them in order", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ph-blob-upload-"));
    const file = path.join(dir, "big.mp4");
    // Two full parts plus a short final part.
    await writeFile(file, Buffer.alloc(8 * 1024 * 1024 * 2 + 1024, 7));
    const { uploadPart, complete, uploaded } = stubUploader();

    try {
      await uploadJobVideo(blobJobPrefix("ws-1", "job-1"), file, "big.mp4", 1);

      expect(uploadPart).toHaveBeenCalledTimes(3);
      expect(uploaded.map((part) => part.partNumber)).toEqual([1, 2, 3]);
      // Parts are completed in the order they were uploaded so the store
      // assembles the file correctly.
      expect(completeMock.mock.calls[0][0].map((p: { partNumber: number }) => p.partNumber)).toEqual([1, 2, 3]);
      expect(complete).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("does not complete the upload when a part fails", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ph-blob-upload-"));
    const file = path.join(dir, "big.mp4");
    await writeFile(file, Buffer.alloc(8 * 1024 * 1024 + 16, 1));
    const { complete } = stubUploader();
    uploaderMock.mockResolvedValue({
      key: "k",
      uploadId: "u",
      uploadPart: vi.fn(async () => {
        throw new Error("the store dropped the connection");
      }),
      complete,
    });

    try {
      await expect(
        uploadJobVideo(blobJobPrefix("ws-1", "job-1"), file, "big.mp4", 1)
      ).rejects.toThrow("the store dropped the connection");
      // A partial upload must never be finalized into a truncated blob.
      expect(complete).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("abandons the upload when the attempt is cancelled", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ph-blob-upload-"));
    const file = path.join(dir, "big.mp4");
    await writeFile(file, Buffer.alloc(8 * 1024 * 1024 + 16, 1));
    const { uploadPart, complete } = stubUploader();
    const controller = new AbortController();
    uploadPart.mockImplementationOnce(async () => {
      controller.abort();
      return { etag: "etag-1", partNumber: 1 };
    });

    try {
      await expect(
        uploadJobVideo(
          blobJobPrefix("ws-1", "job-1"),
          file,
          "big.mp4",
          1,
          controller.signal
        )
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(uploadPart).toHaveBeenCalledTimes(1);
      expect(complete).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
