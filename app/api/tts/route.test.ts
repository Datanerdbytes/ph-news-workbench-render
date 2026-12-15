import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireWorkspaceMock, synthesizeWorkspaceSpeechMock } = vi.hoisted(() => ({
  requireWorkspaceMock: vi.fn(),
  synthesizeWorkspaceSpeechMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ sql: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireWorkspace: requireWorkspaceMock,
  unauthorized: () =>
    new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    }),
}));
vi.mock("@/lib/tts/synthesize", () => ({
  synthesizeWorkspaceSpeech: synthesizeWorkspaceSpeechMock,
}));

import { TtsError } from "@/lib/tts/shared";
import { POST } from "./route";

const access = {
  user: { id: "u1" },
  workspace: {
    id: "ws1",
    ttsProvider: "azure" as const,
    assemblyAiVoiceIds: [],
  },
};
const assemblyAiAccess = {
  user: { id: "u1" },
  workspace: {
    id: "ws1",
    ttsProvider: "assemblyai" as const,
    assemblyAiVoiceIds: [],
  },
};
const assemblyAiClonedAccess = {
  user: { id: "u1" },
  workspace: {
    id: "ws1",
    ttsProvider: "assemblyai" as const,
    assemblyAiVoiceIds: ["cloned-voice-id"],
  },
};
const elevenLabsAccess = {
  user: { id: "u1" },
  workspace: {
    id: "ws1",
    ttsProvider: "elevenlabs" as const,
    assemblyAiVoiceIds: [],
    elevenLabsVoiceIds: ["21m00Tcm4TlvDq8ikWAM"],
  },
};

function post(body: unknown = {}) {
  return POST(
    new Request("http://localhost/api/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireWorkspaceMock.mockResolvedValue(access);
  synthesizeWorkspaceSpeechMock.mockResolvedValue({
    audio: new Uint8Array([1, 2, 3]).buffer,
    voiceId: "en-PH-RosaNeural",
    characters: 12,
  });
});

describe("POST /api/tts", () => {
  it("requires a workspace session", async () => {
    requireWorkspaceMock.mockResolvedValue(null);
    const res = await post({
      text: "Hello",
      voiceId: "en-PH-RosaNeural",
      speed: 1,
    });
    expect(res.status).toBe(401);
    expect(synthesizeWorkspaceSpeechMock).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON", async () => {
    const res = await POST(
      new Request("http://localhost/api/tts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_json");
    expect(synthesizeWorkspaceSpeechMock).not.toHaveBeenCalled();
  });

  it("rejects empty narration and unsupported voices", async () => {
    const empty = await post({ text: "** **", voiceId: "en-PH-RosaNeural" });
    expect(empty.status).toBe(400);
    expect((await empty.json()).code).toBe("empty_text");

    const voice = await post({ text: "Hello", voiceId: "not-a-voice" });
    expect(voice.status).toBe(400);
    expect((await voice.json()).code).toBe("invalid_voice");
    expect(synthesizeWorkspaceSpeechMock).not.toHaveBeenCalled();
  });

  it("rejects out-of-range Azure speaking speeds", async () => {
    const res = await post({
      text: "Hello",
      voiceId: "en-PH-RosaNeural",
      speed: 2,
    });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_speed");
    expect(synthesizeWorkspaceSpeechMock).not.toHaveBeenCalled();
  });

  it("uses fixed speed for Azure HD voices but still returns their word boundaries", async () => {
    const speed = await post({
      text: "Hello",
      voiceId: "en-US-Alloy:DragonHDLatestNeural",
      speed: 1.2,
    });
    expect(speed.status).toBe(400);
    expect((await speed.json()).code).toBe("fixed_speed");
    expect(synthesizeWorkspaceSpeechMock).not.toHaveBeenCalled();

    // Dragon HD voices emit word-boundary events through the Speech SDK
    // (verified live), so boundary requests must reach synthesis.
    synthesizeWorkspaceSpeechMock.mockResolvedValueOnce({
      audio: new Uint8Array([1, 2, 3]).buffer,
      voiceId: "en-US-Adam:DragonHDLatestNeural",
      characters: 5,
      wordBoundaries: [{ text: "Hello", offsetMs: 0, durationMs: 200 }],
    });
    const boundaries = await post({
      text: "Hello",
      voiceId: "en-US-Adam:DragonHDLatestNeural",
      includeWordBoundaries: true,
    });
    expect(boundaries.status).toBe(200);
    expect(boundaries.headers.get("x-tts-word-boundaries")).toBe("1");
    expect(synthesizeWorkspaceSpeechMock).toHaveBeenCalledWith(
      expect.objectContaining({
        voiceId: "en-US-Adam:DragonHDLatestNeural",
        includeWordBoundaries: true,
      }),
    );
  });

  it("normalizes the draft and returns non-cacheable MP3 audio", async () => {
    const res = await post({
      text: "**Read** [this](https://example.com) now.",
      voiceId: "en-PH-RosaNeural",
      speed: 1.1,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-tts-provider")).toBe("azure");
    expect(res.headers.get("x-tts-voice")).toBe("en-PH-RosaNeural");
    expect(res.headers.get("x-tts-characters")).toBe("12");
    expect(res.headers.get("x-correlation-id")).toEqual(expect.any(String));
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(synthesizeWorkspaceSpeechMock).toHaveBeenCalledWith({
      workspace: {
        id: "ws1",
        ttsProvider: "azure",
        assemblyAiVoiceIds: [],
        elevenLabsVoiceIds: [],
      },
      text: "Read this now.",
      voiceId: "en-PH-RosaNeural",
      speed: 1.1,
      correlationId: expect.any(String),
      includeWordBoundaries: false,
    });
  });

  it("ignores client provider overrides and keeps Azure language support", async () => {
    const res = await post({
      text: "Magandang araw.",
      voiceId: "fil-PH-BlessicaNeural",
      language: "tl",
      speed: 1.1,
      ttsProvider: "assemblyai",
      provider: "assemblyai",
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-tts-provider")).toBe("azure");
    expect(synthesizeWorkspaceSpeechMock).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace: {
        id: "ws1",
        ttsProvider: "azure",
        assemblyAiVoiceIds: [],
        elevenLabsVoiceIds: [],
      },
        voiceId: "fil-PH-BlessicaNeural",
      }),
    );
  });

  it("returns multipart audio and exact word boundaries when requested", async () => {
    synthesizeWorkspaceSpeechMock.mockResolvedValue({
      audio: new Uint8Array([1, 2, 3]).buffer,
      voiceId: "en-PH-RosaNeural",
      characters: 12,
      wordBoundaries: [
        { text: "Read", offsetMs: 0, durationMs: 250 },
        { text: "now", offsetMs: 250, durationMs: 300 },
      ],
    });

    const res = await post({
      text: "Read now.",
      voiceId: "en-PH-RosaNeural",
      language: "en",
      includeWordBoundaries: true,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("multipart/form-data");
    expect(res.headers.get("x-tts-word-boundaries")).toBe("2");
    const formData = await res.formData();
    const audio = formData.get("audio");
    expect(audio).toBeInstanceOf(Blob);
    expect((audio as Blob).size).toBe(3);
    expect(JSON.parse(String(formData.get("metadata")))).toMatchObject({
      provider: "azure",
      voiceId: "en-PH-RosaNeural",
      wordBoundaries: [
        { text: "Read", offsetMs: 0, durationMs: 250 },
        { text: "now", offsetMs: 250, durationMs: 300 },
      ],
    });
    expect(synthesizeWorkspaceSpeechMock).toHaveBeenCalledWith(
      expect.objectContaining({ includeWordBoundaries: true }),
    );
  });

  it("fails closed when timing metadata is missing", async () => {
    synthesizeWorkspaceSpeechMock.mockResolvedValue({
      audio: new Uint8Array([1, 2, 3]).buffer,
      voiceId: "en-PH-RosaNeural",
      characters: 12,
    });

    const res = await post({
      text: "Read now.",
      voiceId: "en-PH-RosaNeural",
      language: "en",
      includeWordBoundaries: true,
    });

    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("missing_word_boundaries");
  });

  it("rejects exact word boundaries for AssemblyAI before synthesis", async () => {
    requireWorkspaceMock.mockResolvedValue(assemblyAiAccess);

    const res = await post({
      text: "Hello",
      voiceId: "aai-kyla",
      language: "en",
      includeWordBoundaries: true,
    });

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("word_boundaries_unsupported");
    expect(synthesizeWorkspaceSpeechMock).not.toHaveBeenCalled();
  });

  it("forwards exact word boundaries for ElevenLabs", async () => {
    requireWorkspaceMock.mockResolvedValue(elevenLabsAccess);
    synthesizeWorkspaceSpeechMock.mockResolvedValue({
      audio: new Uint8Array([1, 2, 3]).buffer,
      voiceId: "21m00Tcm4TlvDq8ikWAM",
      characters: 5,
      wordBoundaries: [{ text: "Hello", offsetMs: 0, durationMs: 400 }],
    });

    const res = await post({
      text: "Hello",
      voiceId: "21m00Tcm4TlvDq8ikWAM",
      language: "en",
      includeWordBoundaries: true,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-tts-provider")).toBe("elevenlabs");
    expect(res.headers.get("x-tts-word-boundaries")).toBe("1");
    expect(synthesizeWorkspaceSpeechMock).toHaveBeenCalledWith(
      expect.objectContaining({ includeWordBoundaries: true }),
    );
  });

  it("uses the workspace AssemblyAI provider and returns its response header", async () => {
    requireWorkspaceMock.mockResolvedValue(assemblyAiAccess);
    synthesizeWorkspaceSpeechMock.mockResolvedValue({
      audio: new Uint8Array([4, 5, 6]).buffer,
      voiceId: "aai-kyla",
      characters: 5,
    });

    const res = await post({
      text: "Hello",
      voiceId: "aai-kyla",
      language: "en",
      ttsProvider: "azure",
      provider: "azure",
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-tts-provider")).toBe("assemblyai");
    expect(res.headers.get("x-tts-voice")).toBe("aai-kyla");
    expect(res.headers.get("x-tts-characters")).toBe("5");
    expect(synthesizeWorkspaceSpeechMock).toHaveBeenCalledWith({
      workspace: {
        id: "ws1",
        ttsProvider: "assemblyai",
        assemblyAiVoiceIds: [],
        elevenLabsVoiceIds: [],
      },
      text: "Hello",
      voiceId: "aai-kyla",
      speed: 1,
      correlationId: expect.any(String),
      includeWordBoundaries: false,
    });
  });

  it("accepts a workspace-configured AssemblyAI cloned voice", async () => {
    requireWorkspaceMock.mockResolvedValue(assemblyAiClonedAccess);
    synthesizeWorkspaceSpeechMock.mockResolvedValue({
      audio: new Uint8Array([4, 5, 6]).buffer,
      voiceId: "cloned-voice-id",
      characters: 5,
    });

    const res = await post({
      text: "Hello",
      voiceId: "cloned-voice-id",
      language: "en",
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-tts-voice")).toBe("cloned-voice-id");
    expect(synthesizeWorkspaceSpeechMock).toHaveBeenCalledWith({
      workspace: {
        id: "ws1",
        ttsProvider: "assemblyai",
        assemblyAiVoiceIds: ["cloned-voice-id"],
        elevenLabsVoiceIds: [],
      },
      text: "Hello",
      voiceId: "cloned-voice-id",
      speed: 1,
      correlationId: expect.any(String),
      includeWordBoundaries: false,
    });
  });

  it("rejects a cloned voice that is not configured for the workspace", async () => {
    requireWorkspaceMock.mockResolvedValue(assemblyAiAccess);

    const res = await post({
      text: "Hello",
      voiceId: "cloned-voice-id",
      language: "en",
    });

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_voice");
    expect(synthesizeWorkspaceSpeechMock).not.toHaveBeenCalled();
  });

  it.each(["tl", "fil", "en-US", undefined, null])(
    "rejects AssemblyAI language %j before synthesis",
    async (language) => {
      requireWorkspaceMock.mockResolvedValue(assemblyAiAccess);

      const res = await post({
        text: "Hello",
        voiceId: "aai-kyla",
        language,
      });

      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("unsupported_language");
      expect(synthesizeWorkspaceSpeechMock).not.toHaveBeenCalled();
    },
  );

  it.each([0.75, 1.1, 1.25, 2])(
    "rejects AssemblyAI speed %s before synthesis",
    async (speed) => {
      requireWorkspaceMock.mockResolvedValue(assemblyAiAccess);

      const res = await post({
        text: "Hello",
        voiceId: "aai-kyla",
        language: "en",
        speed,
      });

      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("fixed_speed");
      expect(synthesizeWorkspaceSpeechMock).not.toHaveBeenCalled();
    },
  );

  it("rejects an Azure voice when AssemblyAI is selected", async () => {
    requireWorkspaceMock.mockResolvedValue(assemblyAiAccess);

    const res = await post({
      text: "Hello",
      voiceId: "en-PH-RosaNeural",
      language: "en",
    });

    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_voice");
    expect(synthesizeWorkspaceSpeechMock).not.toHaveBeenCalled();
  });

  it("maps provider errors to a safe JSON envelope", async () => {
    synthesizeWorkspaceSpeechMock.mockRejectedValue(
      new TtsError(
        429,
        "rate_limited",
        "The speech service is busy. Please try again shortly.",
      ),
    );

    const res = await post({
      text: "Hello",
      voiceId: "en-PH-RosaNeural",
      speed: 1,
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      code: "rate_limited",
      correlationId: expect.any(String),
    });
  });
});
