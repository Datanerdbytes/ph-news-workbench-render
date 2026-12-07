import { requireWorkspace, unauthorized } from "@/lib/session";
import { openStagedBlob } from "@/lib/storage";
import { getVoiceover } from "@/lib/voiceovers/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

/**
 * Serve a saved voiceover MP3 from staged storage, streamed back through the
 * app so the workspace check applies to every driver (blob/s3/hf). The default
 * disposition is an attachment so the Recent-activity download link saves the
 * file with its stored name; `?download=0` is accepted but unused.
 */
export async function GET(request: Request, context: Context) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const { id } = await context.params;

  const row = await getVoiceover(id, access.workspace.id);
  if (!row || row.status !== "done" || !row.blob_url) {
    return Response.json(
      { error: "Voiceover not found.", code: "not_found" },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const fileName = row.file_name || "voiceover.mp3";
  const asciiName = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");

  let staged: Response;
  try {
    staged = await openStagedBlob(row.blob_url);
  } catch {
    return Response.json(
      { error: "The audio file is no longer available.", code: "file_missing" },
      { status: 410, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  return new Response(staged.body, {
    headers: {
      "Content-Type": "audio/mpeg",
      "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
