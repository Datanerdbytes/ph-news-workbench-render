import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { listMock, delMock, headMock, putMock, s3SendMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  delMock: vi.fn(),
  headMock: vi.fn(),
  putMock: vi.fn(),
  s3SendMock: vi.fn(),
}));

vi.mock("@aws-sdk/client-s3", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aws-sdk/client-s3")>()),
  S3Client: class {
    send = s3SendMock;
  },
}));

vi.mock("@vercel/blob", () => ({
  list: listMock,
  del: delMock,
  head: headMock,
  put: putMock,
}));

vi.mock("@/lib/db", () => ({ sql: vi.fn() }));

import { sql } from "@/lib/db";
import {
  assertStagedBlob,
  deleteStagedBlobs,
  deleteStagedBlobsInFolder,
  getManagedStoragePublicOrigin,
  isManagedStagedUrl,
  listLocalStagedFiles,
  openStagedBlob,
  stageLocalFile,
  stageLocalPath,
  stageServerFile,
  stagedFileExtension,
  stagedFileToTempFile,
  getStagedStorageReport,
  sweepOrphanedUploads,
} from "./storage";
import { StorageStageError } from "./storage-stage-error";

const sqlMock = sql as unknown as ReturnType<typeof vi.fn>;

const STORE = "https://store.public.blob.vercel-storage.com";
const RECORDED = `${STORE}/downloads/ws-1/job-1/clip.mp4`;
const SUPERSEDED = `${STORE}/downloads/ws-1/job-1/clip 2.mp4`;
const tempDirs: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("STORAGE_DRIVER", "blob");
  vi.stubEnv("NEXT_PUBLIC_STORAGE_DRIVER", "blob");
  delMock.mockResolvedValue(undefined);
  listMock.mockResolvedValue({ blobs: [], hasMore: false });
  s3SendMock.mockResolvedValue({});
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("getManagedStoragePublicOrigin", () => {
  it("returns only the normalized origin for the active s3 driver", () => {
    vi.stubEnv("STORAGE_DRIVER", "s3");
    vi.stubEnv("S3_PUBLIC_BASE", "https://media.example.com/bucket/path/");

    expect(getManagedStoragePublicOrigin()).toBe("https://media.example.com");
  });

  it("returns null for the blob and hf drivers", () => {
    vi.stubEnv("S3_PUBLIC_BASE", "https://media.example.com/bucket/");
    expect(getManagedStoragePublicOrigin()).toBeNull();

    vi.stubEnv("STORAGE_DRIVER", "hf");
    expect(getManagedStoragePublicOrigin()).toBeNull();
  });

  it.each([
    "",
    "not a url",
    "ftp://media.example.com/bucket/",
    "https://user:pass@media.example.com/bucket/",
    "https://media.example.com/bucket/?token=secret",
    "https://media.example.com/bucket/#fragment",
  ])("rejects an invalid public base: %s", (value) => {
    vi.stubEnv("STORAGE_DRIVER", "s3");
    vi.stubEnv("S3_PUBLIC_BASE", value);

    expect(getManagedStoragePublicOrigin()).toBeNull();
  });
});

describe("assertStagedBlob", () => {
  it("removes a configured s3 base path from the object key", async () => {
    vi.stubEnv("STORAGE_DRIVER", "s3");
    vi.stubEnv("S3_PUBLIC_BASE", "https://media.example.com/bucket/path/");
    vi.stubEnv("S3_BUCKET", "workbench");
    vi.stubEnv("S3_ACCESS_KEY_ID", "test-key");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "test-secret");

    await assertStagedBlob(
      "https://media.example.com/bucket/path/avatars/job-1/avatar%20video.mp4",
    );

    expect(s3SendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          Bucket: "workbench",
          Key: "avatars/job-1/avatar video.mp4",
        }),
      }),
    );
  });

  it.each([
    "https://media.example.com/bucket/path-other/avatars/job-1/avatar.mp4",
    "https://media.example.com.evil.test/bucket/path/avatars/job-1/avatar.mp4",
    "https://user:pass@media.example.com/bucket/path/avatars/job-1/avatar.mp4",
    "https://media.example.com/bucket/path/avatars/job-1/avatar.mp4?token=secret",
    "https://media.example.com/bucket/path/avatars/job-1/avatar.mp4#fragment",
  ])("rejects a url outside the exact s3 base: %s", async (url) => {
    vi.stubEnv("STORAGE_DRIVER", "s3");
    vi.stubEnv("S3_PUBLIC_BASE", "https://media.example.com/bucket/path/");
    vi.stubEnv("S3_BUCKET", "workbench");
    vi.stubEnv("S3_ACCESS_KEY_ID", "test-key");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "test-secret");

    await expect(assertStagedBlob(url)).rejects.toThrow(
      "The staged URL does not belong to this app.",
    );
    expect(s3SendMock).not.toHaveBeenCalled();
  });
});

describe("openStagedBlob", () => {
  const HF_URL =
    "https://huggingface.co/datasets/owner/staging/resolve/main/avatars/job-1/avatar.mp4";

  function configureHf() {
    vi.stubEnv("STORAGE_DRIVER", "hf");
    vi.stubEnv("NEXT_PUBLIC_STORAGE_DRIVER", "hf");
    vi.stubEnv("HF_STAGING_REPO", "owner/staging");
    vi.stubEnv("HF_TOKEN", "test-token");
  }

  it("follows a private Hugging Face CDN redirect without forwarding its token", async () => {
    configureHf();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://cdn-lfs.huggingface.co/avatar.mp4" },
        }),
      )
      .mockResolvedValueOnce(new Response("video"));
    vi.stubGlobal("fetch", fetchMock);

    const response = await openStagedBlob(HF_URL);

    expect(await response.text()).toBe("video");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      HF_URL,
      expect.objectContaining({ method: "HEAD", redirect: "manual" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      HF_URL,
      expect.objectContaining({
        headers: { Authorization: "Bearer test-token" },
        redirect: "manual",
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "https://cdn-lfs.huggingface.co/avatar.mp4",
      expect.objectContaining({ headers: {}, redirect: "manual" }),
    );
  });

  it.each([
    "https://evil.example/avatar.mp4",
    "http://cdn-lfs.huggingface.co/avatar.mp4",
    "https://user:pass@cdn-lfs.huggingface.co/avatar.mp4",
  ])("rejects an untrusted Hugging Face redirect: %s", async (location) => {
    configureHf();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302 }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(openStagedBlob(HF_URL)).rejects.toThrow(
      "The staged file redirect is not allowed.",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects a cross-origin redirect from managed blob storage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.example/avatar.mp4" },
        }),
      ),
    );

    await expect(openStagedBlob(RECORDED)).rejects.toThrow(
      "The staged file redirect is not allowed.",
    );
  });

  it("allows only same-origin redirects from managed s3 storage", async () => {
    vi.stubEnv("STORAGE_DRIVER", "s3");
    vi.stubEnv("S3_PUBLIC_BASE", "https://media.example.com/bucket");
    vi.stubEnv("S3_BUCKET", "workbench");
    vi.stubEnv("S3_ACCESS_KEY_ID", "test-key");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "test-secret");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://media.example.com/bucket/avatar.mp4" },
        }),
      )
      .mockResolvedValueOnce(new Response("video"));
    vi.stubGlobal("fetch", fetchMock);

    const response = await openStagedBlob(
      "https://media.example.com/bucket/avatars/job-1/avatar.mp4",
    );

    expect(await response.text()).toBe("video");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops after too many redirects", async () => {
    configureHf();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302 }))
      .mockImplementation(async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://huggingface.co/datasets/owner/staging/next" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(openStagedBlob(HF_URL)).rejects.toThrow(
      "The staged file redirected too many times.",
    );
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });
});

describe("stagedFileExtension", () => {
  it("reads the extension from an s3/hf key with the random suffix appended", () => {
    // stagedKey() appends "-<uuid8>" AFTER the pathname, so the raw
    // extension is ".mov-a1b2c3d4" until the suffix is stripped.
    expect(
      stagedFileExtension("https://cdn.example.com/reels/1712345678-clip.mov-a1b2c3d4")
    ).toBe(".mov");
    expect(
      stagedFileExtension("https://cdn.example.com/reels/1712345678-clip.mp4-a1b2c3d4")
    ).toBe(".mp4");
  });

  it("reads the extension from a blob url with the suffix before it", () => {
    expect(
      stagedFileExtension(
        "https://store.public.blob.vercel-storage.com/reels/1712345678-clip-Xy9.mp4"
      )
    ).toBe(".mp4");
  });

  it("returns an empty extension when there is none", () => {
    expect(stagedFileExtension("https://cdn.example.com/reels/clip-a1b2c3d4")).toBe("");
    expect(stagedFileExtension("https://cdn.example.com/reels/clip.mp4")).toBe(".mp4");
  });

  it("lowercases the extension", () => {
    expect(
      stagedFileExtension("https://cdn.example.com/reels/clip.MOV-a1b2c3d4")
    ).toBe(".mov");
  });
});

describe("stagedFileToTempFile", () => {
  const encoder = new TextEncoder();

  /** A body that yields one chunk, then dies like a dropped connection. */
  function terminatedBody(first: string) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(first));
        // Let the chunk reach the temp file before the stream errors; a
        // synchronous error would discard the queued chunk. 20ms lost the
        // race on loaded CI runners — the write stream was destroyed with
        // the chunk still buffered, the resume restarted from byte 0, and
        // the file ended up as just the second chunk. 500ms is far beyond
        // the usual sub-millisecond flush for a single small chunk.
        setTimeout(() => controller.error(new TypeError("terminated")), 500);
      },
    });
  }

  it("resumes a download that terminates mid-stream", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        new Response(terminatedBody("abc"), {
          status: 200,
          headers: { "content-length": "6" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(encoder.encode("def"), {
          status: 206,
          headers: { "content-length": "3" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await stagedFileToTempFile(RECORDED);
    tempDirs.push(result.workDir);

    expect(await readFile(result.path, "utf8")).toBe("abcdef");
    expect(result.size).toBe(6);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      headers: { Range: "bytes=3-" },
    });
  });

  it("starts over when the store ignores the Range request", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(terminatedBody("abc"), { status: 200 }))
      .mockResolvedValueOnce(new Response(encoder.encode("abcdef"), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await stagedFileToTempFile(RECORDED);
    tempDirs.push(result.workDir);

    expect(await readFile(result.path, "utf8")).toBe("abcdef");
    expect(result.size).toBe(6);
  });

  it("gives up with a clear message after repeated interruptions", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        new Response(terminatedBody("abc"), { status: 200 }),
      ),
    );

    await expect(stagedFileToTempFile(RECORDED)).rejects.toThrow(
      "The staged file download was interrupted. Please retry.",
    );
  });

  it("does not retry a permanent storage rejection", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(stagedFileToTempFile(RECORDED)).rejects.toThrow(
      "The staged file could not be read.",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("stageServerFile", () => {
  async function tempFile(contents = "video") {
    const dir = await mkdtemp(path.join(os.tmpdir(), "stage-server-test-"));
    tempDirs.push(dir);
    const file = path.join(dir, "avatar.mp4");
    await writeFile(file, contents);
    return file;
  }

  it("streams a server file to Blob with a unique key and the supplied limits", async () => {
    const file = await tempFile();
    const controller = new AbortController();
    putMock.mockImplementation(
      async (key: string, stream: AsyncIterable<Buffer>) => {
        let size = 0;
        for await (const chunk of stream) size += chunk.byteLength;
        expect(size).toBe(5);
        return { url: `${STORE}/${key}`, pathname: key };
      },
    );

    const result = await stageServerFile(
      "avatars/ws-1/job-1/avatar.mp4",
      file,
      "video/mp4",
      1024,
      controller.signal,
    );

    const [key, stream, options] = putMock.mock.calls[0];
    expect(key).toMatch(/^avatars\/ws-1\/job-1\/avatar-[0-9a-f]{8}\.mp4$/);
    expect(stream).toBeDefined();
    expect(options).toEqual({
      access: "public",
      contentType: "video/mp4",
      addRandomSuffix: false,
      multipart: true,
      abortSignal: controller.signal,
    });
    expect(result).toEqual({
      url: `${STORE}/${key}`,
      pathname: key,
      contentType: "video/mp4",
    });
  });

  it("hands the abort signal to the s3 client instead of the command input", async () => {
    vi.stubEnv("STORAGE_DRIVER", "s3");
    vi.stubEnv("S3_BUCKET", "workbench");
    vi.stubEnv("S3_ACCESS_KEY_ID", "test-key");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "test-secret");
    vi.stubEnv("S3_PUBLIC_BASE", "https://media.example.com");
    const file = await tempFile();
    const controller = new AbortController();

    const result = await stageServerFile(
      "avatars/ws-1/job-1/avatar.mp4",
      file,
      "video/mp4",
      1024,
      controller.signal,
    );

    const [command, options] = s3SendMock.mock.calls[0];
    // The SDK ignores a signal inside the command input, so a cancelled
    // upload would keep streaming the whole file.
    expect(command.input).not.toHaveProperty("abortSignal");
    expect(options).toEqual({ abortSignal: controller.signal });
    expect(result.url).toMatch(
      /^https:\/\/media\.example\.com\/avatars\/ws-1\/job-1\/avatar-[0-9a-f]{8}\.mp4$/,
    );
  });

  it("stages an s3 upload without an abort signal when none is given", async () => {
    vi.stubEnv("STORAGE_DRIVER", "s3");
    vi.stubEnv("S3_BUCKET", "workbench");
    vi.stubEnv("S3_ACCESS_KEY_ID", "test-key");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "test-secret");
    vi.stubEnv("S3_PUBLIC_BASE", "https://media.example.com");
    const file = await tempFile();

    await stageServerFile("avatars/ws-1/job-1/avatar.mp4", file, "video/mp4");

    const [, options] = s3SendMock.mock.calls[0];
    expect(options).toBeUndefined();
  });

  it.each([
    "../avatar.mp4",
    "/avatar.mp4",
    "avatars//avatar.mp4",
    "avatars/avatar clip.mp4",
  ])("rejects an invalid staging path before upload: %s", async (pathname) => {
    await expect(
      stageServerFile(pathname, "/missing/avatar.mp4", "video/mp4"),
    ).rejects.toThrow("The staged upload path is invalid.");
    expect(putMock).not.toHaveBeenCalled();
  });

  it("rejects empty and oversized files before upload", async () => {
    const empty = await tempFile("");
    const oversized = await tempFile("large");

    await expect(
      stageServerFile("avatars/empty.mp4", empty, "video/mp4"),
    ).rejects.toThrow("The staged upload has an invalid file size.");
    await expect(
      stageServerFile("avatars/large.mp4", oversized, "video/mp4", 2),
    ).rejects.toThrow("The staged upload has an invalid file size.");
    expect(putMock).not.toHaveBeenCalled();
  });

  it("rejects a directory instead of a file", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "stage-server-test-"));
    tempDirs.push(dir);

    await expect(
      stageServerFile("avatars/directory.mp4", dir, "video/mp4"),
    ).rejects.toThrow("The staged upload has an invalid file size.");
    expect(putMock).not.toHaveBeenCalled();
  });

  it("classifies a suspended Blob store as a non-retryable storage failure", async () => {
    const file = await tempFile();
    const suspended = new Error("This store has been suspended.");
    suspended.name = "BlobStoreSuspendedError";
    putMock.mockRejectedValue(suspended);

    const error = await stageServerFile(
      "avatars/ws-1/job-1/avatar.mp4",
      file,
      "video/mp4",
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StorageStageError);
    expect(error).toMatchObject({ retryable: false });
    expect((error as Error).message).toMatch(/suspended/i);
  });

  it("classifies transient Blob failures as retryable storage failures", async () => {
    const file = await tempFile();
    putMock.mockRejectedValue(new Error("fetch failed"));

    const error = await stageServerFile(
      "avatars/ws-1/job-1/avatar.mp4",
      file,
      "video/mp4",
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StorageStageError);
    expect(error).toMatchObject({ retryable: true });
    expect((error as Error).message).toMatch(/could not be saved to storage/i);
  });
});

describe("local storage driver", () => {
  let localRoot: string;

  beforeEach(async () => {
    vi.stubEnv("STORAGE_DRIVER", "local");
    vi.stubEnv("NEXT_PUBLIC_STORAGE_DRIVER", "local");
    localRoot = await mkdtemp(path.join(os.tmpdir(), "ph-local-storage-"));
    tempDirs.push(localRoot);
    vi.stubEnv("LOCAL_STORAGE_DIR", localRoot);
  });

  async function sourceFile(contents = "video-bytes") {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ph-local-src-"));
    tempDirs.push(dir);
    const file = path.join(dir, "avatar.mp4");
    await writeFile(file, contents);
    return file;
  }

  it("stages a server file under the local root and reads it back by url", async () => {
    const file = await sourceFile();

    const result = await stageServerFile(
      "avatars/ws-1/job-1/avatar.mp4",
      file,
      "video/mp4",
      1024,
    );

    expect(result.url).toMatch(
      /^local-staged:\/\/avatars\/ws-1\/job-1\/avatar-[0-9a-f]{8}\.mp4$/,
    );
    const key = result.url.slice("local-staged://".length);
    expect(await readFile(path.join(localRoot, key), "utf8")).toBe(
      "video-bytes",
    );
    const response = await openStagedBlob(result.url);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("video-bytes");
    expect(stagedFileExtension(result.url)).toBe(".mp4");
  });

  it("stages a browser File with the staged-key suffix and reads it back", async () => {
    const file = new File(["photo-bytes"], "photo.jpg", {
      type: "image/jpeg",
    });

    const url = await stageLocalFile("photos/photo.jpg", file);

    expect(url).toMatch(/^local-staged:\/\/photos\/photo\.jpg-[0-9a-f]{8}$/);
    const response = await openStagedBlob(url);
    expect(await response.text()).toBe("photo-bytes");
    expect(stagedFileExtension(url)).toBe(".jpg");
  });

  it("honours closed, open-ended, and suffix ranges with 206 semantics", async () => {
    const file = await sourceFile("abcdefgh");
    const { url } = await stageServerFile(
      "avatars/ws-1/job-1/avatar.mp4",
      file,
      "video/mp4",
      1024,
    );

    const closed = await openStagedBlob(url, { range: "bytes=2-4" });
    expect(closed.status).toBe(206);
    expect(closed.headers.get("content-range")).toBe("bytes 2-4/8");
    expect(closed.headers.get("content-length")).toBe("3");
    expect(await closed.text()).toBe("cde");

    const open = await openStagedBlob(url, { range: "bytes=5-" });
    expect(open.status).toBe(206);
    expect(open.headers.get("content-range")).toBe("bytes 5-7/8");
    expect(await open.text()).toBe("fgh");

    const suffix = await openStagedBlob(url, { range: "bytes=-3" });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get("content-range")).toBe("bytes 5-7/8");
    expect(await suffix.text()).toBe("fgh");
  });

  it("rejects unsatisfiable ranges like the fetch-backed drivers", async () => {
    const file = await sourceFile("abc");
    const { url } = await stageServerFile(
      "avatars/ws-1/job-1/avatar.mp4",
      file,
      "video/mp4",
      1024,
    );

    await expect(
      openStagedBlob(url, { range: "bytes=99-" }),
    ).rejects.toThrow("The staged file could not be read.");
  });

  it("reports missing local files as not existing", async () => {
    const url = "local-staged://avatars/ws-1/job-1/avatar-1234abcd.mp4";

    await expect(assertStagedBlob(url)).rejects.toThrow(/does not exist/);
    await expect(openStagedBlob(url)).rejects.toThrow(/does not exist/);
  });

  it("accepts only well-formed local urls as managed staged urls", () => {
    expect(
      isManagedStagedUrl("local-staged://avatars/ws-1/job-1/avatar-1234abcd.mp4"),
    ).toBe(true);
    expect(isManagedStagedUrl("local-staged://../secret.txt")).toBe(false);
    expect(isManagedStagedUrl("local-staged://avatars/../../secret.txt")).toBe(
      false,
    );
    expect(isManagedStagedUrl("local-staged:///etc/passwd")).toBe(false);
    expect(isManagedStagedUrl("local-staged://avatars/%2e%2e/secret.txt")).toBe(
      false,
    );
    expect(
      isManagedStagedUrl(
        "https://store.public.blob.vercel-storage.com/avatars/job-1/avatar.mp4",
      ),
    ).toBe(false);
  });

  it("refuses traversal urls before touching the filesystem", async () => {
    await expect(
      openStagedBlob("local-staged://../secret.txt"),
    ).rejects.toThrow("The staged URL does not belong to this app.");
    await expect(
      openStagedBlob("local-staged://avatars/%2e%2e/%2e%2e/etc/passwd"),
    ).rejects.toThrow("The staged URL does not belong to this app.");
  });

  it("deletes local files and ignores missing ones", async () => {
    const file = await sourceFile();
    const { url } = await stageServerFile(
      "avatars/ws-1/job-1/avatar.mp4",
      file,
      "video/mp4",
      1024,
    );
    const key = url.slice("local-staged://".length);
    const onDisk = path.join(localRoot, key);
    expect((await stat(onDisk)).isFile()).toBe(true);

    await deleteStagedBlobs([url]);
    await expect(stat(onDisk)).rejects.toThrow();

    await expect(
      deleteStagedBlobs(["local-staged://avatars/ws-1/job-1/gone-1234abcd.mp4"]),
    ).resolves.toBeUndefined();
  });

  it("copies local files to a temp file for publishing", async () => {
    const file = await sourceFile("publish-me");
    const { url } = await stageServerFile(
      "avatars/ws-1/job-1/avatar.mp4",
      file,
      "video/mp4",
      1024,
    );

    const result = await stagedFileToTempFile(url);
    tempDirs.push(result.workDir);

    expect(result.size).toBe(10);
    expect(path.basename(result.path)).toBe("video.mp4");
    expect(await readFile(result.path, "utf8")).toBe("publish-me");
  });

  it("stages an exact local path without a random suffix", async () => {
    const file = await sourceFile("exact-bytes");

    const result = await stageLocalPath(
      "downloads/ws-1/job-1/attempt-2/clip.mp4",
      file,
    );

    expect(result).toEqual({
      url: "local-staged://downloads/ws-1/job-1/attempt-2/clip.mp4",
      pathname: "downloads/ws-1/job-1/attempt-2/clip.mp4",
    });
    expect(
      await readFile(
        path.join(localRoot, "downloads/ws-1/job-1/attempt-2/clip.mp4"),
        "utf8",
      ),
    ).toBe("exact-bytes");
    await expect(stageLocalPath("../evil.mp4", file)).rejects.toThrow(
      "The staged upload path is invalid.",
    );
  });

  it("lists local files under a folder prefix", async () => {
    const file = await sourceFile("x");
    await stageLocalPath("downloads/ws-1/job-1/attempt-1/old.mp4", file);
    await stageLocalPath("downloads/ws-1/job-1/attempt-2/new.mp4", file);
    await stageLocalPath("downloads/ws-1/job-2/attempt-1/other.mp4", file);

    const entries = await listLocalStagedFiles("downloads/ws-1/job-1/");

    expect(entries).toEqual([
      {
        url: "local-staged://downloads/ws-1/job-1/attempt-1/old.mp4",
        pathname: "downloads/ws-1/job-1/attempt-1/old.mp4",
      },
      {
        url: "local-staged://downloads/ws-1/job-1/attempt-2/new.mp4",
        pathname: "downloads/ws-1/job-1/attempt-2/new.mp4",
      },
    ]);
  });

  it("reads extensions from single-segment local keys", () => {
    expect(stagedFileExtension("local-staged://photo.jpg-abcd1234")).toBe(".jpg");
    expect(stagedFileExtension("local-staged://clip.mp4-1234abcd")).toBe(".mp4");
    expect(
      stagedFileExtension("local-staged://avatars/ws-1/job-1/avatar-ab12cd34.webm"),
    ).toBe(".webm");
  });

  it("deletes every local file in a download job folder", async () => {
    const file = await sourceFile("victim");
    const oldUpload = await stageLocalPath(
      "downloads/ws-1/job-1/attempt-1/old.mp4",
      file,
    );
    await stageLocalPath("downloads/ws-1/job-1/attempt-1/extra.mp4", file);
    const otherJob = await stageLocalPath(
      "downloads/ws-1/job-2/attempt-1/keep.mp4",
      file,
    );

    await deleteStagedBlobsInFolder([oldUpload.url]);

    await expect(
      stat(path.join(localRoot, "downloads/ws-1/job-1/attempt-1/old.mp4")),
    ).rejects.toThrow();
    await expect(
      stat(path.join(localRoot, "downloads/ws-1/job-1/attempt-1/extra.mp4")),
    ).rejects.toThrow();
    expect(
      (
        await stat(
          path.join(localRoot, "downloads/ws-1/job-2/attempt-1/keep.mp4"),
        )
      ).isFile(),
    ).toBe(true);
    expect(otherJob.url).toContain("job-2");
  });

  it("refuses a traversal pathname in stageLocalFile", async () => {
    const file = new File(["x"], "x.jpg", { type: "image/jpeg" });

    await expect(stageLocalFile("../evil.jpg", file)).rejects.toThrow();
    await expect(stat(path.join(localRoot, "..", "evil.jpg"))).rejects.toThrow();
  });
});

describe("deleteStagedBlobsInFolder", () => {
  it("deletes every blob that sits in the folder of the given url", async () => {
    listMock.mockResolvedValue({
      blobs: [
        { url: RECORDED, pathname: "downloads/ws-1/job-1/clip.mp4" },
        { url: SUPERSEDED, pathname: "downloads/ws-1/job-1/clip 2.mp4" },
      ],
      hasMore: false,
    });

    await deleteStagedBlobsInFolder([RECORDED]);

    expect(listMock).toHaveBeenCalledWith(
      expect.objectContaining({ prefix: "downloads/ws-1/job-1/" })
    );
    expect(delMock).toHaveBeenCalledWith([RECORDED, SUPERSEDED]);
  });

  it("deletes all attempt folders for a completed download", async () => {
    const current = `${STORE}/downloads/ws-1/job-1/attempt-2/clip.mp4`;
    listMock.mockResolvedValue({ blobs: [{ url: SUPERSEDED }, { url: current }], hasMore: false });
    await deleteStagedBlobsInFolder([current]);
    expect(listMock).toHaveBeenCalledWith(expect.objectContaining({ prefix: "downloads/ws-1/job-1/" }));
    expect(delMock).toHaveBeenCalledWith([current, SUPERSEDED]);
  });

  it("still deletes the recorded file when the folder cannot be listed", async () => {
    listMock.mockRejectedValue(new Error("the store is unreachable"));

    await deleteStagedBlobsInFolder([RECORDED]);

    expect(delMock).toHaveBeenCalledWith([RECORDED]);
  });

  it("does nothing without urls", async () => {
    await deleteStagedBlobsInFolder([]);

    expect(listMock).not.toHaveBeenCalled();
    expect(delMock).not.toHaveBeenCalled();
  });
});

describe("sweepOrphanedUploads", () => {
  it("deletes the urls the sweep returned", async () => {
    sqlMock.mockResolvedValue([{ url: RECORDED }, { url: SUPERSEDED }]);
    delMock.mockResolvedValue(undefined);

    await expect(sweepOrphanedUploads()).resolves.toBe(2);
    expect(delMock).toHaveBeenCalledWith([RECORDED, SUPERSEDED]);
  });

  it("keeps a referenced upload even when an image_urls array holds a JSON null", async () => {
    // jsonb_array_elements_text yields SQL NULL for a JSON null entry. In a
    // NOT IN subquery one NULL row makes every comparison UNKNOWN, so the
    // sweep would delete nothing at all. The guarded query must still
    // identify the orphan.
    sqlMock.mockImplementation(async () => []);

    const deleted = await sweepOrphanedUploads();
    expect(deleted).toBe(0);

    const sweepQuery = sqlMock.mock.calls.find((call) =>
      (call[0] as TemplateStringsArray).join(" ").includes("SELECT url FROM staged_uploads")
    );
    expect(sweepQuery).toBeDefined();
    const text = (sweepQuery![0] as TemplateStringsArray).join(" ");
    // Null array entries are filtered before the reference set is built.
    expect(text).not.toContain("NOT IN");
    expect(text).toContain("NOT EXISTS");
  });

  it("returns zero and logs when the sweep query fails", async () => {
    sqlMock.mockRejectedValue(new Error("db down"));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(sweepOrphanedUploads()).resolves.toBe(0);
    expect(delMock).not.toHaveBeenCalled();
    // A silently failing sweep (e.g. missing staged_uploads table) let
    // orphans accumulate forever with no signal anywhere.
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('"event":"failed"'),
    );
    errorSpy.mockRestore();
  });

  it("never deletes uploads referenced by avatar caption jobs", async () => {
    sqlMock.mockImplementation(async () => []);

    await sweepOrphanedUploads();

    const sweepQuery = sqlMock.mock.calls.find((call) =>
      (call[0] as TemplateStringsArray).join(" ").includes("SELECT url FROM staged_uploads")
    );
    expect(sweepQuery).toBeDefined();
    const text = (sweepQuery![0] as TemplateStringsArray).join(" ");
    expect(text).toContain("avatar_caption_jobs");
  });
});

describe("getStagedStorageReport", () => {
  async function seedLocalFiles() {
    const root = await mkdtemp(path.join(os.tmpdir(), "ph-local-usage-"));
    tempDirs.push(root);
    vi.stubEnv("LOCAL_STORAGE_DIR", root);
    await mkdir(path.join(root, "compose"), { recursive: true });
    await mkdir(path.join(root, "avatars", "job-1"), { recursive: true });
    await writeFile(path.join(root, "compose", "a.mp4"), Buffer.alloc(100));
    await writeFile(path.join(root, "compose", "b.mp4"), Buffer.alloc(50));
    await writeFile(path.join(root, "avatars", "job-1", "c.webm"), Buffer.alloc(25));
    return root;
  }

  function mockReportQueries(tracked: number, orphans: string[]) {
    sqlMock.mockImplementation(
      async (strings: TemplateStringsArray) => {
        const text = strings.join(" ");
        if (text.includes("count(*)")) return [{ count: tracked }];
        if (text.includes("SELECT url FROM staged_uploads")) {
          return orphans.map((url) => ({ url }));
        }
        return [];
      },
    );
  }

  it("reports local usage by area and reclaimable bytes for orphans", async () => {
    vi.stubEnv("STORAGE_DRIVER", "local");
    vi.stubEnv("NEXT_PUBLIC_STORAGE_DRIVER", "local");
    await seedLocalFiles();
    mockReportQueries(3, ["local-staged://compose/a.mp4"]);

    const report = await getStagedStorageReport();

    expect(report.driver).toBe("local");
    expect(report.totalBytes).toBe(175);
    expect(report.areas).toEqual(
      expect.arrayContaining([
        { name: "compose", bytes: 150 },
        { name: "avatars", bytes: 25 },
      ]),
    );
    expect(report.trackedUploads).toBe(3);
    expect(report.reclaimable).toEqual({ count: 1, bytes: 100 });
  });

  it("reports counts without byte totals for non-local drivers", async () => {
    mockReportQueries(2, ["https://store.example/x.mp4"]);

    const report = await getStagedStorageReport();

    expect(report.driver).toBe("blob");
    expect(report.totalBytes).toBeNull();
    expect(report.areas).toEqual([]);
    expect(report.trackedUploads).toBe(2);
    expect(report.reclaimable).toEqual({ count: 1, bytes: null });
  });
});
