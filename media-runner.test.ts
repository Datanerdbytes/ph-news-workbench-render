import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { request as httpRequest } from 'node:http';
import { encryptToken } from './lib/facebook-token';
import {
  createRunnerServer,
  reconcileOrphanedPumps,
  type RunnerDeps,
  type RunnerServer,
  type RunnerSql,
} from './media-runner';
import type {
  PumpManager,
  PumpStartFailureReason,
  PumpStartResult,
} from './lib/live/pump';
import type { ResolvedVideo } from './lib/live/resolve';

const {
  startMock,
  stopMock,
  statusMock,
  resolveVideoMock,
  fetchPublicSourceMock,
  lookupMock,
} = vi.hoisted(() => ({
  startMock: vi.fn(),
  stopMock: vi.fn(),
  statusMock: vi.fn(),
  resolveVideoMock: vi.fn(),
  fetchPublicSourceMock: vi.fn(),
  lookupMock: vi.fn(),
}));

// The /preview-media relay's egress is mocked at the transport boundary; the
// REAL public-network policy runs over mocked DNS so hop validation (ports,
// private addresses) is exercised for keeps.
vi.mock('./lib/live/public-fetch', () => ({
  fetchPublicSource: fetchPublicSourceMock,
}));
vi.mock('node:dns/promises', () => ({ lookup: lookupMock }));

const TOKEN = 'runner-test-token';
const SECRET = 'runner-test-secret-for-better-auth';

type RecordedQuery = { text: string; values: unknown[]; result: unknown[] };

/**
 * A tagged-template fake of the Neon client: records every query and answers
 * from a handler keyed on the SQL text, so tests can script row lookups.
 */
function fakeSql(
  answer: (text: string, values: unknown[]) => unknown[] = () => []
) {
  const queries: RecordedQuery[] = [];
  const fn = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    const result = answer(text, values);
    queries.push({ text, values, result });
    return Promise.resolve(result);
  }) as unknown as RunnerSql;
  return { fn, queries };
}

function fakeManager(): PumpManager {
  return {
    start: startMock,
    stop: stopMock,
    status: statusMock,
  } as unknown as PumpManager;
}

const RESOLVED: ResolvedVideo = {
  title: 'DZMM TeleRadyo',
  isLive: true,
  playableUrl: 'https://manifest.example/live.m3u8',
  audioUrl: null,
  mode: 'direct',
  extractor: 'generic',
};

function makeServer(
  sqlAnswer?: (text: string, values: unknown[]) => unknown[]
): { runner: RunnerServer; queries: RecordedQuery[] } {
  const { fn, queries } = fakeSql(sqlAnswer);
  const deps: RunnerDeps = {
    sql: fn,
    manager: fakeManager(),
    resolveVideo: resolveVideoMock,
  };
  const runner = createRunnerServer(deps);
  return { runner, queries };
}

async function listen(runner: RunnerServer): Promise<number> {
  await runner.listen(0);
  const address = runner.server.address();
  return typeof address === 'object' && address ? address.port : 0;
}

type ClientResult = { status: number; body: unknown };

function client(
  port: number,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<ClientResult> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'POST',
        headers: {
          ...(options.token
            ? { authorization: `Bearer ${options.token}` }
            : {}),
          ...(options.body !== undefined
            ? { 'content-type': 'application/json' }
            : {}),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = text;
          }
          resolve({ status: response.statusCode ?? 0, body: parsed });
        });
      }
    );
    request.on('error', reject);
    if (options.body !== undefined) request.end(JSON.stringify(options.body));
    else request.end();
  });
}

const STREAM_ROW = () => [
  {
    id: 7,
    source_url: 'https://manifest.example/live.m3u8',
    source_mode: 'direct',
    secure_stream_url: 'rtmps://live-api-s.facebook.com:443/rtmp/',
    stream_key: encryptToken('fb-key-123'),
    pump_started_at: null,
  },
];

beforeEach(() => {
  process.env.MEDIA_RUNNER_TOKEN = TOKEN;
  process.env.BETTER_AUTH_SECRET = SECRET;
  startMock.mockReset();
  stopMock.mockReset();
  statusMock.mockReset();
  resolveVideoMock.mockReset();
  fetchPublicSourceMock.mockReset();
  lookupMock.mockReset();
  lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  statusMock.mockReturnValue({
    running: false,
    startedAt: null,
    error: null,
    retrying: false,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('auth gate', () => {
  it('healthz answers without a token (no secrets in the payload)', async () => {
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await client(port, '/healthz', { method: 'GET' });
      expect(result.status).toBe(200);
      expect(result.body).toEqual({ ok: true, sandbox: 'unavailable' });
    } finally {
      await runner.close();
    }
  });

  it('refuses everything with 503 when the worker has no token configured', async () => {
    delete process.env.MEDIA_RUNNER_TOKEN;
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await client(port, '/resolve', {
        body: { url: 'https://example.com/v' },
        token: 'whatever',
      });
      expect(result.status).toBe(503);
      expect(result.body).toMatchObject({ error: /MEDIA_RUNNER_TOKEN/ });
    } finally {
      await runner.close();
    }
  });

  it('rejects a wrong bearer with 401', async () => {
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await client(port, '/resolve', {
        body: { url: 'https://example.com/v' },
        token: 'wrong',
      });
      expect(result.status).toBe(401);
    } finally {
      await runner.close();
    }
  });
});

describe('POST /resolve', () => {
  it('validates, resolves, and returns the video payload', async () => {
    resolveVideoMock.mockResolvedValueOnce(RESOLVED);
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await client(port, '/resolve', {
        token: TOKEN,
        body: { url: 'https://www.youtube.com/watch?v=abc' },
      });
      expect(result.status).toBe(200);
      expect(result.body).toEqual(RESOLVED);
      expect(resolveVideoMock).toHaveBeenCalledWith(
        'https://www.youtube.com/watch?v=abc'
      );
    } finally {
      await runner.close();
    }
  });

  it('maps a network-policy rejection to 400 invalid_url', async () => {
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await client(port, '/resolve', {
        token: TOKEN,
        body: { url: 'not a url' },
      });
      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({ code: 'invalid_url' });
      expect(resolveVideoMock).not.toHaveBeenCalled();
    } finally {
      await runner.close();
    }
  });

  it('maps a resolver failure to the resolver status contract', async () => {
    const { ResolveError } = await import('./lib/live/resolve');
    resolveVideoMock.mockRejectedValueOnce(
      new ResolveError('unavailable', 'That video is not available.')
    );
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await client(port, '/resolve', {
        token: TOKEN,
        body: { url: 'https://example.com/v' },
      });
      expect(result.status).toBe(502);
      expect(result.body).toMatchObject({
        error: 'That video is not available.',
        code: 'unavailable',
      });
    } finally {
      await runner.close();
    }
  });

  it('answers 400 when the url is missing', async () => {
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await client(port, '/resolve', {
        token: TOKEN,
        body: {},
      });
      expect(result.status).toBe(400);
    } finally {
      await runner.close();
    }
  });
});

/**
 * POST /preview-media — the raw relay. Responses carry headers and streamed
 * bytes instead of the JSON-outcome contract, so these tests read the raw
 * HTTP exchange rather than the parsed body alone.
 */
describe('POST /preview-media', () => {
  type RawResult = {
    status: number;
    headers: Record<string, string>;
    body: string;
  };

  function clientRaw(
    port: number,
    options: { method?: string; token?: string; body?: unknown } = {}
  ): Promise<RawResult> {
    return new Promise((resolve, reject) => {
      const request = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/preview-media',
          method: options.method ?? 'POST',
          headers: {
            ...(options.token
              ? { authorization: `Bearer ${options.token}` }
              : {}),
            ...(options.body !== undefined
              ? { 'content-type': 'application/json' }
              : {}),
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            const headers: Record<string, string> = {};
            for (const [name, value] of Object.entries(response.headers)) {
              headers[name] = Array.isArray(value) ? value.join(', ') : (value ?? '');
            }
            resolve({
              status: response.statusCode ?? 0,
              headers,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
        }
      );
      request.on('error', reject);
      if (options.body !== undefined) request.end(JSON.stringify(options.body));
      else request.end();
    });
  }

  it('relays the upstream body with its content-type and the final URL', async () => {
    const target = 'https://manifest.example/live/master.m3u8';
    fetchPublicSourceMock.mockResolvedValueOnce(
      new Response('#EXTM3U\nhttps://seg.example/0.ts\n', {
        status: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      })
    );
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await clientRaw(port, { token: TOKEN, body: { url: target } });
      expect(result.status).toBe(200);
      expect(result.headers['content-type']).toBe('application/vnd.apple.mpegurl');
      expect(decodeURIComponent(result.headers['x-final-url'])).toBe(target);
      expect(result.body).toBe('#EXTM3U\nhttps://seg.example/0.ts\n');
      expect(fetchPublicSourceMock).toHaveBeenCalledWith(
        target,
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    } finally {
      await runner.close();
    }
  });

  it('follows redirects, re-validating each hop through the policy', async () => {
    const next = 'https://seg.example/next/0.ts';
    fetchPublicSourceMock
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: next } })
      )
      .mockResolvedValueOnce(
        new Response('segment-bytes', {
          status: 200,
          headers: { 'content-type': 'video/mp2t' },
        })
      );
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await clientRaw(port, {
        token: TOKEN,
        body: { url: 'https://manifest.example/live/master.m3u8' },
      });
      expect(result.status).toBe(200);
      expect(fetchPublicSourceMock).toHaveBeenCalledTimes(2);
      expect(fetchPublicSourceMock).toHaveBeenNthCalledWith(
        2,
        next,
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
      expect(decodeURIComponent(result.headers['x-final-url'])).toBe(next);
      expect(result.body).toBe('segment-bytes');
    } finally {
      await runner.close();
    }
  });

  it('refuses a redirect hop that fails the URL policy', async () => {
    fetchPublicSourceMock.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1:8080/secret' },
      })
    );
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await clientRaw(port, {
        token: TOKEN,
        body: { url: 'https://manifest.example/live/master.m3u8' },
      });
      expect(result.status).toBe(400);
      expect(fetchPublicSourceMock).toHaveBeenCalledTimes(1);
    } finally {
      await runner.close();
    }
  });

  it('maps an upstream error status to the relay 502 contract', async () => {
    fetchPublicSourceMock.mockResolvedValueOnce(
      new Response('forbidden', { status: 403 })
    );
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await clientRaw(port, {
        token: TOKEN,
        body: { url: 'https://seg.example/0.ts' },
      });
      expect(result.status).toBe(502);
      expect(JSON.parse(result.body)).toMatchObject({
        error: 'The stream could not be reached for preview.',
      });
    } finally {
      await runner.close();
    }
  });

  it('maps a policy rejection of the initial URL to 400', async () => {
    lookupMock.mockResolvedValue([{ address: '10.0.0.5', family: 4 }]);
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await clientRaw(port, {
        token: TOKEN,
        body: { url: 'https://internal.example/secret.m3u8' },
      });
      expect(result.status).toBe(400);
      expect(fetchPublicSourceMock).not.toHaveBeenCalled();
    } finally {
      await runner.close();
    }
  });

  it('answers 400 when the url is missing', async () => {
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await clientRaw(port, { token: TOKEN, body: {} });
      expect(result.status).toBe(400);
      expect(JSON.parse(result.body)).toMatchObject({ error: expect.any(String) });
    } finally {
      await runner.close();
    }
  });

  it('refuses a non-POST method with 405', async () => {
    const { runner } = makeServer();
    const port = await listen(runner);
    try {
      const result = await clientRaw(port, { method: 'GET', token: TOKEN });
      expect(result.status).toBe(405);
    } finally {
      await runner.close();
    }
  });
});

describe('POST /pump/start', () => {
  const okOutcome: PumpStartResult = { ok: true };

  it('resolves an id that matches both facebook_video_id and the serial id to the serial row', async () => {
    startMock.mockResolvedValueOnce(okOutcome);
    statusMock.mockReturnValueOnce({
      running: false,
      startedAt: null,
      error: null,
      retrying: false,
    });
    // facebook_video_id 7 belongs to a DIFFERENT stream than serial id 7;
    // without an ordering policy rows[0] is whichever the planner returns.
    const otherRow = {
      id: 99,
      source_url: 'https://other.example/live.m3u8',
      source_mode: 'direct',
      secure_stream_url: 'rtmps://live-api-s.facebook.com:443/rtmp/',
      stream_key: encryptToken('fb-key-123'),
      pump_started_at: null,
    };
    const { runner, queries } = makeServer((text) => {
      if (text.includes('FROM live_streams')) {
        const match = /ORDER BY \(id::text = \$(\d+)\) DESC/.exec(text);
        return match ? [STREAM_ROW()[0]] : [otherRow];
      }
      return [{ pump_started_at: new Date('2026-11-20T01:00:00Z') }];
    });
    const port = await listen(runner);
    try {
      const result = await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      expect(result.status).toBe(200);
      // The winner is the serial-id row, i.e. the query ordered by the exact
      // id::text match before taking the first row.
      expect(queries.some((query) => query.text.includes('ORDER BY (id::text ='))).toBe(true);
    } finally {
      await runner.close();
    }
  });


  it('starts the pump, writes running, and returns the pump payload', async () => {
    startMock.mockResolvedValueOnce(okOutcome);
    statusMock.mockReturnValueOnce({
      running: false,
      startedAt: null,
      error: null,
      retrying: false,
    });
    const { runner, queries } = makeServer((text) =>
      text.includes('FROM live_streams') ? STREAM_ROW() : [{ pump_started_at: new Date('2026-11-20T01:00:00Z') }]
    );
    const port = await listen(runner);
    try {
      const result = await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({
        pump: { status: 'running', startedAt: '2026-11-20T01:00:00.000Z' },
      });
      expect(startMock).toHaveBeenCalledTimes(1);
      const call = startMock.mock.calls[0][0] as {
        id: number;
        source: string;
        mode: string;
        dest: string;
      };
      expect(call.id).toBe(7);
      expect(call.source).toBe('https://manifest.example/live.m3u8');
      expect(call.mode).toBe('direct');
      // The publisher destination is the DECRYPTED key — verified allowlisted.
      expect(call.dest).toBe(
        'rtmps://live-api-s.facebook.com:443/rtmp/fb-key-123'
      );
      const update = queries.find((query) =>
        query.text.includes("SET pump_status = 'running'")
      );
      expect(update).toBeDefined();
    } finally {
      await runner.close();
    }
  });

  it('maps the manager failure reasons to the route status contract', async () => {
    const cases: {
      outcome: Extract<PumpStartResult, { ok: false; reason: PumpStartFailureReason }>;
      status: number;
    }[] = [
      {
        outcome: { ok: false, reason: 'gate_disabled', error: 'gate' },
        status: 400,
      },
      {
        outcome: {
          ok: false,
          reason: 'isolation_unavailable',
          error: 'isolated',
        },
        status: 503,
      },
      {
        outcome: { ok: false, reason: 'already_running', error: 'already' },
        status: 409,
      },
      {
        outcome: { ok: false, reason: 'spawn_failed', error: 'boom' },
        status: 502,
      },
    ];
    for (const { outcome, status } of cases) {
      startMock.mockResolvedValueOnce(outcome);
      const { runner, queries } = makeServer((text) =>
        text.includes('FROM live_streams') ? STREAM_ROW() : []
      );
      const port = await listen(runner);
      try {
        const result = await client(port, '/pump/start', {
          token: TOKEN,
          body: { workspaceId: 'ws-1', streamId: '7' },
        });
        expect(result.status).toBe(status);
        if (outcome.reason === 'spawn_failed') {
          const update = queries.find((query) =>
            query.text.includes("SET pump_status = 'failed'")
          );
          expect(update).toBeDefined();
        }
      } finally {
        await runner.close();
      }
    }
  });

  it('404s an unknown stream and never reaches the manager', async () => {
    const { runner } = makeServer(() => []);
    const port = await listen(runner);
    try {
      const result = await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '999' },
      });
      expect(result.status).toBe(404);
      expect(startMock).not.toHaveBeenCalled();
    } finally {
      await runner.close();
    }
  });

  it('400s a stream with no resolved source', async () => {
    const { runner } = makeServer((text) =>
      text.includes('FROM live_streams')
        ? [{ ...STREAM_ROW()[0], source_url: null }]
        : []
    );
    const port = await listen(runner);
    try {
      const result = await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({ error: /Resolve a source URL/ });
      expect(startMock).not.toHaveBeenCalled();
    } finally {
      await runner.close();
    }
  });

  it('refuses a non-Facebook ingest destination before spawning', async () => {
    const { runner } = makeServer((text) =>
      text.includes('FROM live_streams')
        ? [
            {
              ...STREAM_ROW()[0],
              secure_stream_url: 'rtmps://evil.example.com:443/rtmp/',
            },
          ]
        : []
    );
    const port = await listen(runner);
    try {
      const result = await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({ error: /not a Facebook endpoint/ });
      expect(startMock).not.toHaveBeenCalled();
    } finally {
      await runner.close();
    }
  });

  it('400s when the stored stream key cannot be decrypted', async () => {
    const { runner } = makeServer((text) =>
      text.includes('FROM live_streams')
        ? [{ ...STREAM_ROW()[0], stream_key: 'garbage-ciphertext' }]
        : []
    );
    const port = await listen(runner);
    try {
      const result = await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({ error: /could not be decrypted/ });
      expect(startMock).not.toHaveBeenCalled();
    } finally {
      await runner.close();
    }
  });

  it('409s when the manager already runs this stream', async () => {
    statusMock.mockReturnValueOnce({
      running: true,
      startedAt: new Date(),
      error: null,
      retrying: false,
    });
    const { runner } = makeServer((text) =>
      text.includes('FROM live_streams') ? STREAM_ROW() : []
    );
    const port = await listen(runner);
    try {
      const result = await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      expect(result.status).toBe(409);
      expect(startMock).not.toHaveBeenCalled();
    } finally {
      await runner.close();
    }
  });
});

describe('POST /pump/stop', () => {
  it('stops one stream, writes stopped, and returns the payload', async () => {
    const { runner, queries } = makeServer((text) =>
      text.includes('FROM live_streams') ? STREAM_ROW() : []
    );
    const port = await listen(runner);
    try {
      const result = await client(port, '/pump/stop', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({ pump: { status: 'stopped' } });
      expect(stopMock).toHaveBeenCalledWith(7);
      const update = queries.find((query) =>
        query.text.includes("SET pump_status = 'stopped'")
      );
      expect(update).toBeDefined();
    } finally {
      await runner.close();
    }
  });

  it('queues the second stop before a replacement starts while the first write stalls', async () => {
    let release: (() => void) | undefined;
    const { fn } = fakeSql();
    const order: string[] = [];
    const runner = createRunnerServer({
      manager: fakeManager(), resolveVideo: resolveVideoMock,
      sql: (strings, ...values) => {
        const sql = strings.join('?');
        if (sql.includes('SELECT')) return Promise.resolve([{ ...STREAM_ROW()[0], id: 8 }]);
        if (sql.includes("SET pump_status = 'stopped'") && values.includes('7')) {
          return new Promise((resolve) => { release = () => resolve([]); });
        }
        if (sql.includes("SET pump_status = 'stopped'")) order.push('stopped');
        if (sql.includes("SET pump_status = 'running'")) order.push('running');
        return fn(strings, ...values);
      },
    });
    runner.registry.set('7', { workspaceId: 'ws-1', dbRunning: true });
    runner.registry.set('8', { workspaceId: 'ws-1', dbRunning: true });
    startMock.mockResolvedValue({ ok: true });
    const port = await listen(runner);
    const stopping = client(port, '/pump/stop', { token: TOKEN, body: { workspaceId: 'ws-1' } });
    try {
      await vi.waitFor(() => expect(release).toBeDefined());
      expect((await client(port, '/pump/start', {
        token: TOKEN, body: { workspaceId: 'ws-1', streamId: '8' },
      })).status).toBe(200);
    } finally {
      release?.();
      try { await stopping; } finally { await runner.close(); }
    }
    expect(order).toEqual(['stopped', 'running']);
  });

  it('stop-all only touches pumps this worker started for the workspace', async () => {
    // Start a pump first so the registry has an entry for ws-1.
    startMock.mockResolvedValue({ ok: true });
    const { runner, queries } = makeServer((text) =>
      text.includes('FROM live_streams') ? STREAM_ROW() : [{ pump_started_at: null }]
    );
    const port = await listen(runner);
    try {
      await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      const result = await client(port, '/pump/stop', {
        token: TOKEN,
        body: { workspaceId: 'ws-1' },
      });
      expect(result.status).toBe(200);
      // Stop-all keys off the registry (string ids) — the manager accepts
      // either; assert the actual contract.
      expect(stopMock).toHaveBeenCalledWith('7');
      const updates = queries.filter((query) =>
        query.text.includes("SET pump_status = 'stopped'")
      );
      expect(updates.length).toBeGreaterThan(0);
      // A stop-all for another workspace must not touch the ws-1 pump.
      stopMock.mockClear();
      await client(port, '/pump/stop', {
        token: TOKEN,
        body: { workspaceId: 'ws-other' },
      });
      expect(stopMock).not.toHaveBeenCalled();
    } finally {
      await runner.close();
    }
  });
});

describe('reconcileOnce', () => {
  it('retains a failed replacement until its terminal status is persisted', async () => {
    let writes = 0;
    let savedError: unknown;
    const { runner } = makeServer((text, values) => {
      if (text.includes('SELECT')) return STREAM_ROW();
      writes += 1;
      if (writes <= 2) throw new Error('database unavailable');
      savedError = values[0];
      return [];
    });
    runner.registry.set('7', { workspaceId: 'ws-1', dbRunning: true });
    statusMock.mockReturnValue({ running: false, retrying: false, error: 'old failure' });
    await runner.reconcileOnce();
    startMock.mockImplementation(async () => {
      statusMock.mockReturnValue({ running: false, retrying: false, error: null });
      return { ok: false, reason: 'spawn_failed', error: 'replacement setup failed' };
    });
    const port = await listen(runner);
    try {
      expect((await client(port, '/pump/start', { token: TOKEN, body: { workspaceId: 'ws-1', streamId: '7' } })).status).toBe(500);
      expect(runner.registry.has('7')).toBe(true);
      await runner.reconcileOnce();
      expect(savedError).toBe('replacement setup failed');
      expect(runner.registry.has('7')).toBe(false);
    } finally { await runner.close(); }
  });

  it('does not spawn if shutdown cancels the reservation before the caller resumes', async () => {
    const { runner } = makeServer((text) => text.includes('SELECT') ? STREAM_ROW() : []);
    let shutdown: Promise<void> | undefined;
    const set = runner.registry.set.bind(runner.registry);
    vi.spyOn(runner.registry, 'set').mockImplementation((id, tracked) => {
      const result = set(id, tracked);
      queueMicrotask(() => { shutdown = runner.markOwnPumpsFailed('shutdown'); });
      return result;
    });
    startMock.mockResolvedValue({ ok: true });
    const port = await listen(runner);
    try {
      expect((await client(port, '/pump/start', { token: TOKEN, body: { workspaceId: 'ws-1', streamId: '7' } })).status).toBe(503);
      await shutdown;
      expect(startMock).not.toHaveBeenCalled();
    } finally { await shutdown; await runner.close(); }
  });

  it('finishes the old terminal write before starting a replacement pump', async () => {
    let release: (() => void) | undefined;
    let reads = 0;
    const writes: string[] = [];
    const runner = createRunnerServer({
      manager: fakeManager(), resolveVideo: resolveVideoMock,
      sql: (strings) => {
        const text = strings.join('?');
        if (text.includes('SELECT')) { reads += 1; return Promise.resolve(STREAM_ROW()); }
        if (text.includes("SET pump_status = 'stopped'")) {
          return new Promise((resolve) => { release = () => { writes.push('stopped'); resolve([]); }; });
        }
        writes.push('running');
        return Promise.resolve([]);
      },
    });
    startMock.mockResolvedValue({ ok: true });
    runner.registry.set('7', { workspaceId: 'ws-1', dbRunning: true });
    const port = await listen(runner);
    const sweep = runner.reconcileOnce();
    try {
      let starting: Promise<ClientResult> | undefined;
      try {
        await vi.waitFor(() => expect(release).toBeDefined());
        starting = client(port, '/pump/start', { token: TOKEN, body: { workspaceId: 'ws-1', streamId: '7' } });
        await vi.waitFor(() => expect(reads).toBe(1));
        expect(startMock).not.toHaveBeenCalled();
      } finally {
        release?.();
        await sweep;
        if (starting) await starting;
      }
      expect((await starting)?.status).toBe(200);
    } finally {
      await runner.close();
    }
    expect(writes).toEqual(['stopped', 'running']);
    expect(runner.registry.has('7')).toBe(true);
  });

  it.each([false, true])('does not write running for a cancelled start (replacement: %s)', async (replacement) => {
    let release!: (value: PumpStartResult) => void;
    startMock.mockImplementationOnce(() => new Promise<PumpStartResult>((resolve) => { release = resolve; }));
    startMock.mockResolvedValue({ ok: true });
    const { runner, queries } = makeServer((text) => text.includes('SELECT') ? STREAM_ROW() : []);
    const port = await listen(runner);
    const starting = client(port, '/pump/start', { token: TOKEN, body: { workspaceId: 'ws-1', streamId: '7' } });
    try {
      await vi.waitFor(() => expect(release).toBeDefined());
      expect((await client(port, '/pump/stop', { token: TOKEN, body: { workspaceId: 'ws-1' } })).status).toBe(200);
      if (replacement) {
        expect((await client(port, '/pump/start', { token: TOKEN, body: { workspaceId: 'ws-1', streamId: '7' } })).status).toBe(200);
      }
      release({ ok: true });
      expect((await starting).status).toBe(409);
      expect(queries.filter((query) => query.text.includes("SET pump_status = 'running'"))).toHaveLength(replacement ? 1 : 0);
      expect(stopMock).toHaveBeenCalledTimes(1);
    } finally {
      release?.({ ok: true });
      await starting;
      await runner.close();
    }
  });

  it('continues reconciling other pumps when one terminal write keeps failing', async () => {
    const { runner, queries } = makeServer((text, values) => {
      if (text.includes('UPDATE') && values.includes('7')) throw new Error('pump 7 write failed');
      return [];
    });
    runner.registry.set('7', { workspaceId: 'ws-1', dbRunning: true });
    runner.registry.set('8', { workspaceId: 'ws-1', dbRunning: true });
    await runner.reconcileOnce();
    expect(runner.registry.has('7')).toBe(true);
    expect(runner.registry.has('8')).toBe(false);
    expect(queries.some((query) => query.values.includes('8'))).toBe(true);
  });

  it('owns a starting pump during shutdown and refuses subsequent starts', async () => {
    let finishStart!: (value: PumpStartResult) => void;
    startMock.mockImplementation(() => new Promise<PumpStartResult>((resolve) => { finishStart = resolve; }));
    const { runner, queries } = makeServer((text) =>
      text.includes('FROM live_streams') ? STREAM_ROW() : []
    );
    const port = await listen(runner);
    const request = client(port, '/pump/start', { token: TOKEN, body: { workspaceId: 'ws-1', streamId: '7' } });
    try {
      await vi.waitFor(() => expect(startMock).toHaveBeenCalled());
      await runner.markOwnPumpsFailed('shutting down');
      finishStart({ ok: true });
      expect((await request).status).toBe(503);
      expect(stopMock).toHaveBeenCalledWith('7', { force: true });
      expect(queries.some((query) => query.text.includes("SET pump_status = 'running'"))).toBe(false);
      const next = await client(port, '/pump/start', { token: TOKEN, body: { workspaceId: 'ws-1', streamId: '7' } });
      expect(next.status).toBe(503);
      expect(startMock).toHaveBeenCalledTimes(1);
    } finally {
      finishStart?.({ ok: true });
      await request;
      await runner.close();
    }
  });

  it.each([
    { state: 'failed', error: 'Source stderr: HTTP error 403 Forbidden' },
    { state: 'stopped', error: null },
  ])('retries a lost $state write without forgetting the terminal pump', async ({ state, error }) => {
    startMock.mockResolvedValue({ ok: true });
    let terminalWrites = 0;
    const { runner, queries } = makeServer((text, values) => {
      if (text.includes('FROM live_streams')) {
        return [{ ...STREAM_ROW()[0], id: values.includes('8') ? 8 : 7 }];
      }
      if (text.includes(`SET pump_status = '${state}'`) && values.includes('7')) {
        terminalWrites += 1;
        if (terminalWrites === 1) throw new Error('fetch failed');
      }
      return [{ pump_started_at: null }];
    });
    const port = await listen(runner);
    try {
      const start = await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      expect(start.status).toBe(200);
      const secondStart = await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '8' },
      });
      expect(secondStart.status).toBe(200);
      statusMock.mockReturnValue({
        running: false,
        startedAt: new Date(),
        error,
        retrying: false,
      });

      await runner.reconcileOnce();
      expect(terminalWrites).toBe(1);
      expect(runner.registry.has('7')).toBe(true);
      expect(runner.registry.has('8')).toBe(false);
      expect(queries.some((query) =>
        query.text.includes(`SET pump_status = '${state}'`) && query.values.includes('8')
      )).toBe(true);

      await runner.reconcileOnce();
      expect(terminalWrites).toBe(2);
      expect(runner.registry.has('7')).toBe(false);
      const update = queries.find((query) =>
        query.text.includes(`SET pump_status = '${state}'`) && query.values.includes('7')
      );
      expect(update?.values).toContain('7');
      expect(update?.values).toContain('ws-1');
      if (error) expect(update?.values).toContain(error);

      await runner.reconcileOnce();
      expect(terminalWrites).toBe(2);
    } finally {
      await runner.close();
    }
  });

  it('writes failed with the manager error when a pump terminally dies', async () => {
    startMock.mockResolvedValue({ ok: true });
    // Start with the pump idle so the start request passes the duplicate
    // gate; the test then drives the manager into its terminal state.
    let managerStatus = {
      running: false,
      startedAt: null as Date | null,
      error: null as string | null,
      retrying: false,
    };
    statusMock.mockImplementation(() => managerStatus);
    const { runner, queries } = makeServer((text) =>
      text.includes('FROM live_streams') ? STREAM_ROW() : [{ pump_started_at: null }]
    );
    const port = await listen(runner);
    try {
      await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      managerStatus = {
        running: false,
        startedAt: new Date(),
        error: 'ffmpeg exited with code 1 (stderr: …***…)',
        retrying: false,
      };
      await runner.reconcileOnce();
      const update = queries.find((query) =>
        query.text.includes("SET pump_status = 'failed'")
      );
      expect(update).toBeDefined();
      expect(update?.values).toContain('ffmpeg exited with code 1 (stderr: …***…)');
    } finally {
      await runner.close();
    }
  });

  it('does not write while a retry backoff is pending', async () => {
    startMock.mockResolvedValue({ ok: true });
    const managerStatus = {
      running: false,
      startedAt: new Date(),
      error: null as string | null,
      retrying: false,
    };
    statusMock.mockImplementation(() => managerStatus);
    const { runner, queries } = makeServer((text) =>
      text.includes('FROM live_streams') ? STREAM_ROW() : [{ pump_started_at: null }]
    );
    const port = await listen(runner);
    try {
      await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      managerStatus.retrying = true;
      const before = queries.length;
      await runner.reconcileOnce();
      expect(
        queries.slice(before).some((query) => query.text.includes('UPDATE'))
      ).toBe(false);
      // Pending settlement is reported as retrying too: it must remain in
      // the workspace registry so disconnect can cancel the eventual retry.
      expect(runner.registry.has('7')).toBe(true);
      await client(port, '/pump/stop', {
        token: TOKEN,
        body: { workspaceId: 'ws-1' },
      });
      expect(stopMock).toHaveBeenCalledWith('7');
    } finally {
      await runner.close();
    }
  });

  it('backfills a lost running write exactly once', async () => {
    startMock.mockResolvedValue({ ok: true });
    // Idle at start (so the duplicate gate passes), running at reconcile
    // (so the pump is alive and only the DB write needs healing).
    let managerStatus = {
      running: false,
      startedAt: null as Date | null,
      error: null as string | null,
      retrying: false,
    };
    statusMock.mockImplementation(() => managerStatus);
    const { runner, queries } = makeServer((text) =>
      text.includes('FROM live_streams') ? STREAM_ROW() : [{ pump_started_at: null }]
    );
    const port = await listen(runner);
    try {
      // Simulate the start write failing: registry entry exists but was never
      // confirmed — force it by clearing the flag after the request.
      await client(port, '/pump/start', {
        token: TOKEN,
        body: { workspaceId: 'ws-1', streamId: '7' },
      });
      const tracked = (
        runner.registry as Map<string, { dbRunning: boolean }>
      ).get('7');
      if (tracked) tracked.dbRunning = false;
      managerStatus = {
        running: true,
        startedAt: new Date(),
        error: null,
        retrying: false,
      };
      const before = queries.length;
      await runner.reconcileOnce();
      expect(
        queries
          .slice(before)
          .some((query) => query.text.includes("SET pump_status = 'running'"))
      ).toBe(true);
      const after = queries.length;
      await runner.reconcileOnce();
      expect(queries.length).toBe(after);
    } finally {
      await runner.close();
    }
  });
});

describe('shutdown cleanup', () => {
  it.each(['rejects', 'stalls'])('submits every shutdown write even if the first %s', async (failure) => {
    let rejectFirst!: (error: Error) => void;
    const first = new Promise<unknown[]>((_, reject) => { rejectFirst = reject; });
    const writes: unknown[][] = [];
    const runner = createRunnerServer({ manager: fakeManager(), resolveVideo: resolveVideoMock,
      sql: (_strings, ...values) => {
        expect(stopMock).toHaveBeenCalledTimes(2);
        writes.push(values);
        if (values.includes('7')) return failure === 'rejects' ? Promise.reject(new Error('write failed')) : first;
        return Promise.resolve([]);
      },
    });
    runner.registry.set('7', { workspaceId: 'ws-1', dbRunning: true });
    runner.registry.set('8', { workspaceId: 'ws-1', dbRunning: true });
    const shutdown = runner.markOwnPumpsFailed('shutdown').catch((error: Error) => error);
    try {
      await vi.waitFor(() => expect(writes).toHaveLength(2));
      expect(runner.registry.has('8')).toBe(false);
    } finally {
      if (failure === 'stalls') rejectFirst(new Error('write failed'));
      await shutdown;
    }
    expect(runner.registry.has('7')).toBe(true);
  });

  it.each(['rejects', 'stalls'])('kills owned pumps before a database write that %s', async (failure) => {
    let stoppedBeforeWrite = false;
    let rejectWrite!: (error: Error) => void;
    const blockedWrite = new Promise<unknown[]>((_, reject) => { rejectWrite = reject; });
    const { fn } = fakeSql();
    const runner = createRunnerServer({
      sql: (strings, ...values) => {
        stoppedBeforeWrite = stopMock.mock.calls.some(
          ([id, options]) => id === '7' && options?.force === true
        );
        return failure === 'rejects'
          ? Promise.reject(new Error('fetch failed'))
          : blockedWrite.then(() => fn(strings, ...values));
      },
      manager: fakeManager(),
      resolveVideo: resolveVideoMock,
    });
    runner.registry.set('7', { workspaceId: 'ws-1', dbRunning: true });
    const shutdown = runner.markOwnPumpsFailed('shutting down').catch((error: Error) => error);
    if (failure === 'stalls') rejectWrite(new Error('fetch failed'));
    expect(await shutdown).toMatchObject({ message: 'fetch failed' });
    expect(stoppedBeforeWrite).toBe(true);
  });
});

describe('reconcileOrphanedPumps', () => {
  it('marks every running row failed with the restart message', async () => {
    const { fn, queries } = fakeSql(() => [{ id: 3, pump_status: 'running' }, { id: 9, pump_status: 'running' }]);
    const count = await reconcileOrphanedPumps(fn);
    expect(count).toBe(2);
    const updates = queries.filter((query) =>
      query.text.includes("SET pump_status = 'failed'")
    );
    expect(updates.length).toBe(2);
    expect(updates[0].values).toContain(
      'The media runner restarted while this pump was running. Start it again.'
    );
  });

  it('marks a starting wake-intent row failed with its own message', async () => {
    const { fn, queries } = fakeSql(() => [
      { id: 5, pump_status: 'starting' },
      { id: 6, pump_status: 'running' },
    ]);
    const count = await reconcileOrphanedPumps(fn);
    expect(count).toBe(2);
    const updates = queries.filter((query) =>
      query.text.includes("SET pump_status = 'failed'")
    );
    expect(updates.length).toBe(2);
    expect(updates[0].values).toContain(
      'The media runner restarted while this pump was running. Start it again.'
    );
    expect(updates[1].values).toContain(
      'The media runner was not reachable when this start was attempted. Try again.'
    );
  });
});
