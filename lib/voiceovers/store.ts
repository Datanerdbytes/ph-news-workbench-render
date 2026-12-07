import { randomUUID } from "node:crypto";
import { sql } from "@/lib/db";

export type VoiceoverStatus = "uploading" | "done" | "failed";

export type VoiceoverRow = {
  id: string;
  workspace_id: string;
  user_id: string;
  title: string | null;
  script_text: string | null;
  provider: string | null;
  voice_id: string | null;
  language: string | null;
  speed: number | null;
  duration_seconds: number | null;
  status: VoiceoverStatus;
  blob_url: string | null;
  file_name: string | null;
  file_size: number | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

/** Build a human-readable title from the source script, capped at ~60 chars. */
export function voiceoverTitle(scriptText: string | null | undefined): string {
  const cleaned = (scriptText ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "Voiceover";
  if (cleaned.length <= 60) return cleaned;
  const cut = cleaned.slice(0, 60);
  // Trim to the last whole word so the title does not end mid-word.
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > 20 ? cut.slice(0, lastSpace) : cut}…`;
}

function summarySelect() {
  return `id, title, provider, voice_id, language, duration_seconds, status,
    file_name, error, extract(epoch from created_at) * 1000 AS created_at_ms`;
}

type SummaryQueryRow = {
  id: string;
  title: string | null;
  provider: string | null;
  voice_id: string | null;
  language: string | null;
  duration_seconds: number | null;
  status: VoiceoverStatus;
  file_name: string | null;
  error: string | null;
  created_at_ms: number | string;
};

function toSummary(item: SummaryQueryRow) {
  return {
    id: item.id,
    kind: "voiceover" as const,
    title: item.title,
    provider: item.provider,
    voiceId: item.voice_id,
    language: item.language,
    durationSeconds: item.duration_seconds,
    status: item.status,
    fileName: item.file_name,
    error: item.error,
    createdAt: Number(item.created_at_ms),
  };
}

export type VoiceoverSummary = ReturnType<typeof toSummary>;

export async function createVoiceover(input: {
  workspaceId: string;
  userId: string;
  title?: string | null;
  scriptText: string;
  provider: string;
  voiceId: string;
  language: string;
  speed: number;
  durationSeconds: number | null;
  blobUrl: string;
  fileName: string;
  fileSize: number;
}): Promise<VoiceoverSummary> {
  const id = randomUUID();
  const title = input.title?.trim() || voiceoverTitle(input.scriptText);
  const rows = (await sql`
    INSERT INTO voiceovers
      (id, workspace_id, user_id, title, script_text, provider, voice_id,
       language, speed, duration_seconds, status, blob_url, file_name, file_size)
    VALUES
      (${id}, ${input.workspaceId}, ${input.userId}, ${title}, ${input.scriptText},
       ${input.provider}, ${input.voiceId}, ${input.language}, ${input.speed},
       ${input.durationSeconds}, 'done', ${input.blobUrl}, ${input.fileName},
       ${input.fileSize})
    RETURNING ${sql.unsafe(summarySelect())}`) as unknown as SummaryQueryRow[];
  return toSummary(rows[0]);
}

export async function completeVoiceover(input: {
  id: string;
  workspaceId: string;
  blobUrl: string;
  fileName: string;
  fileSize: number;
  durationSeconds?: number | null;
}): Promise<VoiceoverRow | null> {
  const rows = (await sql`
    UPDATE voiceovers
    SET status = 'done',
        blob_url = ${input.blobUrl},
        file_name = ${input.fileName},
        file_size = ${input.fileSize},
        duration_seconds = COALESCE(${input.durationSeconds ?? null}, duration_seconds),
        error = NULL,
        updated_at = now()
    WHERE id = ${input.id} AND workspace_id = ${input.workspaceId}
    RETURNING *`) as unknown as VoiceoverRow[];
  return rows[0] ?? null;
}

export async function failVoiceover(input: {
  id: string;
  workspaceId: string;
  error: string;
}): Promise<VoiceoverRow | null> {
  const rows = (await sql`
    UPDATE voiceovers
    SET status = 'failed', error = ${input.error}, updated_at = now()
    WHERE id = ${input.id} AND workspace_id = ${input.workspaceId}
    RETURNING *`) as unknown as VoiceoverRow[];
  return rows[0] ?? null;
}

export async function getVoiceover(
  id: string,
  workspaceId: string,
): Promise<VoiceoverRow | null> {
  const rows = (await sql`
    SELECT * FROM voiceovers
    WHERE id = ${id} AND workspace_id = ${workspaceId}`) as unknown as VoiceoverRow[];
  return rows[0] ?? null;
}

export async function deleteVoiceover(
  id: string,
  workspaceId: string,
): Promise<boolean> {
  const rows = (await sql`
    DELETE FROM voiceovers
    WHERE id = ${id} AND workspace_id = ${workspaceId}
    RETURNING id`) as unknown as Array<{ id: string }>;
  return rows.length > 0;
}

export async function listVoiceovers(
  workspaceId: string,
  limit = 20,
): Promise<VoiceoverSummary[]> {
  const rows = (await sql`
    SELECT ${sql.unsafe(summarySelect())}
    FROM voiceovers
    WHERE workspace_id = ${workspaceId}
    ORDER BY created_at DESC
    LIMIT ${limit}`) as unknown as SummaryQueryRow[];
  return rows.map(toSummary);
}
