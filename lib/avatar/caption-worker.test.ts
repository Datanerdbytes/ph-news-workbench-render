import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AvatarCaptionJobRow } from "./caption-jobs";
import type { AvatarJobRow } from "./jobs";

const {
  synthesizeMock,
  stagedFileMock,
  stageServerFileMock,
  deleteStagedBlobsMock,
  launchMock,
  buildSyncMock,
  spawnMock,
  getCaptionMock,
  heartbeatMock,
  updateProgressMock,
  completeMock,
  failMock,
  getAvatarJobMock,
} = vi.hoisted(() => ({
  synthesizeMock: vi.fn(),
  stagedFileMock: vi.fn(),
  stageServerFileMock: vi.fn(),
  deleteStagedBlobsMock: vi.fn(),
  launchMock: vi.fn(),
  buildSyncMock: vi.fn(),
  spawnMock: vi.fn(),
  getCaptionMock: vi.fn(),
  heartbeatMock: vi.fn(),
  updateProgressMock: vi.fn(),
  completeMock: vi.fn(),
  failMock: vi.fn(),
  getAvatarJobMock: vi.fn(),
}));

vi.mock("@/lib/tts/synthesize", () => ({
  synthesizeWorkspaceSpeech: synthesizeMock,
}));
vi.mock("@/lib/storage", () => ({
  stagedFileToTempFile: stagedFileMock,
  stageServerFile: stageServerFileMock,
  deleteStagedBlobs: deleteStagedBlobsMock,
}));
vi.mock("./caption-queue", () => ({
  getAvatarCaptionJob: getCaptionMock,
  heartbeatAvatarCaptionJob: heartbeatMock,
  updateAvatarCaptionProgress: updateProgressMock,
  completeAvatarCaptionJob: completeMock,
  failAvatarCaptionJob: failMock,
}));
vi.mock("./queue", () => ({
  getAvatarJob: getAvatarJobMock,
}));
vi.mock("@playwright/test", () => ({
  chromium: { launch: launchMock },
}));
vi.mock("esbuild", () => ({
  buildSync: buildSyncMock,
}));
vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

import { StorageStageError } from "@/lib/storage-stage-error";
import { processAvatarCaptionJob } from "./caption-worker";

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdinBytes = 0;
  kill = vi.fn(() => {
    queueMicrotask(() => this.emit("close", -1));
    return true;
  });
  constructor(
    public cmd: string,
    public args: string[],
  ) {
    super();
    this.stdin.on("data", (chunk: Buffer) => {
      this.stdinBytes += chunk.length;
    });
    if (cmd === "ffprobe") {
      const isDuration = args.includes("format=duration");
      queueMicrotask(() => {
        this.stdout.write(
          isDuration
            ? JSON.stringify({ format: { duration: "2" } })
            : JSON.stringify({ streams: [{ width: 640, height: 360 }] }),
        );
        this.emit("close", 0);
      });
    } else if (cmd === "ffmpeg" && args.includes("s16le")) {
      // Audio-decode spawn for subtitle alignment: emit a short tone then close.
      queueMicrotask(() => {
        this.stdout.write(Buffer.alloc(8000 * 2));
        this.emit("close", 0);
      });
    } else if (cmd === "ffmpeg") {
      this.stdin.on("finish", () => {
        const out = args[args.length - 1];
        fs.writeFileSync(out, Buffer.alloc(123));
        this.stdout.write(
          "out_time=00:00:01.000000\nprogress=continue\nout_time=00:00:02.000000\nprogress=end\n",
        );
        queueMicrotask(() => this.emit("close", 0));
      });
    }
  }
}

const captionRow = (
  overrides: Partial<AvatarCaptionJobRow> = {},
): AvatarCaptionJobRow => ({
  id: "cap-1",
  workspace_id: "ws-1",
  user_id: "user-1",
  avatar_job_id: "avatar-1",
  caption_style_id: "bounce",
  caption_font_scale: 1,
  status: "running",
  progress: 0.02,
  status_message: "Preparing caption render…",
  blob_url: null,
  file_size: null,
  duration_seconds: null,
  error: null,
  worker_id: "worker-1",
  attempts: 1,
  cancel_requested: false,
  created_at: "2026-12-15T10:00:00.000Z",
  updated_at: "2026-12-15T10:00:00.000Z",
  ...overrides,
});

const avatarRow = (overrides: Partial<AvatarJobRow> = {}): AvatarJobRow => ({
  id: "avatar-1",
  workspace_id: "ws-1",
  user_id: "user-1",
  avatar_id: "meg-formal",
  avatar_kind: "video",
  avatar_style: "formal",
  voice_id: "en-US-Adam:DragonHDLatestNeural",
  speed: 1,
  text: "Hello world",
  characters: 11,
  estimated_seconds: 3,
  provider_synthesis_id: "avatar-1",
  status: "completed",
  progress: 1,
  status_message: "Avatar video is ready.",
  blob_url: "https://store.test/avatar.webm",
  output_format: "webm",
  has_alpha: true,
  file_size: 3_000_000,
  duration_seconds: 2,
  error: null,
  worker_id: null,
  attempts: 1,
  cancel_requested: false,
  publish_state: "ready",
  created_at: "2026-12-15T10:00:00.000Z",
  updated_at: "2026-12-15T10:00:00.000Z",
  ...overrides,
});

let fakePage: {
  goto: ReturnType<typeof vi.fn>;
  waitForFunction: ReturnType<typeof vi.fn>;
  evaluate: ReturnType<typeof vi.fn>;
};
let browserClose: ReturnType<typeof vi.fn>;
let fakeChildren: FakeChild[];

beforeEach(() => {
  vi.clearAllMocks();
  fakeChildren = [];
  process.env.CAPTION_CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

  getCaptionMock.mockResolvedValue(captionRow());
  heartbeatMock.mockResolvedValue(true);
  updateProgressMock.mockResolvedValue(true);
  completeMock.mockResolvedValue(true);
  failMock.mockResolvedValue("failed");
  getAvatarJobMock.mockResolvedValue(avatarRow());

  synthesizeMock.mockResolvedValue({
    audio: new ArrayBuffer(8),
    voiceId: "en-US-Adam:DragonHDLatestNeural",
    characters: 11,
    wordBoundaries: [
      { text: "Hello", offsetMs: 0, durationMs: 400 },
      { text: "world", offsetMs: 500, durationMs: 400 },
    ],
  });

  stagedFileMock.mockImplementation(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cap-src-"));
    const file = path.join(dir, "video.webm");
    fs.writeFileSync(
      file,
      Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(100)]),
    );
    return { workDir: dir, path: file, size: 104 };
  });
  stageServerFileMock.mockResolvedValue({
    url: "https://store.test/caption.webm",
    pathname: "caption.webm",
    contentType: "video/webm",
  });
  deleteStagedBlobsMock.mockResolvedValue(undefined);

  buildSyncMock.mockImplementation((opts: { outfile: string }) => {
    fs.writeFileSync(
      opts.outfile,
      "window.__drawCaptionedAvatarFrame = function() {};",
    );
  });

  fakePage = {
    goto: vi.fn(async () => {}),
    waitForFunction: vi.fn(async () => {}),
    evaluate: vi.fn(async (_fn: unknown, arg: { times: number[] }) =>
      arg.times.map(() => Buffer.from("png-bytes").toString("base64")),
    ),
  };
  browserClose = vi.fn(async () => {});
  launchMock.mockResolvedValue({
    newPage: async () => fakePage,
    close: browserClose,
  });

  spawnMock.mockImplementation((cmd: string, args: string[]) => {
    const child = new FakeChild(cmd, args);
    fakeChildren.push(child);
    return child;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.CAPTION_CHROME_PATH;
});

describe("processAvatarCaptionJob", () => {
  it("renders frames, encodes VP9 WebM, stages and completes it", async () => {
    await processAvatarCaptionJob(captionRow());

    expect(synthesizeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Hello world",
        voiceId: "en-US-Adam:DragonHDLatestNeural",
        includeWordBoundaries: true,
      }),
    );
    // 2s at 30fps = 60 frames in 4 batches of 15
    expect(fakePage.evaluate).toHaveBeenCalledTimes(4);
    const ffmpegChild = fakeChildren.find((c) => c.cmd === "ffmpeg" && c.args.includes("image2pipe"))!;
    expect(ffmpegChild.stdinBytes).toBe(60 * "png-bytes".length);
    expect(ffmpegChild.args.join(" ")).toContain("libvpx-vp9");
    expect(ffmpegChild.args.join(" ")).not.toContain("prores_ks");
    expect(stageServerFileMock).toHaveBeenCalledWith(
      "avatars/ws-1/avatar-1/captions/cap-1.webm",
      expect.stringContaining("output.webm"),
      "video/webm",
      expect.any(Number),
    );
    expect(completeMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cap-1" }),
      expect.objectContaining({
        blobUrl: "https://store.test/caption.webm",
        fileSize: 123,
        durationSeconds: 2,
      }),
    );
    expect(failMock).not.toHaveBeenCalled();
    expect(browserClose).toHaveBeenCalled();
  });

  it("encodes ProRes MOV when the job's output format is mov", async () => {
    await processAvatarCaptionJob(captionRow({ output_format: "mov" }));

    const ffmpegChild = fakeChildren.find((c) => c.cmd === "ffmpeg" && c.args.includes("image2pipe"))!;
    expect(ffmpegChild.args.join(" ")).toContain("prores_ks");
    expect(ffmpegChild.args.join(" ")).toContain("yuva444p10le");
    expect(stageServerFileMock).toHaveBeenCalledWith(
      "avatars/ws-1/avatar-1/captions/cap-1.mov",
      expect.stringContaining("output.mov"),
      "video/quicktime",
      expect.any(Number),
    );
    expect(failMock).not.toHaveBeenCalled();
  });

  it("passes the job's caption font scale to the frame renderer", async () => {
    await processAvatarCaptionJob(captionRow({ caption_font_scale: 1.5 }));
    const arg = (fakePage.evaluate.mock.calls[0] as unknown[])[1] as {
      fontScale?: number;
    };
    expect(arg.fontScale).toBe(1.5);
    expect(failMock).not.toHaveBeenCalled();
  });

  it("fails non-retryably with the storage message when saving is suspended", async () => {
    const message =
      "The file could not be saved to storage because the storage store is suspended. Check the storage quota/billing in the provider dashboard, free up space if needed, then try again.";
    stageServerFileMock.mockRejectedValue(
      new StorageStageError(message, false),
    );

    await processAvatarCaptionJob(captionRow());

    expect(failMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cap-1" }),
      { message, retryable: false },
    );
    expect(completeMock).not.toHaveBeenCalled();
  });

  it("fails non-retryably when the voice returns no word timings", async () => {
    synthesizeMock.mockResolvedValue({
      audio: new ArrayBuffer(8),
      voiceId: "en-US-Adam:DragonHDLatestNeural",
      characters: 11,
      wordBoundaries: [],
    });
    await processAvatarCaptionJob(captionRow());
    expect(failMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cap-1" }),
      expect.objectContaining({ retryable: false }),
    );
    expect(launchMock).not.toHaveBeenCalled();
    expect(completeMock).not.toHaveBeenCalled();
  });

  it("fails non-retryably for opaque avatars before fetching timings", async () => {
    getAvatarJobMock.mockResolvedValue(
      avatarRow({ has_alpha: false, output_format: "mp4" }),
    );
    await processAvatarCaptionJob(captionRow());
    expect(failMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cap-1" }),
      expect.objectContaining({ retryable: false }),
    );
    expect(synthesizeMock).not.toHaveBeenCalled();
  });

  it("aborts cleanly when cancellation lands mid-render", async () => {
    let calls = 0;
    getCaptionMock.mockImplementation(async () => {
      calls += 1;
      // initial stillOwned + first batch stillOwned pass; second batch sees cancel
      return calls <= 2
        ? captionRow()
        : { ...captionRow(), cancel_requested: true };
    });
    await processAvatarCaptionJob(captionRow());
    expect(failMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cap-1" }),
      expect.objectContaining({ retryable: false }),
    );
    const failure = failMock.mock.calls[0][1] as { message: string };
    expect(failure.message).toMatch(/cancelled/i);
    expect(completeMock).not.toHaveBeenCalled();
    expect(browserClose).toHaveBeenCalled();
  });

  it("fails non-retryably when Chromium is unavailable", async () => {
    launchMock.mockRejectedValue(new Error("Executable doesn't exist"));
    await processAvatarCaptionJob(captionRow());
    expect(failMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cap-1" }),
      expect.objectContaining({
        retryable: false,
        message: expect.stringContaining("Chromium not found"),
      }),
    );
    expect(completeMock).not.toHaveBeenCalled();
  });
});
