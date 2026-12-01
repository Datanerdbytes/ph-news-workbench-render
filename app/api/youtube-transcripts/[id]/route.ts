import { NextResponse } from "next/server";
import { requireWorkspace, unauthorized } from "@/lib/session";
import {
  deleteYouTubeTranscript,
  getYouTubeTranscript,
  publicTranscriptDetail,
} from "@/lib/transcripts/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Context) {
  const access = await requireWorkspace(_request);
  if (!access) return unauthorized();
  const { id } = await context.params;
  const row = await getYouTubeTranscript(id, access.workspace.id);
  if (!row) {
    return NextResponse.json(
      { error: "Transcript not found.", code: "not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  return NextResponse.json(
    { transcript: publicTranscriptDetail(row) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function DELETE(_request: Request, context: Context) {
  const access = await requireWorkspace(_request);
  if (!access) return unauthorized();
  const { id } = await context.params;
  const row = await getYouTubeTranscript(id, access.workspace.id);
  if (!row) {
    return NextResponse.json(
      { error: "Transcript not found.", code: "not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (row.status === "fetching") {
    return NextResponse.json(
      { error: "Wait for this transcript to finish before deleting it.", code: "in_progress" },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    );
  }
  const deleted = await deleteYouTubeTranscript(id, access.workspace.id);
  if (!deleted) {
    return NextResponse.json(
      { error: "Transcript not found.", code: "not_found" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  return NextResponse.json(
    { deleted: true },
    { headers: { "Cache-Control": "no-store" } },
  );
}
