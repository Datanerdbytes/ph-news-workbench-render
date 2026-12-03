import { NextResponse } from 'next/server';
import { requireWorkspace, unauthorized } from '@/lib/session';
import {
  getNormalizeJob,
  isValidNormalizeJobId,
} from '@/lib/reels/normalize-progress';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Poll-side channel for reel normalization progress. While the normalization
 * POST streams the (single) video back, the composer polls here with the job
 * id it sent in the `x-reel-normalize-job` header to learn how far the server
 * transcode has gotten.
 */
export async function GET(request: Request) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();

  const job = new URL(request.url).searchParams.get('job');
  if (!job || !isValidNormalizeJobId(job)) {
    return NextResponse.json({ error: 'Unknown job.' }, { status: 404 });
  }
  const state = getNormalizeJob(job);
  if (!state) {
    return NextResponse.json({ error: 'Unknown job.' }, { status: 404 });
  }
  return NextResponse.json(state, {
    headers: { 'cache-control': 'no-store' },
  });
}
