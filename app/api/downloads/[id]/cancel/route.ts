import { NextResponse } from "next/server";
import { sql } from "@/lib/db";
import { publicDownloadRow, type DownloadJobRow } from "@/lib/downloads/jobs";
import { requireWorkspace, unauthorized } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const JOB_COLUMNS = `id, platform, quality, status, progress, status_message,
  file_name, blob_url, save_location, error, log_lines,
  extract(epoch from created_at) * 1000 AS created_at_ms`;

/**
 * Mark a job terminal before telling the worker. Its conditional writes cannot
 * publish a result over 'cancelled', and queued rows are no longer claimable.
 * The worker polls this status to stop yt-dlp/conversion and abort an upload.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const access = await requireWorkspace(request);
  if (!access) return unauthorized();

  const { id } = await params;
  const cancelled = (await sql`
    UPDATE download_jobs
    SET status = 'cancelled', progress = NULL,
        status_message = 'Download cancelled.',
        error = NULL, worker_id = NULL, claimed_at = NULL, updated_at = now()
    WHERE id = ${id} AND workspace_id = ${access.workspace.id}
      AND status IN ('queued', 'fetching', 'downloading', 'finalizing')
    RETURNING ${sql.unsafe(JOB_COLUMNS)}
  `) as DownloadJobRow[];
  if (cancelled.length) {
    return NextResponse.json({ job: publicDownloadRow(cancelled[0]) });
  }

  // Preserve the terminal result if it completed just before cancellation.
  const rows = (await sql`
    SELECT ${sql.unsafe(JOB_COLUMNS)}
    FROM download_jobs
    WHERE id = ${id} AND workspace_id = ${access.workspace.id}
  `) as DownloadJobRow[];
  if (!rows.length) {
    return NextResponse.json({ error: "Download job not found." }, { status: 404 });
  }
  return NextResponse.json(
    { job: publicDownloadRow(rows[0]), error: "This download has already finished." },
    { status: 409 }
  );
}
