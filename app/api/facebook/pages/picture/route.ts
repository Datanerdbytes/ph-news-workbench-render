import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { sql } from '@/lib/db';
import { decryptToken } from '@/lib/facebook-token';
import { fetchPagePictureUrl } from '@/lib/publishing/connection';
import { requireWorkspace, unauthorized } from '@/lib/session';

export const dynamic = 'force-dynamic';

type PageRow = {
  access_token: string;
  page_picture_url: string | null;
};

/**
 * Look-aside CDN URLs from the Graph API expire, so a URL stored at connect
 * time eventually 404s. This route resolves a fresh URL per request (cached
 * for an hour per server process) and keeps the stored copy current as a
 * fallback for Graph outages.
 */
const PICTURE_TTL_MS = 60 * 60 * 1000;
const freshPictures = new Map<string, { url: string; fetchedAt: number }>();

export async function GET(request: NextRequest) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();

  const pageId = request.nextUrl.searchParams.get('page');
  if (!pageId) {
    return NextResponse.json({ error: 'Missing page id.' }, { status: 400 });
  }

  const rows = (await sql`
    SELECT access_token, page_picture_url
    FROM facebook_pages
    WHERE workspace_id = ${access.workspace.id} AND page_id = ${pageId}
    LIMIT 1
  `) as unknown as PageRow[];
  const row = rows[0];
  if (!row) {
    return NextResponse.json(
      { error: 'Page is not connected.' },
      { status: 404 }
    );
  }

  const cached = freshPictures.get(pageId);
  if (cached && Date.now() - cached.fetchedAt < PICTURE_TTL_MS) {
    return NextResponse.redirect(cached.url, 302);
  }

  try {
    const url = await fetchPagePictureUrl(
      pageId,
      decryptToken(row.access_token)
    );
    if (!url) {
      return NextResponse.json(
        { error: 'The Page has no profile picture.' },
        { status: 404 }
      );
    }
    freshPictures.set(pageId, { url, fetchedAt: Date.now() });
    if (url !== row.page_picture_url) {
      await sql`UPDATE facebook_pages SET page_picture_url = ${url} WHERE workspace_id = ${access.workspace.id} AND page_id = ${pageId}`;
    }
    return NextResponse.redirect(url, 302);
  } catch {
    // Graph unreachable — the stored URL may still resolve.
    if (row.page_picture_url) {
      return NextResponse.redirect(row.page_picture_url, 302);
    }
    return NextResponse.json(
      { error: 'Could not load the profile picture.' },
      { status: 404 }
    );
  }
}
