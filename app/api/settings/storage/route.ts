import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getStagedStorageReport, sweepOrphanedUploads } from "@/lib/storage";
import { requireWorkspace, unauthorized } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_MIN_AGE_HOURS = 720;

function failure(status: number, code: string, error: string, correlationId: string) {
  return NextResponse.json(
    { error, code, correlationId },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * Storage cleanup is server-wide (one disk/driver for the deployment), so
 * it follows the owner-only pattern of the other destructive settings.
 * Returns the access on success, or a ready-to-return error response.
 */
async function requireStorageOwner(
  request: Request,
  correlationId: string,
): Promise<
  | { user: { id: string }; workspace: { id: string; role: string } }
  | { errorResponse: NextResponse }
> {
  const access = await requireWorkspace(request);
  if (!access) return { errorResponse: unauthorized() };
  if (access.workspace.role !== "owner") {
    return {
      errorResponse: failure(
        403,
        "owner_only",
        "Only workspace owners can manage storage cleanup.",
        correlationId,
      ),
    };
  }
  return access;
}

export async function GET(request: Request) {
  const correlationId = randomUUID();
  const access = await requireStorageOwner(request, correlationId);
  if ("errorResponse" in access) return access.errorResponse;

  try {
    const report = await getStagedStorageReport();
    return NextResponse.json(report, {
      headers: { "Cache-Control": "no-store", "X-Correlation-Id": correlationId },
    });
  } catch {
    return failure(
      500,
      "internal_error",
      "Could not load storage usage.",
      correlationId,
    );
  }
}

export async function POST(request: Request) {
  const correlationId = randomUUID();
  const access = await requireStorageOwner(request, correlationId);
  if ("errorResponse" in access) return access.errorResponse;

  let body: unknown = {};
  try {
    body = await request.json().catch(() => ({}));
  } catch {
    body = {};
  }
  const payload = (body ?? {}) as Record<string, unknown>;
  const ageValue = payload.minAgeHours;
  if (
    ageValue !== undefined &&
    (typeof ageValue !== "number" || !Number.isFinite(ageValue))
  ) {
    return failure(
      400,
      "invalid_min_age_hours",
      "Pass minAgeHours as a number of hours.",
      correlationId,
    );
  }
  const minAgeHours = Math.min(
    MAX_MIN_AGE_HOURS,
    Math.max(0, typeof ageValue === "number" ? ageValue : 0),
  );

  const deleted = await sweepOrphanedUploads(minAgeHours * 3_600_000);
  return NextResponse.json(
    { deleted },
    { headers: { "Cache-Control": "no-store", "X-Correlation-Id": correlationId } },
  );
}
