import { requireWorkspace, unauthorized } from "@/lib/session";
import {
  formatSrt,
  formatTranscriptText,
  formatVtt,
  transcriptFileName,
} from "@/lib/transcripts/formats";
import { getYouTubeTranscript, transcriptFormat } from "@/lib/transcripts/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

const CONTENT_TYPES = {
  txt: "text/plain; charset=utf-8",
  srt: "application/x-subrip; charset=utf-8",
  vtt: "text/vtt; charset=utf-8",
};

export async function GET(request: Request, context: Context) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const { id } = await context.params;
  const format = transcriptFormat(new URL(request.url).searchParams.get("format"));
  if (!format) {
    return Response.json(
      { error: "Choose TXT, SRT, or VTT.", code: "invalid_format" },
      { status: 400, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const row = await getYouTubeTranscript(id, access.workspace.id);
  if (!row || row.status !== "done") {
    return Response.json(
      { error: "Transcript not found.", code: "not_found" },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const segments = row.segments ?? [];
  const content =
    format === "txt"
      ? formatTranscriptText(segments)
      : format === "srt"
        ? formatSrt(segments)
        : formatVtt(segments);
  const fileName = transcriptFileName(row.title, row.video_id, format);
  const asciiName = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(content, {
    headers: {
      "Content-Type": CONTENT_TYPES[format],
      "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
