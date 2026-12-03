import { spawn } from 'node:child_process';

function run(
  command: string,
  args: string[],
  timeoutMs: number,
  onStdout?: (chunk: string) => void
): Promise<{ code: number | null; output: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      output += text;
      onStdout?.(text);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      output += text;
      stderr += text;
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    timer.unref();
    child.once('error', () => {
      clearTimeout(timer);
      resolve({ code: -1, output, stderr });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output, stderr });
    });
  });
}

export async function probeVideoDurationSeconds(
  file: string
): Promise<number | null> {
  const { code, output } = await run(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'json',
      file,
    ],
    15_000
  );
  if (code === 0) {
    try {
      const parsed = JSON.parse(output) as { format?: { duration?: string } };
      const duration = Number(parsed.format?.duration);
      if (Number.isFinite(duration) && duration > 0) return duration;
    } catch {
      // Fall through to the packet-timestamp probe below.
    }
  }

  // MediaRecorder writes Matroska/WebM without a duration in the header, so
  // ffprobe reports "N/A" for baked reels. Recover the real length from the
  // last packet timestamp of any stream.
  const packets = await run(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'packet=pts_time',
      '-of',
      'csv=p=0',
      file,
    ],
    30_000
  );
  if (packets.code === 0) {
    let longest = 0;
    for (const line of packets.output.split('\n')) {
      const value = Number(line.split(',')[0]);
      if (Number.isFinite(value) && value > longest) longest = value;
    }
    if (longest > 0) return longest;
  }
  return null;
}

/**
 * Normalize uploaded reel videos to what Facebook and every browser expect:
 * H.264/AAC, 1080×1920 cover-cropped, constant frame rate, stereo 48 kHz
 * audio, faststart MP4. `aresample=async` bridges the timestamp gaps common in
 * VFR downloads — those leave the soundtrack choppy once Facebook re-encodes.
 * `veryfast` keeps the transcode inside the request budget on small servers.
 */
export function buildReelTranscodeArgs(
  inputPath: string,
  outputPath: string
): string[] {
  return [
    '-y',
    '-v',
    'error',
    '-i',
    inputPath,
    '-vf',
    'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920',
    '-c:v',
    'libx264',
    '-crf',
    '20',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-fps_mode',
    'cfr',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-af',
    'aresample=async=1:first_pts=0',
    '-movflags',
    '+faststart',
    outputPath,
  ];
}

/**
 * Parse ffmpeg's `-progress` output (`out_time=HH:MM:SS.microseconds`), which
 * is stable across ffmpeg versions — unlike out_time_ms, whose unit changed
 * between major releases. When a flush carries several ticks, the last one is
 * the current progress.
 */
export function parseFfmpegOutTimeSeconds(line: string): number | null {
  const matches = line.matchAll(
    /(?:^|\n)out_time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/g
  );
  let last: number | null = null;
  for (const match of matches) {
    const seconds =
      Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    if (Number.isFinite(seconds) && seconds >= 0) last = seconds;
  }
  return last;
}

export async function transcodeToReelFootage(
  inputPath: string,
  outputPath: string,
  options: {
    /** Input duration, when a probe already knows it — turns ffmpeg's
     * out_time ticks into a completion ratio. */
    durationSeconds?: number | null;
    onProgress?: (pct: number | null) => void;
  } = {}
): Promise<void> {
  const { durationSeconds, onProgress } = options;
  let lineBuffer = '';
  const handleStdout = onProgress
    ? (chunk: string) => {
        lineBuffer += chunk;
        // `-progress pipe:1` emits key=value lines; only look at complete ones.
        const lastNewline = lineBuffer.lastIndexOf('\n');
        if (lastNewline === -1) return;
        const complete = lineBuffer.slice(0, lastNewline + 1);
        lineBuffer = lineBuffer.slice(lastNewline + 1);
        const outTime = parseFfmpegOutTimeSeconds(complete);
        if (outTime === null) return;
        if (durationSeconds && durationSeconds > 0) {
          // Hold just under 100% until ffmpeg actually exits: the tail of the
          // transcode (faststart relocation) happens after the last tick.
          onProgress(Math.min(0.99, outTime / durationSeconds));
        } else {
          onProgress(null);
        }
      }
    : undefined;
  const { code, output, stderr } = await run(
    'ffmpeg',
    [
      ...buildReelTranscodeArgs(inputPath, outputPath),
      '-progress',
      'pipe:1',
      '-nostats',
    ],
    180_000,
    handleStdout
  );
  if (code !== 0) {
    // Prefer stderr: stdout is `-progress` key/value lines at this point.
    const detail = (stderr.trim() || output.trim()).slice(-300);
    throw new Error(
      `Could not process the footage: ${detail || 'ffmpeg failed'}`
    );
  }
  onProgress?.(1);
}

/**
 * FFmpeg transcoding spawns local processes — only ever legal where the app
 * runs on the user's own machine, never on Vercel. Dev runs qualify;
 * production requires an explicit opt-in.
 */
export function localRuntimeEnabled(): boolean {
  return (
    process.env.NODE_ENV === 'development' ||
    process.env.ENABLE_LOCAL_VIDEO_PROCESSING === '1' ||
    process.env.HYPERFRAMES_ENABLE_RENDER === '1'
  );
}
