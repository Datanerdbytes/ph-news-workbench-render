import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  sqlMock,
  requireWorkspaceMock,
  fetchPagePictureUrlMock,
  decryptTokenMock,
} = vi.hoisted(() => ({
  sqlMock: vi.fn(),
  requireWorkspaceMock: vi.fn(),
  fetchPagePictureUrlMock: vi.fn(),
  decryptTokenMock: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ sql: sqlMock }));
vi.mock('@/lib/session', () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () =>
    new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
}));
vi.mock('@/lib/facebook-token', () => ({
  decryptToken: decryptTokenMock,
}));
vi.mock('@/lib/publishing/connection', () => ({
  fetchPagePictureUrl: fetchPagePictureUrlMock,
}));

import { GET } from './route';

const access = {
  user: { id: 'owner-1' },
  workspace: { id: 'workspace-1' },
};

function get(page = 'page-1') {
  return GET(
    new NextRequest(
      `http://localhost/api/facebook/pages/picture?page=${page}`
    )
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  decryptTokenMock.mockReturnValue('plain-token');
  sqlMock.mockResolvedValue([
    { access_token: 'encrypted-token', page_picture_url: null },
  ]);
});

describe('GET /api/facebook/pages/picture', () => {
  it('redirects to a fresh Graph URL and persists it when it changed', async () => {
    fetchPagePictureUrlMock.mockResolvedValue('https://cdn/fresh.jpg');

    const response = await get();

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://cdn/fresh.jpg');
    expect(fetchPagePictureUrlMock).toHaveBeenCalledWith(
      'page-1',
      'plain-token'
    );
    const updateCall = sqlMock.mock.calls.find((call) =>
      (call[0] as string[]).join('?').includes('SET page_picture_url')
    )!;
    expect(updateCall.slice(1)).toEqual([
      'https://cdn/fresh.jpg',
      'workspace-1',
      'page-1',
    ]);
  });

  it('skips the write when the fresh URL matches the stored one', async () => {
    sqlMock.mockResolvedValue([
      { access_token: 'encrypted-token', page_picture_url: 'https://cdn/same.jpg' },
    ]);
    fetchPagePictureUrlMock.mockResolvedValue('https://cdn/same.jpg');

    const response = await get('page-2');

    expect(response.status).toBe(302);
    expect(
      sqlMock.mock.calls.some((call) =>
        (call[0] as string[]).join('?').includes('SET page_picture_url')
      )
    ).toBe(false);
  });

  it('serves the stored URL when the Graph lookup fails', async () => {
    sqlMock.mockResolvedValue([
      {
        access_token: 'encrypted-token',
        page_picture_url: 'https://cdn/stored.jpg',
      },
    ]);
    fetchPagePictureUrlMock.mockRejectedValue(new Error('graph down'));

    const response = await get('page-3');

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('https://cdn/stored.jpg');
  });

  it('returns 404 when the Page is not connected to the workspace', async () => {
    sqlMock.mockResolvedValue([]);
    fetchPagePictureUrlMock.mockResolvedValue('https://cdn/fresh.jpg');

    const response = await get('page-4');

    expect(response.status).toBe(404);
    expect(fetchPagePictureUrlMock).not.toHaveBeenCalled();
  });

  it('returns 404 when the Page has no usable picture', async () => {
    fetchPagePictureUrlMock.mockResolvedValue(null);

    const response = await get('page-5');

    expect(response.status).toBe(404);
  });

  it('serves repeat requests from the one-hour cache without another Graph call', async () => {
    fetchPagePictureUrlMock.mockResolvedValue('https://cdn/cached.jpg');

    const first = await get('page-cached');
    const second = await get('page-cached');

    expect(first.status).toBe(302);
    expect(second.status).toBe(302);
    expect(second.headers.get('location')).toBe('https://cdn/cached.jpg');
    expect(fetchPagePictureUrlMock).toHaveBeenCalledTimes(1);
  });

  it('returns 400 without a page id and 401 when unauthenticated', async () => {
    expect((await get('')).status).toBe(400);

    requireWorkspaceMock.mockResolvedValue(null);
    expect((await get('page-6')).status).toBe(401);
    expect(sqlMock).not.toHaveBeenCalled();
  });
});
