import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireWorkspace, unauthorized } from "@/lib/session";
import { normalizeSpeechText, MAX_TTS_CHARACTERS } from "@/lib/tts/text";
import {
  DEFAULT_TTS_PROVIDER,
  isVoiceForProvider,
  providerSupportsSpeed,
  providerSupportsWordBoundaries,
} from "@/lib/tts/providers";
import { synthesizeWorkspaceSpeech } from "@/lib/tts/synthesize";
import { TtsError } from "@/lib/tts/shared";
import {
  MAX_TTS_SPEED,
  MIN_TTS_SPEED,
} from "@/lib/tts/voices";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function errorResponse(
  status: number,
  code: string,
  error: string,
  correlationId: string,
) {
  return NextResponse.json(
    { error, code, correlationId },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const correlationId = randomUUID();
  const provider = access.workspace.ttsProvider ?? DEFAULT_TTS_PROVIDER;
  const clonedVoiceIds = access.workspace.assemblyAiVoiceIds ?? [];
  const elevenLabsVoiceIds = access.workspace.elevenLabsVoiceIds ?? [];

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, "invalid_json", "Invalid JSON body.", correlationId);
  }
  if (!body || typeof body !== "object") {
    return errorResponse(400, "invalid_body", "Invalid request body.", correlationId);
  }

  const payload = body as Record<string, unknown>;
  if (typeof payload.text !== "string") {
    return errorResponse(400, "invalid_text", "Draft text is required.", correlationId);
  }
  const text = normalizeSpeechText(payload.text);
  if (!text) {
    return errorResponse(
      400,
      "empty_text",
      "Write a draft before generating voice-over.",
      correlationId,
    );
  }
  if (text.length > MAX_TTS_CHARACTERS) {
    return errorResponse(
      400,
      "text_too_long",
      `Voice-over text is limited to ${MAX_TTS_CHARACTERS} characters.`,
      correlationId,
    );
  }
  if (provider === "assemblyai" && payload.language !== "en") {
    return errorResponse(
      400,
      "unsupported_language",
      "AssemblyAI supports English voice-over only. Switch to Azure Speech for Filipino or Tagalog.",
      correlationId,
    );
  }
  const includeWordBoundaries = payload.includeWordBoundaries === true;
  const voiceId =
    typeof payload.voiceId === "string" ? payload.voiceId : undefined;
  if (
    includeWordBoundaries &&
    !providerSupportsWordBoundaries(provider, voiceId)
  ) {
    return errorResponse(
      400,
      "word_boundaries_unsupported",
      "This voice does not support animated subtitles with exact word timing.",
      correlationId,
    );
  }
  if (!isVoiceForProvider(payload.voiceId, provider, clonedVoiceIds, elevenLabsVoiceIds)) {
    return errorResponse(400, "invalid_voice", "Choose a supported voice.", correlationId);
  }
  const speed = payload.speed === undefined ? 1 : payload.speed;
  const supportsSpeed = providerSupportsSpeed(provider, voiceId);
  if (
    typeof speed !== "number" ||
    !Number.isFinite(speed) ||
    speed < MIN_TTS_SPEED ||
    speed > MAX_TTS_SPEED ||
    (!supportsSpeed && speed !== 1)
  ) {
    return errorResponse(
      400,
      supportsSpeed ? "invalid_speed" : "fixed_speed",
      supportsSpeed
        ? "Speaking speed must be between 0.75 and 1.25."
        : provider === "azure"
          ? "This Azure HD voice uses natural speaking speed."
          : provider === "elevenlabs"
          ? "ElevenLabs voice-over uses natural speaking speed."
          : "AssemblyAI voice-over uses natural speaking speed.",
      correlationId,
    );
  }

  try {
    const result = await synthesizeWorkspaceSpeech({
      workspace: {
        id: access.workspace.id,
        ttsProvider: provider,
        assemblyAiVoiceIds: clonedVoiceIds,
        elevenLabsVoiceIds,
      },
      text,
      voiceId: payload.voiceId as string,
      speed,
      correlationId,
      includeWordBoundaries,
    });
    const headers = {
      "Cache-Control": "no-store",
      "X-Correlation-Id": correlationId,
      "X-TTS-Provider": provider,
      "X-TTS-Voice": result.voiceId,
      "X-TTS-Characters": String(result.characters),
    };
    if (includeWordBoundaries) {
      if (!result.wordBoundaries?.length) {
        throw new TtsError(
          502,
          "missing_word_boundaries",
          "The speech service returned no usable word timings. Please try again.",
        );
      }
      const formData = new FormData();
      formData.append(
        "audio",
        new Blob([result.audio], { type: "audio/mpeg" }),
        "narration.mp3",
      );
      formData.append(
        "metadata",
        JSON.stringify({
          provider,
          voiceId: result.voiceId,
          characters: result.characters,
          wordBoundaries: result.wordBoundaries,
        }),
      );
      return new Response(formData, {
        status: 200,
        headers: {
          ...headers,
          "X-TTS-Word-Boundaries": String(result.wordBoundaries.length),
        },
      });
    }
    return new Response(result.audio, {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "audio/mpeg",
        "Content-Disposition": 'inline; filename="narration.mp3"',
      },
    });
  } catch (error) {
    if (error instanceof TtsError) {
      return errorResponse(error.status, error.code, error.message, correlationId);
    }
    console.error(
      JSON.stringify({
        route: "tts",
        event: "unexpected_error",
        correlationId,
      }),
    );
    return errorResponse(
      500,
      "internal_error",
      "Voice-over could not be generated. Please try again.",
      correlationId,
    );
  }
}
