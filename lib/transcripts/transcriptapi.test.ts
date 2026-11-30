import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchYouTubeTranscript, TranscriptApiError } from "./transcriptapi";

const VIDEO_ID = "dQw4w9WgXcQ";
const INPUT = {
  videoId: VIDEO_ID,
  canonicalUrl: `https://www.youtube.com/watch?v=${VIDEO_ID}`,
  apiKey: "secret-key",
};

function payload(overrides: Record<string, unknown> = {}) {
  return {
    video_id: VIDEO_ID,
    language: "en",
    metadata: {
      title: "A useful video",
      author_name: "Newsroom",
      author_url: "https://www.youtube.com/@newsroom",
      thumbnail_url: "https://i.ytimg.com/vi/example/hqdefault.jpg",
    },
    length_seconds: 125.4,
    lengthText: "2:05",
    transcript: [
      { text: "Hello", start: 0, duration: 1.2 },
      { text: "World", start: 1.2, duration: 1.8 },
    ],
    ...overrides,
  };
}

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  vi.stubEnv("YOUTUBE_TRANSCRIPT_TIMEOUT_MS", "45000");
  vi.stubEnv("YOUTUBE_TRANSCRIPT_MAX_RESPONSE_BYTES", String(5 * 1024 * 1024));
  vi.stubEnv("YOUTUBE_TRANSCRIPT_MAX_SEGMENTS", "10000");
  vi.stubEnv("YOUTUBE_TRANSCRIPT_MAX_TEXT_CHARACTERS", "2000000");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("fetchYouTubeTranscript", () => {
  it("requests timestamped JSON server-side with auto-detected language", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(payload(), { headers: { "x-cache-status": "MISS" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchYouTubeTranscript(INPUT);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    const parsed = new URL(url.toString());
    expect(parsed.origin + parsed.pathname).toBe(
      "https://transcriptapi.com/api/v2/youtube/transcript",
    );
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      video_url: INPUT.canonicalUrl,
      format: "json",
      include_timestamp: "true",
      send_metadata: "true",
    });
    expect(parsed.searchParams.has("language")).toBe(false);
    expect(init).toMatchObject({
      method: "GET",
      headers: {
        Authorization: "Bearer secret-key",
        Accept: "application/json",
      },
      cache: "no-store",
      redirect: "error",
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(result).toMatchObject({
      videoId: VIDEO_ID,
      language: "en",
      durationSeconds: 125,
      lengthText: "2:05",
      providerCacheStatus: "MISS",
      metadata: { title: "A useful video" },
    });
    expect(result.segments).toHaveLength(2);
  });

  it("rejects an empty key before fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchYouTubeTranscript({ ...INPUT, apiKey: "  " })).rejects.toMatchObject({
      status: 503,
      code: "not_configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, "not_configured", 503, false],
    [402, "insufficient_credits", 402, false],
    [429, "rate_limited", 429, false],
    [500, "provider_error", 502, true],
  ])("maps HTTP %s to %s without retrying", async (status, code, appStatus, charged) => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        { code: "provider_detail", message: "secret provider detail" },
        { status, headers: { "retry-after": "7" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const error = await fetchYouTubeTranscript(INPUT).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TranscriptApiError);
    expect(error).toMatchObject({ status: appStatus, code, mayHaveChargedCredit: charged });
    expect((error as Error).message).not.toContain("secret provider detail");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    if (status === 429) {
      expect((error as TranscriptApiError).retryAfterSeconds).toBe(7);
    }
  });

  it.each([
    ["no_captions", 422, "no_captions"],
    ["video_unavailable", 422, "video_unavailable"],
    ["age_restricted", 422, "age_restricted"],
    ["live_not_started", 409, "live_not_started"],
    ["unknown_code", 422, "transcript_unavailable"],
  ])("maps provider 404 %s safely", async (providerCode, status, code) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ code: providerCode }, { status: 404 })),
    );

    await expect(fetchYouTubeTranscript(INPUT)).rejects.toMatchObject({ status, code });
  });

  it("maps timeout and network failures as possibly charged", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"))
      .mockRejectedValueOnce(new Error("secret network detail"));
    vi.stubGlobal("fetch", fetchMock);

    const timeout = await fetchYouTubeTranscript(INPUT).catch((caught: unknown) => caught);
    expect(timeout).toMatchObject({
      status: 504,
      code: "timeout",
      mayHaveChargedCredit: true,
    });
    const network = await fetchYouTubeTranscript(INPUT).catch((caught: unknown) => caught);
    expect(network).toMatchObject({
      status: 502,
      code: "provider_error",
      mayHaveChargedCredit: true,
    });
    expect((network as Error).message).not.toContain("secret network detail");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects oversized declared and streamed responses", async () => {
    vi.stubEnv("YOUTUBE_TRANSCRIPT_MAX_RESPONSE_BYTES", "16");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(payload(), { headers: { "content-length": "100" } }),
      )
      .mockResolvedValueOnce(new Response("x".repeat(100)));
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchYouTubeTranscript(INPUT)).rejects.toMatchObject({
      status: 502,
      code: "invalid_response",
      mayHaveChargedCredit: true,
    });
    await expect(fetchYouTubeTranscript(INPUT)).rejects.toMatchObject({
      status: 502,
      code: "invalid_response",
      mayHaveChargedCredit: true,
    });
  });

  it.each([
    ["invalid JSON", "not json"],
    ["video mismatch", JSON.stringify(payload({ video_id: "other" }))],
    ["missing language", JSON.stringify(payload({ language: "" }))],
    ["empty transcript", JSON.stringify(payload({ transcript: [] }))],
    [
      "negative timestamp",
      JSON.stringify(payload({ transcript: [{ text: "Hello", start: -1, duration: 1 }] })),
    ],
    [
      "non-finite duration",
      JSON.stringify(payload({ transcript: [{ text: "Hello", start: 0, duration: -1 }] })),
    ],
  ])("rejects %s success bodies", async (_label, body) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(body, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchYouTubeTranscript(INPUT)).rejects.toMatchObject({
      status: 502,
      code: "invalid_response",
      mayHaveChargedCredit: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("enforces segment and text character limits", async () => {
    vi.stubEnv("YOUTUBE_TRANSCRIPT_MAX_SEGMENTS", "1");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => jsonResponse(payload())),
    );
    await expect(fetchYouTubeTranscript(INPUT)).rejects.toMatchObject({
      code: "invalid_response",
    });

    vi.stubEnv("YOUTUBE_TRANSCRIPT_MAX_SEGMENTS", "10000");
    vi.stubEnv("YOUTUBE_TRANSCRIPT_MAX_TEXT_CHARACTERS", "3");
    await expect(fetchYouTubeTranscript(INPUT)).rejects.toMatchObject({
      code: "invalid_response",
    });
  });
});
