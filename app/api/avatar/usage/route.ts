import { NextResponse } from "next/server";
import { getAvatarUsage } from "@/lib/avatar/usage";
import { requireWorkspace, unauthorized } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();
  const usage = await getAvatarUsage(access.workspace.id);
  return NextResponse.json(usage, {
    headers: { "Cache-Control": "no-store" },
  });
}
