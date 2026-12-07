import { NextResponse } from "next/server";
import { requireWorkspace, unauthorized } from "@/lib/session";
import { deleteStagedBlobs } from "@/lib/storage";
import { deleteVoiceover, getVoiceover } from "@/lib/voiceovers/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export async function DELETE(_request: Request, context: Context) {
  const access = await requireWorkspace(_request);
  if (!access) return unauthorized();
  const { id } = await context.params;

  const row = await getVoiceover(id, access.workspace.id);
  if (!row) {
    return NextResponse.json(
      { error: "Voiceover not found.", code: "not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  const deleted = await deleteVoiceover(id, access.workspace.id);
  if (!deleted) {
    return NextResponse.json(
      { error: "Voiceover not found.", code: "not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Remove the staged MP3 too. Each voiceover owns exactly one file (the MP3
  // it staged), so a targeted delete — not a folder wipe — is correct here.
  if (row.blob_url) {
    await deleteStagedBlobs([row.blob_url]);
  }

  return NextResponse.json(
    { deleted: true },
    { headers: { "Cache-Control": "no-store" } },
  );
}
