import { NextResponse } from "next/server";
import {
  getAvatarCaptionJob,
  requestAvatarCaptionCancellation,
} from "@/lib/avatar/caption-queue";
import { publicAvatarCaptionJob } from "@/lib/avatar/caption-jobs";
import { requireWorkspace, unauthorized } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ jobId: string }> };

export async function GET(request: Request, context: Context) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const { jobId } = await context.params;
  const job = await getAvatarCaptionJob(jobId, access.workspace.id);
  if (!job) {
    return NextResponse.json(
      { error: "Caption render not found." },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  return NextResponse.json(publicAvatarCaptionJob(job), {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function DELETE(request: Request, context: Context) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const { jobId } = await context.params;
  const job = await requestAvatarCaptionCancellation(jobId, access.workspace.id);
  if (!job) {
    return NextResponse.json(
      { error: "Caption render not found." },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  return NextResponse.json(publicAvatarCaptionJob(job), {
    headers: { "Cache-Control": "no-store" },
  });
}
