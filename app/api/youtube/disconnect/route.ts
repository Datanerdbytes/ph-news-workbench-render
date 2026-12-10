import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { sql } from '@/lib/db';
import { decryptYouTubeSecret } from '@/lib/facebook-token';
import { requireWorkspace, unauthorized } from '@/lib/session';

export const dynamic = 'force-dynamic';

const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

type TokenRow = {
  access_token: string;
  refresh_token: string | null;
};

/**
 * Best-effort revocation. The local row is the source of truth for this
 * workspace, so a network failure, a malformed stored token, or a non-2xx
 * answer from Google must never block disconnecting. The token is never
 * logged or returned.
 */
async function revokeGoogleGrant(row: TokenRow): Promise<void> {
  try {
    const stored = row.refresh_token ?? row.access_token;
    const token = decryptYouTubeSecret(stored);
    if (!token) return;

    const response = await fetch(
      `${REVOKE_ENDPOINT}?token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }
    );

    if (!response.ok) {
      console.warn(
        JSON.stringify({
          route: 'youtube/disconnect',
          event: 'revoke_failed',
          status: response.status,
        })
      );
    }
  } catch (error) {
    console.warn(
      JSON.stringify({
        route: 'youtube/disconnect',
        event: 'revoke_failed',
        error: error instanceof Error ? error.message : 'unknown',
      })
    );
  }
}

export async function POST(request: NextRequest) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();

  const rows = (await sql`
    SELECT access_token, refresh_token
    FROM youtube_connections
    WHERE workspace_id = ${access.workspace.id}
  `) as unknown as TokenRow[];

  if (rows[0]) {
    await revokeGoogleGrant(rows[0]);
  }

  await sql`
    DELETE FROM youtube_connections
    WHERE workspace_id = ${access.workspace.id}
  `;

  return NextResponse.json({ ok: true });
}
