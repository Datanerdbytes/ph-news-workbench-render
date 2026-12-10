import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/db', () => ({ sql: vi.fn() }));
vi.mock('@/lib/session', () => ({
  requireWorkspace: vi.fn(),
  unauthorized: () =>
    new Response(JSON.stringify({ error: 'unauthorized' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }),
}));
vi.mock('@/lib/youtube', () => ({
  googleConfigured: vi.fn(),
  YOUTUBE_UPLOAD_SCOPE: 'https://www.googleapis.com/auth/youtube.upload',
}));

import { sql } from '@/lib/db';
import { requireWorkspace } from '@/lib/session';
import { googleConfigured } from '@/lib/youtube';
import { GET } from './route';

const sqlMock = sql as unknown as Mock;
const requireWorkspaceMock = requireWorkspace as unknown as Mock;
const configuredMock = googleConfigured as unknown as Mock;

const access = { user: { id: 'u1' }, workspace: { id: 'ws_1' } };
const UPLOAD = 'https://www.googleapis.com/auth/youtube.upload';
const READONLY = 'https://www.googleapis.com/auth/youtube.readonly';
const MANAGE = 'https://www.googleapis.com/auth/youtube';

function request() {
  return new NextRequest('http://localhost/api/youtube/status');
}

function connectionRow(scopes: string | null) {
  return {
    youtube_user_id: 'UC_1',
    username: 'Newsroom',
    scopes,
    expires_at: '2026-12-10T12:00:00.000Z',
    refresh_token: 'enc-refresh',
    connected_at: '2026-12-01T08:00:00.000Z',
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  configuredMock.mockReturnValue(true);
  sqlMock.mockResolvedValue([]);
});

describe('GET /api/youtube/status', () => {
  it('requires a workspace', async () => {
    requireWorkspaceMock.mockResolvedValue(null);

    const response = await GET(request());

    expect(response.status).toBe(401);
    expect(sqlMock).not.toHaveBeenCalled();
  });

  it('reports the existing shape plus capabilities when disconnected', async () => {
    const response = await GET(request());

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      configured: true,
      connected: false,
      account: null,
      scopes: [],
      hasRefresh: false,
      tokenExpiresAt: null,
      connectedAt: null,
      capabilities: { upload: false, thumbnail: false, playlist: false },
      quota: null,
    });
  });

  it('derives upload and thumbnail from the stored upload grant', async () => {
    sqlMock.mockResolvedValue([connectionRow(`${UPLOAD},${READONLY}`)]);

    const response = await GET(request());
    const body = await response.json();

    expect(body.connected).toBe(true);
    expect(body.account).toEqual({ id: 'UC_1', name: 'Newsroom' });
    expect(body.scopes).toEqual([UPLOAD, READONLY]);
    expect(body.hasRefresh).toBe(true);
    expect(body.capabilities).toEqual({
      upload: true,
      thumbnail: true,
      playlist: false,
    });
  });

  it('enables playlist only when the stored grant carries the manage scope', async () => {
    sqlMock.mockResolvedValue([connectionRow(`${UPLOAD},${MANAGE}`)]);

    const response = await GET(request());
    const body = await response.json();

    expect(body.capabilities).toEqual({
      upload: true,
      thumbnail: true,
      playlist: true,
    });
  });

  it('keeps upload locked while Google credentials are missing', async () => {
    configuredMock.mockReturnValue(false);
    sqlMock.mockResolvedValue([connectionRow(UPLOAD)]);

    const response = await GET(request());
    const body = await response.json();

    expect(body.configured).toBe(false);
    expect(body.capabilities.upload).toBe(false);
    expect(body.capabilities.thumbnail).toBe(false);
  });

  it('keeps the connection but reports no upload capability without the grant', async () => {
    sqlMock.mockResolvedValue([connectionRow(READONLY)]);

    const response = await GET(request());
    const body = await response.json();

    expect(body.connected).toBe(true);
    expect(body.capabilities).toEqual({
      upload: false,
      thumbnail: false,
      playlist: false,
    });
  });
});
