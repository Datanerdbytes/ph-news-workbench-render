import { spawn } from 'node:child_process';
import os from 'node:os';
import { guardedSpawn, signalProcessTree } from './media-egress';
import { mediaSandboxAvailability } from './media-sandbox';
import path from 'node:path';

/**
 * What POST /api/live/resolve hands back to the Live Page preview.
 *
 * `mode: 'direct'` — `playableUrl` is a stream a browser or ffmpeg can open
 * as-is. `mode: 'staged'` — yt-dlp found no playable URL at all (DASH-only
 * sources such as Facebook replay VODs expose only http_dash_segments
 * fragment lists), but the pump can still broadcast it by piping
 * video-only/audio-only feeds through yt-dlp (see staged mode in
 * lib/live/pump.ts): `playableUrl` is null and there is no preview.
 */
export type ResolvedVideo = {
  title: string;
  isLive: boolean;
  playableUrl: string | null;
  /**
   * Audio-only manifest for live sources that only expose video-only HLS
   * variants (YouTube lives: every muxed-by-height itag is acodec=none and
   * the audio ships as separate itag 233/234 manifests). The pump opens it
   * as a second ffmpeg input so the broadcast carries audio — Facebook
   * ingest drops audio-less connections. Null unless both a video-only
   * manifest was picked and a separate audio manifest exists.
   */
  audioUrl: string | null;
  mode: 'direct' | 'staged';
  extractor: string;
};

export type ResolveErrorCode =
  | 'invalid_url'
  | 'unavailable'
  | 'auth_required'
  | 'unsupported'
  | 'timeout'
  | 'media_isolation_unavailable'
  | 'failed';

export class ResolveError extends Error {
  readonly code: ResolveErrorCode;

  constructor(code: ResolveErrorCode, message: string) {
    super(message);
    this.name = 'ResolveError';
    this.code = code;
  }
}

/** yt-dlp -J on a busy site can stall; past this we kill it and report.
 * YouTube live streams need time to fetch the page, run JS challenges,
 * and extract the HLS manifest — 20s is often too little. */
const RESOLVE_TIMEOUT_MS = 60_000;

/**
 * yt-dlp's `-J` payload. Only the fields the resolver needs are typed; the
 * rest is passed through untouched.
 */
type YtdlpInfo = {
  title?: unknown;
  is_live?: unknown;
  url?: unknown;
  manifest_url?: unknown;
  extractor?: unknown;
  extractor_key?: unknown;
  formats?: {
    url?: unknown;
    protocol?: unknown;
    ext?: unknown;
    vcodec?: unknown;
    acodec?: unknown;
    height?: unknown;
    width?: unknown;
    tbr?: unknown;
  }[];
};

type ManifestFormat = {
  url: string;
  height: number;
  width: number;
  tbr: number;
  acodec: string | null;
  vcodec: string | null;
};

/** Parses a yt-dlp format field as a number; missing or unparseable is 0. */
function formatNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

type YtdlpRun = { code: number | null; stdout: string; stderr: string };

/**
 * Dev machines run yt-dlp inside the YT_DLP venv — the same companion setup
 * download-worker.ts uses. YTDLP_PYTHON overrides the interpreter. Shared
 * with the staged pump's feeder lookup (lib/live/pump.ts).
 */
export function pythonExecutable(): string {
  if (process.env.YTDLP_PYTHON) return process.env.YTDLP_PYTHON;
  const suffix = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python';
  return path.join(os.homedir(), 'python-project', 'Projects', 'YT_DLP', 'my_venv', suffix);
}

/**
 * Where to find yt-dlp, in order: an explicit YTDLP_PATH, the binary on PATH
 * (this is what the Dockerfile installs), then the local venv. The URL is
 * always the last argv element and stays a single element.
 */
function ytDlpCandidates(url: string): { command: string; args: string[] }[] {
  // `--js-runtimes node` mirrors download-worker.ts buildYtdlpArgs — recent
  // yt-dlp needs a JS runtime for sites whose challenge code runs in JS
  // (required for YouTube).
  const args = ['-J', '--no-playlist', '--js-runtimes', 'node', url];
  const candidates: { command: string; args: string[] }[] = [];
  const envPath = process.env.YTDLP_PATH?.trim();
  if (envPath) candidates.push({ command: envPath, args });
  candidates.push({ command: 'yt-dlp', args });
  candidates.push({
    command: pythonExecutable(),
    args: ['-m', 'yt_dlp', ...args],
  });
  return candidates;
}

/** The binary at this location could not start at all (ENOENT, EACCES, …). */
class SpawnUnavailableError extends Error {}

/**
 * Async `--version` pre-flight: resolves true only when the binary runs and
 * exits 0. Uses spawn (never spawnSync) so a hung or missing binary cannot
 * block the request event loop; a hard timeout bounds each probe.
 */
function probeYtdlpVersion(command: string, args: string[]): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, [...args, '--version'], { stdio: 'ignore' });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      resolve(false);
    }, 15_000);
    timer.unref?.();
    child.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.once('close', (code: number | null) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

/**
 * Runs one yt-dlp candidate to completion. Spawn failures reject with
 * SpawnUnavailableError (caller tries the next candidate); a stall rejects
 * with ResolveError `timeout` after killing the child.
 */
async function runYtdlp(
  command: string,
  args: string[]
): Promise<YtdlpRun> {
  // The sandbox wraps the command line (shell-escaped) and enforces the
  // egress policy on the process tree.
  const child = await guardedSpawn(command, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => {
      timedOut = true;
      // The child is the sandbox's detached shell wrapper — a direct kill
      // would strand the yt-dlp grandchild. Signal the whole tree instead.
      signalProcessTree(child, 'SIGKILL');
    }, RESOLVE_TIMEOUT_MS);
    timer.unref();
    child.once('error', () => {
      clearTimeout(timer);
      reject(new SpawnUnavailableError());
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(
          new ResolveError(
            'timeout',
            'The video link took too long to resolve. Try again in a moment.'
          )
        );
        return;
      }
      resolve({ code, stdout, stderr });
    });
  });
}

function isHttpUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value);
}

/** Audio and video in one http(s) file — plays in every browser as-is. */
function isProgressiveFormat(format: {
  url?: unknown;
  protocol?: unknown;
  vcodec?: unknown;
  acodec?: unknown;
}): boolean {
  return (
    isHttpUrl(format.url) &&
    (format.protocol === 'http' || format.protocol === 'https') &&
    typeof format.vcodec === 'string' &&
    format.vcodec !== 'none' &&
    typeof format.acodec === 'string' &&
    format.acodec !== 'none'
  );
}

/** HLS manifest formats are what live streams and hls.js/ffmpeg need. */
function isManifestFormat(format: { url?: unknown; protocol?: unknown }): boolean {
  const protocol = typeof format.protocol === 'string' ? format.protocol : '';
  return isHttpUrl(format.url) && /m3u8|hls/i.test(protocol);
}

type PickedManifests = {
  playableUrl: string | null;
  audioUrl: string | null;
};

function pickPlayableUrl(info: YtdlpInfo): PickedManifests {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  if (info.is_live === true) {
    // Live sources only make sense through their manifest. yt-dlp often lists
    // several HLS variants — pick the highest-resolution one so a YouTube live
    // broadcast doesn't default to the first (often lowest) variant listed.
    const manifests = formats
      .filter(isManifestFormat)
      .filter((format): format is ManifestFormat => isHttpUrl(format.url))
      .map((format) => ({
        format,
        height: formatNumber(format.height),
        width: formatNumber(format.width),
        tbr: formatNumber(format.tbr),
        acodec: typeof format.acodec === 'string' ? format.acodec : null,
        vcodec: typeof format.vcodec === 'string' ? format.vcodec : null,
      }))
      .sort(
        (a, b) =>
          b.height - a.height || b.width - a.width || b.tbr - a.tbr
      );
    // Audio-only manifests (vcodec 'none') never carry video: sort them out
    // before the video pick. They rank last by height anyway, but an explicit
    // split keeps a video-less source from ever being chosen as the broadcast.
    const videoManifests = manifests.filter((m) => m.vcodec !== 'none');
    const audioManifests = manifests
      .filter((m) => m.vcodec === 'none')
      .sort((a, b) => b.tbr - a.tbr);
    if (videoManifests.length) {
      const video = videoManifests[0];
      // A video-only manifest (acodec 'none') needs the audio shipped
      // separately — pair it with the highest-bitrate audio manifest so the
      // pump can open both as ffmpeg inputs.
      const audioUrl =
        video.acodec === 'none' && audioManifests.length
          ? audioManifests[0].format.url
          : null;
      return { playableUrl: video.format.url, audioUrl };
    }
    if (audioManifests.length) {
      return { playableUrl: audioManifests[0].format.url, audioUrl: null };
    }
    if (isHttpUrl(info.manifest_url))
      return { playableUrl: info.manifest_url, audioUrl: null };
  } else {
    // VOD: prefer a progressive mp4, then any progressive file, then a
    // manifest the player/ffmpeg can adapt from.
    const mp4 = formats.find(
      (format) => isProgressiveFormat(format) && format.ext === 'mp4'
    );
    if (mp4 && isHttpUrl(mp4.url)) return { playableUrl: mp4.url, audioUrl: null };
    const progressive = formats.find(isProgressiveFormat);
    if (progressive && isHttpUrl(progressive.url))
      return { playableUrl: progressive.url, audioUrl: null };
    const manifest = formats.find(isManifestFormat);
    if (manifest && isHttpUrl(manifest.url))
      return { playableUrl: manifest.url, audioUrl: null };
    if (isHttpUrl(info.manifest_url))
      return { playableUrl: info.manifest_url, audioUrl: null };
  }
  if (isHttpUrl(info.url)) return { playableUrl: info.url, audioUrl: null };
  return { playableUrl: null, audioUrl: null };
}

/**
 * Maps yt-dlp's failure output onto the resolver error codes. Only friendly
 * English reaches callers — raw stderr never leaves this module's run().
 */
function classifyFailure(stderr: string): ResolveError {
  const message = stderr.toLowerCase();
  if (
    /video unavailable|private video|removed by the uploader|has been removed|no longer available/.test(
      message
    )
  ) {
    return new ResolveError(
      'unavailable',
      'That video is unavailable — it may have been removed or made private.'
    );
  }
  if (
    /sign in|log in|login|age.restrict|confirm your age|not a bot|cookies|join this channel|members[- ]only/.test(
      message
    )
  ) {
    return new ResolveError(
      'auth_required',
      'The source site is asking for a sign-in or a bot check the server cannot complete. Try another public link.'
    );
  }
  if (/unsupported url|is not a valid url/.test(message)) {
    return new ResolveError(
      'unsupported',
      'That link is not a supported video page.'
    );
  }
  return new ResolveError('failed', 'The video link could not be resolved.');
}

/**
 * Resolves a public video link to the stream address behind it by running
 * `yt-dlp -J --no-playlist <url>`. Live streams resolve to their HLS
 * manifest, VODs to a progressive mp4 (falling back to a manifest). A source
 * with no playable URL at all classifies as `staged` — still a success, the
 * pump pipes it through yt-dlp feeders.
 */
export async function resolveVideoUrl(url: string): Promise<ResolvedVideo> {
  const target = typeof url === 'string' ? url.trim() : '';
  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    throw new ResolveError(
      'invalid_url',
      'Paste a full video link starting with http:// or https://.'
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ResolveError(
      'invalid_url',
      'Only http:// and https:// video links can be resolved.'
    );
  }

  // Fail closed before yt-dlp can run: without verified socket-level
  // isolation its extractor requests, redirects, and fragment fetches are
  // not constrained by the URL checks above.
  const isolation = mediaSandboxAvailability();
  if (!isolation.available) {
    throw new ResolveError('media_isolation_unavailable', isolation.reason);
  }

  // Pick the first yt-dlp candidate that can actually run — a pre-flight
  // `--version` probe (fixed args, no user input, no sandbox needed). The
  // probe runs asynchronously: a spawnSync here would block the request
  // event loop for up to 15s per candidate while a binary hangs.
  let candidate = null;
  for (const option of ytDlpCandidates(target)) {
    if (await probeYtdlpVersion(option.command, option.args.slice(0, -1))) {
      candidate = option;
      break;
    }
  }
  if (!candidate) {
    throw new ResolveError(
      'failed',
      'yt-dlp is not available on the server, so the link cannot be resolved.'
    );
  }

  // The sandbox wraps the candidate: shell-escaped, pinned egress policy.
  const run = await runYtdlp(candidate.command, candidate.args);
  if (!run) {
    throw new ResolveError(
      'failed',
      'yt-dlp is not available on the server, so the link cannot be resolved.'
    );
  }

  if (run.code !== 0) {
    throw classifyFailure(run.stderr);
  }

  let info: YtdlpInfo;
  try {
    info = JSON.parse(run.stdout) as YtdlpInfo;
  } catch {
    throw new ResolveError('failed', 'The video link could not be resolved.');
  }

  const title =
    typeof info.title === 'string' && info.title.trim()
      ? info.title
      : 'Untitled video';
  const extractor =
    typeof info.extractor_key === 'string' && info.extractor_key
      ? info.extractor_key
      : typeof info.extractor === 'string' && info.extractor
        ? info.extractor
        : 'unknown';

  const picked = pickPlayableUrl(info);
  if (!picked.playableUrl) {
    // No progressive/HLS format, no manifest_url, no top-level url — the
    // DASH-only shape Facebook replay VODs return. Not an error: the pump
    // can pipe these through two yt-dlp feeder processes (staged mode), so
    // we hand back a successful classification instead of failing. The
    // preview is unavailable for such sources; going live still works.
    return {
      title,
      isLive: info.is_live === true,
      playableUrl: null,
      audioUrl: null,
      mode: 'staged',
      extractor,
    };
  }

  return {
    title,
    isLive: info.is_live === true,
    playableUrl: picked.playableUrl,
    audioUrl: picked.audioUrl,
    mode: 'direct',
    extractor,
  };
}
