import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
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
vi.mock('@/lib/facebook-token', () => ({
  decryptYouTubeSecret: vi.fn(),
}));

import { sql } from '@/lib/db';
import { decryptYouTubeSecret } from '@/lib/facebook-token';
import { requireWorkspace } from '@/lib/session';
import { POST } from './route';

const sqlMock = sql as unknown as Mock;
const decryptMock = decryptYouTubeSecret as unknown as Mock;
const requireWorkspaceMock = requireWorkspace as unknown as Mock;

const access = { user: { id: 'u1' }, workspace: { id: 'ws_1' } };
const fetchMock = vi.fn();

function request() {
  return new NextRequest('http://localhost/api/youtube/disconnect', {
    method: 'POST',
  });
}

function tokenRow(refreshToken: string | null = 'enc-refresh') {
  return { access_token: 'enc-access', refresh_token: refreshToken };
}

function deleteCalls() {
  return sqlMock.mock.calls.filter((call) =>
    String(call[0]).includes('DELETE FROM youtube_connections')
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  requireWorkspaceMock.mockResolvedValue(access);
  decryptMock.mockImplementation((value: string) =>
    value === 'enc-access' ? 'access-token' : 'refresh-token'
  );
  fetchMock.mockResolvedValue({ ok: true, status: 200 });
  sqlMock.mockImplementation((strings: TemplateStringsArray) => {
    const query = String(strings);
    return Promise.resolve(
      query.includes('SELECT') ? [tokenRow()] : []
    );
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('POST /api/youtube/disconnect', () => {
  it('requires a workspace', async () => {
    requireWorkspaceMock.mockResolvedValue(null);

    const response = await POST(request());

    expect(response.status).toBe(401);
    expect(sqlMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('revokes the refresh token at Google before deleting the row', async () => {
    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://oauth2.googleapis.com/revoke?token=refresh-token'
    );
    expect(init).toMatchObject({ method: 'POST' });
    expect(decryptMock).toHaveBeenCalledWith('enc-refresh');
    expect(deleteCalls()).toHaveLength(1);
  });

  it('falls back to the access token when no refresh token is stored', async () => {
    sqlMock.mockImplementation((strings: TemplateStringsArray) => {
      const query = String(strings);
      return Promise.resolve(
        query.includes('SELECT') ? [tokenRow(null)] : []
      );
    });

    await POST(request());

    expect(decryptMock).toHaveBeenCalledWith('enc-access');
    expect(fetchMock.mock.calls[0][0]).toContain('token=access-token');
    expect(deleteCalls()).toHaveLength(1);
  });

  it('deletes locally even when Google cannot be reached', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(deleteCalls()).toHaveLength(1);
  });

  it('deletes locally when the stored token cannot be decrypted', async () => {
    decryptMock.mockImplementation(() => {
      throw new Error('bad ciphertext');
    });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deleteCalls()).toHaveLength(1);
  });

  it('deletes locally when Google rejects the revocation', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400 });

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(deleteCalls()).toHaveLength(1);
  });

  it('deletes without revoking when no connection exists', async () => {
    sqlMock.mockResolvedValue([]);

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deleteCalls()).toHaveLength(1);
  });
});
