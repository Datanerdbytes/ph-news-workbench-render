import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

const sdkState = vi.hoisted(() => ({
  chunks: [] as ArrayBuffer[],
  boundaries: [] as Array<{ text: string; offset: number; duration: number }>,
  properties: {} as Record<string, string>,
  ssml: "",
  outputFormat: 0,
  speakCalls: 0,
  fail: false,
  failStreamSetup: false,
  cancellationErrorCode: null as number | null,
  endpoint: "",
  audioCallback: null as null | {
    write(data: ArrayBuffer): void;
    close(): void;
  },
}));

vi.mock("@/lib/db", () => ({ sql: vi.fn() }));
vi.mock("microsoft-cognitiveservices-speech-sdk", () => {
  class SpeechConfig {
    get speechSynthesisOutputFormat() {
      return sdkState.outputFormat;
    }
    set speechSynthesisOutputFormat(value: number) {
      sdkState.outputFormat = value;
    }
    static fromEndpoint(endpoint: URL) {
      sdkState.endpoint = endpoint.toString();
      return new SpeechConfig();
    }
    setProperty(name: string, value: string) {
      sdkState.properties[name] = value;
    }
    close() {}
  }

  class PushAudioOutputStream {
    constructor(readonly callback: NonNullable<typeof sdkState.audioCallback>) {}
    static create(callback: NonNullable<typeof sdkState.audioCallback>) {
      return new PushAudioOutputStream(callback);
    }
  }

  class AudioConfig {
    static fromStreamOutput(stream: PushAudioOutputStream) {
      if (sdkState.failStreamSetup) throw new Error("Not Supported Type");
      if (!(stream instanceof PushAudioOutputStream)) {
        throw new Error("Not Supported Type");
      }
      sdkState.audioCallback = stream.callback;
      return { close() {} };
    }
  }

  class SpeechSynthesizer {
    wordBoundary: null | ((sender: unknown, event: unknown) => void) = null;
    speakSsmlAsync(
      ssml: string,
      success: (result: { reason: string }) => void,
      error: (error: Error) => void,
    ) {
      sdkState.ssml = ssml;
      sdkState.speakCalls += 1;
      queueMicrotask(() => {
        if (sdkState.fail) {
          error(new Error("provider failed"));
          return;
        }
        if (sdkState.cancellationErrorCode !== null) {
          success({ reason: "Canceled" });
          return;
        }
        for (const chunk of sdkState.chunks) sdkState.audioCallback?.write(chunk);
        for (const boundary of sdkState.boundaries) {
          this.wordBoundary?.(null, {
            boundaryType: "WordBoundary",
            text: boundary.text,
            audioOffset: boundary.offset,
            duration: boundary.duration,
          });
        }
        success({ reason: "SynthesizingAudioCompleted" });
      });
    }
    close() {}
  }

  return {
    SpeechConfig,
    AudioConfig,
    PushAudioOutputStream,
    SpeechSynthesizer,
    CancellationDetails: {
      fromResult: () => ({ ErrorCode: sdkState.cancellationErrorCode }),
    },
    CancellationErrorCode: {
      NoError: 0,
      AuthenticationFailure: 1,
      BadRequestParameters: 2,
      TooManyRequests: 3,
      ConnectionFailure: 4,
      ServiceTimeout: 5,
      ServiceError: 6,
      RuntimeError: 7,
      Forbidden: 8,
    },
    PropertyId: {
      SpeechServiceResponse_RequestWordBoundary: 45,
      SpeechServiceResponse_RequestPunctuationBoundary: 46,
    },
    SpeechSynthesisBoundaryType: { Word: "WordBoundary" },
    SpeechSynthesisOutputFormat: {
      Audio24Khz96KBitRateMonoMp3: 7,
      Audio48Khz192KBitRateMonoMp3: 22,
    },
    ResultReason: {
      SynthesizingAudioCompleted: "SynthesizingAudioCompleted",
      Canceled: "Canceled",
    },
  };
});

import { sql } from "@/lib/db";
import { synthesizeSpeech } from "./azure";

const sqlMock = sql as unknown as Mock;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("AZURE_SPEECH_KEY", "key-123");
  vi.stubEnv("AZURE_SPEECH_REGION", "southeastasia");
  vi.stubEnv("AZURE_SPEECH_ENDPOINT", "https://speech.test");
  sqlMock.mockResolvedValue([{ requests: 1, characters: 12 }]);
  sdkState.chunks = [new Uint8Array([1, 2, 3]).buffer];
  sdkState.boundaries = [
    { text: "Hello", offset: 0, duration: 5_000_000 },
    { text: "world", offset: 5_000_000, duration: 5_000_000 },
  ];
  sdkState.properties = {};
  sdkState.ssml = "";
  sdkState.outputFormat = 0;
  sdkState.speakCalls = 0;
  sdkState.fail = false;
  sdkState.failStreamSetup = false;
  sdkState.cancellationErrorCode = null;
  sdkState.endpoint = "";
  sdkState.audioCallback = null;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Azure boundary synthesis", () => {
  it("returns MP3 audio and exact word timings from one SDK call", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await synthesizeSpeech({
      text: "Hello world.",
      voiceId: "en-PH-RosaNeural",
      speed: 1,
      workspaceId: "ws1",
      correlationId: "corr-boundary-1",
      includeWordBoundaries: true,
    });

    expect(result.audio.byteLength).toBe(3);
    expect(result.wordBoundaries).toEqual([
      { text: "Hello", offsetMs: 0, durationMs: 500 },
      { text: "world", offsetMs: 500, durationMs: 500 },
    ]);
    expect(sdkState.speakCalls).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sdkState.endpoint).toBe("https://speech.test/");
    expect(sdkState.ssml).toContain('name="en-PH-RosaNeural"');
    expect(sdkState.outputFormat).toBe(22);
    expect(sdkState.properties).toMatchObject({
      "45": "true",
      "46": "false",
    });
    expect(sqlMock).toHaveBeenCalledTimes(1);
  });

  it("fails closed when Azure returns no word boundaries", async () => {
    sdkState.boundaries = [];

    await expect(
      synthesizeSpeech({
        text: "Hello world.",
        voiceId: "en-PH-RosaNeural",
        speed: 1,
        workspaceId: "ws1",
        correlationId: "corr-boundary-2",
        includeWordBoundaries: true,
      }),
    ).rejects.toMatchObject({ status: 502, code: "missing_word_boundaries" });
  });

  it("maps SDK throttling cancellations to the existing rate-limit response", async () => {
    sdkState.cancellationErrorCode = 3;

    await expect(
      synthesizeSpeech({
        text: "Hello world.",
        voiceId: "en-PH-RosaNeural",
        speed: 1,
        workspaceId: "ws1",
        correlationId: "corr-boundary-5",
        includeWordBoundaries: true,
      }),
    ).rejects.toMatchObject({ status: 429, code: "rate_limited" });
  });

  it("maps synchronous SDK setup failures to safe provider errors", async () => {
    sdkState.failStreamSetup = true;

    await expect(
      synthesizeSpeech({
        text: "Hello world.",
        voiceId: "en-PH-RosaNeural",
        speed: 1,
        workspaceId: "ws1",
        correlationId: "corr-boundary-4",
        includeWordBoundaries: true,
      }),
    ).rejects.toMatchObject({ status: 502, code: "provider_error" });
  });

  it("distinguishes empty provider audio from missing timings", async () => {
    sdkState.chunks = [];

    await expect(
      synthesizeSpeech({
        text: "Hello world.",
        voiceId: "en-PH-RosaNeural",
        speed: 1,
        workspaceId: "ws1",
        correlationId: "corr-boundary-3",
        includeWordBoundaries: true,
      }),
    ).rejects.toMatchObject({ status: 502, code: "empty_audio" });
  });
});
