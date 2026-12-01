import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock, sqlMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  sqlMock: vi.fn(),
}));

vi.stubGlobal("fetch", fetchMock);
vi.mock("@/lib/db", () => ({ sql: sqlMock }));

import {
  synthesizeElevenLabsSpeech,
  wordBoundariesFromAlignment,
} from "./elevenlabs";

const audioBytes = new Uint8Array([1, 2, 3]);
const audioBase64 = Buffer.from(audioBytes).toString("base64");
const baseInput = {
  text: "Read this now.",
  voiceId: "21m00Tcm4TlvDq8ikWAM",
  speed: 1,
  apiKey: "elevenlabs-test-key",
  customVoiceIds: ["custom-voice-id"],
  workspaceId: "ws1",
  correlationId: "corr-1",
};

function alignmentPayload() {
  const text = "Read this now.";
  const characters = text.split("");
  const startTimes: number[] = [];
  const endTimes: number[] = [];
  let time = 0;
  for (const character of characters) {
    const isSpace = character.trim() === "";
    const duration = isSpace ? 0.01 : 0.1;
    startTimes.push(time);
    endTimes.push(time + duration);
    time += duration;
  }
  return {
    audio_base64: audioBase64,
    alignment: {
      characters,
      character_start_times_seconds: startTimes,
      character_end_times_seconds: endTimes,
    },
  };
}

function audioResponse(body: BodyInit, contentType = "audio/mpeg") {
  return new Response(body, {
    status: 200,
    headers: { "content-type": contentType },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  sqlMock.mockResolvedValue([{ requests: 1, characters: 14 }]);
  vi.stubEnv("BETTER_AUTH_SECRET", "elevenlabs-client-test-secret");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("wordBoundariesFromAlignment", () => {
  it("groups character timings into whole-word boundaries", () => {
    expect(wordBoundariesFromAlignment(alignmentPayload().alignment)).toEqual([
      { text: "Read", offsetMs: 0, durationMs: 400 },
      { text: "this", offsetMs: 410, durationMs: 400 },
      { text: "now.", offsetMs: 820, durationMs: 400 },
    ]);
  });

  it("returns null for malformed or empty alignments", () => {
    expect(wordBoundariesFromAlignment(undefined)).toBeNull();
    expect(wordBoundariesFromAlignment({})).toBeNull();
    expect(
      wordBoundariesFromAlignment({
        characters: ["a"],
        character_start_times_seconds: [0, 1],
        character_end_times_seconds: [0.1],
      }),
    ).toBeNull();
    expect(
      wordBoundariesFromAlignment({
        characters: [" ", " "],
        character_start_times_seconds: [0, 0.1],
        character_end_times_seconds: [0.05, 0.2],
      }),
    ).toBeNull();
  });
});

describe("synthesizeElevenLabsSpeech", () => {
  it("posts to the plain endpoint and returns the audio bytes", async () => {
    fetchMock.mockResolvedValue(audioResponse(audioBytes.buffer as ArrayBuffer));

    await expect(synthesizeElevenLabsSpeech(baseInput)).resolves.toMatchObject({
      voiceId: "21m00Tcm4TlvDq8ikWAM",
      characters: baseInput.text.length,
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      "https://api.elevenlabs.io/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM?output_format=mp3_44100_128",
    );
    expect(init).toMatchObject({
      method: "POST",
      headers: expect.objectContaining({
        "xi-api-key": "elevenlabs-test-key",
        "Content-Type": "application/json",
      }),
    });
    expect(JSON.parse(init.body)).toEqual({
      text: baseInput.text,
      model_id: "eleven_multilingual_v2",
    });
  });

  it("requests timestamps and derives word boundaries when requested", async () => {
    fetchMock.mockResolvedValue(
      audioResponse(JSON.stringify(alignmentPayload()), "application/json"),
    );

    const result = await synthesizeElevenLabsSpeech({
      ...baseInput,
      includeWordBoundaries: true,
    });

    expect(String(fetchMock.mock.calls[0][0])).toContain("/with-timestamps");
    expect(new Uint8Array(result.audio)).toEqual(audioBytes);
    expect(result.wordBoundaries).toEqual([
      { text: "Read", offsetMs: 0, durationMs: 400 },
      { text: "this", offsetMs: 410, durationMs: 400 },
      { text: "now.", offsetMs: 820, durationMs: 400 },
    ]);
  });

  it("fails closed when the timestamps response has no usable alignment", async () => {
    fetchMock.mockResolvedValue(
      audioResponse(JSON.stringify({ audio_base64: audioBase64 }), "application/json"),
    );

    await expect(
      synthesizeElevenLabsSpeech({ ...baseInput, includeWordBoundaries: true }),
    ).rejects.toMatchObject({ status: 502, code: "missing_word_boundaries" });
  });

  it("rejects unsupported voices and non-natural speeds before calling the API", async () => {
    await expect(
      synthesizeElevenLabsSpeech({ ...baseInput, voiceId: "not-a-voice" }),
    ).rejects.toMatchObject({ status: 400, code: "invalid_voice" });
    await expect(
      synthesizeElevenLabsSpeech({ ...baseInput, speed: 1.2 }),
    ).rejects.toMatchObject({ status: 400, code: "fixed_speed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps provider rejections to safe TTS errors", async () => {
    fetchMock.mockResolvedValue(new Response("denied", { status: 401 }));

    await expect(synthesizeElevenLabsSpeech(baseInput)).rejects.toMatchObject({
      status: 503,
      code: "not_configured",
    });
  });

  it("surfaces a bad voice as an invalid-voice error with the provider detail", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ detail: { status: "invalid_uid" } }), {
        status: 400,
      }),
    );

    await expect(synthesizeElevenLabsSpeech(baseInput)).rejects.toMatchObject({
      status: 400,
      code: "invalid_voice",
    });
  });
});
