import { spawn } from 'node:child_process';
import type { YouTubeVideoMetadata } from '@/lib/youtube-shorts';

export class VideoProbeError extends Error {
  constructor() {
    super('We could not verify the video. Choose a valid MP4 or MOV video.');
    this.name = 'VideoProbeError';
  }
}

type ProbeStream = {
  codec_type?: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  side_data_list?: { rotation?: number | string }[];
  tags?: { rotate?: string };
};

function positiveNumber(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** Convert storage geometry to what YouTube and viewers actually see. */
export function displayVideoDimensions(stream: ProbeStream): {
  width: number;
  height: number;
} {
  const encodedWidth = positiveNumber(stream.width);
  const encodedHeight = positiveNumber(stream.height);
  if (!encodedWidth || !encodedHeight) throw new VideoProbeError();

  const [sarWidth, sarHeight] = (stream.sample_aspect_ratio ?? '1:1')
    .split(':')
    .map(Number);
  const sampleRatio =
    Number.isFinite(sarWidth) && Number.isFinite(sarHeight) &&
    sarWidth > 0 && sarHeight > 0
      ? sarWidth / sarHeight
      : 1;
  const sideDataRotation = stream.side_data_list?.find(
    (item) => item.rotation !== undefined
  )?.rotation;
  const rotation = Number(sideDataRotation ?? stream.tags?.rotate ?? 0);
  const quarterTurn = Math.abs(Math.round(rotation)) % 180 === 90;

  const displayWidth = encodedWidth * sampleRatio;
  return quarterTurn
    ? { width: encodedHeight, height: displayWidth }
    : { width: displayWidth, height: encodedHeight };
}

/**
 * Local metadata probing of an app-created temp file. No shell, network URL,
 * or user-provided argument is accepted, and the whole process group is
 * killed on timeout. Output is capped so malformed media cannot grow memory.
 */
export async function probeVideoMetadata(
  filePath: string
): Promise<YouTubeVideoMetadata> {
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      'ffprobe',
      [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries',
        'stream=codec_type,width,height,sample_aspect_ratio:stream_tags=rotate:stream_side_data=rotation:format=duration',
        '-of', 'json',
        '-i', filePath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' }
    );
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(stdout);
    };
    const stop = () => {
      if (child.pid && process.platform !== 'win32') {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
      } else {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => {
      stop();
      finish(new VideoProbeError());
    }, 15_000);
    timer.unref();
    child.once('error', () => finish(new VideoProbeError()));
    child.once('close', (code) => {
      if (code === 0) finish();
      else finish(new VideoProbeError());
    });
    for (const [stream, append] of [
      [child.stdout, (text: string) => { stdout += text; }],
      [child.stderr, (text: string) => { stderr += text; }],
    ] as const) {
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        append(chunk);
        if (stdout.length + stderr.length > 1_000_000) {
          stop();
          finish(new VideoProbeError());
        }
      });
    }
  });

  try {
    const parsed = JSON.parse(output) as {
      streams?: ProbeStream[];
      format?: { duration?: string };
    };
    const stream = parsed.streams?.find((item) => item.codec_type === 'video');
    if (!stream) throw new VideoProbeError();
    const durationSeconds = positiveNumber(parsed.format?.duration);
    if (!durationSeconds) throw new VideoProbeError();
    return { durationSeconds, ...displayVideoDimensions(stream) };
  } catch {
    throw new VideoProbeError();
  }
}
