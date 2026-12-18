import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  createMultipartUploader: vi.fn(),
  del: vi.fn(),
  list: vi.fn(),
  uploadPart: vi.fn(),
  complete: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("@vercel/blob", () => ({
  createMultipartUploader: mocks.createMultipartUploader,
  del: mocks.del,
  list: mocks.list,
}));
import { cancelIfRequested, runJob, type ClaimedJob, type Sql } from "./download-worker";

/**
 * Records the options the worker passed to the uploader, so a test can assert
 * the abort signal it received and observe it flipping to aborted.
 */
const lastUploadOptions: { abortSignal?: AbortSignal } = {};

/**
 * Stands in for the SDK's uploader. `uploadPart`/`complete` resolve as the test
 * directs, so an upload can be held open across a cancellation exactly as `put`
 * was. Re-run per test: the per-test overrides below replace the defaults, and
 * this restores them afterwards.
 */
function stubUploader() {
  mocks.uploadPart.mockReset().mockImplementation(async (partNumber: number) => ({
    etag: `etag-${partNumber}`,
    partNumber,
  }));
  mocks.complete.mockReset().mockImplementation(
    async (parts: Array<{ partNumber: number; etag: string }>) => ({
      url: String(parts.at(-1)?.etag ?? ""),
      pathname: "downloads/ws-1/job-1/attempt-1/clip.mp4",
    }),
  );
  mocks.createMultipartUploader.mockReset().mockImplementation(
    async (_pathname: string, options: { abortSignal?: AbortSignal }) => {
      lastUploadOptions.abortSignal = options.abortSignal;
      return {
        key: "k",
        uploadId: "u",
        uploadPart: mocks.uploadPart,
        complete: mocks.complete,
        options,
      };
    },
  );
}

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn(() => {
    this.emit("close", null);
    return true;
  });
}

const job: ClaimedJob = {
  id: "job-1",
  workspace_id: "ws-1",
  platform: "YouTube",
  url: "https://example.com/video",
  quality: "best",
  attemptNumber: 1,
};

function fakeDb(state: { status: string }) {
  return ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?");
    if (query.includes("SELECT status FROM download_jobs")) {
      return Promise.resolve([{ status: state.status }]);
    }
    if (query.includes("SELECT attempts FROM download_jobs")) {
      return Promise.resolve(state.status === "cancelled" ? [] : [{ attempts: 1 }]);
    }
    if (query.includes("SET status = 'done'")) {
      if (state.status === "cancelled") return Promise.resolve([]);
      state.status = "done";
      return Promise.resolve([{ id: job.id }]);
    }
    if (query.includes("SET status = 'failed'")) {
      if (state.status === "cancelled") return Promise.resolve([]);
      state.status = "failed";
      return Promise.resolve([{ id: job.id }]);
    }
    // Progress writes are fenced by the database in production. Model that
    // fence here so a cancellation can never be overwritten by a late write.
    if (query.includes("AND attempts =")) {
      void values;
      return Promise.resolve([]);
    }
    return Promise.resolve([]);
  }) as unknown as Sql;
}

function friendlyProbe() {
  const probe = new FakeChild();
  probe.kill = vi.fn(() => true);
  queueMicrotask(() => {
    probe.stdout.emit(
      "data",
      Buffer.from('{"streams":[{"codec_type":"video","codec_name":"h264","pix_fmt":"yuv420p"}]}'),
    );
    probe.emit("close", 0);
  });
  return probe;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  stubUploader();
});

it("kills yt-dlp and releases the active slot when its job is cancelled", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "worker-cancel-"));
  vi.stubEnv("VIDEO_DOWNLOADER_ROOT", root);
  const state = { status: "downloading" };
  const download = new FakeChild();
  mocks.spawn.mockReturnValue(download);
  const active = new Map();

  try {
    await runJob(fakeDb(state), job, active, () => false);
    expect(active.size).toBe(1);
    state.status = "cancelled";

    await cancelIfRequested(fakeDb(state), job, active);

    expect(download.kill).toHaveBeenCalledWith("SIGTERM");
    expect(active.size).toBe(0);
    expect(state.status).toBe("cancelled");
    expect(mocks.uploadPart).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("aborts an in-flight upload and never publishes a cancelled download", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "worker-cancel-"));
  vi.stubEnv("VIDEO_DOWNLOADER_ROOT", root);
  const dir = path.join(root, "YouTube", job.id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "clip.mp4");
  await writeFile(file, "video");
  const state = { status: "downloading" };
  const download = new FakeChild();
  download.kill = vi.fn(() => true);
  mocks.spawn.mockImplementation((command: string) =>
    command === "ffprobe" ? friendlyProbe() : download,
  );
  let rejectUpload!: (error: Error) => void;
  mocks.uploadPart.mockImplementation(
    async () =>
      new Promise((_resolve, reject) => {
        rejectUpload = reject as (error: Error) => void;
      }),
  );
  const active = new Map();

  try {
    await runJob(fakeDb(state), job, active, () => false);
    download.stdout.emit("data", Buffer.from(`${file}\n`));
    download.emit("close", 0);
    await vi.waitFor(() => expect(mocks.uploadPart).toHaveBeenCalled());

    state.status = "cancelled";
    await cancelIfRequested(fakeDb(state), job, active);
    // The worker hands its upload controller's signal to the uploader, so the
    // in-flight part observes the cancellation directly.
    expect(lastUploadOptions.abortSignal?.aborted).toBe(true);
    rejectUpload(new Error("Upload aborted"));
    await vi.waitFor(() => expect(active.size).toBe(0));

    expect(state.status).toBe("cancelled");
    expect(mocks.del).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("removes a late upload that finishes after cancellation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "worker-cancel-"));
  vi.stubEnv("VIDEO_DOWNLOADER_ROOT", root);
  const dir = path.join(root, "YouTube", job.id);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "clip.mp4");
  await writeFile(file, "video");
  const state = { status: "downloading" };
  const download = new FakeChild();
  download.kill = vi.fn(() => true);
  mocks.spawn.mockImplementation((command: string) =>
    command === "ffprobe" ? friendlyProbe() : download,
  );
  const lateUrl = "https://store.public.blob.vercel-storage.com/downloads/ws-1/job-1/attempt-1/clip.mp4";
  let resolveUpload!: (blob: { url: string; pathname: string }) => void;
  mocks.complete.mockImplementation(
    () => new Promise<{ url: string; pathname: string }>((resolve) => { resolveUpload = resolve; }),
  );
  const active = new Map();

  try {
    await runJob(fakeDb(state), job, active, () => false);
    download.stdout.emit("data", Buffer.from(`${file}\n`));
    download.emit("close", 0);
    await vi.waitFor(() => expect(mocks.complete).toHaveBeenCalled());

    state.status = "cancelled";
    await cancelIfRequested(fakeDb(state), job, active);
    resolveUpload({ url: lateUrl, pathname: "downloads/ws-1/job-1/attempt-1/clip.mp4" });
    await vi.waitFor(() => expect(mocks.del).toHaveBeenCalledWith([lateUrl]));

    expect(state.status).toBe("cancelled");
    expect(mocks.del).toHaveBeenCalledWith([lateUrl]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
