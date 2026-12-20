import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, open, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import {
  buildNarrationCaptionCues,
  normalizeCaptionFontScale,
} from "@/lib/narration-captions";
import { parseFfmpegOutTimeSeconds, probeVideoDurationSeconds } from "@/lib/reels/media";
import {
  deleteStagedBlobs,
  stageServerFile,
  stagedFileToTempFile,
} from "@/lib/storage";
import { StorageStageError } from "@/lib/storage-stage-error";
import { synthesizeWorkspaceSpeech } from "@/lib/tts/synthesize";
import { TtsError } from "@/lib/tts/shared";
import type { TtsWordBoundary } from "@/lib/tts/boundaries";
import type { NarrationCaptionCue } from "@/lib/narration-captions";
import type { AvatarCaptionJobRow } from "./caption-jobs";
import {
  completeAvatarCaptionJob,
  failAvatarCaptionJob,
  getAvatarCaptionJob,
  heartbeatAvatarCaptionJob,
  updateAvatarCaptionProgress,
} from "./caption-queue";
import {
  alignWordBoundariesToSilences,
  detectSilences,
} from "./caption-alignment";
import { MAX_AVATAR_OUTPUT_BYTES } from "./config";
import { getAvatarJob } from "./queue";
import { hasAvatarHeader } from "./output";

const FPS = 30;
const FRAME_BATCH = 15;
const HEARTBEAT_MS = 30_000;
const MAX_CAPTION_SECONDS = 600;
// VP9 output is bounded by CRF, so this is a sanity ceiling far above any
// legitimate render (the old ProRes 4444 encode blew through 2 GB on a
// ~1-minute avatar and every job failed at staging).
const MAX_CAPTION_OUTPUT_BYTES = 1024 * 1024 * 1024;
/** ProRes 4444 has no bitrate control (~150 Mbps at 1080p30): a 10-minute
 * render is ~11 GB, so the MOV cap is sized to the duration limit. */
const MAX_CAPTION_MOV_OUTPUT_BYTES = 12 * 1024 * 1024 * 1024;
const CANCELLED_MESSAGE = "Caption render cancelled.";

class CaptionRenderError extends Error {
  constructor(
    message: string,
    public readonly retryable = true,
  ) {
    super(message);
    this.name = "CaptionRenderError";
  }
}

function safeCaptionError(error: unknown): {
  message: string;
  retryable: boolean;
} {
  if (error instanceof CaptionRenderError) {
    return { message: error.message, retryable: error.retryable };
  }
  if (error instanceof TtsError) {
    return {
      message: error.message,
      retryable: error.status === 429 || error.status >= 500,
    };
  }
  if (error instanceof StorageStageError) {
    return { message: error.message, retryable: error.retryable };
  }
  return {
    message: "The captioned video could not be rendered. Please try again.",
    retryable: true,
  };
}

async function stillOwned(
  job: AvatarCaptionJobRow,
): Promise<AvatarCaptionJobRow | null> {
  const current = await getAvatarCaptionJob(job.id, job.workspace_id);
  if (
    !current ||
    current.worker_id !== job.worker_id ||
    current.attempts !== job.attempts ||
    current.status !== "running"
  ) {
    return null;
  }
  return current;
}

// --- Headless-Chromium frame rendering -------------------------------------

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

let renderBundlePromise: Promise<string> | null = null;

async function ensureRenderBundle(): Promise<string> {
  renderBundlePromise ??= (async () => {
    const { buildSync } = await import("esbuild");
    const dir = await mkdtemp(path.join(os.tmpdir(), "ph-caption-bundle-"));
    const outfile = path.join(dir, "bundle.js");
    buildSync({
      entryPoints: [path.join(REPO_ROOT, "lib/avatar/caption-render-entry.ts")],
      bundle: true,
      platform: "browser",
      format: "iife",
      outfile,
      alias: { "@": REPO_ROOT },
      logLevel: "silent",
    });
    return outfile;
  })();
  return renderBundlePromise;
}

function resolveChromiumExecutable(): string | undefined {
  const configured = process.env.CAPTION_CHROME_PATH?.trim();
  if (configured) return configured;
  const chromeApp =
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  return existsSync(chromeApp) ? chromeApp : undefined;
}

type RenderBatchArgs = {
  times: number[];
  cues: NarrationCaptionCue[];
  styleId: string;
  fontScale: number;
  width: number;
  height: number;
};

type CaptionRenderPage = {
  evaluate: (
    fn: (args: RenderBatchArgs) => Promise<string[]>,
    arg: RenderBatchArgs,
  ) => Promise<string[]>;
};

async function renderFrameBatch(
  page: CaptionRenderPage,
  args: RenderBatchArgs,
): Promise<Buffer[]> {
  // The loop itself lives in the bundled page script (caption-render-entry);
  // this serialized callback must stay a trivial pass-through: tsx wraps
  // inner named functions with a __name helper that does not exist in the
  // page context (observed live as "ReferenceError: __name is not defined").
  const pngBase64 = await page.evaluate(
    (batch) =>
      (
        window as unknown as {
          __renderFrames: (a: RenderBatchArgs) => Promise<string[]>;
        }
      ).__renderFrames(batch),
    args,
  );
  return pngBase64.map((b64) => Buffer.from(b64, "base64"));
}

// --- Native ffmpeg encode (PNG pipe → VP9 WebM with alpha) -----------------
// ProRes 4444 was the original deliverable, but prores_ks has no effective
// bitrate control: 1080p30 runs ~150 Mbps regardless, so a one-minute
// avatar produced >2 GB and failed staging outright. VP9 at CRF 30 keeps
// the alpha channel (alpha_mode=1) at a small fraction of the size.

type CaptionEncode = {
  writePng: (png: Buffer) => Promise<void>;
  finish: () => Promise<void>;
  abort: () => void;
  wasCancelled: () => boolean;
};

function startCaptionEncode(options: {
  sourcePath: string;
  outputPath: string;
  durationSeconds: number;
  /** mov = ProRes 4444 (huge, desktop-editor alpha); webm = compact VP9 alpha. */
  outputFormat: "webm" | "mov";
  onProgress: (ratio: number) => void;
  isCancelled: () => Promise<boolean>;
}): CaptionEncode {
  const isMov = options.outputFormat === "mov";
  const videoArgs = isMov
    ? ["-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le"]
    : [
        "-c:v",
        "libvpx-vp9",
        "-pix_fmt",
        "yuva420p",
        "-crf",
        "30",
        "-b:v",
        "0",
        "-deadline",
        "good",
        "-cpu-used",
        "2",
        "-row-mt",
        "1",
      ];
  const audioArgs = isMov
    ? ["-c:a", "pcm_s16le"]
    : ["-c:a", "libopus", "-b:a", "128k"];
  const child = spawn(
    "ffmpeg",
    [
      "-y",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "-framerate",
      String(FPS),
      "-i",
      "pipe:0",
      "-i",
      options.sourcePath,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0?",
      ...videoArgs,
      ...audioArgs,
      "-progress",
      "pipe:1",
      "-nostats",
      options.outputPath,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );

  let stderrTail = "";
  let cancelled = false;
  let settled = false;
  child.stderr?.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-8192);
  });
  let lineBuffer = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    lineBuffer += chunk.toString();
    const lastNewline = lineBuffer.lastIndexOf("\n");
    if (lastNewline === -1) return;
    const complete = lineBuffer.slice(0, lastNewline + 1);
    lineBuffer = lineBuffer.slice(lastNewline + 1);
    const outTime = parseFfmpegOutTimeSeconds(complete);
    if (outTime === null || options.durationSeconds <= 0) return;
    options.onProgress(Math.min(0.99, outTime / options.durationSeconds));
  });

  const done = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? -1));
  });
  const cancelTimer = setInterval(() => {
    void (async () => {
      if (settled) return;
      if (await options.isCancelled().catch(() => false)) {
        cancelled = true;
        child.kill("SIGKILL");
      }
    })();
  }, 1000);
  cancelTimer.unref?.();

  return {
    wasCancelled: () => cancelled,
    abort: () => {
      cancelled = true;
      child.kill("SIGKILL");
    },
    async writePng(png: Buffer) {
      if (cancelled) throw new CaptionRenderError(CANCELLED_MESSAGE, false);
      if (!child.stdin || child.stdin.destroyed) {
        throw new CaptionRenderError("Caption encoding ended unexpectedly.", true);
      }
      if (!child.stdin.write(png)) {
        await new Promise<void>((resolve) => child.stdin?.once("drain", resolve));
      }
    },
    async finish() {
      try {
        child.stdin?.end();
        let code: number;
        try {
          code = await done;
        } catch (error) {
          if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") {
            throw new CaptionRenderError(
              "Caption encoding is unavailable on this server (ffmpeg not found).",
              false,
            );
          }
          throw error;
        }
        settled = true;
        if (cancelled) throw new CaptionRenderError(CANCELLED_MESSAGE, false);
        if (code !== 0) {
          const detail = stderrTail.trim().split("\n").filter(Boolean).at(-1) ?? "";
          throw new CaptionRenderError(
            `Caption encoding failed${detail ? `: ${detail.slice(0, 160)}` : "."}`,
            true,
          );
        }
      } finally {
        settled = true;
        clearInterval(cancelTimer);
      }
    },
  };
}

/** Decode an audio file to mono 8 kHz Float32 samples for silence detection. */
async function decodeMonoSamples(
  filePath: string,
): Promise<{ samples: Float32Array; sampleRate: number }> {
  const sampleRate = 8000;
  const child = spawn(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      filePath,
      "-ac",
      "1",
      "-ar",
      String(sampleRate),
      "-f",
      "s16le",
      "-",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const chunks: Buffer[] = [];
  child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-2048);
  });
  const code = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (exitCode) => resolve(exitCode ?? -1));
  });
  if (code !== 0) {
    throw new Error(`Audio decode failed: ${stderr.trim().slice(-200)}`);
  }
  const bytes = Buffer.concat(chunks);
  const samples = new Float32Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = bytes.readInt16LE(i * 2) / 32768;
  }
  return { samples, sampleRate };
}

async function probeVideoDimensions(
  filePath: string,
): Promise<{ width: number; height: number }> {
  const result = await new Promise<{ width: number; height: number } | null>(
    (resolve) => {
      const child = spawn(
        "ffprobe",
        [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=width,height",
          "-of",
          "json",
          filePath,
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let out = "";
      child.stdout?.on("data", (c: Buffer) => {
        out += c.toString();
      });
      child.once("error", () => resolve(null));
      child.once("close", (code) => {
        if (code !== 0) return resolve(null);
        try {
          const parsed = JSON.parse(out) as {
            streams?: Array<{ width?: number; height?: number }>;
          };
          const s = parsed.streams?.[0];
          if (s?.width && s?.height) {
            return resolve({ width: s.width, height: s.height });
          }
        } catch {
          // fall through
        }
        resolve(null);
      });
    },
  );
  if (!result) {
    throw new CaptionRenderError(
      "The avatar video dimensions could not be read.",
      false,
    );
  }
  return result;
}

// --- Main job processor -------------------------------------------------------

export async function processAvatarCaptionJob(
  job: AvatarCaptionJobRow,
): Promise<void> {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "ph-avatar-caption-"));
  let stagedDownloadDir: string | null = null;
  let stagedUrl: string | null = null;
  let completionAttempted = false;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  let encode: CaptionEncode | null = null;
  const heartbeat = setInterval(() => {
    void heartbeatAvatarCaptionJob(job).catch(() => {});
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const progress = async (ratio: number, message: string) => {
    await updateAvatarCaptionProgress(job, ratio, message).catch(() => false);
  };

  try {
    const current = await stillOwned(job);
    if (!current) return;
    if (current.cancel_requested) {
      await failAvatarCaptionJob(job, {
        message: CANCELLED_MESSAGE,
        retryable: false,
      });
      return;
    }

    const avatar = await getAvatarJob(job.avatar_job_id, job.workspace_id);
    if (!avatar?.blob_url || avatar.status !== "completed") {
      throw new CaptionRenderError(
        "The avatar video is no longer available. Regenerate the avatar.",
        false,
      );
    }
    if (!avatar.has_alpha) {
      throw new CaptionRenderError(
        "Captioned downloads are only available for transparent avatars.",
        false,
      );
    }
    if (
      avatar.file_size !== null &&
      Number(avatar.file_size) > MAX_AVATAR_OUTPUT_BYTES
    ) {
      throw new CaptionRenderError("The avatar video is too large.", false);
    }

    await progress(0.03, "Fetching word timings…");
    const synth = await synthesizeWorkspaceSpeech({
      workspace: {
        id: job.workspace_id,
        ttsProvider: "azure",
        assemblyAiVoiceIds: [],
        elevenLabsVoiceIds: [],
      },
      text: avatar.text,
      voiceId: avatar.voice_id,
      speed: Number(avatar.speed),
      correlationId: job.id,
      includeWordBoundaries: true,
    });
    let boundaries: TtsWordBoundary[] = synth.wordBoundaries ?? [];
    if (!boundaries.length) {
      throw new CaptionRenderError(
        "The speech service returned no usable word timings for this voice.",
        false,
      );
    }

    await progress(0.08, "Downloading the avatar video…");
    const staged = await stagedFileToTempFile(avatar.blob_url, {
      onProgress: ({ bytes, total }) => {
        if (total && total > 0) {
          void progress(0.08 + (bytes / total) * 0.07, "Downloading the avatar video…");
        }
      },
    });
    stagedDownloadDir = staged.workDir;
    const sourcePath = staged.path;

    {
      const handle = await open(sourcePath, "r");
      try {
        const header = Buffer.alloc(4);
        await handle.read(header, 0, 4, 0);
        if (!hasAvatarHeader(new Uint8Array(header), "webm")) {
          throw new CaptionRenderError(
            "The avatar source is not a valid transparent WebM video.",
            false,
          );
        }
      } finally {
        await handle.close();
      }
    }

    // The provider's take is not sample-identical to the reference TTS
    // (measured on a real avatar: ~0.2s intro offset and ~2% faster,
    // drifting seconds out of sync by the end). Warp the word timings
    // onto the avatar audio clock via matched pause landmarks in both
    // audios. Best-effort: any failure keeps the raw reference timings.
    await progress(0.09, "Aligning subtitles to the avatar voice…");
    try {
      const synthPath = path.join(workDir, "reference-tts.mp3");
      await writeFile(synthPath, Buffer.from(synth.audio));
      const [synthDecoded, sourceDecoded] = await Promise.all([
        decodeMonoSamples(synthPath),
        decodeMonoSamples(sourcePath),
      ]);
      boundaries = alignWordBoundariesToSilences(
        boundaries,
        detectSilences(synthDecoded.samples, synthDecoded.sampleRate),
        detectSilences(sourceDecoded.samples, sourceDecoded.sampleRate),
        synthDecoded.samples.length / synthDecoded.sampleRate,
        sourceDecoded.samples.length / sourceDecoded.sampleRate,
      );
    } catch {
      // Fall back to raw reference timings.
    }
    const cues = buildNarrationCaptionCues(boundaries);

    const probedDuration = await probeVideoDurationSeconds(sourcePath);
    const duration =
      probedDuration ??
      (avatar.duration_seconds !== null && Number(avatar.duration_seconds) > 0
        ? Number(avatar.duration_seconds)
        : Math.max(0, ...boundaries.map((b) => (b.offsetMs + b.durationMs) / 1000)));
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new CaptionRenderError("The avatar video duration could not be read.", false);
    }
    if (duration > MAX_CAPTION_SECONDS) {
      throw new CaptionRenderError(
        "Captioned downloads are limited to 10 minutes.",
        false,
      );
    }
    const { width, height } = await probeVideoDimensions(sourcePath);

    // Headless Chromium frame rendering (same canvas code as previews).
    let bundlePath: string;
    try {
      bundlePath = await ensureRenderBundle();
    } catch {
      throw new CaptionRenderError(
        "Caption rendering is unavailable on this server (bundler failed).",
        false,
      );
    }
    const pageDir = path.join(workDir, "page");
    await mkdir(pageDir, { recursive: true });
    await copyFile(sourcePath, path.join(pageDir, "source.webm"));
    await copyFile(bundlePath, path.join(pageDir, "bundle.js"));
    await writeFile(
      path.join(pageDir, "index.html"),
      `<!doctype html><html><body style="margin:0">` +
        `<video id="v" muted playsinline preload="auto" src="source.webm"></video>` +
        `<canvas id="c" width="${width}" height="${height}"></canvas>` +
        `<script src="./bundle.js"></script></body></html>`,
    );

    try {
      browser = await chromium.launch({
        executablePath: resolveChromiumExecutable(),
        args: [
          "--disable-dev-shm-usage",
          // The render page and its source video are file:// URLs; without
          // this flag file-origin documents taint the canvas and toBlob
          // throws a SecurityError on the first captured frame.
          "--allow-file-access-from-files",
          ...(typeof process.getuid === "function" && process.getuid() === 0
            ? ["--no-sandbox"]
            : []),
        ],
      });
    } catch {
      throw new CaptionRenderError(
        "Caption rendering is unavailable on this server (Chromium not found). Install Chromium or set CAPTION_CHROME_PATH.",
        false,
      );
    }
    const page = await browser.newPage();
    await page.goto(`file://${path.join(pageDir, "index.html")}`);
    await page.waitForFunction(
      () => {
        const v = document.getElementById("v") as HTMLVideoElement | null;
        return Boolean(v && v.readyState >= 2);
      },
      null,
      { timeout: 30_000 },
    );

    const outputFormat = job.output_format === "mov" ? "mov" : "webm";
    const outputPath = path.join(workDir, `output.${outputFormat}`);
    encode = startCaptionEncode({
      sourcePath,
      outputPath,
      outputFormat,
      durationSeconds: duration,
      onProgress: (ratio) => {
        void progress(0.7 + ratio * 0.27, "Encoding captioned video…");
      },
      isCancelled: async () => {
        const row = await getAvatarCaptionJob(job.id, job.workspace_id).catch(() => null);
        return row?.cancel_requested === true;
      },
    });

    const totalFrames = Math.max(1, Math.ceil(duration * FPS));
    for (let start = 0; start < totalFrames; start += FRAME_BATCH) {
      const owned = await stillOwned(job);
      if (!owned) {
        encode.abort();
        return;
      }
      if (owned.cancel_requested) {
        encode.abort();
        throw new CaptionRenderError(CANCELLED_MESSAGE, false);
      }
      const times: number[] = [];
      for (
        let i = start;
        i < Math.min(totalFrames, start + FRAME_BATCH);
        i += 1
      ) {
        times.push(i / FPS);
      }
      const pngs = await renderFrameBatch(
        page as unknown as CaptionRenderPage,
        {
          times,
          cues,
          styleId: job.caption_style_id,
          fontScale: normalizeCaptionFontScale(
            job.caption_font_scale ?? undefined,
          ),
          width,
          height,
        },
      );
      for (const png of pngs) {
        await encode.writePng(png);
      }
      await progress(
        0.1 + 0.6 * ((start + times.length) / totalFrames),
        "Rendering captioned frames…",
      );
    }
    await encode.finish();
    encode = null;

    await progress(0.97, "Saving captioned video…");
    const info = await stat(outputPath);
    if (!info.isFile() || info.size === 0) {
      throw new CaptionRenderError("Caption encoding produced no output.", true);
    }
    const stagedOut = await stageServerFile(
      `avatars/${job.workspace_id}/${avatar.id}/captions/${job.id}.${outputFormat}`,
      outputPath,
      outputFormat === "mov" ? "video/quicktime" : "video/webm",
      outputFormat === "mov"
        ? MAX_CAPTION_MOV_OUTPUT_BYTES
        : MAX_CAPTION_OUTPUT_BYTES,
    );
    stagedUrl = stagedOut.url;
    completionAttempted = true;
    const completed = await completeAvatarCaptionJob(job, {
      blobUrl: stagedOut.url,
      fileSize: info.size,
      durationSeconds: duration,
    });
    if (!completed) {
      const after = await getAvatarCaptionJob(job.id, job.workspace_id).catch(() => null);
      if (after?.cancel_requested && after.worker_id === job.worker_id) {
        await failAvatarCaptionJob(job, {
          message: CANCELLED_MESSAGE,
          retryable: false,
        }).catch(() => null);
        return;
      }
      if (after?.blob_url === stagedUrl) stagedUrl = null;
      return;
    }
    stagedUrl = null;
  } catch (error) {
    encode?.abort();
    if (completionAttempted && stagedUrl) {
      const after = await getAvatarCaptionJob(job.id, job.workspace_id).catch(() => null);
      if (after?.status === "completed" && after.blob_url === stagedUrl) {
        stagedUrl = null;
        return;
      }
    }
    console.error("processAvatarCaptionJob failed", {
      captionJobId: job.id,
      avatarJobId: job.avatar_job_id,
      error,
    });
    const failure = safeCaptionError(error);
    const status = await failAvatarCaptionJob(job, failure).catch(() => null);
    if (completionAttempted && stagedUrl && status !== "failed" && status !== "cancelled") {
      stagedUrl = null;
    }
  } finally {
    clearInterval(heartbeat);
    encode?.abort();
    if (browser) await browser.close().catch(() => {});
    if (stagedUrl) await deleteStagedBlobs([stagedUrl]).catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
    if (stagedDownloadDir) {
      await rm(stagedDownloadDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
