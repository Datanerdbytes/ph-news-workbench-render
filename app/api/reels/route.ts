import { rm } from 'node:fs/promises';
import { NextResponse } from 'next/server';
import { publishPageReel } from '@/lib/facebook';
import { stripMarkdown } from '@/lib/format';
import { deleteStagedBlobs, stagedFileToTempFile } from '@/lib/blob';
import { requirePublishingConnection } from '@/lib/publishing/connection';
import {
  crosspostResponse,
  publishToSelectedPages,
} from '@/lib/publishing/crosspost';
import { readPageIds } from '@/lib/publishing/request';
import { parseScheduledPublishTime } from '@/lib/publishing/schedule';
import { MAX_VIDEO_BYTES, publishPageVideo } from '@/lib/publishing/videos';
import { notifyPublishAttemptFailure } from '@/lib/notifications';
import { recordNativeSchedule } from '@/lib/schedule-mirror';
import { readMp4DurationSecondsFromFile } from '@/lib/reel-meta';

export const dynamic = 'force-dynamic';
// Blob download is same-network and fast; the Facebook rupload transfer owns
// the budget. Vercel Hobby's ceiling is 60s for Node functions.
export const maxDuration = 60;

const MAX_BYTES = MAX_VIDEO_BYTES;
const MIN_SECONDS = 3;
// <= 90s rides the Reels rupload (single request); longer clips go through
// the chunked Video API. Meta's Reels endpoint caps at 90s.
const REEL_API_MAX_SECONDS = 90;
const MAX_SECONDS = 45 * 60;
const VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime']);

type ReelPostBody = {
  videoUrl?: unknown;
  filename?: unknown;
  videoType?: unknown;
  caption?: unknown;
  scheduledFor?: unknown;
  pageIds?: unknown;
};

type Emit = (event: Record<string, unknown>) => void;

export async function POST(request: Request) {
  const result = await requirePublishingConnection(request, 'post a reel');
  if (result.response) return result.response;

  const { access } = result.context;

  const body = (await request.json().catch(() => null)) as ReelPostBody | null;
  const videoUrl = typeof body?.videoUrl === 'string' ? body.videoUrl : '';
  if (!videoUrl) {
    return NextResponse.json(
      { error: 'Stage the video first, then post the reel.' },
      { status: 400 }
    );
  }

  const filename =
    typeof body?.filename === 'string' && body.filename.trim()
      ? body.filename
      : 'reel.mp4';
  const videoType =
    typeof body?.videoType === 'string' && VIDEO_TYPES.has(body.videoType)
      ? body.videoType
      : 'video/mp4';

  const rawCaption = typeof body?.caption === 'string' ? body.caption : '';
  const caption = stripMarkdown(rawCaption).trim().slice(0, 2200);

  const schedule = parseScheduledPublishTime(body?.scheduledFor);
  if (schedule.error) {
    return NextResponse.json({ error: schedule.error }, { status: 400 });
  }

  const pageIds = readPageIds(body?.pageIds);

  const notifyFailure = (reason: string) =>
    notifyPublishAttemptFailure({
      workspaceId: access.workspace.id,
      kind: 'reel',
      reason,
    });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const emit: Emit = (event) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(JSON.stringify(event) + '\n')); } catch { closed = true; }
      };

      let staged: { workDir: string; path: string; size: number } | null = null;
      try {
        emit({ type: 'progress', phase: 'download', pct: 0, bytes: 0, total: null });

        try {
          staged = await stagedFileToTempFile(videoUrl, {
            onProgress: ({ bytes, total }: { bytes: number; total: number | null }) =>
              emit({
                type: 'progress',
                phase: 'download',
                pct: total ? bytes / total : null,
                bytes,
                total,
              }),
          });
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : 'The staged video could not be read.';
          await notifyFailure(message);
          emit({ type: 'error', ok: false, status: 400, error: message });
          return;
        }

        const reject = async (message: string) => {
          if (staged) {
            await rm(stagedFile.workDir, { recursive: true, force: true });
            staged = null;
          }
          await notifyFailure(message);
          emit({ type: 'error', ok: false, status: 400, error: message });
        };

        if (!staged) return;
        const stagedFile = staged;

        if (stagedFile.size === 0) {
          await reject('The staged video is empty.');
          return;
        }
        if (staged.size > MAX_BYTES) {
          await reject('Reels must be 1 GB or smaller.');
          return;
        }

        emit({ type: 'progress', phase: 'analyzing', pct: null });
        const durationSeconds = await readMp4DurationSecondsFromFile(staged.path);
        if (durationSeconds === null) {
          await reject('Could not read the video length. Upload an MP4 or MOV file.');
          return;
        }
        if (durationSeconds < MIN_SECONDS || durationSeconds > MAX_SECONDS) {
          await reject(
            `Reels must be ${MIN_SECONDS} seconds to ${Math.floor(MAX_SECONDS / 60)} minutes. This clip is ${durationSeconds >= 60 ? `${Math.floor(durationSeconds / 60)} minutes` : `${Math.round(durationSeconds)} seconds`}.`
          );
          return;
        }

        emit({ type: 'progress', phase: 'upload', pct: 0, chunk: 0, totalChunks: null });

        let results: unknown;
        let warning: string | undefined;
        try {
          const outcome = await publishToSelectedPages({
            workspaceId: access.workspace.id,
            pageIds,
            publish: (page) =>
              durationSeconds <= REEL_API_MAX_SECONDS
                ? (async () => {
                    emit({ type: 'progress', phase: 'upload', pct: 0.1, chunk: 0, totalChunks: 1 });
                    const r = await publishPageReel({
                      pageId: page.id,
                      accessToken: page.accessToken,
                      caption,
                      video: {
                        path: stagedFile.path,
                        size: stagedFile.size,
                        type: videoType,
                        filename,
                      },
                      scheduledPublishTime: schedule.unix,
                    });
                    emit({ type: 'progress', phase: 'upload', pct: 1, chunk: 1, totalChunks: 1 });
                    return r;
                  })()
                : publishPageVideo({
                    pageId: page.id,
                    accessToken: page.accessToken,
                    description: caption,
                    video: {
                      path: stagedFile.path,
                      size: stagedFile.size,
                      type: videoType,
                      filename,
                    },
                    scheduledPublishTime: schedule.unix,
                    onProgress: ({ chunk, totalChunks, bytes, totalBytes }) =>
                      emit({
                        type: 'progress',
                        phase: 'upload',
                        pct: totalBytes ? bytes / totalBytes : null,
                        chunk,
                        totalChunks,
                        bytes,
                        total: totalBytes,
                      }),
                  }),
          });

          await recordNativeSchedule({
            workspaceId: access.workspace.id,
            userId: access.user.id,
            kind: 'reel',
            text: caption,
            scheduledFor: schedule.unix ? new Date(schedule.unix * 1000) : null,
            results: outcome.results,
          });

          const response = await crosspostResponse(
            outcome.results,
            {
              scheduledFor: schedule.unix
                ? new Date(schedule.unix * 1000).toISOString()
                : null,
            },
            {
              workspaceId: access.workspace.id,
              actorUserId: access.user.id,
              kind: 'reel',
            }
          );
          const data = (await response.json().catch(() => null)) as
            | (Record<string, unknown> & { results?: unknown; warning?: string })
            | null;

          if (!response.ok) {
            emit({
              type: 'error',
              ok: false,
              status: response.status,
              error: (data?.error as string) ?? 'The reel could not be posted.',
              code: data?.code,
              results: data?.results,
            });
            return;
          }

          results = data?.results ?? outcome.results;
          warning = data?.warning as string | undefined;
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'The reel could not be posted.';
          // Best-effort failure notification for unexpected errors.
          await notifyFailure(message);
          emit({ type: 'error', ok: false, status: 500, error: message });
          return;
        }

        emit({ type: 'progress', phase: 'finalizing', pct: null });

        await rm(stagedFile.workDir, { recursive: true, force: true });
        await deleteStagedBlobs([videoUrl]);
        staged = null;

        emit({
          type: 'done',
          ok: true,
          status: 201,
          results,
          warning,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'The reel could not be posted.';
        await notifyFailure(message);
        emit({ type: 'error', ok: false, status: 500, error: message });
      } finally {
        if (staged) {
          await rm(staged.workDir, { recursive: true, force: true }).catch(() => {});
          await deleteStagedBlobs([videoUrl]).catch(() => {});
        }
        closed = true;
        try { controller.close(); } catch { /* already closed */ }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson',
      'Cache-Control': 'no-store',
    },
  });
}
