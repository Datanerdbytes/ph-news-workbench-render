import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { NextResponse } from 'next/server';
import { requireUser, unauthorized } from '@/lib/session';
import { assertStagedBlob, deleteStagedBlobs } from '@/lib/blob';
import { trackStagedUpload } from '@/lib/storage';

export const runtime = 'nodejs';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/quicktime'];
// Voiceover MP3s generated on the Downloads page stage through here too.
const AUDIO_TYPES = ['audio/mpeg'];
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
// Long reels stage through here too — aligned with the chunked Video API's
// 45-minute / 1.75 GB envelope the publish route enforces (1 GB own cap).
const VIDEO_MAX_BYTES = 1024 * 1024 * 1024;
const AUDIO_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Mints short-lived client upload tokens so the browser can push media
 * straight to Vercel Blob — sidestepping the 4.5 MB serverless request-body
 * limit. Only signed-in users get tokens, and they only allow our media
 * types and sizes.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const user = await requireUser(request);
  if (!user) return unauthorized();

  const body = (await request.json().catch(() => null)) as HandleUploadBody | null;
  if (!body) {
    return NextResponse.json({ error: 'Invalid upload request.' }, { status: 400 });
  }

  try {
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        const isVideo = /\.(mp4|mov)$/i.test(pathname);
        const isAudio = /\.mp3$/i.test(pathname);
        return {
          allowedContentTypes: isVideo
            ? VIDEO_TYPES
            : isAudio
              ? AUDIO_TYPES
              : IMAGE_TYPES,
          maximumSizeInBytes: isVideo
            ? VIDEO_MAX_BYTES
            : isAudio
              ? AUDIO_MAX_BYTES
              : IMAGE_MAX_BYTES,
          addRandomSuffix: true,
        };
      },
      onUploadCompleted: async ({ blob }) => {
        await trackStagedUpload(blob.url, user.id);
      },
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : 'The upload was rejected.',
      },
      { status: 400 }
    );
  }
}

/** Removes a staged file once it has served its purpose (or was abandoned). */
export async function DELETE(request: Request): Promise<NextResponse> {
  const user = await requireUser(request);
  if (!user) return unauthorized();

  const body = (await request.json().catch(() => null)) as
    | { url?: unknown }
    | null;
  const url = typeof body?.url === 'string' ? body.url : '';
  if (!url) {
    return NextResponse.json({ error: 'Pass the blob url.' }, { status: 400 });
  }

  try {
    await assertStagedBlob(url);
  } catch {
    return NextResponse.json(
      { error: 'Unknown staged file.' },
      { status: 404 }
    );
  }

  await deleteStagedBlobs([url]);
  return NextResponse.json({ ok: true });
}
