import { isVoiceForProvider } from "./providers";
import { reserveTtsQuota, TtsError, type TtsSynthesisResult } from "./shared";
import type { TtsWordBoundary } from "./boundaries";

const ENDPOINT = "https://api.elevenlabs.io/v1/text-to-speech";
const MODEL_ID = "eleven_multilingual_v2";
const OUTPUT_FORMAT = "mp3_44100_128";
const TIMEOUT_MS = 60_000;

type ElevenLabsAlignment = {
  characters?: unknown;
  character_start_times_seconds?: unknown;
  character_end_times_seconds?: unknown;
};

type ElevenLabsTimestampsResponse = {
  audio_base64?: unknown;
  alignment?: ElevenLabsAlignment;
};

/**
 * Groups ElevenLabs character-level alignment into whole-word boundaries
 * matching the Azure shape ({ text, offsetMs, durationMs }). Returns null when
 * the payload is not usable so callers can fail safely.
 */
export function wordBoundariesFromAlignment(
  alignment: ElevenLabsAlignment | undefined | null,
): TtsWordBoundary[] | null {
  const characters = alignment?.characters;
  const startTimes = alignment?.character_start_times_seconds;
  const endTimes = alignment?.character_end_times_seconds;
  if (
    !Array.isArray(characters) ||
    !Array.isArray(startTimes) ||
    !Array.isArray(endTimes) ||
    characters.length !== startTimes.length ||
    characters.length !== endTimes.length
  ) {
    return null;
  }

  const boundaries: TtsWordBoundary[] = [];
  let word = "";
  let wordStartSec = 0;
  let wordEndSec = 0;
  const flushWord = () => {
    if (!word) return;
    boundaries.push({
      text: word,
      offsetMs: Math.round(wordStartSec * 1000),
      durationMs: Math.max(0, Math.round((wordEndSec - wordStartSec) * 1000)),
    });
    word = "";
  };

  for (let index = 0; index < characters.length; index++) {
    const character = typeof characters[index] === "string" ? characters[index] : "";
    const startSec = Number(startTimes[index]);
    const endSec = Number(endTimes[index]);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) {
      return null;
    }
    if (character.trim() === "") {
      flushWord();
      continue;
    }
    if (!word) wordStartSec = startSec;
    word += character;
    wordEndSec = endSec;
  }
  flushWord();

  return boundaries.length ? boundaries : null;
}

function providerError(status: number): TtsError {
  if (status === 400) {
    // ElevenLabs returns 400 (invalid_uid) for a malformed or unknown voice ID.
    return new TtsError(
      400,
      "invalid_voice",
      "ElevenLabs rejected this voice. Check the selected voice and any saved voice IDs in Settings.",
    );
  }
  if (status === 401) {
    return new TtsError(
      503,
      "not_configured",
      "ElevenLabs credentials were rejected. Check the saved API key in Settings.",
    );
  }
  if (status === 403 || status === 404) {
    return new TtsError(
      403,
      "voice_access_denied",
      "ElevenLabs denied access to this voice. Check the voice ID and your account access in ElevenLabs.",
    );
  }
  if (status === 402) {
    return new TtsError(
      402,
      "insufficient_credits",
      "The ElevenLabs account does not have enough credit for voice-over.",
    );
  }
  if (status === 422) {
    return new TtsError(
      400,
      "speech_rejected",
      "ElevenLabs could not use this text or voice. Edit the draft or choose another voice.",
    );
  }
  if (status === 429) {
    return new TtsError(
      429,
      "rate_limited",
      "ElevenLabs is busy. Please try again shortly.",
    );
  }
  return new TtsError(
    502,
    "provider_error",
    "ElevenLabs is unavailable. Please try again shortly.",
  );
}

export async function synthesizeElevenLabsSpeech(input: {
  text: string;
  voiceId: string;
  speed: number;
  apiKey: string;
  customVoiceIds: readonly string[];
  workspaceId: string;
  correlationId: string;
  includeWordBoundaries?: boolean;
}): Promise<TtsSynthesisResult> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    throw new TtsError(
      503,
      "not_configured",
      "ElevenLabs is not configured. Add an API key in Settings.",
    );
  }
  if (!isVoiceForProvider(input.voiceId, "elevenlabs", [], input.customVoiceIds)) {
    throw new TtsError(400, "invalid_voice", "Choose a supported ElevenLabs voice.");
  }
  if (input.speed !== 1) {
    throw new TtsError(
      400,
      "fixed_speed",
      "ElevenLabs voice-over uses natural speaking speed.",
    );
  }

  await reserveTtsQuota(input.workspaceId, input.text.length);

  const withTimestamps = input.includeWordBoundaries === true;
  let response: Response;
  try {
    response = await fetch(
      `${ENDPOINT}/${encodeURIComponent(input.voiceId)}${withTimestamps ? "/with-timestamps" : ""}?output_format=${OUTPUT_FORMAT}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "xi-api-key": apiKey,
          accept: "audio/mpeg",
          "User-Agent": "PH-News-Workbench/1.0",
        },
        body: JSON.stringify({
          text: input.text,
          model_id: MODEL_ID,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    console.warn(
      JSON.stringify({
        route: "tts",
        event: "provider_request_failed",
        provider: "elevenlabs",
        correlationId: input.correlationId,
        timedOut,
      }),
    );
    throw new TtsError(
      timedOut ? 504 : 502,
      timedOut ? "timeout" : "provider_error",
      timedOut
        ? "ElevenLabs took too long. Please try again."
        : "ElevenLabs could not be reached. Please try again.",
    );
  }

  if (!response.ok) {
    // ElevenLabs explains rejections in the body (e.g. "invalid_uid",
    // "quota_exceeded") — log a sanitized excerpt for diagnosis.
    const body = await response.text().catch(() => "");
    console.warn(
      JSON.stringify({
        route: "tts",
        event: "provider_rejected",
        provider: "elevenlabs",
        correlationId: input.correlationId,
        status: response.status,
        detail: body.slice(0, 300),
      }),
    );
    throw providerError(response.status);
  }

  if (withTimestamps) {
    const payload = (await response
      .json()
      .catch(() => null)) as ElevenLabsTimestampsResponse | null;
    const audioBase64 =
      typeof payload?.audio_base64 === "string" ? payload.audio_base64 : "";
    let audio: ArrayBuffer;
    try {
      const decoded = Buffer.from(audioBase64, "base64");
      if (decoded.byteLength === 0) throw new Error("empty audio");
      audio = decoded.buffer.slice(
        decoded.byteOffset,
        decoded.byteOffset + decoded.byteLength,
      ) as ArrayBuffer;
    } catch {
      throw new TtsError(
        502,
        "invalid_audio",
        "ElevenLabs did not return voice-over audio. Please try again.",
      );
    }
    const wordBoundaries = wordBoundariesFromAlignment(payload?.alignment);
    if (!wordBoundaries) {
      throw new TtsError(
        502,
        "missing_word_boundaries",
        "ElevenLabs did not return usable word timings. Please try again.",
      );
    }
    return {
      audio,
      voiceId: input.voiceId,
      characters: input.text.length,
      wordBoundaries,
    };
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType && !contentType.includes("audio/mpeg") && !contentType.includes("audio/mp3")) {
    throw new TtsError(
      502,
      "invalid_audio",
      "ElevenLabs did not return voice-over audio. Please try again.",
    );
  }

  const audio = await response.arrayBuffer();
  if (audio.byteLength === 0) {
    throw new TtsError(
      502,
      "empty_audio",
      "ElevenLabs returned no audio. Please try again.",
    );
  }
  return {
    audio,
    voiceId: input.voiceId,
    characters: input.text.length,
  };
}
