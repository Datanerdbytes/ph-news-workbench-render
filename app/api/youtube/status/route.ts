import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { sql } from '@/lib/db';
import { requireWorkspace, unauthorized } from '@/lib/session';
import { googleConfigured, YOUTUBE_UPLOAD_SCOPE } from '@/lib/youtube';

export const dynamic = 'force-dynamic';

// Playlist writes need the broader manage scope. It is deliberately not part
// of YOUTUBE_SCOPES in v1, so this only reports an existing grant.
const YOUTUBE_MANAGE_SCOPE = 'https://www.googleapis.com/auth/youtube';

type ConnectionRow = {
  youtube_user_id: string;
  username: string;
  scopes: string | null;
  expires_at: Date | string | null;
  refresh_token: string | null;
  connected_at: string | Date | null;
};

export async function GET(request: NextRequest) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();

  const rows = (await sql`
    SELECT youtube_user_id, username, scopes, expires_at, refresh_token, connected_at
    FROM youtube_connections
    WHERE workspace_id = ${access.workspace.id}
  `) as unknown as ConnectionRow[];

  const row = rows[0];
  const configured = googleConfigured();
  const connected = Boolean(row);
  // Trim each entry: scopes persisted before the writer switched from ", "
  // to "," can carry a leading space that breaks includes() checks.
  const scopes = row?.scopes
    ? row.scopes.split(",").map((scope) => scope.trim()).filter(Boolean)
    : [];
  // Upload and thumbnail both ride the youtube.upload grant. Thumbnail calls
  // can still fail for unverified channels, but the capability is about the
  // grant, not channel standing.
  const canUpload =
    configured && connected && scopes.includes(YOUTUBE_UPLOAD_SCOPE);

  return NextResponse.json(
    {
      configured,
      connected,
      account: row
        ? { id: row.youtube_user_id, name: row.username }
        : null,
      scopes,
      hasRefresh: Boolean(row?.refresh_token),
      tokenExpiresAt: row?.expires_at ?? null,
      connectedAt: row?.connected_at ?? null,
      capabilities: {
        upload: canUpload,
        thumbnail: canUpload,
        playlist: connected && scopes.includes(YOUTUBE_MANAGE_SCOPE),
      },
      // The quota ledger lands with youtube_videos in a later phase. Null is
      // explicit so the composer can distinguish "not tracked yet" from zero.
      quota: null,
    },
    { headers: { 'cache-control': 'no-store' } }
  );
}
