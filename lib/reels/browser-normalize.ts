import { loadFfmpegLibs } from "./ffmpeg-loader";
import { NORMALIZE_JOB_HEADER, type NormalizePhase } from "./normalize-progress";

const CORE_BASE = "https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm";

export type BrowserTranscodeOptions = {
  preserveAspect?: boolean;
  aspectRatio?: "16:9" | "9:16";
  /**
   * Explicit output canvas. `fill` cover-crops like the legacy aspectRatio
   * modes; `fit` letterboxes (black bars) preserving the whole picture.
   * Wins over preserveAspect/aspectRatio when set.
   */
  outputSize?: { width: number; height: number; fit: "fit" | "fill" };
  muteAudio?: boolean;
};

/**
 * Mirror of the server transcode (H.264/AAC 1080×1920 faststart) with the same
 * Facebook-safe audio/video spec: constant frame rate, stereo AAC at 48 kHz,
 * and repaired audio timestamps. The wasm encoder is single-threaded and
 * CPU-bound, so it uses a fast x264 preset.
 */
export function buildBrowserTranscodeArgs(
  inputName: string,
  outputName: string,
  options: BrowserTranscodeOptions = {}
): string[] {
  return [
    "-i",
    inputName,
    "-vf",
    options.outputSize
      ? options.outputSize.fit === "fill"
        ? `scale=${options.outputSize.width}:${options.outputSize.height}:force_original_aspect_ratio=increase,crop=${options.outputSize.width}:${options.outputSize.height}`
        : `scale=${options.outputSize.width}:${options.outputSize.height}:force_original_aspect_ratio=decrease,pad=${options.outputSize.width}:${options.outputSize.height}:(ow-iw)/2:(oh-ih)/2`
      : options.preserveAspect
        ? "scale=trunc(iw/2)*2:trunc(ih/2)*2"
        : options.aspectRatio === "16:9"
          ? "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080"
          : "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
    "-c:v",
    "libx264",
    "-crf",
    "20",
    "-preset",
    "veryfast",
    "-pix_fmt",
    "yuv420p",
    "-fps_mode",
    "cfr",
    ...(options.muteAudio
      ? ["-an"]
      : [
          "-c:a",
          "aac",
          "-b:a",
          "128k",
          "-ar",
          "48000",
          "-ac",
          "2",
          "-af",
          "aresample=async=1:first_pts=0",
        ]),
    "-movflags",
    "+faststart",
    outputName,
  ];
}

/**
 * Probe whether this browser can actually decode the blob by loading its first
 * frame in a detached video element. Safari reports AV1/HEVC as an error here,
 * which is exactly the case that needs the in-browser transcode.
 */
export function canBrowserPlay(blob: Blob): Promise<boolean> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const video = document.createElement("video");
    video.muted = true;
    const timer = setTimeout(() => done(false), 8000);
    const cleanup = () => {
      clearTimeout(timer);
      video.onloadeddata = null;
      video.onerror = null;
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
    const done = (ok: boolean) => {
      cleanup();
      resolve(ok);
    };
    video.onloadeddata = () => done(true);
    video.onerror = () => done(false);
    video.src = url;
    video.load();
  });
}

/** Lossless remux of an already-encoded MP4 into a progressive (faststart)
 * MP4, `-c copy` — no re-encode, so it takes seconds. MediaRecorder emits
 * fragmented MP4 (duration lives in the fragments, mvhd reads 0, which the
 * publish route rejects); the remux produces the plain progressive file both
 * the duration check and Facebook expect. */
export function buildBakeRemuxArgs(
  inputName: string,
  outputName: string
): string[] {
  return ["-i", inputName, "-c", "copy", "-movflags", "+faststart", outputName];
}

export function buildAudioStripArgs(
  inputName: string,
  outputName: string
): string[] {
  return [
    "-i",
    inputName,
    "-map",
    "0:v:0",
    "-c:v",
    "copy",
    "-an",
    "-movflags",
    "+faststart",
    outputName,
  ];
}

/**
 * Stream-copy trim of the main clip. `-c copy` never re-encodes, so the cut
 * can only snap to the nearest keyframe at/after `-ss`; the fallback in
 * trimVideoInBrowser re-encodes when a keyframe-accurate cut is required.
 */
export function buildTrimArgs(
  inputName: string,
  outputName: string,
  range: { startSec: number; endSec: number }
): string[] {
  return [
    "-ss",
    String(range.startSec),
    "-to",
    String(range.endSec),
    "-i",
    inputName,
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    outputName,
  ];
}

async function runFfmpegInBrowser(
  blob: Blob,
  name: string,
  buildArgs: (inputName: string, outputName: string) => string[],
  onProgress?: (ratio: number) => void,
  fallbackBuildArgs?: (inputName: string, outputName: string) => string[]
): Promise<File> {
  // The loader's dynamic imports can stall on a bad network just like the
  // CDN fetches below — bound them so the composer's fallback still runs.
  const { FFmpeg, toBlobURL, fetchFile } = await withTimeout(
    loadFfmpegLibs(),
    60_000,
    "Loading the video converter libraries"
  );
  const ffmpeg = new FFmpeg();
  ffmpeg.on("progress", ({ progress }) => {
    onProgress?.(Math.max(0, Math.min(1, progress)));
  });
  const inputName = `input${name.match(/\.[A-Za-z0-9]+$/)?.[0] ?? ".mp4"}`;
  const outputName = "output.mp4";
  try {
    // The wasm core comes from a CDN and runs in a worker; either can stall on
    // a bad network or an unsupported browser. Bound every stage so a failure
    // falls back to the original instead of hanging the composer.
    const [coreURL, wasmURL] = await withTimeout(
      Promise.all([
        toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, "text/javascript"),
        toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, "application/wasm"),
      ]),
      60_000,
      "Downloading the video converter"
    );
    await withTimeout(
      ffmpeg.load({ coreURL, wasmURL }),
      60_000,
      "Loading the video converter"
    );
    await ffmpeg.writeFile(inputName, await fetchFile(blob));
    let code = await withTimeout(
      ffmpeg.exec(buildArgs(inputName, outputName)),
      180_000,
      "Converting the video"
    );
    if (code !== 0 && fallbackBuildArgs) {
      code = await withTimeout(
        ffmpeg.exec(["-y", ...fallbackBuildArgs(inputName, outputName)]),
        180_000,
        "Converting the video"
      );
    }
    if (code !== 0) throw new Error("The browser video converter failed.");
    const data = await ffmpeg.readFile(outputName);
    if (!(data instanceof Uint8Array) || data.length === 0) {
      throw new Error("The browser video converter produced no output.");
    }
    const base = name.replace(/\.[^.]+$/, "");
    return new File([new Uint8Array(data)], `${base}.mp4`, { type: "video/mp4" });
  } finally {
    ffmpeg.terminate();
  }
}

function withTimeout<T>(task: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    task,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`${label} timed out.`)), ms);
    }),
  ]);
}

/**
 * Transcode to H.264 in the browser with ffmpeg.wasm (single-thread core, no
 * cross-origin isolation needed). Used only when server normalization is
 * unavailable and the browser cannot play the original.
 */
export async function transcodeInBrowser(
  blob: Blob,
  name: string,
  onProgress?: (ratio: number) => void,
  options: BrowserTranscodeOptions = {}
): Promise<File> {
  return runFfmpegInBrowser(
    blob,
    name,
    (inputName, outputName) =>
      buildBrowserTranscodeArgs(inputName, outputName, options),
    onProgress
  );
}

/**
 * Trim the A-roll clip to [startSec, endSec) in the browser. Tries a lossless
 * stream copy first (seconds); when the cut misses a keyframe ffmpeg fails,
 * and the fallback re-encodes the same window at the original aspect ratio.
 */
export async function trimVideoInBrowser(
  blob: Blob,
  name: string,
  range: { startSec: number; endSec: number },
  onProgress?: (ratio: number) => void
): Promise<File> {
  return runFfmpegInBrowser(
    blob,
    name,
    (inputName, outputName) => buildTrimArgs(inputName, outputName, range),
    onProgress,
    (inputName, outputName) => [
      "-ss",
      String(range.startSec),
      "-to",
      String(range.endSec),
      ...buildBrowserTranscodeArgs(inputName, outputName, {
        preserveAspect: true,
      }),
    ]
  );
}

export async function stripAudioInBrowser(
  blob: Blob,
  name: string,
  onProgress?: (ratio: number) => void,
  options: Pick<BrowserTranscodeOptions, 'preserveAspect'> = {}
): Promise<File> {
  return runFfmpegInBrowser(
    blob,
    name,
    buildAudioStripArgs,
    onProgress,
    (inputName, outputName) =>
      buildBrowserTranscodeArgs(inputName, outputName, {
        preserveAspect: options.preserveAspect,
        muteAudio: true,
      })
  );
}

/**
 * Turns a bake recording (lib/reels/bake.ts) into the publishable file, fully
 * in the browser: MP4 bakes remux losslessly to progressive faststart MP4
 * (seconds), WebM bakes transcode to H.264 (slower). Runs without the server
 * so baked animations survive where /api/reels/prepare does not — Vercel has
 * no ffmpeg, and the old flow silently dropped the bake there.
 */
export async function finalizeBakedVideo(
  blob: Blob,
  onProgress?: (ratio: number) => void,
  options: BrowserTranscodeOptions & { name?: string } = {}
): Promise<File> {
  const isMp4 = blob.type.includes("mp4");
  const name = options.name ?? (isMp4 ? "baked-reel.mp4" : "baked-reel.webm");
  return runFfmpegInBrowser(
    blob,
    name,
    isMp4
      ? buildBakeRemuxArgs
      : (inputName, outputName) =>
          buildBrowserTranscodeArgs(inputName, outputName, options),
    onProgress
  );
}

/**
 * Server-first normalization with a browser fallback. On runtimes without
 * ffmpeg (Vercel) the prepare route answers 503; there we keep the original
 * when the browser can already play it, and transcode in-browser otherwise.
 * Non-503 failures (e.g. duration validation) still surface as errors.
 */
/**
 * Progress reported in phases: the upload (measured by XHR, since fetch cannot
 * report upload progress), then the server transcode (polled from the prepare
 * progress endpoint while the POST is in flight), or the in-browser
 * ffmpeg.wasm transcode.
 */
export type NormalizeProgress = {
  phase: NormalizePhase | 'uploading';
  /** 0–1, or null while the phase has no measurable progress. */
  pct: number | null;
};

const PROGRESS_POLL_MS = 400;
// Bound a hung server so the bar (and poller) can't run forever; generous
// enough for a 1 GB upload on a slow link plus the 180 s transcode budget.
const NORMALIZE_TIMEOUT_MS = 15 * 60_000;

function newNormalizeJobId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function pollNormalizeProgress(
  jobId: string,
  onProgress: (progress: NormalizeProgress) => void,
  stopped: () => boolean
): void {
  void (async () => {
    // Best-effort: the POST itself carries the real outcome; a missed poll
    // just means the bar keeps its last value (or its indeterminate state).
    while (!stopped()) {
      try {
        const res = await fetch(
          `/api/reels/prepare/progress?job=${encodeURIComponent(jobId)}`,
          { cache: 'no-store' }
        );
        if (res.ok) {
          const state = (await res.json()) as {
            phase?: string;
            pct?: unknown;
          };
          if (state.phase === 'probing' || state.phase === 'transcoding') {
            onProgress({
              phase: state.phase,
              pct: typeof state.pct === 'number' ? state.pct : null,
            });
          }
        }
      } catch {
        // Ignore — see above.
      }
      await new Promise((resolve) => setTimeout(resolve, PROGRESS_POLL_MS));
    }
  })();
}

function postVideoWithProgress(
  form: FormData,
  jobId: string,
  onProgress: (progress: NormalizeProgress) => void
): Promise<{ status: number; blob: Blob }> {
  return new Promise((resolve, reject) => {
    let polling = true;
    const stopPolling = () => {
      polling = false;
    };
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/reels/prepare');
    xhr.timeout = NORMALIZE_TIMEOUT_MS;
    xhr.setRequestHeader(NORMALIZE_JOB_HEADER, jobId);
    xhr.responseType = 'blob';
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress({ phase: 'uploading', pct: event.loaded / event.total });
      }
    };
    // Only poll once the upload has landed: before that the server has no
    // job registered, so every poll would 404.
    xhr.upload.onload = () => {
      onProgress({ phase: 'uploading', pct: 1 });
      pollNormalizeProgress(jobId, onProgress, () => !polling);
    };
    const fail = () => {
      stopPolling();
      reject(new Error('The video could not be normalized.'));
    };
    xhr.onload = () => {
      stopPolling();
      resolve({ status: xhr.status, blob: xhr.response as Blob });
    };
    xhr.onerror = fail;
    xhr.onabort = fail;
    xhr.ontimeout = fail;
    xhr.send(form);
  });
}

export async function normalizeVideo(
  blob: Blob,
  name: string,
  onProgress?: (progress: NormalizeProgress) => void
): Promise<{ file: File; normalized: boolean; error?: string }> {
  const original = () =>
    new File([blob], name, { type: blob.type || 'video/mp4' });
  const form = new FormData();
  form.append('video', blob, name);
  const report = onProgress ?? (() => {});
  const res = await postVideoWithProgress(form, newNormalizeJobId(), report);
  if (res.status >= 200 && res.status < 300) {
    const out = res.blob;
    const base = name.replace(/\.[^.]+$/, '');
    return {
      file: new File([out], `${base}.mp4`, { type: 'video/mp4' }),
      normalized: true,
    };
  }
  const data = (await res.blob
    .text()
    .then((text) => JSON.parse(text) as { error?: string } | null)
    .catch(() => null)) as { error?: string } | null;
  if (res.status !== 503) {
    return {
      file: original(),
      normalized: false,
      error: data?.error ?? 'The video could not be normalized.',
    };
  }
  if (await canBrowserPlay(blob)) {
    return { file: original(), normalized: false };
  }
  try {
    return {
      file: await transcodeInBrowser(blob, name, (ratio) =>
        onProgress?.({ phase: 'transcoding', pct: ratio })
      ),
      normalized: true,
    };
  } catch (error) {
    return {
      file: original(),
      normalized: false,
      error:
        error instanceof Error
          ? error.message
          : 'The video could not be normalized in this browser.',
    };
  }
}
