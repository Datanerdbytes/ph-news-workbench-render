import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  sqlMock,
  requireWorkspaceMock,
  claimMock,
  completeMock,
  failMock,
  fetchTranscriptMock,
  decryptMock,
} = vi.hoisted(() => ({
  sqlMock: vi.fn(),
  requireWorkspaceMock: vi.fn(),
  claimMock: vi.fn(),
  completeMock: vi.fn(),
  failMock: vi.fn(),
  fetchTranscriptMock: vi.fn(),
  decryptMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ sql: sqlMock }));
vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
}));
vi.mock("@/lib/facebook-token", () => ({
  decryptTranscriptApiKey: decryptMock,
}));
vi.mock("@/lib/transcripts/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transcripts/store")>()),
  claimYouTubeTranscript: claimMock,
  completeYouTubeTranscript: completeMock,
  failYouTubeTranscript: failMock,
}));
vi.mock("@/lib/transcripts/transcriptapi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transcripts/transcriptapi")>()),
  fetchYouTubeTranscript: fetchTranscriptMock,
}));

import { POST } from "./route";
import { TranscriptApiError } from "@/lib/transcripts/transcriptapi";

const access = { user: { id: "u1" }, workspace: { id: "ws1" } };
const videoId = "dQw4w9WgXcQ";
const sourceUrl = `https://www.youtube.com/watch?v=${videoId}`;

function transcriptRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "t1",
    workspace_id: "ws1",
    user_id: "u1",
    video_id: videoId,
    source_url: sourceUrl,
    status: "fetching",
    claim_token: "claim-1",
    attempts: 1,
    title: null,
    language: null,
    duration_seconds: null,
    length_text: null,
    segments: null,
    plain_text: null,
    segment_count: null,
    provider_cache_status: null,
    error_code: null,
    error_message: null,
    may_have_charged_credit: false,
    usage_day: "2026-11-30",
    created_at: "2026-11-30T00:00:00.000Z",
    updated_at: "2026-11-30T00:00:00.000Z",
    ...overrides,
  };
}

function doneRow() {
  return transcriptRow({
    status: "done",
    claim_token: null,
    title: "A captioned video",
    language: "en",
    duration_seconds: 125,
    length_text: "2:05",
    segments: [{ text: "Hello", start: 0, duration: 1 }],
    plain_text: "Hello\n",
    segment_count: 1,
    may_have_charged_credit: true,
  });
}

function post(body: unknown = { url: sourceUrl }) {
  return POST(
    new Request("http://localhost/api/youtube-transcripts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("YOUTUBE_TRANSCRIPTS_ENABLED", "true");
  requireWorkspaceMock.mockResolvedValue(access);
  sqlMock.mockResolvedValue([{ transcript_api_key_encrypted: "encrypted-key" }]);
  decryptMock.mockReturnValue("plaintext-key");
  claimMock.mockResolvedValue({
    kind: "claimed",
    row: transcriptRow(),
    claimToken: "claim-1",
  });
  completeMock.mockResolvedValue(doneRow());
  failMock.mockResolvedValue(transcriptRow({ status: "failed" }));
  fetchTranscriptMock.mockResolvedValue({
    videoId,
    language: "en",
    metadata: { title: "A captioned video", authorName: null, authorUrl: null, thumbnailUrl: null },
    segments: [{ text: "Hello", start: 0, duration: 1 }],
    durationSeconds: 125,
    lengthText: "2:05",
    providerCacheStatus: null,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/youtube-transcripts", () => {
  it("requires a workspace session", async () => {
    requireWorkspaceMock.mockResolvedValue(null);
    expect((await post()).status).toBe(401);
    expect(claimMock).not.toHaveBeenCalled();
  });

  it("rejects requests while the feature flag is off", async () => {
    vi.stubEnv("YOUTUBE_TRANSCRIPTS_ENABLED", "false");
    const response = await post();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "feature_disabled" });
    expect(claimMock).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON and unsupported URLs before claiming", async () => {
    expect((await post({ url: "https://example.com/watch?v=dQw4w9WgXcQ" })).status).toBe(400);
    const malformed = await POST(
      new Request("http://localhost/api/youtube-transcripts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
    );
    expect(malformed.status).toBe(400);
    expect(claimMock).not.toHaveBeenCalled();
  });

  it("returns a cached transcript without reading the key or calling the provider", async () => {
    claimMock.mockResolvedValue({ kind: "cached", row: doneRow() });

    const response = await post();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      cached: true,
      transcript: { id: "t1", status: "done", plainText: "Hello\n" },
    });
    expect(sqlMock).not.toHaveBeenCalled();
    expect(fetchTranscriptMock).not.toHaveBeenCalled();
  });

  it("returns 202 for an existing in-flight extraction", async () => {
    claimMock.mockResolvedValue({ kind: "in_progress", row: transcriptRow() });

    const response = await post();

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ id: "t1", status: "fetching" });
    expect(fetchTranscriptMock).not.toHaveBeenCalled();
  });

  it("maps quota exhaustion to a safe 429", async () => {
    claimMock.mockResolvedValue({ kind: "quota_exceeded" });

    const response = await post();

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: "quota_exceeded" });
    expect(fetchTranscriptMock).not.toHaveBeenCalled();
  });

  it("claims once, calls the provider once, and returns the completed transcript", async () => {
    const response = await post();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      cached: false,
      transcript: { id: "t1", status: "done", language: "en" },
    });
    expect(claimMock).toHaveBeenCalledWith({
      workspaceId: "ws1",
      userId: "u1",
      videoId,
      sourceUrl,
    });
    expect(decryptMock).toHaveBeenCalledWith("encrypted-key");
    expect(fetchTranscriptMock).toHaveBeenCalledTimes(1);
    expect(fetchTranscriptMock).toHaveBeenCalledWith({
      videoId,
      canonicalUrl: sourceUrl,
      apiKey: "plaintext-key",
      signal: expect.any(AbortSignal),
    });
    expect(completeMock).toHaveBeenCalledWith({
      id: "t1",
      workspaceId: "ws1",
      claimToken: "claim-1",
      result: expect.objectContaining({ videoId, language: "en" }),
    });
    expect(failMock).not.toHaveBeenCalled();
  });

  it("releases the claim when no workspace key is configured", async () => {
    sqlMock.mockResolvedValue([{ transcript_api_key_encrypted: null }]);

    const response = await post();

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "not_configured" });
    expect(fetchTranscriptMock).not.toHaveBeenCalled();
    expect(failMock).toHaveBeenCalledWith({
      id: "t1",
      workspaceId: "ws1",
      claimToken: "claim-1",
      code: "not_configured",
      message: expect.any(String),
      mayHaveChargedCredit: false,
    });
  });

  it("records provider failures and preserves Retry-After", async () => {
    fetchTranscriptMock.mockRejectedValue(
      new TranscriptApiError(
        429,
        "rate_limited",
        "The transcript service is busy. Please try again shortly.",
        true,
        9,
      ),
    );

    const response = await post();
    const body = await response.json();

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("9");
    expect(body).toMatchObject({
      code: "rate_limited",
      mayHaveChargedCredit: false,
      correlationId: expect.any(String),
    });
    expect(fetchTranscriptMock).toHaveBeenCalledTimes(1);
    expect(failMock).toHaveBeenCalledWith({
      id: "t1",
      workspaceId: "ws1",
      claimToken: "claim-1",
      code: "rate_limited",
      message: "The transcript service is busy. Please try again shortly.",
      mayHaveChargedCredit: false,
    });
  });
});
