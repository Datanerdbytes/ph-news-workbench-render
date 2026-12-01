import { NextResponse } from 'next/server';
import { notifyPublishAttemptFailure } from '@/lib/notifications';
import { requireWorkspace, unauthorized } from '@/lib/session';

export const dynamic = 'force-dynamic';

const CLIENT_FAILURE_STAGES = new Set(['rendering', 'finalizing', 'staging']);

export async function POST(request: Request) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();

  const body = (await request.json().catch(() => null)) as
    | { stage?: unknown; detail?: unknown }
    | null;
  const stage =
    typeof body?.stage === 'string' && CLIENT_FAILURE_STAGES.has(body.stage)
      ? body.stage
      : null;
  const detail =
    typeof body?.detail === 'string' ? body.detail.trim().slice(0, 500) : '';

  if (!stage || !detail) {
    return NextResponse.json(
      { error: 'A valid failure stage and detail are required.' },
      { status: 400 },
    );
  }

  await notifyPublishAttemptFailure({
    workspaceId: access.workspace.id,
    kind: 'reel',
    reason: detail,
  });

  return NextResponse.json({ ok: true });
}
