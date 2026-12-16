import { NextResponse } from 'next/server';
import { requireUser, unauthorized } from '@/lib/session';
import {
  getManagedStoragePublicOrigin,
  getStorageDriver,
  presignStagedUpload,
  stageFileToRepo,
  stageLocalFile,
  trackStagedUpload,
  type StorageDriver,
} from '@/lib/storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// WebM joins the video list because browser-baked reels record to it — the
// same superset /api/reels/prepare accepts.
const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
// Voiceover MP3s generated on the Downloads page stage through here too.
const AUDIO_TYPES = ['audio/mpeg'];
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
// Aligned with the chunked Video API's 45-minute / 1.75 GB envelope the
// publish route enforces (1 GB own cap).
const VIDEO_MAX_BYTES = 1024 * 1024 * 1024;
const AUDIO_MAX_BYTES = 25 * 1024 * 1024;

export async function GET(request: Request): Promise<NextResponse> {
  const user = await requireUser(request);
  if (!user) return unauthorized();

  try {
    return NextResponse.json(
      { publicOrigin: getManagedStoragePublicOrigin() },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return NextResponse.json(
      { error: 'Storage is misconfigured.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

/**
 * Staging ingest for the s3, hf and local drivers (the blob driver stages
 * straight from the browser via /api/blob and never lands here):
 *   - s3 → answer with a presigned PUT so the browser uploads directly to
 *     the bucket and large reels never cross the app server;
 *   - hf → accept a multipart body and stream it into the private dataset
 *     repo, since Hugging Face has no direct browser upload API;
 *   - local → accept a multipart body and stream it to the local storage
 *     root, answering with a `local-staged://` URL.
 * All paths enforce the same media types and size caps as /api/blob.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const user = await requireUser(request);
  if (!user) return unauthorized();

  let driver: StorageDriver;
  try {
    driver = getStorageDriver();
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : 'Storage is misconfigured.',
      },
      { status: 500 }
    );
  }

  if (driver === 'blob') {
    return NextResponse.json(
      { error: 'The blob driver stages via /api/blob.' },
      { status: 400 }
    );
  }

  try {
    if (driver === 's3') {
      const body = (await request.json().catch(() => null)) as {
        pathname?: unknown;
        contentType?: unknown;
        size?: unknown;
      } | null;
      const pathname =
        typeof body?.pathname === 'string' ? body.pathname.trim() : '';
      const contentType =
        typeof body?.contentType === 'string' ? body.contentType : '';
      const size = typeof body?.size === 'number' ? body.size : NaN;
      if (!pathname || !contentType || !Number.isFinite(size)) {
        return NextResponse.json(
          { error: 'Pass pathname, contentType and size.' },
          { status: 400 }
        );
      }
      const problem = assertMediaType(contentType, size);
      if (problem) {
        return NextResponse.json({ error: problem }, { status: 400 });
      }
      const presigned = await presignStagedUpload(pathname, contentType);
      return NextResponse.json(presigned);
    }

    const form = await request.formData().catch(() => null);
    const file = form?.get('file');
    const pathname = form?.get('pathname');
    if (!(file instanceof File) || typeof pathname !== 'string' || !pathname) {
      return NextResponse.json(
        { error: 'Pass a multipart body with pathname and file.' },
        { status: 400 }
      );
    }
    const problem = assertMediaType(file.type, file.size);
    if (problem) {
      return NextResponse.json({ error: problem }, { status: 400 });
    }
    if (driver === 'local' && !isValidLocalStagePathname(pathname)) {
      return NextResponse.json(
        { error: 'The upload path is invalid.' },
        { status: 400 }
      );
    }
    const url =
      driver === 'local'
        ? await stageLocalFile(pathname, file)
        : await stageFileToRepo(pathname, file);
    void trackStagedUpload(url, user.id);
    return NextResponse.json({ url });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : 'The upload was rejected.',
      },
      { status: 500 }
    );
  }
}

/**
 * Local keys become filesystem paths, so reject traversal shapes up front
 * with a client error instead of surfacing the storage layer's 500.
 */
function isValidLocalStagePathname(pathname: string): boolean {
  return (
    !pathname.startsWith('/') &&
    !pathname.includes('\\') &&
    !pathname.includes('//') &&
    !pathname.split('/').includes('..')
  );
}

function assertMediaType(contentType: string, sizeBytes: number): string | null {
  const isVideo = VIDEO_TYPES.includes(contentType);
  const isImage = IMAGE_TYPES.includes(contentType);
  const isAudio = AUDIO_TYPES.includes(contentType);
  if (!isVideo && !isImage && !isAudio) {
    return 'Only JPEG, PNG and WebP images, MP4, MOV and WebM videos, or MP3 audio can be staged.';
  }
  const maxBytes = isVideo
    ? VIDEO_MAX_BYTES
    : isAudio
      ? AUDIO_MAX_BYTES
      : IMAGE_MAX_BYTES;
  if (sizeBytes > maxBytes) {
    return 'The file is too large to stage.';
  }
  return null;
}
