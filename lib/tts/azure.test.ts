import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@/lib/db", () => ({ sql: vi.fn() }));

import { sql } from "@/lib/db";
import { buildTtsSsml, synthesizeSpeech } from "./azure";

const sqlMock = sql as unknown as Mock;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("AZURE_SPEECH_KEY", "key-123");
  vi.stubEnv("AZURE_SPEECH_REGION", "southeastasia");
  vi.stubEnv("AZURE_SPEECH_ENDPOINT", "https://speech.test");
  sqlMock.mockResolvedValue([{ requests: 1, characters: 12 }]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("buildTtsSsml", () => {
  it("escapes draft text and applies the selected voice and speed", () => {
    const ssml = buildTtsSsml(
      'A & <B> "C"',
      "fil-PH-BlessicaNeural",
      1.1,
    );
    expect(ssml).toContain(
      'xmlns="http://www.w3.org/2001/10/synthesis"',
    );
    expect(ssml).toContain('xml:lang="fil-PH"');
    expect(ssml).toContain('name="fil-PH-BlessicaNeural"');
    expect(ssml).toContain('rate="+10%"');
    expect(ssml).toContain("A &amp; &lt;B&gt; &quot;C&quot;");
  });

  it("verbalizes Filipino numerals in English without unsupported SSML", () => {
    const ssml = buildTtsSsml(
      "Noong Mayo 12, 2026, bandang 10:30 ng gabi, may 3.5 milyong pasahero, 25% dagdag, at ₱1,234.50 halaga.",
      "fil-PH-BlessicaNeural",
      1,
    );
    const spokenText = ssml.replace(/<[^>]+>/g, "");

    expect(spokenText).toContain("Mayo twelve, two thousand twenty-six");
    expect(spokenText).toContain("ten thirty");
    expect(spokenText).toContain("three point five");
    expect(spokenText).toContain("twenty-five percent");
    expect(spokenText).toContain(
      "one thousand two hundred thirty-four pesos and fifty centavos",
    );
    expect(spokenText).not.toMatch(/\d/);
    expect(ssml).not.toContain("<lang");
    expect(ssml).not.toContain("<say-as");
  });

  it("leaves English voice numerals in their native format", () => {
    const ssml = buildTtsSsml(
      "On 2026-05-12 at 10:30, 25% more passengers paid ₱1,234.50.",
      "en-PH-RosaNeural",
      1,
    );

    expect(ssml).toContain("2026-05-12");
    expect(ssml).toContain("10:30");
    expect(ssml).toContain("25%");
    expect(ssml).toContain("₱1,234.50");
  });

  it("uses the Dragon HD Latest voice without unsupported prosody markup", () => {
    const ssml = buildTtsSsml(
      "A & B",
      "en-US-Alloy:DragonHDLatestNeural",
      1.2,
    );

    expect(ssml).toContain(
      '<voice name="en-US-Alloy:DragonHDLatestNeural">A &amp; B</voice>',
    );
    expect(ssml).not.toContain("<prosody");
  });

  it("applies Filipino acronyms and news pauses to the default voice", () => {
    const ssml = buildTtsSsml(
      "Nagsalita ang MMDA:\n\nNasa EDSA ang PNP.",
      "fil-PH-BlessicaNeural",
      1,
    );

    expect(ssml).toContain("M-M-D-A");
    expect(ssml).toContain("Edsa");
    expect(ssml).toContain("P-N-P");
    expect(ssml).toContain("M-M-D-A: <break");
    expect(ssml).toContain('<break time="450ms"/>');
  });
});

describe("synthesizeSpeech", () => {
  it("reserves quota and returns provider audio", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await synthesizeSpeech({
      text: "Hello there.",
      voiceId: "en-PH-RosaNeural",
      speed: 1,
      workspaceId: "ws1",
      correlationId: "corr-1",
    });

    expect(result.audio.byteLength).toBe(3);
    expect(result.voiceId).toBe("en-PH-RosaNeural");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://speech.test/cognitiveservices/v1",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "Ocp-Apim-Subscription-Key": "key-123",
          "Content-Type": "application/ssml+xml",
          "X-Microsoft-OutputFormat": "audio-48khz-192kbitrate-mono-mp3",
        }),
        body: expect.stringContaining("Hello there."),
      }),
    );
    const body = fetchMock.mock.calls[0][1].body as string;
    expect(body).toContain('<voice name="en-PH-RosaNeural">');
    expect(body).not.toContain("fil-PH-AngeloNeural");
    expect(body).not.toContain("<break");
    const quotaCall = sqlMock.mock.calls[0];
    expect(quotaCall[0].join("?")).toContain("tts_usage_daily");
    expect(quotaCall[0].join("?")).toContain("VALUES (?, ?, 1, ?)");
    expect(quotaCall[1]).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    expect(quotaCall[2]).toBe("ws1");
    expect(quotaCall.slice(1)).toContain(12);
  });

  it("reserves quota for the expanded Filipino spoken text", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await synthesizeSpeech({
      text: "May 1, 2026: MMDA",
      voiceId: "fil-PH-BlessicaNeural",
      speed: 1,
      workspaceId: "ws1",
      correlationId: "corr-7",
    });
    const expectedText = "May one, two thousand twenty-six: M-M-D-A";
    const body = fetchMock.mock.calls[0][1].body as string;
    const quotaCall = sqlMock.mock.calls[0];

    expect(body).toContain("May one, two thousand twenty-six:");
    expect(body).toContain("M-M-D-A");
    expect(result.characters).toBe(expectedText.length);
    expect(quotaCall.slice(1)).toContain(expectedText.length);
  });

  it("applies the news-anchor SSML and broadcast format to fil-PH-AngeloNeural", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await synthesizeSpeech({
      text: "Ulat ni Ana:\n\nNagsalita ang MMDA.",
      voiceId: "fil-PH-AngeloNeural",
      speed: 1,
      workspaceId: "ws1",
      correlationId: "corr-6",
    });

    expect(result.voiceId).toBe("fil-PH-AngeloNeural");
    const body = fetchMock.mock.calls[0][1].body as string;
    expect(body).toContain('<voice name="fil-PH-AngeloNeural">');
    expect(body).toContain('rate="+8%" pitch="-3%" volume="+10%"');
    expect(body).toContain("M-M-D-A");
    expect(body).toContain('<break time="450ms"/>');
    expect(body).toContain('Ulat ni Ana: <break time="250ms"/>');
    expect(fetchMock).toHaveBeenCalledWith(
      "https://speech.test/cognitiveservices/v1",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3",
        }),
      }),
    );
    expect(sqlMock.mock.calls[0][0].join("?")).toContain("tts_usage_daily");
  });

  it("does not call the provider when the daily quota is full", async () => {
    sqlMock.mockResolvedValue([]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      synthesizeSpeech({
        text: "Hello there.",
        voiceId: "en-PH-RosaNeural",
        speed: 1,
        workspaceId: "ws1",
        correlationId: "corr-2",
      }),
    ).rejects.toMatchObject({ status: 429, code: "quota_exceeded" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails before quota or network calls when credentials are missing", async () => {
    vi.stubEnv("AZURE_SPEECH_KEY", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      synthesizeSpeech({
        text: "Hello there.",
        voiceId: "en-PH-RosaNeural",
        speed: 1,
        workspaceId: "ws1",
        correlationId: "corr-3",
      }),
    ).rejects.toMatchObject({ status: 503, code: "not_configured" });
    expect(sqlMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps upstream rate limits without exposing the provider body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("secret upstream detail", { status: 429 }),
      ),
    );

    const error = await synthesizeSpeech({
      text: "Hello there.",
      voiceId: "en-PH-RosaNeural",
      speed: 1,
      workspaceId: "ws1",
      correlationId: "corr-4",
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ status: 429, code: "rate_limited" });
    expect((error as Error).message).not.toContain("secret upstream detail");
  });

  it("maps provider timeouts to a safe 504", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError")),
    );

    await expect(
      synthesizeSpeech({
        text: "Hello there.",
        voiceId: "en-PH-RosaNeural",
        speed: 1,
        workspaceId: "ws1",
        correlationId: "corr-5",
      }),
    ).rejects.toMatchObject({ status: 504, code: "timeout" });
  });
});
