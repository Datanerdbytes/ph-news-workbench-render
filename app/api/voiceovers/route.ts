import { NextResponse } from "next/server";
import { requireWorkspace, unauthorized } from "@/lib/session";
import { assertStagedBlob } from "@/lib/storage";
import { createVoiceover } from "@/lib/voiceovers/store";
import { MAX_TTS_CHARACTERS } from "@/lib/tts/text";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Persist a generated voiceover. The client stages the MP3 to storage FIRST
 * (via stageUpload → /api/blob or /api/stage), then POSTs the resulting blob
 * URL plus the audio metadata here. The row is recorded with status 'done'.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();

  const body = (await request.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!body) {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const scriptText = str(body.scriptText);
  const provider = str(body.provider);
  const voiceId = str(body.voiceId);
  const language = str(body.language);
  const blobUrl = str(body.blobUrl);
  const fileName = str(body.fileName) || "voiceover.mp3";
  const fileSize = num(body.fileSize);
  const speed = num(body.speed) ?? 1;
  const durationSeconds = num(body.durationSeconds);
  const title = str(body.title);

  if (!scriptText || scriptText.length > MAX_TTS_CHARACTERS) {
    return NextResponse.json(
      { error: "Pass the source script text." },
      { status: 400 },
    );
  }
  if (!provider || !voiceId || !language) {
    return NextResponse.json(
      { error: "Pass the voice provider, voice, and language." },
      { status: 400 },
    );
  }
  if (!blobUrl) {
    return NextResponse.json(
      { error: "Pass the staged blob URL." },
      { status: 400 },
    );
  }
  if (fileSize === null || fileSize <= 0 || fileSize > MAX_AUDIO_BYTES) {
    return NextResponse.json(
      { error: "The audio file size is missing or too large." },
      { status: 400 },
    );
  }

  // Verify the staged file belongs to our store before recording it. The
  // client supplied the URL, so it must be authenticated against the store.
  try {
    await assertStagedBlob(blobUrl);
  } catch {
    return NextResponse.json(
      { error: "The staged audio could not be verified." },
      { status: 400 },
    );
  }

  const voiceover = await createVoiceover({
    workspaceId: access.workspace.id,
    userId: access.user.id,
    title: title || null,
    scriptText,
    provider,
    voiceId,
    language,
    speed,
    durationSeconds,
    blobUrl,
    fileName,
    fileSize,
  });

  return NextResponse.json({ voiceover }, { status: 201 });
}
