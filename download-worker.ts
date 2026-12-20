import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";
import { existsSync } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { neon } from "@neondatabase/serverless";
import { createMultipartUploader, list } from "@vercel/blob";
import {
  deleteStagedBlobs,
  getStorageDriver,
  listLocalStagedFiles,
  stageLocalPath,
} from "./lib/storage.ts";
import {
  CODE_CHANGE_EXIT_CODE,
  collectWatchedSourceFiles,
  findFilesChangedSince,
} from "./lib/workers/code-freshness.ts";

// Local companion to the hosted app: claims queued download_jobs rows from the
// shared database, runs yt-dlp on this machine, and uploads the finished file
// through the storage driver (Vercel Blob by default, local disk with
// STORAGE_DRIVER=local) so the live app can serve it. Run with:
//   node --env-file=.env.local download-worker.ts

export const QUALITY_FORMATS: Record<string, string> = {
  best: "bestvideo+bestaudio/best",
  "1080": "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best",
  "720": "bestvideo[height<=720]+bestaudio/best[height<=720]/best",
  "480": "bestvideo[height<=480]+bestaudio/best[height<=480]/best",
};

export function pythonExecutable(): string {
  if (process.env.YTDLP_PYTHON) return process.env.YTDLP_PYTHON;
  const suffix = process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
  return path.join(os.homedir(), "python-project", "Projects", "YT_DLP", "my_venv", suffix);
}

export async function canRunYtdlp(python: string = pythonExecutable()): Promise<boolean> {
  const versionCheck = spawn(python, ["-m", "yt_dlp", "--version"], { stdio: "ignore" });
  return new Promise<boolean>((resolve) => {
    versionCheck.once("error", () => resolve(false));
    versionCheck.once("close", (code) => resolve(code === 0));
  });
}

export function downloadRoot(): string {
  // path.resolve matches lib/downloads/disk-jobs.ts so both sides compute the
  // same folder even if VIDEO_DOWNLOADER_ROOT is ever set to a relative path.
  return (
    path.resolve(
      process.env.VIDEO_DOWNLOADER_ROOT ||
        path.join(os.homedir(), "Downloads", "VideoDownloader")
    )
  );
}

export function buildYtdlpArgs(format: string, outputDirectory: string, url: string): string[] {
  return [
    "-m",
    "yt_dlp",
    "--no-update",
    "--no-playlist",
    "--newline",
    "--progress",
    "--no-colors",
    "--js-runtimes",
    "node",
    "--format",
    format,
    "--merge-output-format",
    "mp4",
    "--output",
    path.join(outputDirectory, "%(title).180B [%(id)s].%(ext)s"),
    "--print",
    "after_move:filepath",
    url,
  ];
}

export function contentTypeFor(fileName: string): string {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === ".webm") return "video/webm";
  if (extension === ".mkv") return "video/x-matroska";
  if (extension === ".mov") return "video/quicktime";
  return "video/mp4";
}

/** Codecs of the downloaded file, as reported by ffprobe. */
export type VideoStreams = {
  videoCodec: string | null;
  pixelFormat: string | null;
  audioCodec: string | null;
};

export const EMPTY_VIDEO_STREAMS: VideoStreams = {
  videoCodec: null,
  pixelFormat: null,
  audioCodec: null,
};

export function parseVideoStreams(probeJson: string): VideoStreams {
  try {
    const parsed = JSON.parse(probeJson) as {
      streams?: { codec_type?: string; codec_name?: string; pix_fmt?: string }[];
    };
    const streams = parsed.streams ?? [];
    const video = streams.find((stream) => stream.codec_type === "video");
    const audio = streams.find((stream) => stream.codec_type === "audio");
    return {
      videoCodec: video?.codec_name ?? null,
      pixelFormat: video?.pix_fmt ?? null,
      audioCodec: audio?.codec_name ?? null,
    };
  } catch {
    return { ...EMPTY_VIDEO_STREAMS };
  }
}

/**
 * Safari plays H.264 in yuv420p with AAC/MP3 audio and nothing else. Facebook
 * downloads arrive as AV1 or HEVC, which Safari refuses to decode at all, so
 * those are re-encoded locally before they reach the cloud library.
 */
export function isSafariFriendly(streams: VideoStreams): boolean {
  if (streams.videoCodec !== "h264") return false;
  if (streams.pixelFormat !== "yuv420p") return false;
  return (
    streams.audioCodec === null ||
    streams.audioCodec === "aac" ||
    streams.audioCodec === "mp3"
  );
}

export function safariFriendlyFileName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, "").trim() || "video";
  return `${base} (H.264).mp4`;
}

/**
 * Keeps the source resolution, never upscales, and caps the long edge at
 * 1920px so a 4K download stays a reasonable upload.
 */
export function buildSafariConversionArgs(input: string, output: string): string[] {
  return [
    "-y",
    "-v",
    "error",
    "-i",
    input,
    "-vf",
    "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    "-c:v",
    "libx264",
    "-crf",
    "21",
    "-preset",
    "fast",
    "-pix_fmt",
    "yuv420p",
    "-profile:v",
    "high",
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    output,
  ];
}

function runCommand(
  command: string,
  args: string[],
  timeoutMs: number,
  onChild?: (child: ChildProcess) => void
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    onChild?.(child);
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    timer.unref();
    child.once("error", () => {
      clearTimeout(timer);
      resolve({ code: -1, output });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

export async function probeVideoStreams(
  file: string,
  onChild?: (child: ChildProcess) => void
): Promise<VideoStreams> {
  const { code, output } = await runCommand(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name,pix_fmt",
      "-of",
      "json",
      file,
    ],
    30_000,
    onChild
  );
  if (code !== 0) return { ...EMPTY_VIDEO_STREAMS };
  return parseVideoStreams(output);
}

export async function convertToSafariFriendly(
  input: string,
  output: string,
  onChild?: (child: ChildProcess) => void
): Promise<void> {
  const { code, output: log } = await runCommand(
    "ffmpeg",
    buildSafariConversionArgs(input, output),
    600_000,
    onChild
  );
  if (code !== 0) {
    throw new Error(
      `Could not convert the video to H.264: ${log.slice(-300) || "ffmpeg failed"}`
    );
  }
}

export type PreparedRendition = {
  filePath: string;
  fileName: string;
  converted: boolean;
};

/**
 * Returns the file that should reach the cloud library. Sources Safari cannot
 * decode are re-encoded to H.264 first; sources that already play everywhere
 * are passed through untouched.
 *
 * The source file stays on disk until the rendition has been uploaded — see
 * removeSupersededSource.
 */
export async function prepareSafariFriendlyRendition(
  sourcePath: string,
  outputDirectory: string,
  onStatus: (message: string) => void = () => {},
  onChild?: (child: ChildProcess) => void
): Promise<PreparedRendition> {
  const sourceName = path.basename(sourcePath);
  const streams = await probeVideoStreams(sourcePath, onChild);
  if (isSafariFriendly(streams)) {
    return { filePath: sourcePath, fileName: sourceName, converted: false };
  }

  onStatus("Converting to H.264 for Safari…");
  await mkdir(outputDirectory, { recursive: true });
  const target = path.join(outputDirectory, safariFriendlyFileName(sourceName));
  await convertToSafariFriendly(sourcePath, target, (child) => onChild?.(child));
  const info = await stat(target);
  if (!info.isFile() || info.size === 0) {
    throw new Error("The converted video file is empty.");
  }
  return { filePath: target, fileName: path.basename(target), converted: true };
}

/**
 * Deletes the pre-conversion source once the rendition has been uploaded.
 *
 * A converted job folder must end up holding exactly one video: the source is
 * an intermediate artifact, and leaving it next to the rendition made a single
 * download show up twice (once as the source, once as the rendition). This
 * runs only after the upload succeeds, so a failed upload still has the
 * original on disk to fall back on.
 */
export async function removeSupersededSource(
  sourcePath: string,
  renditionPath: string
): Promise<void> {
  if (path.resolve(sourcePath) === path.resolve(renditionPath)) return;
  try {
    await rm(sourcePath, { force: true });
  } catch (error) {
    logError(`Could not remove the superseded source ${sourcePath}`, error);
  }
}

// Vercel Blob derives the ?download=1 attachment name from the stored path, so
// spaces and brackets would otherwise reach the user percent-encoded.
export function blobFileName(fileName: string): string {
  const clean = fileName
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/_+\.(\w+)$/, ".$1");
  return clean || "video.mp4";
}

/**
 * Every blob of one download job lives in this folder of the store.
 *
 * The file name inside it is the video title, which changes between attempts
 * (a Facebook title carries the live view count), so the folder — not the file
 * name — is what identifies the job.
 */
export function blobJobPrefix(workspaceId: string, jobId: string): string {
  return `downloads/${workspaceId}/${jobId}/`;
}

/**
 * Delete the blobs a previous attempt left behind in a job folder.
 *
 * A retried download uploads under a new name, and `allowOverwrite` only
 * replaces a file with the exact same path — so every attempt added another
 * file to the job folder and the older copies piled up as orphans. Keeping one
 * file per job (the one just uploaded, or none at all when the job failed)
 * keeps the cloud library in step with the download list.
 *
 * Best-effort: a store that cannot be listed must never fail a download.
 */
export async function removeSupersededBlobs(
  prefix: string,
  keepUrl: string | null,
  attemptNumber: number
): Promise<void> {
  try {
    const blobs: Array<{ url: string; pathname: string }> = [];
    if (getStorageDriver() === "local") {
      blobs.push(...(await listLocalStagedFiles(prefix)));
    } else {
      let cursor: string | undefined;
      do {
        const page = await list({ prefix, limit: 100, cursor });
        for (const blob of page.blobs) {
          blobs.push({ url: blob.url, pathname: blob.pathname });
        }
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
    }
    const doomed = blobs
      .filter((blob) => {
        if (blob.url === keepUrl) return false;
        // Never delete a newer attempt, even if ownership changes during listing.
        const relative = blob.pathname.slice(prefix.length);
        const attempt = /^attempt-(\d+)\//.exec(relative);
        return !(attempt && Number(attempt[1]) > attemptNumber);
      })
      .map((blob) => blob.url);
    if (!doomed.length) return;
    await deleteStagedBlobs(doomed);
  } catch (error) {
    logError(`Could not remove the superseded blobs under ${prefix}`, error);
  }
}

/**
 * Minimum part size the blob store requires (only the final part may be
 * smaller). Files below this threshold are uploaded as a single part.
 */
const MIN_BLOB_PART_SIZE = 5 * 1024 * 1024;
/** Part size used for multi-part uploads — matches the SDK's internal default. */
const BLOB_PART_SIZE = 8 * 1024 * 1024;

/** One uploaded part, in the order it must be assembled. */
type UploadedPart = { partNumber: number; etag: string };

/**
 * Reads the file in bounded slices and reports each part's upload result.
 *
 * Only PART_SIZE is held in memory at a time (as a Blob the SDK owns), so a
 * 1.6 GB video streams through in ~200 small parts instead of being buffered
 * whole.
 */
async function uploadParts(
  uploader: {
    uploadPart(
      partNumber: number,
      body: Blob
    ): Promise<{ etag: string; partNumber: number }>;
  },
  filePath: string,
  abortSignal?: AbortSignal
): Promise<UploadedPart[]> {
  const info = await stat(filePath);
  const partSize = info.size <= MIN_BLOB_PART_SIZE ? info.size || 1 : BLOB_PART_SIZE;
  const handle = openSync(filePath, "r");
  try {
    const parts: UploadedPart[] = [];
    let partNumber = 1;
    let offset = 0;
    while (offset < info.size) {
      if (abortSignal?.aborted) {
        throw new DOMException("The upload was cancelled.", "AbortError");
      }
      const length = Math.min(partSize, info.size - offset);
      const buffer = Buffer.allocUnsafe(length);
      readSync(handle, buffer, 0, length, offset);
      offset += length;
      const result = await uploader.uploadPart(
        partNumber,
        new Blob([buffer], { type: "application/octet-stream" })
      );
      parts.push({ partNumber, etag: result.etag });
      partNumber += 1;
    }
    return parts;
  } finally {
    closeSync(handle);
  }
}

/**
 * Upload into an attempt-specific folder so concurrent attempts cannot overwrite
 * each other. Cleanup happens only after an ownership-fenced update.
 *
 * Uploads via `createMultipartUploader` rather than `put()` with a stream:
 * `put()` retries the request (VERCEL_BLOB_RETRIES, default 10), and undici's
 * extractBody throws "Response body object should not be disturbed or locked"
 * on a replay — an `fs` ReadStream cannot be re-read, so every retry failed and
 * the whole download failed after ~14 minutes of work. The multipart path holds
 * each part in memory independently, so a retry re-sends a part that still
 * exists rather than a stream that has already been consumed.
 */
export async function uploadJobVideo(
  prefix: string,
  filePath: string,
  fileName: string,
  attemptNumber: number,
  abortSignal?: AbortSignal
): Promise<{ url: string; pathname: string }> {
  const blobPath = `${prefix}attempt-${attemptNumber}/${blobFileName(fileName)}`;
  if (getStorageDriver() === "local") {
    return stageLocalPath(blobPath, filePath, abortSignal);
  }
  const options = {
    access: "public" as const,
    contentType: contentTypeFor(fileName),
    addRandomSuffix: false,
    allowOverwrite: true,
    abortSignal,
  };
  const uploader = await createMultipartUploader(blobPath, options);
  const parts = await uploadParts(
    uploader,
    filePath,
    abortSignal
  );
  const { url, pathname } = await uploader.complete(parts);
  return { url, pathname };
}

export type OutputUpdate = {
  status?: "downloading" | "finalizing";
  statusMessage?: string;
  progress?: number;
  filePath?: string;
};

export function parseOutputLine(
  line: string,
  platform: string,
  outputDirectory: string
): OutputUpdate {
  const update: OutputUpdate = {};
  if (!line) return update;

  if (/Extracting URL:/i.test(line)) {
    update.statusMessage = "Opening video link…";
  } else if (/Downloading webpage|Downloading initial data/i.test(line)) {
    update.statusMessage = `Connecting to ${platform}…`;
  } else if (/Downloading .*?(?:JSON|API|metadata)|Extracting.*information/i.test(line)) {
    update.statusMessage = "Checking video details…";
  } else if (/manifest|m3u8|MPD|format data/i.test(line)) {
    update.statusMessage = "Preparing video streams…";
  } else if (/Destination:/i.test(line)) {
    update.status = "downloading";
    update.statusMessage = "Downloading video…";
  } else if (/Merging formats|ffmpeg|post-process/i.test(line)) {
    update.status = "finalizing";
    update.statusMessage = "Finishing video…";
  }

  const progress = line.match(/\[download\]\s+(\d{1,3}(?:\.\d+)?)%/);
  if (progress) {
    update.progress = Math.max(0, Math.min(100, Number(progress[1])));
    update.status = "downloading";
    update.statusMessage = "Downloading video…";
  }

  const candidate = line.trim();
  if (path.isAbsolute(candidate)) {
    const resolved = path.resolve(candidate);
    if (resolved.startsWith(`${path.resolve(outputDirectory)}${path.sep}`)) {
      update.filePath = resolved;
    }
  }
  return update;
}

/**
 * A claim is only valid while this attempt is still the latest one for the job.
 * A stale attempt (reaped after going stale, then finishing late) must not
 * delete blobs a newer attempt uploaded or overwrite the job's result.
 *
 * A query failure is NOT lost ownership. It throws so the caller's catch
 * treats it as a transient error and preserves the upload, rather than
 * mistaking a DB blip for "another attempt won" and deleting the blob.
 */
export async function attemptStillOwnsJob(
  sql: Sql,
  jobId: string,
  attemptNumber: number
): Promise<boolean> {
  const rows = await sql`SELECT attempts FROM download_jobs WHERE id = ${jobId} AND status IN ('fetching', 'downloading', 'finalizing')`;
  return Number(rows[0]?.attempts) === attemptNumber;
}

export type Sql = ReturnType<typeof neon<false, false>>;

export type WorkerDatabase = {
  name: string;
  sql: Sql;
  isLocal: boolean;
  workerId: string;
  active: Map<string, ActiveJob>;
  idleStep: number;
  errorStep: number;
  lastError: string | null;
  announcedYtdlpOutage: boolean;
};

export function workerDatabaseUrls(env: NodeJS.ProcessEnv = process.env): string[] {
  const localUrl = env.LOCAL_DATABASE_URL?.trim();
  if (localUrl && !isLocalDatabaseUrl(localUrl)) {
    throw new Error("LOCAL_DATABASE_URL must use localhost, 127.0.0.1, [::1], or postgres.");
  }
  return [...new Set([env.DATABASE_URL, localUrl]
    .filter((url): url is string => Boolean(url?.trim()))
    .map((url) => url.trim()))];
}

export function createWorkerDatabases(env: NodeJS.ProcessEnv = process.env): WorkerDatabase[] {
  const workerId = `worker-${randomUUID()}`;
  return workerDatabaseUrls(env).map((databaseUrl) => {
    const isLocal = isLocalDatabaseUrl(databaseUrl);
    return {
      name: isLocal ? "local" : "primary",
      sql: neon(databaseUrl),
      isLocal,
      // A second worker gets its own id even when both URLs target one database.
      workerId: `${workerId}-${isLocal ? "local" : "primary"}`,
      active: new Map<string, ActiveJob>(),
      idleStep: 0,
      errorStep: 0,
      lastError: null,
      announcedYtdlpOutage: false,
    };
  });
}

export type ClaimedJob = {
  id: string;
  workspace_id: string;
  platform: string;
  url: string;
  quality: string;
  attemptNumber: number;
};

export async function claimNextJob(sql: Sql, workerId: string): Promise<ClaimedJob | undefined> {
  const rows = await sql`
    UPDATE download_jobs
    SET status = 'fetching', worker_id = ${workerId}, claimed_at = now(),
        updated_at = now(), attempts = attempts + 1,
        status_message = 'Connecting to ' || platform || '…'
    WHERE id = (
      SELECT id FROM download_jobs WHERE status = 'queued'
      ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    RETURNING id, workspace_id, platform, url, quality, attempts AS "attemptNumber"
  `;
  return rows[0] as ClaimedJob | undefined;
}

type ActiveJob = {
  attemptNumber: number;
  child: ChildProcess | null;
  uploadController: AbortController | null;
  cancelled: boolean;
  heartbeat: ReturnType<typeof setInterval>;
};

/**
 * Stop every process belonging to an attempt. Conversion and ffprobe replace
 * the yt-dlp child, so killing the current child also covers finalization.
 */
function stopActiveJob(entry: ActiveJob): void {
  if (entry.cancelled) return;
  entry.cancelled = true;
  clearInterval(entry.heartbeat);
  entry.uploadController?.abort();
  entry.child?.kill("SIGTERM");
}

/**
 * The web app writes the terminal status; the separate worker observes it.
 * Releasing the map entry immediately lets another queued job use this slot.
 */
export async function cancelIfRequested(
  sql: Sql,
  job: ClaimedJob,
  active: Map<string, ActiveJob>
): Promise<boolean> {
  const entry = active.get(job.id);
  if (!entry || entry.cancelled) return false;
  try {
    const rows = await sql`
      SELECT status FROM download_jobs
      WHERE id = ${job.id} AND attempts = ${job.attemptNumber}
    `;
    const current = active.get(job.id);
    if (current !== entry || entry.cancelled) return true;
    if (rows[0]?.status !== "cancelled") {
      return false;
    }
    stopActiveJob(entry);
    active.delete(job.id);
    logLine("info", `Cancelled ${job.platform} job ${job.id}.`);
    return true;
  } catch (error) {
    logError(`Could not check cancellation for ${job.id}`, error);
    return false;
  }
}

// Fast poll while a job is active so extra queue slots fill immediately.
const POLL_MS = 3000;
const LOCAL_DATABASE_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "postgres"]);
const LOCAL_IDLE_BACKOFF_MS = [10_000, 30_000];
const REMOTE_IDLE_BACKOFF_MS = [10_000, 30_000, 120_000, 300_000];
export function isLocalDatabaseUrl(databaseUrl: string): boolean {
  return LOCAL_DATABASE_HOSTS.has(new URL(databaseUrl).hostname);
}
export function idlePollDelayMs(idleStep: number, isLocalDatabase: boolean): number {
  const delays = isLocalDatabase ? LOCAL_IDLE_BACKOFF_MS : REMOTE_IDLE_BACKOFF_MS;
  return delays[Math.min(idleStep, delays.length - 1)];
}
// While Neon is unreachable, back off exponentially (capped) instead of
// hammering it every 3 s — a quota outage previously produced ~30k failed polls.
const ERROR_BACKOFF_MS = 60_000;
const MAX_ERROR_BACKOFF_MS = 900_000;
const MAX_CONCURRENT = 2;
const MAX_ATTEMPTS = 3;
const STALE_MINUTES = 3;
// While yt-dlp cannot run, re-check at this interval instead of exiting: a
// crash loop made launchd respawn the worker forever while queued downloads
// sat waiting with no explanation (QUA-36).
const YTDLP_RETRY_MS = 60_000;
const YT_DLP_OUTAGE_MESSAGE =
  "The local downloader cannot start yt-dlp. Install it on the downloader machine or point YTDLP_PYTHON at a Python that has it.";
// launchd merges the worker's stdout and stderr into one log file without
// timestamps of its own, which made hour-long outages impossible to date
// after the fact (QUA-36). Every line gets an ISO stamp.
export function logLine(level: "info" | "error", message: string): void {
  const line = `${new Date().toISOString()} ${message}`;
  if (level === "error") console.error(line);
  else console.log(line);
}

export function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function logError(message: string, error?: unknown): void {
  const cause = error instanceof Error ? error.cause : undefined;
  const detail = cause instanceof Error && cause.message && cause.message !== errText(error)
    ? ` (${cause.message})`
    : "";
  logLine("error", error === undefined ? message : `${message}: ${errText(error)}${detail}`);
}

const WAITING_MESSAGE = "Waiting for the local downloader…";
// The managed venv lives outside any checkout, so nothing else recreates it
// when something deletes it (QUA-36: the whole ~/python-project tree
// vanished and the worker crash-looped for an hour). Rebuild it from any
// system python3 instead of waiting for a human.
const VENV_CREATE_TIMEOUT_MS = 120_000;
const PIP_INSTALL_TIMEOUT_MS = 300_000;

export async function bootstrapYtdlp(): Promise<boolean> {
  if (process.env.YTDLP_PYTHON) return false;
  const venvPython = pythonExecutable();
  // …/my_venv/bin/python → …/my_venv
  const venvDir = path.dirname(path.dirname(venvPython));
  // --clear only when the interpreter itself is gone, so a venv that merely
  // lost its yt-dlp install is repaired in place instead of wiped each retry.
  const venvArgs = existsSync(venvPython) ? ["-m", "venv", venvDir] : ["-m", "venv", "--clear", venvDir];
  for (const python3 of ["python3", "/usr/bin/python3"]) {
    const made = await runCommand(python3, venvArgs, VENV_CREATE_TIMEOUT_MS);
    if (made.code !== 0) continue;
    const installed = await runCommand(
      venvPython,
      ["-m", "pip", "install", "--quiet", "yt-dlp"],
      PIP_INSTALL_TIMEOUT_MS
    );
    if (installed.code !== 0) {
      logError(`yt-dlp self-heal: pip install failed: ${installed.output.slice(-300) || "pip failed"}`);
      continue;
    }
    logLine("info", `yt-dlp self-heal: repaired the venv at ${venvDir}.`);
    return true;
  }
  return false;
}
// The Mac's idle sleep timer suspends the worker, so queued downloads waited
// for the machine to wake (QUA-36). Hold a caffeinate lease whenever work is
// pending or running. The lease is bounded so a SIGKILLed worker can never
// pin the Mac awake for more than one lease.
export const SLEEP_GUARD_LEASE_SECONDS = 1800;
const SLEEP_GUARD_LEASE_MS = SLEEP_GUARD_LEASE_SECONDS * 1000;

export function shouldHoldSleepGuard(input: {
  activeJobs: number;
  claimedThisLoop: boolean;
  ytdlpReady: boolean;
  hasQueuedJobs: boolean;
}): boolean {
  return (
    input.activeJobs > 0 ||
    input.claimedThisLoop ||
    (!input.ytdlpReady && input.hasQueuedJobs)
  );
}

export function sleepGuardArgs(leaseSeconds: number): string[] {
  return ["-i", "-t", String(leaseSeconds)];
}
const WRITE_THROTTLE_MS = 1000;
const HEARTBEAT_MS = 30_000;

function fail(message: string): never {
  logLine("error", message);
  process.exit(1);
}

export async function runJob(sql: Sql, job: ClaimedJob, active: Map<string, ActiveJob>, isShuttingDown: () => boolean) {
  const format = QUALITY_FORMATS[job.quality] ?? QUALITY_FORMATS.best;
  const outputDirectory = path.join(downloadRoot(), job.platform, job.id);
  const state = {
    status: "fetching" as string,
    statusMessage: `Connecting to ${job.platform}…`,
    progress: null as number | null,
    filePath: null as string | null,
    logs: [] as string[],
    lastWrite: 0,
  };
  const entry: ActiveJob = {
    attemptNumber: job.attemptNumber,
    child: null,
    uploadController: null,
    cancelled: false,
    heartbeat: setInterval(() => void writeState(true), HEARTBEAT_MS),
  };
  active.set(job.id, entry);

  async function writeState(force = false) {
    if (entry.cancelled || isShuttingDown()) return;
    const now = Date.now();
    if (!force && now - state.lastWrite < WRITE_THROTTLE_MS) return;
    state.lastWrite = now;
    try {
      await sql`
        UPDATE download_jobs
        SET status = ${state.status}, progress = ${state.progress},
            status_message = ${state.statusMessage},
            log_lines = ${JSON.stringify(state.logs)}::jsonb,
            updated_at = now()
        WHERE id = ${job.id} AND attempts = ${job.attemptNumber}
          AND status IN ('fetching', 'downloading', 'finalizing')
      `;
    } catch (error) {
      logError(`Could not update job ${job.id}`, error);
    }
  }

  function recordChunk(chunk: Buffer, previous: string): string {
    const lines = `${previous}${chunk.toString("utf8")}`.split(/\r?\n/);
    const remainder = lines.pop() ?? "";
    for (const line of lines) {
      if (!line) continue;
      state.logs.push(line.slice(-1000));
      if (state.logs.length > 12) state.logs.shift();
      const update = parseOutputLine(line, job.platform, outputDirectory);
      if (update.status) {
        state.status = update.status;
        if (update.status === "finalizing") state.progress = null;
      }
      if (update.statusMessage) state.statusMessage = update.statusMessage;
      if (update.progress !== undefined) state.progress = update.progress;
      if (update.filePath) state.filePath = update.filePath;
      void writeState();
    }
    return remainder;
  }

  let settled = false;
  async function finishFailure(message: string) {
    if (settled || entry.cancelled || isShuttingDown()) return;
    settled = true;
    clearInterval(entry.heartbeat);
    try {
      const rows = await sql`
        UPDATE download_jobs
        SET status = 'failed', status_message = 'Download failed.',
            error = ${message}, updated_at = now()
        WHERE id = ${job.id} AND attempts = ${job.attemptNumber}
          AND status IN ('fetching', 'downloading', 'finalizing')
        RETURNING id
      `;
      if (rows.length) {
        await removeSupersededBlobs(blobJobPrefix(job.workspace_id, job.id), null, job.attemptNumber);
      }
    } catch (error) {
      logError(`Could not record failure for ${job.id}`, error);
    }
    logError(`Failed ${job.platform} job ${job.id}: ${message}`);
    if (active.get(job.id) === entry) active.delete(job.id);
  }

  try {
    await mkdir(outputDirectory, { recursive: true });
    const child = spawn(pythonExecutable(), buildYtdlpArgs(format, outputDirectory, job.url), {
      cwd: outputDirectory,
      env: {
        PATH: process.env.PATH,
        HOME: os.homedir(),
        TMPDIR: os.tmpdir(),
        TEMP: os.tmpdir(),
        NODE_ENV: process.env.NODE_ENV ?? "development",
      },
      stdio: ["ignore", "pipe", "pipe"] as const,
    });
    entry.child = child;
    logLine("info", `Downloading ${job.platform} video for job ${job.id}…`);

    let stdoutBuffer = "";
    let stderrBuffer = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuffer = recordChunk(chunk, stdoutBuffer);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBuffer = recordChunk(chunk, stderrBuffer);
    });
    child.once("error", (error) => {
      void finishFailure(`Could not start yt-dlp: ${error.message}`);
    });
    child.once("close", async (code) => {
      if (settled || entry.cancelled || isShuttingDown()) {
        clearInterval(entry.heartbeat);
        if (active.get(job.id) === entry) active.delete(job.id);
        return;
      }
      if (stdoutBuffer) recordChunk(Buffer.from("\n"), stdoutBuffer);
      if (stderrBuffer) recordChunk(Buffer.from("\n"), stderrBuffer);
      try {
        if (code !== 0) {
          throw new Error(state.logs.slice(-4).join("\n") || `yt-dlp exited with code ${code}.`);
        }
        if (!state.filePath) {
          throw new Error("yt-dlp finished but did not report a saved video file.");
        }
        // Even if the process exited 0, the user may have cancelled it in the
        // meantime. Do not begin a conversion/upload for a cancelled attempt.
        if (await cancelIfRequested(sql, job, active)) return;
        const fileInfo = await stat(state.filePath);
        if (!fileInfo.isFile() || fileInfo.size === 0) {
          throw new Error("The downloaded file is empty.");
        }

        // Safari refuses to decode AV1 and HEVC, so the raw download would
        // preview as "Invalid". Convert on this Mac, then sync the H.264
        // rendition back. A conversion problem must never fail the download.
        let uploadPath = state.filePath;
        let uploadName = path.basename(state.filePath);
        let uploadSize = fileInfo.size;
        // Set when the upload uses a converted rendition instead of the source.
        let supersededSource: string | null = null;
        state.status = "finalizing";
        state.progress = null;
        try {
          state.statusMessage = "Checking playback compatibility…";
          await writeState(true);
          const rendition = await prepareSafariFriendlyRendition(
            state.filePath,
            outputDirectory,
            (message) => {
              state.statusMessage = message;
              void writeState(true);
            },
            (child) => {
              entry.child = child;
              if (entry.cancelled) child.kill("SIGTERM");
            }
          );
          if (rendition.converted) {
            const convertedInfo = await stat(rendition.filePath);
            uploadPath = rendition.filePath;
            uploadName = rendition.fileName;
            uploadSize = convertedInfo.size;
            supersededSource = state.filePath;
          }
        } catch (error) {
          // A killed ffmpeg/ffprobe lands here; that is a cancellation, not a
          // conversion failure worth logging or recovering from.
          if (!entry.cancelled && !isShuttingDown()) {
            logError(`Keeping the original download for job ${job.id}`, error);
          }
        }
        if (entry.cancelled || isShuttingDown()) {
          clearInterval(entry.heartbeat);
          if (active.get(job.id) === entry) active.delete(job.id);
          return;
        }

        state.status = "finalizing";
        state.statusMessage = "Uploading to the cloud library…";
        await writeState(true);
        // Upload into an isolated attempt folder; the conditional update below
        // decides which attempt may publish its result and prune older blobs.
        let ownedBeforeUpload = false;
        try {
          ownedBeforeUpload = await attemptStillOwnsJob(sql, job.id, job.attemptNumber);
        } catch (error) {
          // Transient DB error is not lost ownership — keep the attempt alive
          // (and its work) rather than aborting on an unknown state.
          logError(`Ownership check failed before upload for ${job.id}`, error);
          throw error;
        }
        if (!ownedBeforeUpload) {
          settled = true;
          clearInterval(entry.heartbeat);
          if (active.get(job.id) === entry) active.delete(job.id);
          return;
        }
        if (await cancelIfRequested(sql, job, active)) return;
        entry.uploadController = new AbortController();
        const blob = await uploadJobVideo(
          blobJobPrefix(job.workspace_id, job.id),
          uploadPath,
          uploadName,
          job.attemptNumber,
          entry.uploadController.signal
        );
        // An upload may still resolve if cancellation landed just after its
        // final response. Never publish it, and never leave that blob behind.
        // A transient ownership-check error must NOT delete the upload: an
        // unknown state is not "another attempt won", and this attempt's blob
        // may be the only copy of a completed download.
        let ownedAfterUpload = false;
        try {
          ownedAfterUpload = await attemptStillOwnsJob(sql, job.id, job.attemptNumber);
        } catch (error) {
          logError(`Ownership check failed after upload for ${job.id}; keeping the blob`, error);
          throw error;
        }
        if (entry.cancelled || !ownedAfterUpload) {
          try { await deleteStagedBlobs([blob.url]); } catch (error) {
            logError(`Could not remove cancelled upload for ${job.id}`, error);
          }
          settled = true;
          clearInterval(entry.heartbeat);
          if (active.get(job.id) === entry) active.delete(job.id);
          return;
        }
        const rows = await sql`
          UPDATE download_jobs
          SET status = 'done', progress = 100, status_message = 'Download complete.',
              file_name = ${uploadName}, blob_url = ${blob.url}, file_size = ${uploadSize},
              save_location = ${uploadPath}, error = NULL, updated_at = now()
          WHERE id = ${job.id} AND attempts = ${job.attemptNumber}
            AND status IN ('fetching', 'downloading', 'finalizing')
          RETURNING id
        `;
        settled = true;
        clearInterval(entry.heartbeat);
        if (rows.length) {
          await removeSupersededBlobs(blobJobPrefix(job.workspace_id, job.id), blob.url, job.attemptNumber);
          if (supersededSource) await removeSupersededSource(supersededSource, uploadPath);
          logLine("info", `Done: ${uploadName} is in the cloud library.`);
        } else {
          // Only this attempt's unique upload can be removed safely.
          try { await deleteStagedBlobs([blob.url]); } catch (error) {
            logError(`Could not remove stale upload for ${job.id}`, error);
          }
        }
        if (active.get(job.id) === entry) active.delete(job.id);
      } catch (error) {
        if (entry.cancelled || isShuttingDown()) {
          // A killed process or aborted upload is a cancellation, not a failure.
          clearInterval(entry.heartbeat);
          if (active.get(job.id) === entry) active.delete(job.id);
          return;
        }
        await finishFailure(error instanceof Error ? error.message : "Download failed.");
      }
    });
  } catch (error) {
    await finishFailure(error instanceof Error ? error.message : "Could not start the download.");
  }
}

type PollResult = {
  delay: number;
  holdAwake: boolean;
};

/**
 * Poll one database independently of every other queue. All reads and writes
 * for a claimed job use this database's own connection and active-job map, so
 * identical UUIDs in two databases can never update each other's rows.
 */
export async function pollWorkerDatabase(
  database: WorkerDatabase,
  isShuttingDown: () => boolean,
  canClaim = true,
): Promise<PollResult> {
  const { sql, workerId, active } = database;
  let busy = active.size > 0;
  let hasQueuedJobs = false;
  let claimedThisLoop = false;
  // A broken fetch/Pool implementation can leave a promise pending forever.
  // Always return control to the per-database scheduler so a later poll can
  // recover instead of silently abandoning this queue.
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    watchdog = setTimeout(() => reject(new Error("Database poll timed out after 25 seconds")), 25_000);
  });
  try {
    await Promise.race([
      (async () => {
    if (!canClaim) {
      // yt-dlp is down; tell the queue why instead of silently waiting, and
      // only hold the Mac awake when the outage is actually holding work back.
      if (!database.announcedYtdlpOutage) {
        database.announcedYtdlpOutage = true;
        await sql`
          UPDATE download_jobs
          SET status_message = ${YT_DLP_OUTAGE_MESSAGE}, updated_at = now()
          WHERE status = 'queued' AND attempts < ${MAX_ATTEMPTS}
        `;
      }
      const queued = await sql`
        SELECT EXISTS (
          SELECT 1 FROM download_jobs WHERE status = 'queued' AND attempts < ${MAX_ATTEMPTS}
        ) AS has_queued
      `;
      hasQueuedJobs = Boolean(queued[0]?.has_queued);
    } else {
      if (database.announcedYtdlpOutage) {
        database.announcedYtdlpOutage = false;
        await sql`
          UPDATE download_jobs
          SET status_message = ${WAITING_MESSAGE}, updated_at = now()
          WHERE status = 'queued' AND attempts < ${MAX_ATTEMPTS}
            AND status_message = ${YT_DLP_OUTAGE_MESSAGE}
        `;
      }
      await sql`
        UPDATE download_jobs
        SET status = CASE WHEN attempts < ${MAX_ATTEMPTS} THEN 'queued' ELSE 'failed' END,
            worker_id = NULL, claimed_at = NULL,
            status_message = CASE WHEN attempts < ${MAX_ATTEMPTS}
              THEN 'Waiting for the local downloader…' ELSE 'Download failed.' END,
            error = CASE WHEN attempts < ${MAX_ATTEMPTS}
              THEN NULL ELSE 'The local downloader stopped responding.' END,
            updated_at = now()
        WHERE status IN ('fetching', 'downloading', 'finalizing')
          AND updated_at < now() - ${STALE_MINUTES} * interval '1 minute'
      `;
    }
    // Check cancellation before every claim so stopping a download never
    // waits for a long idle poll interval. Each active job checks itself;
    // a cancelled queued row is already excluded by claimNextJob.
    for (const [id, entry] of [...active]) {
      if (entry.cancelled) {
        active.delete(id);
        continue;
      }
      await cancelIfRequested(
        sql,
        { id, attemptNumber: entry.attemptNumber } as ClaimedJob,
        active,
      );
    }
    if (canClaim) {
      while (!isShuttingDown() && active.size < MAX_CONCURRENT) {
        const job = await claimNextJob(sql, workerId);
        if (!job) break;
        claimedThisLoop = true;
        busy = true;
        void runJob(sql, job, active, isShuttingDown);
      }
    }
    database.errorStep = 0;
    database.lastError = null;
      })(),
      deadline,
    ]);
  } catch (error) {
    // Log once per distinct failure so a long outage doesn't flood the log.
    // One offline database must never back off or suppress the other queue.
    const message = errText(error);
    if (message !== database.lastError) {
      logError(`[${database.name}] Queue poll failed`, error);
      database.lastError = message;
    }
    database.errorStep = Math.min(database.errorStep + 1, 10);
    busy = true;
  } finally {
    if (watchdog) clearTimeout(watchdog);
  }

  let delay: number;
  if (!canClaim) {
    delay = YTDLP_RETRY_MS;
  } else if (database.errorStep > 0) {
    delay = Math.min(
      ERROR_BACKOFF_MS * 2 ** (database.errorStep - 1),
      MAX_ERROR_BACKOFF_MS,
    );
  } else if (busy) {
    database.idleStep = 0;
    delay = POLL_MS;
  } else {
    delay = idlePollDelayMs(database.idleStep, database.isLocal);
    const idleBackoffLength = database.isLocal
      ? LOCAL_IDLE_BACKOFF_MS.length
      : REMOTE_IDLE_BACKOFF_MS.length;
    database.idleStep = Math.min(database.idleStep + 1, idleBackoffLength);
  }
  return {
    delay,
    holdAwake: shouldHoldSleepGuard({
      activeJobs: active.size,
      claimedThisLoop,
      ytdlpReady: canClaim,
      hasQueuedJobs,
    }),
  };
}

export async function requeueWorkerDatabase(database: WorkerDatabase): Promise<void> {
  for (const entry of database.active.values()) stopActiveJob(entry);
  try {
    await database.sql`
      UPDATE download_jobs
      SET status = 'queued', worker_id = NULL, claimed_at = NULL,
          status_message = 'Waiting for the local downloader…', updated_at = now()
      WHERE worker_id = ${database.workerId}
        AND status IN ('fetching', 'downloading', 'finalizing')
    `;
  } catch (error) {
    logError(`[${database.name}] Could not requeue active jobs`, error);
  }
}

async function main() {
  // Restart (via supervisor/launchd) when source code changes under this
  // long-lived process — see lib/workers/code-freshness.ts.
  const processStartedAt = Date.now();
  const watchedFiles = await collectWatchedSourceFiles(
    path.dirname(fileURLToPath(import.meta.url))
  );
  let codeChanged = false;
  if (workerDatabaseUrls().length === 0) {
    fail("DATABASE_URL is required. Run with: node --env-file=.env.local download-worker.ts");
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    fail("BLOB_READ_WRITE_TOKEN is required so finished videos reach the live app's cloud library.");
  }
  const databases = createWorkerDatabases();

  let ytdlpReady = await canRunYtdlp();
  if (!ytdlpReady) {
    logError(
      `yt-dlp is not runnable at ${pythonExecutable()}. The worker stays up and retries every ` +
        `${YTDLP_RETRY_MS / 1000}s and rebuilds the venv if it can; queued downloads wait until ` +
        "it works. Install it in that Python environment or point YTDLP_PYTHON at one that has it."
    );
  }

  let sleepGuard: { child: ChildProcess; expiresAt: number } | null = null;

  function holdSleepGuard() {
    if (process.platform !== "darwin") return;
    const now = Date.now();
    // Refresh while more than half the lease is still ahead of the loop, so a
    // slow poll iteration can never let the lease lapse mid-work.
    if (sleepGuard && now < sleepGuard.expiresAt - SLEEP_GUARD_LEASE_MS / 2) return;
    sleepGuard?.child.kill();
    const child = spawn("caffeinate", sleepGuardArgs(SLEEP_GUARD_LEASE_SECONDS), { stdio: "ignore" });
    child.once("error", () => {
      if (sleepGuard?.child === child) sleepGuard = null;
    });
    sleepGuard = { child, expiresAt: now + SLEEP_GUARD_LEASE_MS };
  }

  function releaseSleepGuard() {
    sleepGuard?.child.kill();
    sleepGuard = null;
  }

  let shuttingDown = false;
  const sleepGuardNeeded = new Set<WorkerDatabase>();
  const pollWaits = new Map<WorkerDatabase, { timer: ReturnType<typeof setTimeout>; wake: () => void }>();

  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    releaseSleepGuard();
    for (const wait of pollWaits.values()) {
      clearTimeout(wait.timer);
      wait.wake();
    }
    logLine("info", "Shutting down; requeueing active downloads…");
    await Promise.all(databases.map(requeueWorkerDatabase));
    process.exit(0);
  }
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  logLine(
    "info",
    `Download worker ready (${databases.map((database) => database.workerId).join(", ")}). ` +
      `Polling ${databases.map((database) => database.name).join(" + ")}. ` +
      `Videos save to ${downloadRoot()} and sync to the cloud library.`,
  );

  // Each database owns its clock. A 15-minute Neon idle delay or a stopped
  // Docker stack therefore cannot postpone polling the other queue.
  await Promise.all(databases.map(async (database) => {
    while (!shuttingDown) {
      const changed = await findFilesChangedSince(watchedFiles, processStartedAt);
      if (changed.length > 0) {
        if (!codeChanged) {
          codeChanged = true;
          logLine(
            "info",
            `Source code changed since startup (${changed.map((f) => path.relative(path.dirname(fileURLToPath(import.meta.url)), f)).join(", ")}); restarting worker…`
          );
        }
        shuttingDown = true;
        break;
      }
      if (!ytdlpReady) {
        await bootstrapYtdlp();
        ytdlpReady = await canRunYtdlp();
        if (ytdlpReady) logLine("info", "yt-dlp is available again; picking up downloads.");
      }
      const result = await pollWorkerDatabase(database, () => shuttingDown, ytdlpReady);
      // The guard is the union of all queues: one idle database must not
      // release the lease while another still has work in flight.
      if (result.holdAwake) sleepGuardNeeded.add(database);
      else sleepGuardNeeded.delete(database);
      if (sleepGuardNeeded.size > 0) holdSleepGuard();
      else releaseSleepGuard();
      if (shuttingDown) break;
      await new Promise<void>((resolve) => {
        const wait = {
          timer: setTimeout(() => {
            pollWaits.delete(database);
            resolve();
          }, result.delay),
          wake: resolve,
        };
        pollWaits.set(database, wait);
      });
    }
  }));

  if (codeChanged) {
    // Hand active downloads back to the queue, then exit 75 so the
    // supervisor (launchd KeepAlive / worker-supervise) restarts us on
    // current code instead of the stale copy loaded at startup.
    releaseSleepGuard();
    await Promise.all(databases.map(requeueWorkerDatabase));
    process.exitCode = CODE_CHANGE_EXIT_CODE;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    logLine("error", error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}