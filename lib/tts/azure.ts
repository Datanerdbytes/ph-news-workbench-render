import * as sdk from "microsoft-cognitiveservices-speech-sdk";
import { normalizeTtsWordBoundaries } from "./boundaries";
import {
  reserveTtsQuota,
  TtsError,
  type TtsSynthesisResult,
} from "./shared";
import {
  addFilipinoSpeechPauses,
  ANGELO_NEWS_VOICE_ID,
  buildAngeloNewsSSML,
  prepareFilipinoSpeechText,
} from "./angelo";
import {
  getTtsVoice,
  MAX_TTS_SPEED,
  MIN_TTS_SPEED,
  ttsVoiceSupportsSpeed,
  type TtsVoiceId,
} from "./voices";

export { TtsError } from "./shared";
export type { TtsSynthesisResult } from "./shared";

const TIMEOUT_MS = 60_000;
// The news-anchor voice gets the broadcast bitrate; every other voice keeps
// the original high-fidelity format.
const BROADCAST_OUTPUT_FORMAT = "audio-24khz-96kbitrate-mono-mp3";
const DEFAULT_OUTPUT_FORMAT = "audio-48khz-192kbitrate-mono-mp3";

function speechEndpoint(): {
  key: string;
  endpoint: string;
  url: string;
} {
  const key = process.env.AZURE_SPEECH_KEY?.trim();
  const region = process.env.AZURE_SPEECH_REGION?.trim();
  if (!key || !region) {
    throw new TtsError(
      503,
      "not_configured",
      "Voice-over is not configured. Add AZURE_SPEECH_KEY and AZURE_SPEECH_REGION.",
    );
  }
  if (!/^[a-z0-9-]+$/i.test(region)) {
    throw new TtsError(503, "not_configured", "AZURE_SPEECH_REGION is invalid.");
  }

  const configured = process.env.AZURE_SPEECH_ENDPOINT?.trim();
  const base = configured || `https://${region}.tts.speech.microsoft.com`;
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    throw new TtsError(503, "not_configured", "AZURE_SPEECH_ENDPOINT is invalid.");
  }
  if (parsed.protocol !== "https:") {
    throw new TtsError(
      503,
      "not_configured",
      "AZURE_SPEECH_ENDPOINT must use HTTPS.",
    );
  }
  const endpoint = base.replace(/\/+$/, "");
  return { key, endpoint, url: `${endpoint}/cognitiveservices/v1` };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildTtsSsml(
  text: string,
  voiceId: TtsVoiceId,
  speed: number,
): string {
  const voice = getTtsVoice(voiceId);
  const rate = Math.round((speed - 1) * 100);
  const rateValue = `${rate >= 0 ? "+" : ""}${rate}%`;
  const isFilipino = voice.locale === "fil-PH";
  const preparedText = isFilipino
    ? prepareFilipinoSpeechText(text)
    : text;
  const escaped = escapeXml(preparedText);
  const content = isFilipino ? addFilipinoSpeechPauses(escaped) : escaped;
  const spokenContent =
    !ttsVoiceSupportsSpeed(voiceId)
      ? content
      : `<prosody rate="${rateValue}">${content}</prosody>`;
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${voice.locale}"><voice name="${voice.id}">${spokenContent}</voice></speak>`;
}

function providerError(status: number): TtsError {
  if (status === 429) {
    return new TtsError(
      429,
      "rate_limited",
      "The speech service is busy. Please try again shortly.",
    );
  }
  if (status === 401 || status === 403) {
    return new TtsError(
      503,
      "not_configured",
      "Voice-over credentials were rejected. Check the Azure Speech configuration.",
    );
  }
  if (status === 400) {
    return new TtsError(
      502,
      "speech_rejected",
      "The speech service could not read this draft. Edit it and try again.",
    );
  }
  return new TtsError(
    502,
    "provider_error",
    "The speech service is unavailable. Please try again shortly.",
  );
}

function sdkCancellationError(result: sdk.SpeechSynthesisResult): TtsError {
  const details = sdk.CancellationDetails.fromResult(result);
  switch (details.ErrorCode) {
    case sdk.CancellationErrorCode.TooManyRequests:
      return new TtsError(
        429,
        "rate_limited",
        "The speech service is busy. Please try again shortly.",
      );
    case sdk.CancellationErrorCode.AuthenticationFailure:
      return new TtsError(
        503,
        "not_configured",
        "Voice-over credentials were rejected. Check the Azure Speech configuration.",
      );
    case sdk.CancellationErrorCode.BadRequestParameters:
      return new TtsError(
        502,
        "speech_rejected",
        "The speech service could not read this draft. Edit it and try again.",
      );
    case sdk.CancellationErrorCode.ServiceTimeout:
      return new TtsError(
        504,
        "timeout",
        "The speech service took too long. Please try again.",
      );
    default:
      return new TtsError(
        502,
        "provider_error",
        "The speech service is unavailable. Please try again shortly.",
      );
  }
}

function concatAudio(chunks: ArrayBuffer[]): ArrayBuffer {
  const output = new Uint8Array(
    chunks.reduce((total, chunk) => total + chunk.byteLength, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    output.set(new Uint8Array(chunk), offset);
    offset += chunk.byteLength;
  }
  return output.buffer;
}

async function synthesizeWithBoundaries(input: {
  key: string;
  endpoint: string;
  ssml: string;
  outputFormat: string;
  correlationId: string;
}): Promise<{ audio: ArrayBuffer; wordBoundaries: ReturnType<typeof normalizeTtsWordBoundaries> }> {
  try {
    const speechConfig = sdk.SpeechConfig.fromEndpoint(
      new URL(input.endpoint),
      input.key,
    );
    speechConfig.speechSynthesisOutputFormat =
      input.outputFormat === BROADCAST_OUTPUT_FORMAT
        ? sdk.SpeechSynthesisOutputFormat.Audio24Khz96KBitRateMonoMp3
        : sdk.SpeechSynthesisOutputFormat.Audio48Khz192KBitRateMonoMp3;
    speechConfig.setProperty(
      sdk.PropertyId.SpeechServiceResponse_RequestWordBoundary,
      "true",
    );
    speechConfig.setProperty(
      sdk.PropertyId.SpeechServiceResponse_RequestPunctuationBoundary,
      "false",
    );

    const chunks: ArrayBuffer[] = [];
    const rawBoundaries: Array<{ text: string; offset: number; duration: number }> = [];
    const audioStream = sdk.PushAudioOutputStream.create({
      write(dataBuffer) {
        chunks.push(dataBuffer);
      },
      close() {},
    });
    const audioConfig = sdk.AudioConfig.fromStreamOutput(audioStream);
    const synthesizer = new sdk.SpeechSynthesizer(speechConfig, audioConfig);
    synthesizer.wordBoundary = (_sender, event) => {
      if (event.boundaryType === sdk.SpeechSynthesisBoundaryType.Word) {
        rawBoundaries.push({
          text: event.text,
          offset: event.audioOffset,
          duration: event.duration,
        });
      }
    };

    return await new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        try {
          synthesizer.close();
        } catch {
          // The provider can already be disconnected after a timeout.
        }
        try {
          audioConfig.close();
        } catch {
          // Closing is best-effort during provider failures.
        }
        try {
          speechConfig.close();
        } catch {
          // Closing is best-effort during provider failures.
        }
      };
      const finish = (
        error?: Error,
        result?: { audio: ArrayBuffer; wordBoundaries: ReturnType<typeof normalizeTtsWordBoundaries> },
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        cleanup();
        if (error) reject(error);
        else resolve(result!);
      };
      const timeout = setTimeout(() => {
        console.warn(
          JSON.stringify({
            route: "tts",
            event: "provider_request_failed",
            correlationId: input.correlationId,
            timedOut: true,
          }),
        );
        finish(
          new TtsError(
            504,
            "timeout",
            "The speech service took too long. Please try again.",
          ),
        );
      }, TIMEOUT_MS);

      try {
        synthesizer.speakSsmlAsync(
          input.ssml,
          (result) => {
            if (result.reason !== sdk.ResultReason.SynthesizingAudioCompleted) {
              finish(sdkCancellationError(result));
              return;
            }
            let audio: ArrayBuffer;
            try {
              audio = concatAudio(chunks);
              if (!audio.byteLength) {
                finish(
                  new TtsError(
                    502,
                    "empty_audio",
                    "The speech service returned no audio. Please try again.",
                  ),
                );
                return;
              }
            } catch {
              finish(
                new TtsError(
                  502,
                  "empty_audio",
                  "The speech service returned no audio. Please try again.",
                ),
              );
              return;
            }
            try {
              const wordBoundaries = normalizeTtsWordBoundaries(
                rawBoundaries.map((boundary) => ({
                  text: boundary.text,
                  offsetMs: Math.round(boundary.offset / 10_000),
                  durationMs: Math.round(boundary.duration / 10_000),
                })),
              );
              finish(undefined, { audio, wordBoundaries });
            } catch {
              finish(
                new TtsError(
                  502,
                  "missing_word_boundaries",
                  "The speech service returned no usable word timings. Please try again.",
                ),
              );
            }
          },
          () => {
            console.warn(
              JSON.stringify({
                route: "tts",
                event: "provider_request_failed",
                correlationId: input.correlationId,
                timedOut: false,
              }),
            );
            finish(
              new TtsError(
                502,
                "provider_error",
                "The speech service could not be reached. Please try again.",
              ),
            );
          },
        );
      } catch {
        finish(
          new TtsError(
            502,
            "provider_error",
            "The speech service could not be reached. Please try again.",
          ),
        );
      }
    });
  } catch (error) {
    if (error instanceof TtsError) throw error;
    console.warn(
      JSON.stringify({
        route: "tts",
        event: "provider_setup_failed",
        correlationId: input.correlationId,
      }),
    );
    throw new TtsError(
      502,
      "provider_error",
      "The speech service could not be initialized. Please try again.",
    );
  }
}

export async function synthesizeSpeech(input: {
  text: string;
  voiceId: TtsVoiceId;
  speed: number;
  workspaceId: string;
  correlationId: string;
  includeWordBoundaries?: boolean;
}): Promise<TtsSynthesisResult> {
  if (
    !Number.isFinite(input.speed) ||
    input.speed < MIN_TTS_SPEED ||
    input.speed > MAX_TTS_SPEED
  ) {
    throw new TtsError(400, "invalid_speed", "The speaking speed is invalid.");
  }

  const { key, endpoint, url } = speechEndpoint();
  const voice = getTtsVoice(input.voiceId);
  const spokenText =
    voice.locale === "fil-PH"
      ? prepareFilipinoSpeechText(input.text)
      : input.text;
  // Only the news-anchor voice gets the broadcast SSML treatment; every other
  // voice keeps the generic per-voice markup.
  const isNewsAnchor = input.voiceId === ANGELO_NEWS_VOICE_ID;
  const ssml = isNewsAnchor
    ? buildAngeloNewsSSML(spokenText, { speed: input.speed })
    : buildTtsSsml(spokenText, input.voiceId, input.speed);
  const outputFormat = isNewsAnchor
    ? BROADCAST_OUTPUT_FORMAT
    : DEFAULT_OUTPUT_FORMAT;
  await reserveTtsQuota(input.workspaceId, spokenText.length);

  if (input.includeWordBoundaries) {
    const { audio, wordBoundaries } = await synthesizeWithBoundaries({
      key,
      endpoint,
      ssml,
      outputFormat,
      correlationId: input.correlationId,
    });
    return {
      audio,
      voiceId: input.voiceId,
      characters: spokenText.length,
      wordBoundaries,
    };
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/ssml+xml",
        "Ocp-Apim-Subscription-Key": key,
        "X-Microsoft-OutputFormat": outputFormat,
        "User-Agent": "PH-News-Workbench/1.0",
      },
      body: ssml,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    console.warn(
      JSON.stringify({
        route: "tts",
        event: "provider_request_failed",
        correlationId: input.correlationId,
        timedOut,
      }),
    );
    throw new TtsError(
      timedOut ? 504 : 502,
      timedOut ? "timeout" : "provider_error",
      timedOut
        ? "The speech service took too long. Please try again."
        : "The speech service could not be reached. Please try again.",
    );
  }

  if (!response.ok) {
    console.warn(
      JSON.stringify({
        route: "tts",
        event: "provider_rejected",
        correlationId: input.correlationId,
        status: response.status,
      }),
    );
    throw providerError(response.status);
  }

  const audio = await response.arrayBuffer();
  if (audio.byteLength === 0) {
    throw new TtsError(
      502,
      "empty_audio",
      "The speech service returned no audio. Please try again.",
    );
  }
  return {
    audio,
    voiceId: input.voiceId,
    characters: spokenText.length,
  };
}
